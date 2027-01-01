import { numberOf } from '../history.ts';
import type { AdapterMessage, Command, LogLevel, Pairing } from '../types.ts';
import type { Adapter } from './adapter.ts';
import {
  carriedBy,
  deviceEntities,
  type HaArea,
  type HaDevice,
  type HaEntity,
  type HaState,
  isLoose,
  looseReport,
  type Registry,
  toPoint,
  toReport,
  toServices,
  toSurroundings,
} from './home-assistant-map.ts';
import { zigbeeBridge } from './zigbee-bridge.ts';
import { afterEvent, type BridgeEvent } from './zigbee-map.ts';

/**
 * The only requests this adapter can send while it watches. All of them read. Home Assistant has no
 * read-only tokens, so this list is what keeps Homehub from changing anything in a real home.
 */
const READ_ONLY = new Set([
  'get_states',
  'subscribe_events',
  'mqtt/subscribe',
  'config/device_registry/list',
  'config/entity_registry/list',
  'config/area_registry/list',
  'manifest/list',
  'automation/config',
  'lovelace/dashboards/list',
  'lovelace/config',
  'history/history_during_period',
]);
/** Allowed too once an owner lets Homehub control this connection. */
const CONTROL = 'call_service';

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

export function homeAssistant(options: {
  url: string;
  token: string;
  zigbeeTopic?: string;
  /** Left out or false: this adapter cannot send a single command. */
  control?: boolean;
}): Adapter {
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
    if (!READ_ONLY.has(type) && !(options.control === true && type === CONTROL))
      return Promise.reject(new Error(`Refused: ${type} is not a read-only request`));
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
  let pairing: Pairing = { until: null, found: [] };
  let sayPairing = () => {};
  let pairTimer: NodeJS.Timeout | undefined;

  const call = (service: string, data: object, entity?: string) => {
    const [domain, name] = service.split('.');
    return ask(CONTROL, {
      domain,
      service: name,
      service_data: data,
      ...(entity && { target: { entity_id: entity } }),
    });
  };

  let sayLog = (_level: LogLevel, _text: string) => {};
  const bridge = zigbeeBridge({
    ...(options.control === true && {
      send: (topic, message) =>
        call('mqtt.publish', { topic: `${zigbeeTopic}/${topic}`, payload: JSON.stringify(message) }),
    }),
    log: (level, text) => sayLog(level, text),
    refOf: (address) => registry.devices.find((d) => zigbeeAddress(d) === address)?.id ?? null,
  });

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
      const reports = [
        ...registry.devices.map(reportFor),
        ...[...states.values()].filter((s) => isLoose(s, registry, deviceOf)).map(looseReport),
      ].filter((r) => r !== null);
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
      else if (deviceOf.has(entity_id)) sendDevice(deviceOf.get(entity_id));
      else if (new_state) {
        const r = looseReport(new_state);
        if (r) report({ type: 'devices', devices: [r] });
      }
    }

    function hear(address: string) {
      heard.set(address, new Date().toISOString());
      sendDevice(registry.devices.find((d) => zigbeeAddress(d) === address)?.id);
    }

    function onMqtt(event: unknown) {
      const { topic, payload, retain } = event as MqttMessage;
      const name = topic.slice(zigbeeTopic.length + 1);
      bridge.hear(name, payload, retain);
      if (name === 'bridge/devices') {
        const list = JSON.parse(payload) as { friendly_name: string; ieee_address: string }[];
        addressOfTopic = new Map(list.map((d) => [d.friendly_name, d.ieee_address]));
      } else if (name === 'bridge/state') {
        if (!retain)
          bridgeSettledAt = payload.includes('online')
            ? Date.now() + BRIDGE_SETTLE_MS
            : Number.POSITIVE_INFINITY;
      } else if (name === 'bridge/event' && !retain) onBridgeEvent(JSON.parse(payload));
      else if (name === 'bridge/health') {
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

    function onBridgeEvent(event: BridgeEvent) {
      if (!pairing.until) return;
      pairing = { ...pairing, found: afterEvent(pairing.found, event) };
      report({ type: 'pairing', pairing });
      // Home Assistant learns about the device a moment later.
      if (event.data?.status === 'successful')
        setTimeout(() => loadEverything().catch((e) => console.warn(String(e))), 3000).unref();
    }
    sayLog = (level, text) => report({ type: 'log', level, text });
    sayPairing = () => report({ type: 'pairing', pairing });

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
    zigbee: bridge,
    // Without control there is no way to send anything at all.
    ...(options.control === true && {
      async execute({ point, set }: Command) {
        const state = states.get(point);
        if (!state) throw new Error('Home Assistant does not know this device');
        for (const { service, data } of toServices(state, set)) await call(service, data, point);
      },
      async pair(seconds: number) {
        clearTimeout(pairTimer);
        await call('mqtt.publish', {
          topic: `${zigbeeTopic}/bridge/request/permit_join`,
          payload: JSON.stringify({ time: seconds }),
        });
        const until = seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null;
        pairing = { until, found: seconds ? [] : pairing.found };
        sayPairing();
        if (seconds)
          pairTimer = setTimeout(() => {
            pairing = { ...pairing, until: null };
            sayPairing();
          }, seconds * 1000);
      },
    }),

    async carries() {
      const manifests =
        await ask<{ domain: string; name: string; integration_type?: string }[]>('manifest/list');
      return carriedBy(registry, manifests);
    },

    async automations() {
      const own = [...states.values()].filter((s) => s.entity_id.startsWith('automation.'));
      return Promise.all(
        own.map(async (s) => ({
          entityId: s.entity_id,
          name: String(s.attributes.friendly_name ?? s.entity_id),
          on: s.state === 'on',
          lastRun: typeof s.attributes.last_triggered === 'string' ? s.attributes.last_triggered : null,
          config: await ask<{ config: Record<string, unknown> | null }>('automation/config', {
            entity_id: s.entity_id,
          }).then(
            (r) => r.config,
            () => null,
          ),
        })),
      );
    },

    async dashboards() {
      const list = await ask<{ url_path: string; title: string }[]>('lovelace/dashboards/list');
      const all = [{ url_path: null, title: 'Home Assistant' }, ...list];
      const configs = await Promise.all(
        all.map(async (d) => ({
          title: d.title,
          config: await ask<unknown>('lovelace/config', { url_path: d.url_path }).catch(() => null),
        })),
      );
      const seen = new Set<string>();
      // The standard dashboard is often listed twice.
      return configs
        .reverse()
        .filter((d) => d.config && !seen.has(JSON.stringify(d.config)) && seen.add(JSON.stringify(d.config)))
        .reverse();
    },

    async history(point, from, to) {
      const state = states.get(point);
      if (!state) return [];
      const reply = await ask<Record<string, { s: string; lu: number; lc?: number; a?: object }[]>>(
        'history/history_during_period',
        {
          start_time: new Date(from).toISOString(),
          end_time: new Date(to).toISOString(),
          entity_ids: [point],
          minimal_response: false,
          no_attributes: !/^(climate|cover)\./.test(point),
        },
      );
      return (reply[point] ?? []).map((r) => {
        const then = toPoint({ ...state, state: r.s, attributes: { ...state.attributes, ...r.a } }, '');
        return { at: Math.round((r.lc ?? r.lu) * 1000), value: then ? numberOf(then) : null };
      });
    },

    async stop() {
      clearTimeout(pairTimer);
      bridge.stop();
      stopped = true;
      socket?.close();
    },
  };
}
