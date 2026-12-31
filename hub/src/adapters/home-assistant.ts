import type { AdapterMessage } from '../types.ts';
import type { Adapter } from './adapter.ts';
import {
  deviceEntities,
  type HaArea,
  type HaDevice,
  type HaEntity,
  type HaState,
  type Registry,
  toReport,
  toSurroundings,
} from './home-assistant-map.ts';

/**
 * The only requests this adapter can send. All of them read. Home Assistant has no read-only tokens, so
 * this list is what keeps Homehub from changing anything in a real home.
 */
const READ_ONLY = new Set([
  'get_states',
  'subscribe_events',
  'mqtt/subscribe',
  'config/device_registry/list',
  'config/entity_registry/list',
  'config/area_registry/list',
]);

const RELOAD_MS = 60_000;
const RETRY_MS = 5_000;
const ANSWER_MS = 20_000;
/** After Zigbee2MQTT starts it repeats old states, which is not the devices speaking. */
const BRIDGE_SETTLE_MS = 60_000;

type Reply = { id: number; type: string; success?: boolean; result?: unknown; error?: { message: string } };
interface MqttMessage {
  topic: string;
  payload: string;
  retain: boolean;
}

const RUNS_KEPT = 200;

export function homeAssistant(options: { url: string; token: string; zigbeeTopic?: string }): Adapter {
  const zigbeeTopic = options.zigbeeTopic ?? 'zigbee2mqtt';
  const url = `${options.url.replace(/^http/, 'ws').replace(/\/$/, '')}/api/websocket`;
  let socket: WebSocket | null = null;
  let stopped = false;
  let timers: NodeJS.Timeout[] = [];
  let nextId = 1;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  const listeners = new Map<number, (event: unknown) => void>();

  let registry: Registry = { devices: [], entities: [], areas: [] };
  let byDevice = new Map<string, HaEntity[]>();
  let deviceOf = new Map<string, string>();
  let states = new Map<string, HaState>();

  // Zigbee: which address each topic belongs to, when each address was heard, and its message count.
  let addressOfTopic = new Map<string, string>();
  const heard = new Map<string, string>();
  const counts = new Map<string, number>();
  let bridgeSettledAt = 0;

  function ask<T>(type: string, extra: object = {}, onEvent?: (event: unknown) => void): Promise<T> {
    if (!READ_ONLY.has(type)) return Promise.reject(new Error(`Refused: ${type} is not a read-only request`));
    const open = socket;
    if (open?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Not connected'));
    const id = nextId++;
    if (onEvent) listeners.set(id, onEvent);
    open.send(JSON.stringify({ ...extra, id, type }));
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`Home Assistant did not answer ${type}`));
      }, ANSWER_MS);
      waiting.set(id, {
        resolve: (v) => {
          clearTimeout(timeout);
          resolve(v as T);
        },
        reject: (e) => {
          clearTimeout(timeout);
          reject(e);
        },
      });
    });
  }

  const automationRuns = new Set<string>();

  const zigbeeAddress = (device: HaDevice) =>
    device.identifiers
      .find(([source, id]) => source === 'mqtt' && id.startsWith('zigbee2mqtt_0x'))?.[1]
      .slice('zigbee2mqtt_'.length);

  function reportFor(device: HaDevice) {
    const address = zigbeeAddress(device);
    const at = address ? (heard.get(address) ?? null) : null;
    return toReport(device, byDevice.get(device.id) ?? [], states, registry.areas, at);
  }

  function run(report: (message: AdapterMessage) => void): Promise<void> {
    const sendDevice = (id: string | undefined) => {
      const device = registry.devices.find((d) => d.id === id);
      const r = device && reportFor(device);
      if (r) report({ type: 'devices', devices: [r] });
    };

    async function loadStates() {
      states = new Map((await ask<HaState[]>('get_states')).map((s) => [s.entity_id, s]));
      const reports = registry.devices.map(reportFor).filter((r) => r !== null);
      report({ type: 'devices', devices: reports });
      report({ type: 'present', refs: reports.map((r) => r.ref) });
      report({ type: 'surroundings', surroundings: toSurroundings(states) });
    }

    async function loadEverything() {
      const [devices, entities, areas] = await Promise.all([
        ask<HaDevice[]>('config/device_registry/list'),
        ask<HaEntity[]>('config/entity_registry/list'),
        ask<HaArea[]>('config/area_registry/list'),
      ]);
      registry = { devices, entities, areas };
      byDevice = deviceEntities(registry);
      deviceOf = new Map([...byDevice].flatMap(([id, es]) => es.map((e) => [e.entity_id, id])));
      await loadStates();
    }

    function onStateChanged(event: unknown) {
      const { entity_id, new_state } = (event as { data: { entity_id: string; new_state: HaState | null } })
        .data;
      const { id = '', parent_id = '' } = new_state?.context ?? {};
      // An automation that starts gives its own context to everything it changes.
      if (entity_id.startsWith('automation.') && id) {
        automationRuns.add(id);
        for (const old of automationRuns) if (automationRuns.size > RUNS_KEPT) automationRuns.delete(old);
      }
      const automatic = automationRuns.has(id) || automationRuns.has(parent_id ?? '');
      if (new_state) states.set(entity_id, { ...new_state, automatic });
      else states.delete(entity_id);
      if (/^(person|weather|sun)\./.test(entity_id))
        report({ type: 'surroundings', surroundings: toSurroundings(states) });
      else sendDevice(deviceOf.get(entity_id));
    }

    function hear(address: string) {
      heard.set(address, new Date().toISOString());
      sendDevice(registry.devices.find((d) => zigbeeAddress(d) === address)?.id);
    }

    function onMqtt(event: unknown) {
      const { topic, payload, retain } = event as MqttMessage;
      const name = topic.slice(zigbeeTopic.length + 1);
      if (name === 'bridge/devices') {
        const list = JSON.parse(payload) as { friendly_name: string; ieee_address: string }[];
        addressOfTopic = new Map(list.map((d) => [d.friendly_name, d.ieee_address]));
      } else if (name === 'bridge/state') {
        if (!retain)
          bridgeSettledAt = payload.includes('online')
            ? Date.now() + BRIDGE_SETTLE_MS
            : Number.POSITIVE_INFINITY;
      } else if (name === 'bridge/health') {
        // Counts every radio message, including ones that repeat a value.
        const { devices = {} } = JSON.parse(payload) as { devices?: Record<string, { messages?: number }> };
        for (const [address, { messages = 0 }] of Object.entries(devices)) {
          const before = counts.get(address);
          counts.set(address, messages);
          if (!retain && before !== undefined && messages > before) hear(address);
        }
      } else if (!retain && Date.now() > bridgeSettledAt) {
        const address = addressOfTopic.get(name);
        if (address) hear(address);
      }
    }

    async function begin() {
      await ask('subscribe_events', { event_type: 'state_changed' }, onStateChanged);
      await loadEverything();
      await ask('mqtt/subscribe', { topic: `${zigbeeTopic}/#`, qos: 0 }, onMqtt).catch((error) =>
        console.warn(`Zigbee ages are unavailable: ${error.message}`),
      );
      report({ type: 'link', up: true });
      // Catches anything missed, renamed devices, and report times that change without an event.
      timers.push(setInterval(() => loadEverything().catch((e) => console.warn(String(e))), RELOAD_MS));
    }

    return new Promise((resolve) => {
      const open = () => {
        const ws = new WebSocket(url);
        socket = ws;
        ws.onmessage = ({ data }) => {
          const m = JSON.parse(String(data)) as Reply & { event?: unknown };
          if (m.type === 'auth_required')
            ws.send(JSON.stringify({ type: 'auth', access_token: options.token }));
          else if (m.type === 'auth_invalid') {
            stopped = true;
            report({ type: 'link', up: false, detail: 'Home Assistant refused the access token' });
            ws.close();
            resolve();
          } else if (m.type === 'auth_ok')
            begin().then(resolve, (error) => {
              console.warn(String(error));
              ws.close();
            });
          else if (m.type === 'event') {
            try {
              listeners.get(m.id)?.(m.event);
            } catch (error) {
              console.warn(`Skipped a message Homehub could not read: ${error}`);
            }
          } else {
            const w = waiting.get(m.id);
            waiting.delete(m.id);
            if (m.success) w?.resolve(m.result);
            else w?.reject(new Error(m.error?.message ?? 'Request failed'));
          }
        };
        ws.onclose = () => {
          for (const t of timers) clearInterval(t);
          timers = [];
          for (const w of waiting.values()) w.reject(new Error('Connection closed'));
          waiting.clear();
          listeners.clear();
          if (stopped) return;
          report({ type: 'link', up: false, detail: 'Home Assistant is not reachable' });
          resolve();
          setTimeout(() => !stopped && open(), RETRY_MS);
        };
      };
      open();
    });
  }

  return {
    id: 'home-assistant',
    start: run,
    // No execute on purpose: Homehub only reads from Home Assistant until its owner says otherwise.
    async stop() {
      stopped = true;
      socket?.close();
    },
  };
}
