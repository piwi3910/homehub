import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { LogLevel, ZigbeeDeviceView, ZigbeeLink, ZigbeeMap, ZigbeeView } from '../types.ts';
import type { Expose, ZigbeeDevice } from './zigbee-map.ts';

/** Everything Zigbee2MQTT can be asked to do besides switching devices. */

const ref = z.string().regex(/^0x[0-9a-f]{16}$/i, 'That is not a Zigbee device');
/** Zigbee2MQTT uses names in its topics, so some characters would break it. */
const name = z
  .string()
  .trim()
  .min(1, 'Give it a name')
  .max(80)
  .regex(/^[^+#]+$/, 'A name cannot have + or # in it')
  .refine((n) => !n.startsWith('/') && !n.endsWith('/'), 'A name cannot start or end with /')
  .refine((n) => !/^bridge(\/|$)/.test(n), 'That name belongs to Zigbee2MQTT itself');
const group = z.number().int().min(1).max(65_535);
const a = <K extends string, S extends z.ZodRawShape>(what: K, shape: S) =>
  z.strictObject({ do: z.literal(what), ...shape });
const end = z.union([z.strictObject({ ref }), z.strictObject({ group })]);

export const ZigbeeAction = z.discriminatedUnion('do', [
  a('settings', { options: z.record(z.string(), z.unknown()) }),
  a('restart', {}),
  a('check', {}),
  a('map', {}),
  a('backup', {}),
  a('rename', { ref, name }),
  a('options', { ref, options: z.record(z.string(), z.unknown()) }),
  a('configure', { ref }),
  a('interview', { ref }),
  a('remove', { ref, force: z.boolean(), block: z.boolean() }),
  a('update-check', { ref }),
  a('update', { ref }),
  a('update-later', { ref, on: z.boolean() }),
  a('link', { from: ref, to: end, on: z.boolean() }),
  a('group-add', { name }),
  a('group-rename', { group, name }),
  a('group-remove', { group }),
  a('group-member', { group, ref, on: z.boolean() }),
]);
export type ZigbeeAction = z.infer<typeof ZigbeeAction>;

const SECOND = 1000;
const PATIENCE = 15 * SECOND;
/** Some work takes the radio or a sleepy device a long time. */
const SLOW: Partial<Record<ZigbeeAction['do'], number>> = {
  map: 180 * SECOND,
  interview: 90 * SECOND,
  configure: 60 * SECOND,
  'update-check': 60 * SECOND,
  link: 60 * SECOND,
  backup: 60 * SECOND,
  remove: 30 * SECOND,
  'group-member': 30 * SECOND,
};

/**
 * Settings people can see but not change here. A mistake in these cuts Homehub off from the network, or
 * means pairing every device again.
 */
export const LOCKED_SETTINGS = [
  'mqtt',
  'serial',
  'advanced.network_key',
  'advanced.pan_id',
  'advanced.ext_pan_id',
  'advanced.channel',
  'homeassistant.discovery_topic',
  'homeassistant.status_topic',
  'frontend.package',
  'frontend.ssl_cert',
  'frontend.ssl_key',
  'advanced.log_directory',
  'advanced.enable_external_js',
  'ota.zigbee_ota_override_index_location',
];
const SECRET = /(^|_)(password|network_key|auth_token|key|secret|token)$/i;

/** Names may have a slash in them, so only these endings mean something else. */
export const NOT_A_STATE = /\/(set|get|availability)(\/|$)/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Zigbee2MQTT leaves its own secrets out. This also holds for versions that forget one. */
function withoutSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!isObj(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !SECRET.test(k))
      .map(([k, v]) => [k, withoutSecrets(v)]),
  );
}

const paths = (value: unknown, before = ''): string[] =>
  isObj(value) && Object.keys(value).length
    ? Object.entries(value).flatMap(([k, v]) => paths(v, before ? `${before}.${k}` : k))
    : [before];

/** The first setting in a change that people cannot change here. */
export function lockedIn(options: Obj): string | null {
  return (
    paths(options).find((p) =>
      LOCKED_SETTINGS.some((l) => p === l || p.startsWith(`${l}.`) || l.startsWith(`${p}.`)),
    ) ?? null
  );
}

interface RawTarget {
  type: string;
  ieee_address?: string;
  endpoint?: number;
  id?: number;
}
interface RawDevice extends ZigbeeDevice {
  supported?: boolean;
  power_source?: string;
  software_build_id?: string;
  date_code?: string;
  manufacturer?: string;
  model_id?: string;
  description?: string;
  endpoints?: Record<
    string,
    {
      name?: string;
      bindings?: { cluster: string; target: RawTarget }[];
      clusters?: { input?: string[]; output?: string[] };
    }
  >;
  definition:
    (NonNullable<ZigbeeDevice['definition']> & { supports_ota?: boolean; options?: Expose[] }) | null;
}
interface RawGroup {
  id: number;
  friendly_name: string;
  members: { ieee_address: string; endpoint: number | string }[];
}
interface RawInfo {
  version?: string;
  coordinator?: { type?: string; ieee_address?: string; meta?: Obj };
  network?: { channel?: number; pan_id?: number };
  permit_join?: boolean;
  restart_required?: boolean;
  config?: Obj;
  config_schema?: Obj;
}
interface RawHealth {
  response_time?: number;
  os?: { load_average?: number[]; memory_percent?: number };
  process?: { uptime_sec?: number; memory_percent?: number };
  mqtt?: { connected?: boolean; queued?: number; received?: number; published?: number };
  devices?: Record<
    string,
    { messages?: number; messages_per_sec?: number; leave_count?: number; network_address_changes?: number }
  >;
}

/** The clusters a remote uses to control something directly. */
const CONTROLS = new Set([
  'genOnOff',
  'genLevelCtrl',
  'genScenes',
  'lightingColorCtrl',
  'closuresWindowCovering',
]);

const LEVELS: Record<string, LogLevel> = { debug: 'debug', info: 'info', warning: 'warn', error: 'error' };

export interface ZigbeeBridge {
  /** Takes in a message under the base topic. */
  hear(topic: string, text: string, retained: boolean): void;
  view(): ZigbeeView;
  settings(): { config: Obj; schema: Obj; locked: string[] };
  /** Missing when Homehub may only watch. */
  act?(action: ZigbeeAction): Promise<unknown>;
  stop(): void;
}

/** Follows what Zigbee2MQTT says about itself, and sends it requests when that is allowed. */
export function zigbeeBridge(options: {
  /** Sends to a topic under the base topic. Left out when Homehub may only watch. */
  send?: (topic: string, message: object) => Promise<unknown>;
  log: (level: LogLevel, text: string) => void;
  /** Homehub's reference for a Zigbee address, where the connection uses another one. */
  refOf?: (address: string) => string | null;
}): ZigbeeBridge {
  const { send, log, refOf = (address) => address } = options;
  let online: boolean | null = null;
  let info: RawInfo = {};
  let devices: RawDevice[] = [];
  let groups: RawGroup[] = [];
  let health: (RawHealth & { at: string }) | null = null;
  let map: ZigbeeMap | null = null;
  const states = new Map<string, Obj>();
  const heard = new Map<string, string>();
  const waiting = new Map<
    string,
    { resolve: (data: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();

  const device = (address: string) => devices.find((d) => d.ieee_address === address);
  const nameOf = (address: string) => device(address)?.friendly_name ?? address;

  function linksOf(d: RawDevice): ZigbeeLink[] {
    const own = new Map<string, ZigbeeLink>();
    for (const [endpoint, e] of Object.entries(d.endpoints ?? {}))
      for (const { cluster, target } of e.bindings ?? []) {
        // Every device reports to the coordinator. That is not a link people made.
        const to =
          target.type === 'group'
            ? { group: target.id ?? 0 }
            : device(target.ieee_address ?? '')?.type === 'Coordinator' ||
                target.ieee_address === info.coordinator?.ieee_address
              ? null
              : { ref: target.ieee_address ?? '' };
        if (!to) continue;
        const key = `${endpoint}/${JSON.stringify(to)}`;
        const link = own.get(key) ?? {
          to,
          name:
            'group' in to
              ? (groups.find((g) => g.id === to.group)?.friendly_name ?? 'A group')
              : nameOf(to.ref),
          clusters: [],
        };
        link.clusters.push(cluster);
        own.set(key, link);
      }
    return [...own.values()];
  }

  function deviceView(d: RawDevice): ZigbeeDeviceView {
    const state = states.get(d.friendly_name) ?? {};
    const update = isObj(state.update) ? state.update : null;
    const text = (v: unknown) => (v === undefined || v === null ? null : String(v));
    const number = (v: unknown) => (typeof v === 'number' ? v : null);
    const counts = health?.devices?.[d.ieee_address];
    const config = isObj(info.config?.devices) ? info.config.devices[d.ieee_address] : undefined;
    const clusters = Object.values(d.endpoints ?? {}).flatMap((e) => e.clusters?.output ?? []);
    return {
      ref: d.ieee_address,
      source: refOf(d.ieee_address),
      name: d.friendly_name,
      type: d.type === 'Router' ? 'router' : d.type === 'Coordinator' ? 'coordinator' : 'end',
      vendor: d.definition?.vendor ?? d.manufacturer ?? null,
      model: d.definition?.model ?? d.model_id ?? null,
      about: d.definition?.description ?? null,
      power: d.power_source ?? null,
      firmware: d.software_build_id ?? null,
      built: d.date_code ?? null,
      supported: d.supported !== false && d.definition !== null,
      disabled: d.disabled === true,
      interview: d.interview_state ?? null,
      heardAt: heard.get(d.friendly_name) ?? text(state.last_seen),
      signal: number(state.linkquality),
      battery: number(state.battery),
      messagesPerMinute: counts?.messages_per_sec === undefined ? null : counts.messages_per_sec * 60,
      left: counts?.leave_count ?? null,
      update: d.definition?.supports_ota
        ? {
            state: text(update?.state) ?? 'unknown',
            progress: number(update?.progress),
            remaining: number(update?.remaining),
            installed: text(update?.installed_version),
            latest: text(update?.latest_version),
          }
        : null,
      links: linksOf(d),
      canLink: clusters.some((c) => CONTROLS.has(c)),
      options: withoutSecrets(isObj(config) ? config : {}) as Obj,
      choices: (d.definition?.options ?? []).flatMap((o) =>
        o.property || o.name
          ? [
              {
                key: o.property ?? o.name ?? '',
                label: o.label ?? o.name ?? '',
                about: (o as Expose & { description?: string }).description ?? null,
                type: o.type,
                ...(o.values && { values: o.values }),
                ...(o.value_min !== undefined && { min: o.value_min }),
                ...(o.value_max !== undefined && { max: o.value_max }),
                ...(o.unit && { unit: o.unit }),
              },
            ]
          : [],
      ),
    };
  }

  function answered(topic: string, text: string) {
    const reply = JSON.parse(text) as {
      status?: string;
      data?: unknown;
      error?: string;
      transaction?: string;
    };
    const wait = waiting.get(reply.transaction ?? '');
    if (!wait) return;
    waiting.delete(reply.transaction ?? '');
    clearTimeout(wait.timer);
    if (reply.status === 'ok') wait.resolve(reply.data);
    else wait.reject(new Error(`Zigbee2MQTT: ${reply.error ?? `${topic} did not work`}`));
  }

  async function request<T = unknown>(topic: string, data: Obj, ms: number): Promise<T> {
    if (!send) throw new Error('Homehub may only watch this connection');
    if (online === false) throw new Error('Zigbee2MQTT is not running');
    const transaction = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(transaction);
        reject(
          new Error(
            'There was no answer in time. A device on a battery may be asleep: wake it and try again.',
          ),
        );
      }, ms);
      waiting.set(transaction, { resolve: resolve as (data: unknown) => void, reject, timer });
      send(`bridge/request/${topic}`, { ...data, transaction }).catch((error) => {
        clearTimeout(timer);
        waiting.delete(transaction);
        reject(error);
      });
    });
  }

  function toMap(value: unknown): ZigbeeMap {
    const raw = value as {
      nodes: { ieeeAddr: string; friendlyName: string; type: string; failed?: string[] }[];
      links: {
        source?: { ieeeAddr: string };
        target?: { ieeeAddr: string };
        sourceIeeeAddr?: string;
        targetIeeeAddr?: string;
        lqi?: number;
        linkquality?: number;
        relationship?: number;
      }[];
    };
    return {
      at: new Date().toISOString(),
      nodes: raw.nodes.map((n) => ({
        ref: n.ieeeAddr,
        name: n.friendlyName,
        type: n.type === 'Router' ? 'router' : n.type === 'Coordinator' ? 'coordinator' : 'end',
        failed: (n.failed?.length ?? 0) > 0,
      })),
      links: raw.links.map((l) => ({
        from: l.source?.ieeeAddr ?? l.sourceIeeeAddr ?? '',
        to: l.target?.ieeeAddr ?? l.targetIeeeAddr ?? '',
        quality: l.lqi ?? l.linkquality ?? 0,
        parent: l.relationship === 1 || l.relationship === 0,
      })),
    };
  }

  async function act(action: ZigbeeAction): Promise<unknown> {
    const ms = SLOW[action.do] ?? PATIENCE;
    const known = (address: string) => {
      const found = device(address);
      if (!found || found.type === 'Coordinator') throw new Error('That Zigbee device is no longer there');
      return found.ieee_address;
    };
    const groupName = (id: number) => {
      const found = groups.find((g) => g.id === id);
      if (!found) throw new Error('That group is no longer there');
      return found.friendly_name;
    };
    switch (action.do) {
      case 'settings': {
        const locked = lockedIn(action.options);
        if (locked) throw new Error(`${locked} can only be changed in Zigbee2MQTT itself`);
        return request('options', { options: action.options }, ms);
      }
      case 'restart':
        return request('restart', {}, ms);
      case 'check': {
        const [own, radio] = await Promise.all([
          request<{ healthy?: boolean }>('health_check', {}, ms),
          request<{ missing_routers?: { friendly_name: string }[] }>('coordinator_check', {}, ms).then(
            (r) => ({ missing: (r.missing_routers ?? []).map((m) => m.friendly_name), problem: null }),
            // Not every radio can tell.
            (error: Error) => ({ missing: [], problem: error.message }),
          ),
        ]);
        return { healthy: own.healthy === true, ...radio };
      }
      case 'map': {
        const { value } = await request<{ value: unknown }>('networkmap', { type: 'raw', routes: false }, ms);
        map = toMap(value);
        return map;
      }
      case 'backup':
        return request('backup', {}, ms);
      case 'rename':
        return request('device/rename', { from: known(action.ref), to: action.name }, ms);
      case 'options':
        return request('device/options', { id: known(action.ref), options: action.options }, ms);
      case 'configure':
        return request('device/configure', { id: known(action.ref) }, ms);
      case 'interview':
        return request('device/interview', { id: known(action.ref) }, ms);
      case 'remove':
        return request(
          'device/remove',
          { id: known(action.ref), force: action.force, block: action.block },
          ms,
        );
      case 'update-check':
        return request('device/ota_update/check', { id: known(action.ref) }, ms);
      case 'update': {
        // It takes up to two hours. Progress comes with the device's own messages.
        const id = known(action.ref);
        const done = request('device/ota_update/update', { id }, 3 * 3600 * SECOND);
        done.then(
          () => log('info', `${nameOf(id)} has new firmware`),
          (error) => log('error', `The update of ${nameOf(id)} failed: ${error.message}`),
        );
        // Shows at once when the device refuses.
        return Promise.race([done, new Promise((resolve) => setTimeout(resolve, 3000, { started: true }))]);
      }
      case 'update-later':
        return request(
          `device/ota_update/${action.on ? 'schedule' : 'unschedule'}`,
          { id: known(action.ref) },
          ms,
        );
      case 'link':
        return request(
          `device/${action.on ? 'bind' : 'unbind'}`,
          // A group can only be named, never numbered.
          {
            from: known(action.from),
            to: 'group' in action.to ? groupName(action.to.group) : known(action.to.ref),
          },
          ms,
        );
      case 'group-add':
        return request('group/add', { friendly_name: action.name }, ms);
      case 'group-rename':
        return request('group/rename', { from: groupName(action.group), to: action.name }, ms);
      case 'group-remove':
        return request('group/remove', { id: groupName(action.group) }, ms);
      case 'group-member':
        return request(
          `group/members/${action.on ? 'add' : 'remove'}`,
          { group: groupName(action.group), device: known(action.ref) },
          ms,
        );
    }
  }

  return {
    hear(topic, text, retained) {
      if (topic.startsWith('bridge/response/')) return answered(topic.slice('bridge/response/'.length), text);
      switch (topic) {
        case 'bridge/state':
          online = text.includes('online');
          return;
        case 'bridge/info':
          info = JSON.parse(text);
          return;
        case 'bridge/devices':
          devices = JSON.parse(text);
          return;
        case 'bridge/groups':
          groups = JSON.parse(text);
          return;
        case 'bridge/health':
          health = { ...JSON.parse(text), at: new Date().toISOString() };
          return;
        case 'bridge/logging': {
          const { level = 'info', message = '' } = JSON.parse(text) as { level?: string; message?: string };
          // Every state it publishes is a line as well. Homehub knows those already.
          if (!/^(z2m:mqtt: )?MQTT publish/.test(message)) log(LEVELS[level] ?? 'info', message);
          return;
        }
      }
      if (topic.startsWith('bridge/') || NOT_A_STATE.test(topic) || !text.startsWith('{')) return;
      const message: unknown = JSON.parse(text);
      if (!isObj(message)) return;
      states.set(topic, { ...states.get(topic), ...message });
      if (!retained) heard.set(topic, new Date().toISOString());
    },

    view: () => ({
      online,
      version: info.version ?? null,
      coordinator: info.coordinator?.type ?? null,
      channel: info.network?.channel ?? null,
      permitJoin: info.permit_join === true,
      restartRequired: info.restart_required === true,
      canChange: send !== undefined,
      devices: devices.filter((d) => d.type !== 'Coordinator').map(deviceView),
      groups: groups.map((g) => ({
        id: g.id,
        name: g.friendly_name,
        members: [...new Set(g.members.map((m) => m.ieee_address))],
      })),
      map,
      health: health && {
        at: health.at,
        uptime: health.process?.uptime_sec ?? null,
        memory: health.os?.memory_percent ?? null,
        load: health.os?.load_average?.[0] ?? null,
        mqtt: health.mqtt?.connected ?? null,
        queued: health.mqtt?.queued ?? null,
      },
    }),
    settings() {
      // Devices and groups have their own pages.
      const { devices: _, groups: __, ...config } = withoutSecrets(info.config ?? {}) as Obj;
      return { config, schema: info.config_schema ?? {}, locked: LOCKED_SETTINGS };
    },
    ...(send && { act }),
    stop() {
      for (const { reject, timer } of waiting.values()) {
        clearTimeout(timer);
        reject(new Error('The connection was closed'));
      }
      waiting.clear();
    },
  };
}
