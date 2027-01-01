import type { Bus } from '../bus.ts';
import type { AdapterMessage, Command, DeviceReport } from '../types.ts';
import type { Adapter } from './adapter.ts';

interface Saved {
  ref: string;
  name: string;
  on: boolean;
  changedAt: string;
}
export interface VirtualHome extends Adapter {
  add(ref: string, name: string): Promise<void>;
  remove(ref: string): Promise<void>;
}

/** Switches that exist only in Homehub, such as "Guests are here". Automations and the AI can use them. */
export async function virtualSwitches(id: string, bus: Bus): Promise<VirtualHome> {
  const store = await bus.store<Saved>('virtual');
  const all = new Map((await store.all()).map((s) => [s.ref, s]));
  let report: (message: AdapterMessage) => void = () => {};
  let timer: NodeJS.Timeout | undefined;

  function say() {
    const heardAt = new Date().toISOString();
    report({
      type: 'devices',
      devices: [...all.values()].map((s): DeviceReport => ({
        ref: s.ref,
        name: s.name,
        room: null,
        heardAt,
        noticesLoss: true,
        points: [
          {
            ref: 'on',
            kind: 'switch',
            name: 'Switch',
            state: { on: s.on },
            known: true,
            changedAt: s.changedAt,
          },
        ],
      })),
    });
    report({ type: 'present', refs: [...all.keys()] });
  }

  async function keep(s: Saved) {
    all.set(s.ref, s);
    await store.put(s.ref, s);
    say();
  }

  return {
    id,
    async start(send) {
      report = send;
      say();
      report({ type: 'link', up: true });
      timer = setInterval(say, 60_000);
    },
    async execute({ ref, set }: Command) {
      const old = all.get(ref);
      if (!old || set.on === undefined) throw new Error('This switch is no longer there');
      await keep({ ...old, on: set.on, changedAt: new Date().toISOString() });
    },
    add: (ref, name) => keep({ ref, name, on: false, changedAt: new Date().toISOString() }),
    async remove(ref) {
      all.delete(ref);
      await store.delete(ref);
      say();
    },
    async stop() {
      clearInterval(timer);
    },
  };
}
