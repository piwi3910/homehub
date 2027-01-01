import { jetstream, jetstreamManager } from '@nats-io/jetstream';
import { type KV, Kvm } from '@nats-io/kv';
import { connect, type Msg, type Subscription } from '@nats-io/transport-node';
import type { Adapter } from './adapters/adapter.ts';
import type { AdapterMessage, Command } from './types.ts';

const DAY_NS = 24 * 3600 * 1e9;
/** NATS refuses messages over 1 MB, so long device lists travel in parts. */
const DEVICES_PER_MESSAGE = 50;

export type Bus = Awaited<ReturnType<typeof openBus>>;

/** NATS carries messages between the hub and its adapters, and keeps the event log and saved state. */
export async function openBus(servers: string, prefix = 'homehub') {
  const nc = await connect({ servers, name: prefix, maxReconnectAttempts: -1 });
  const jsm = await jetstreamManager(nc);
  const stream = { name: `${prefix}_events`, subjects: [`${prefix}.event.>`], max_age: 30 * DAY_NS };
  await jsm.streams.add(stream);
  const js = jetstream(nc);
  const kvm = new Kvm(js);

  const store = async <T>(name: string) => {
    const kv: KV = await kvm.create(`${prefix}_${name}`);
    return {
      put: async (key: string, value: T) => {
        await kv.put(key, JSON.stringify(value));
      },
      delete: (key: string) => kv.delete(key),
      all: async (): Promise<T[]> => {
        const keys: string[] = [];
        for await (const key of await kv.keys()) keys.push(key);
        const entries = await Promise.all(keys.map((key) => kv.get(key)));
        return entries.filter((e) => e?.operation === 'PUT').map((e) => e?.json<T>() as T);
      },
    };
  };

  const commands = new Map<string, Subscription>();

  return {
    store,

    /** Stops an adapter and the commands to it. */
    async stopAdapter(adapter: Adapter) {
      commands.get(adapter.id)?.unsubscribe();
      commands.delete(adapter.id);
      await adapter.stop();
    },

    /** Runs an adapter so that everything it says and is told goes over NATS. */
    async runAdapter(adapter: Adapter) {
      const say = (m: AdapterMessage) =>
        nc.publish(`${prefix}.adapter.${adapter.id}.report`, JSON.stringify(m));
      if (adapter.execute) {
        const run = adapter.execute.bind(adapter);
        const answer = async (msg: Msg) => {
          try {
            await run(msg.json<Command>());
            msg.respond('{}');
          } catch (error) {
            msg.respond(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
          }
        };
        commands.set(
          adapter.id,
          nc.subscribe(`${prefix}.adapter.${adapter.id}.command`, {
            callback: (_err, msg) => void answer(msg),
          }),
        );
      }
      await nc.flush();
      await adapter.start((m) => {
        if (m.type !== 'devices') return say(m);
        for (let i = 0; i < m.devices.length; i += DEVICES_PER_MESSAGE)
          say({ type: 'devices', devices: m.devices.slice(i, i + DEVICES_PER_MESSAGE) });
      });
    },

    onReport(handle: (adapter: string, message: AdapterMessage) => void) {
      nc.subscribe(`${prefix}.adapter.*.report`, {
        callback: (_err, msg) => handle(msg.subject.split('.').at(-2) ?? '', msg.json<AdapterMessage>()),
      });
    },

    async command(adapter: string, command: Command) {
      const reply = await nc.request(`${prefix}.adapter.${adapter}.command`, JSON.stringify(command), {
        timeout: 5000,
      });
      const { error } = reply.json<{ error?: string }>();
      if (error) throw new Error(error);
    },

    async log(kind: string, event: unknown) {
      await js.publish(`${prefix}.event.${kind}`, JSON.stringify(event));
    },

    /** Removes everything stored under this prefix. For tests. */
    async destroy() {
      for await (const s of jsm.streams.list())
        if (s.config.name.includes(`${prefix}_`)) await jsm.streams.delete(s.config.name);
    },

    close: () => nc.drain(),
  };
}
