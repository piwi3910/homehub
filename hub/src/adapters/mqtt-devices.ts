import mqtt from 'mqtt';
import type { AdapterMessage, Change, Command, DeviceReport, Kind, Value } from '../types.ts';
import type { Adapter } from './adapter.ts';
import { pointMaker } from './points.ts';

/**
 * Devices that announce themselves over MQTT with the discovery messages Home Assistant introduced. Many
 * devices and bridges send these, so they work without Home Assistant too.
 */

type Config = Record<string, unknown>;

/** The short names that discovery messages may use, for the parts read here. */
const LONG: Record<string, string> = {
  avty: 'availability',
  avty_t: 'availability_topic',
  avty_tpl: 'availability_template',
  avty_mode: 'availability_mode',
  bri_cmd_t: 'brightness_command_topic',
  bri_scl: 'brightness_scale',
  bri_stat_t: 'brightness_state_topic',
  bri_val_tpl: 'brightness_value_template',
  cmps: 'components',
  cmd_t: 'command_topic',
  dev: 'device',
  dev_cla: 'device_class',
  en: 'enabled_by_default',
  ent_cat: 'entity_category',
  o: 'origin',
  p: 'platform',
  pl_avail: 'payload_available',
  pl_cls: 'payload_close',
  pl_lock: 'payload_lock',
  pl_not_avail: 'payload_not_available',
  pl_off: 'payload_off',
  pl_on: 'payload_on',
  pl_open: 'payload_open',
  pl_unlk: 'payload_unlock',
  pos_clsd: 'position_closed',
  pos_open: 'position_open',
  pos_t: 'position_topic',
  pos_tpl: 'position_template',
  ret: 'retain',
  set_pos_t: 'set_position_topic',
  stat_clsd: 'state_closed',
  stat_locked: 'state_locked',
  stat_off: 'state_off',
  stat_on: 'state_on',
  stat_open: 'state_open',
  stat_t: 'state_topic',
  stat_val_tpl: 'state_value_template',
  sup_clrm: 'supported_color_modes',
  t: 'topic',
  uniq_id: 'unique_id',
  unit_of_meas: 'unit_of_measurement',
  val_tpl: 'value_template',
};
const IN_DEVICE: Record<string, string> = {
  ids: 'identifiers',
  mf: 'manufacturer',
  mdl: 'model',
  sa: 'suggested_area',
  sw: 'sw_version',
};

const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);
const object = (v: unknown): Config =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Config) : {};
const named = (c: Config, names: Record<string, string>) =>
  Object.fromEntries(Object.entries(c).map(([k, v]) => [names[k] ?? k, v]));

/** Writes short names out, and puts the base topic where `~` stands. */
export function inFull(raw: Config): Config {
  const c = named(raw, LONG);
  const base = text(c['~']);
  const whole = (v: unknown) =>
    base && typeof v === 'string' ? v.replace(/^~/, base).replace(/~$/, base) : v;
  const result = Object.fromEntries(
    Object.entries(c).map(([k, v]) => [k, k.endsWith('topic') ? whole(v) : v]),
  );
  if (Array.isArray(c.availability))
    result.availability = c.availability.map((a) => {
      const one = named(object(a), LONG);
      return { ...one, topic: whole(one.topic) };
    });
  if (c.device) result.device = named(object(c.device), IN_DEVICE);
  return result;
}

/**
 * What a template takes out of a message. Templates are little programs. Homehub reads the common kind that
 * only picks a value, and returns null for the rest, so that nobody sees a wrong value.
 */
export function picker(template: unknown): ((payload: string) => Value | undefined) | null {
  if (template === undefined) return (payload) => payload;
  const whole = /^\s*\{\{-?\s*([\s\S]*?)\s*-?\}\}\s*$/.exec(String(template))?.[1];
  const [start = '', ...filters] = (whole ?? '').split('|').map((s) => s.trim());
  const path = /^value(_json)?((?:\.[A-Za-z_]\w*|\[(?:'[^']*'|"[^"]*"|\d+)\])*)$/.exec(start);
  if (!path || (!path[1] && path[2])) return null;
  const keys = [...(path[2] ?? '').matchAll(/\.(\w+)|\[(?:'([^']*)'|"([^"]*)"|(\d+))\]/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? '',
  );
  const steps: ((v: Value) => Value)[] = [];
  for (const filter of filters) {
    const [, name, inner = ''] = /^(\w+)(?:\(([^)]*)\))?$/.exec(filter) ?? [];
    if (name === 'float' || name === 'int')
      steps.push((v) => (name === 'int' ? Math.trunc(Number(v)) : Number(v)));
    else if (name === 'round' && /^\d*$/.test(inner))
      steps.push((v) => Number(Number(v).toFixed(Number(inner))));
    else if (name === 'lower') steps.push((v) => String(v).toLowerCase());
    else if (name === 'upper') steps.push((v) => String(v).toUpperCase());
    else if (name !== 'is_defined') return null;
  }
  return (payload) => {
    let found: unknown = payload;
    if (path[1]) {
      try {
        found = JSON.parse(payload);
      } catch {
        return undefined;
      }
    }
    for (const key of keys)
      found = object(found)[key] ?? (Array.isArray(found) ? found[Number(key)] : undefined);
    if (typeof found !== 'string' && typeof found !== 'number' && typeof found !== 'boolean')
      return undefined;
    return steps.reduce<Value>((v, step) => step(v), found);
  };
}

const BINARY: Record<string, Kind> = {
  motion: 'motion',
  occupancy: 'motion',
  presence: 'motion',
  door: 'contact',
  window: 'contact',
  opening: 'contact',
  garage_door: 'contact',
  moisture: 'leak',
};
const READINGS = new Set(['temperature', 'humidity', 'illuminance', 'power', 'battery']);

/** One thing a device measures or controls, and how to read and change it over MQTT. */
interface Entity {
  device: string;
  ref: string;
  kind: Kind;
  name: string;
  unit?: string;
  can?: { color?: boolean };
  /** Part of the state, the topic it comes from, and how to read it. */
  reads: { part: string; topic: string; read: (payload: string) => Value | undefined }[];
  write?: (set: Change) => [topic: string, payload: string][];
  online: { topic: string; read: (payload: string) => boolean }[];
  /** One working topic is enough, instead of all of them. */
  anyOnline: boolean;
  retain: boolean;
}

const same = (wanted: unknown, otherwise: string) => {
  const payload = text(wanted) ?? otherwise;
  return (v: Value | undefined) => (v === undefined ? undefined : String(v) === payload);
};
const number = (v: Value | undefined) => {
  const n = v === undefined || v === '' ? Number.NaN : Number(v);
  return Number.isNaN(n) ? undefined : n;
};

/** Reads one announcement. Null when Homehub cannot show this kind, or could only guess its state. */
export function toEntity(component: string, id: string, c: Config): Entity | null {
  const device = object(c.device);
  const ids = Array.isArray(device.identifiers) ? device.identifiers : [device.identifiers];
  const owner = text(ids[0]) ?? text(object(device.connections)[0]) ?? id;
  const entity: Entity = {
    device: owner,
    ref: text(c.unique_id) ?? id,
    kind: 'other',
    name: text(c.name) ?? '',
    unit: text(c.unit_of_measurement),
    reads: [],
    online: [],
    anyOnline: c.availability_mode === 'any',
    retain: c.retain === true,
  };
  for (const a of Array.isArray(c.availability)
    ? c.availability.map(object)
    : c.availability_topic
      ? [{ ...c, topic: c.availability_topic, value_template: c.availability_template }]
      : []) {
    const topic = text(a.topic);
    const pick = picker(a.value_template);
    if (topic && pick)
      entity.online.push({
        topic,
        read: (payload) => String(pick(payload)) === (text(a.payload_available) ?? 'online'),
      });
  }
  const topicOf = (key: string) => text(c[key]);
  const reads = (
    part: string,
    topic: unknown,
    template: unknown,
    as: (v: Value | undefined) => Value | undefined,
  ) => {
    const from = text(topic);
    const pick = picker(template);
    if (!from || !pick) return false;
    entity.reads.push({ part, topic: from, read: (payload) => as(pick(payload)) });
    return true;
  };
  const type = text(c.device_class) ?? '';
  const command = topicOf('command_topic');
  const [on, off] = [text(c.payload_on) ?? 'ON', text(c.payload_off) ?? 'OFF'];

  switch (component) {
    case 'sensor':
      entity.kind = READINGS.has(type) ? (type as Kind) : 'other';
      return reads('value', c.state_topic, c.value_template, (v) => number(v) ?? v) ? entity : null;
    case 'binary_sensor':
      entity.kind = BINARY[type] ?? 'other';
      return reads('active', c.state_topic, c.value_template, same(c.payload_on, 'ON')) ? entity : null;
    case 'switch':
      entity.kind = 'switch';
      if (command) entity.write = (set) => [[command, set.on ? on : off]];
      return reads('on', c.state_topic, c.value_template, same(c.state_on ?? c.payload_on, 'ON'))
        ? entity
        : null;
    case 'light': {
      entity.kind = 'light';
      const scale = Number(c.brightness_scale ?? 255);
      const percent = (v: Value | undefined) => {
        const n = number(v);
        return n === undefined ? undefined : Math.round((n / scale) * 100);
      };
      const own = (level: number) => Math.max(1, Math.round((level / 100) * scale));
      if (c.schema === 'json') {
        if (!reads('on', c.state_topic, '{{ value_json.state }}', same(undefined, 'ON'))) return null;
        reads('level', c.state_topic, '{{ value_json.brightness }}', percent);
        if (command)
          entity.write = (set) => [
            [
              command,
              JSON.stringify({
                state: set.on === false || set.level === 0 ? 'OFF' : 'ON',
                ...(set.level && { brightness: own(set.level) }),
              }),
            ],
          ];
        return entity;
      }
      if (c.schema !== undefined && c.schema !== 'basic' && c.schema !== 'default') return null;
      if (!reads('on', c.state_topic, c.state_value_template ?? c.value_template, same(c.payload_on, 'ON')))
        return null;
      reads('level', c.brightness_state_topic, c.brightness_value_template, percent);
      const dim = topicOf('brightness_command_topic');
      if (command)
        entity.write = (set) =>
          set.on === false || set.level === 0
            ? [[command, off]]
            : [
                [command, on],
                ...(set.level && dim ? [[dim, String(own(set.level))] as [string, string]] : []),
              ];
      return entity;
    }
    case 'cover': {
      entity.kind = ['garage', 'gate', 'door'].includes(type) ? 'garage' : 'cover';
      const [closed, opened] = [Number(c.position_closed ?? 0), Number(c.position_open ?? 100)];
      const isOpen = text(c.state_open) ?? 'open';
      const isClosed = text(c.state_closed) ?? 'closed';
      const byPosition = reads('level', c.position_topic, c.position_template, (v) => {
        const n = number(v);
        return n === undefined ? undefined : Math.round(((n - closed) / (opened - closed)) * 100);
      });
      if (
        !byPosition &&
        !reads('level', c.state_topic, c.value_template, (v) =>
          v === isOpen ? 100 : v === isClosed ? 0 : undefined,
        )
      )
        return null;
      const position = c.set_position_template === undefined ? topicOf('set_position_topic') : undefined;
      if (command)
        entity.write = ({ level }) => {
          if (level === 100) return [[command, text(c.payload_open) ?? 'OPEN']];
          if (level === 0) return [[command, text(c.payload_close) ?? 'CLOSE']];
          if (level === undefined || !position) throw new Error('This cover can only open and close');
          return [[position, String(Math.round(closed + (level / 100) * (opened - closed)))]];
        };
      return entity;
    }
    case 'lock':
      entity.kind = 'lock';
      if (command)
        entity.write = (set) => [
          [command, set.locked ? (text(c.payload_lock) ?? 'LOCK') : (text(c.payload_unlock) ?? 'UNLOCK')],
        ];
      return reads('locked', c.state_topic, c.value_template, same(c.state_locked, 'LOCKED')) ? entity : null;
    default:
      return null;
  }
}

export function mqttDevices(options: {
  id: string;
  url: string;
  user?: string;
  password?: string;
  prefix?: string;
  control?: boolean;
}): Adapter {
  const prefix = (options.prefix || 'homeassistant').replace(/\/$/, '');
  let client: mqtt.MqttClient | null = null;
  let report: (message: AdapterMessage) => void = () => {};
  /** Announcements by their topic, because an empty message on the same topic takes one back. */
  const announced = new Map<string, { entities: Entity[]; about: Map<string, Config> }>();
  /** What could not be shown, by topic, and which belong to a service of their own. */
  const skipped = new Map<string, 'zigbee' | 'other'>();
  const heard = new Map<string, { payload: string; at: string | null }>();
  const made = new Map<string, DeviceReport>();
  let timer: NodeJS.Timeout | undefined;

  const entities = () => [...announced.values()].flatMap((a) => a.entities);
  const topicsOf = (e: Entity) => [...e.reads.map((r) => r.topic), ...e.online.map((o) => o.topic)];

  function build(id: string, own: Entity[], now: string): DeviceReport {
    const about = [...announced.values()].map((a) => a.about.get(id)).find((d) => d) ?? {};
    const name = text(about.name) ?? own[0]?.name ?? id;
    const before = made.get(id);
    const points = pointMaker(before?.points, now);
    for (const e of own) {
      const answers = e.online.map((o) => {
        const message = heard.get(o.topic);
        return message ? o.read(message.payload) : undefined;
      });
      const offline = answers.length > 0 && (e.anyOnline ? !answers.includes(true) : answers.includes(false));
      const state: Record<string, Value | undefined> = {};
      for (const r of e.reads) {
        const message = heard.get(r.topic);
        if (message && !offline) state[r.part] = r.read(message.payload) ?? state[r.part];
      }
      points.add(e.ref, e.kind, e.name || name, state, { unit: e.unit, can: e.can });
    }
    const spoke = own
      .flatMap((e) => e.reads.map((r) => heard.get(r.topic)?.at))
      .filter((t): t is string => !!t)
      .sort()
      .at(-1);
    const device: DeviceReport = {
      ref: id,
      name,
      room: text(about.suggested_area) ?? null,
      heardAt: spoke ?? null,
      noticesLoss: own.every((e) => e.online.length > 0),
      points: points.made,
    };
    made.set(id, device);
    return device;
  }

  function sayAll() {
    const byDevice = new Map<string, Entity[]>();
    for (const e of entities()) byDevice.set(e.device, [...(byDevice.get(e.device) ?? []), e]);
    const now = new Date().toISOString();
    report({ type: 'devices', devices: [...byDevice].map(([id, own]) => build(id, own, now)) });
    report({ type: 'present', refs: [...byDevice.keys()] });
    const left = [...skipped.values()];
    const zigbee = left.filter((s) => s === 'zigbee').length;
    report({
      type: 'link',
      up: true,
      facts: {
        'Readings and controls': String(entities().length),
        ...(left.length > zigbee && { 'Kinds Homehub cannot show yet': String(left.length - zigbee) }),
        ...(zigbee && { 'Left to Zigbee2MQTT': String(zigbee) }),
      },
    });
  }
  /** Announcements come by the hundred, so they are handled together. */
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(sayAll, 200);
  };

  function onAnnouncement(topic: string, payload: string) {
    const [, component = '', ...rest] = topic.slice(prefix.length).split('/');
    announced.delete(topic);
    skipped.delete(topic);
    if (payload) {
      const c = inFull(object(JSON.parse(payload)));
      // Zigbee2MQTT has a service of its own, with much more than this.
      if (text(object(c.origin).name) === 'Zigbee2MQTT') skipped.set(topic, 'zigbee');
      else {
        const id = rest.slice(0, -1).join('/');
        const { components, ...shared } = c;
        const parts: [string, string, Config][] =
          component === 'device'
            ? Object.entries(object(components)).map(([key, part]) => {
                const own = inFull({ ...(text(c['~']) && { '~': c['~'] }), ...object(part) });
                return [text(own.platform) ?? '', `${id}/${key}`, { ...shared, ...own }];
              })
            : [[component, id, c]];
        const found = parts.map((p) => toEntity(...p)).filter((e): e is Entity => e !== null);
        if (found.length < parts.length) skipped.set(topic, 'other');
        announced.set(topic, {
          entities: found,
          about: new Map(found.map((e) => [e.device, object(c.device)])),
        });
        const topics = [...new Set(found.flatMap(topicsOf))].filter((t) => !/[+#]/.test(t));
        if (topics.length) client?.subscribeAsync(topics).catch(() => {});
      }
    }
    soon();
  }

  function onMessage(topic: string, payload: string, retained: boolean) {
    if (topic.startsWith(`${prefix}/`) && topic.endsWith('/config')) return onAnnouncement(topic, payload);
    heard.set(topic, {
      payload,
      at: retained ? (heard.get(topic)?.at ?? null) : new Date().toISOString(),
    });
    const touched = new Set(
      entities()
        .filter((e) => topicsOf(e).includes(topic))
        .map((e) => e.device),
    );
    const now = new Date().toISOString();
    if (touched.size)
      report({
        type: 'devices',
        devices: [...touched].map((id) =>
          build(
            id,
            entities().filter((e) => e.device === id),
            now,
          ),
        ),
      });
  }

  return {
    id: options.id,

    async start(send) {
      report = send;
      client = mqtt.connect(options.url, {
        username: options.user || undefined,
        password: options.password || undefined,
        connectTimeout: 10_000,
        reconnectPeriod: 5_000,
      });
      const open = client;
      open.on('message', (topic, payload, packet) => {
        try {
          onMessage(topic, payload.toString(), packet.retain);
        } catch {
          report({
            type: 'log',
            level: 'warn',
            text: `Skipped a message on ${topic} that Homehub cannot read`,
          });
        }
      });
      open.on('error', (error) => report({ type: 'link', up: false, detail: `MQTT: ${error.message}` }));
      open.on('close', () => {
        clearTimeout(timer);
        report({ type: 'link', up: false, detail: 'The MQTT server is not reachable' });
      });
      open.on('connect', () => {
        open.subscribeAsync(`${prefix}/#`).then(soon, () => {});
      });
    },

    ...(options.control === true && {
      async execute({ ref, point, set }: Command) {
        const entity = entities().find((e) => e.device === ref && e.ref === point);
        if (!entity?.write) throw new Error('This device cannot do that');
        if (!client?.connected) throw new Error('The MQTT server is not reachable');
        for (const [topic, payload] of entity.write(set))
          await client.publishAsync(topic, payload, { qos: 1, retain: entity.retain });
      },
    }),

    async stop() {
      clearTimeout(timer);
      report = () => {};
      await client?.endAsync(true);
    },
  };
}
