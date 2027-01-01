import type { Expose } from './zigbee-map.ts';

/** A made-up Zigbee2MQTT, so every Zigbee page can be tried without a radio. It speaks its real messages. */

interface Spec {
  /** The device in the made-up home, or null for one that is only in the network. */
  home: string | null;
  name: string;
  type: 'Router' | 'EndDevice';
  vendor: string;
  model: string;
  about: string;
  signal: number;
  battery?: number;
  ota?: [installed: number, latest: number];
  out?: string[];
  parent?: number;
  left?: number;
}
const LIGHT = {
  type: 'Router',
  vendor: 'Example Lighting',
  model: 'EL-100',
  about: 'Dimmable lamp',
} as const;
const DEVICES: Spec[] = [
  { ...LIGHT, home: 'living-light', name: 'Ceiling light living room', signal: 168, ota: [16, 21] },
  { ...LIGHT, home: 'living-lamp', name: 'Reading lamp', signal: 141, ota: [21, 21] },
  {
    home: 'living-sensor',
    name: 'Room sensor living room',
    type: 'EndDevice',
    vendor: 'Example Sensors',
    model: 'ES-4',
    about: 'Movement, light and temperature sensor',
    signal: 96,
    battery: 84,
    parent: 1,
  },
  {
    home: 'living-remote',
    name: 'Remote',
    type: 'EndDevice',
    vendor: 'Example Lighting',
    model: 'ER-2',
    about: 'Remote with two buttons',
    signal: 88,
    battery: 61,
    out: ['genOnOff', 'genLevelCtrl', 'genOta'],
    parent: 0,
  },
  { ...LIGHT, home: 'kitchen-light', name: 'Worktop light', signal: 120, ota: [16, 21] },
  {
    home: 'kitchen-leak',
    name: 'Sink leak sensor',
    type: 'EndDevice',
    vendor: 'Example Sensors',
    model: 'EW-1',
    about: 'Water leak sensor',
    signal: 22,
    battery: 9,
    parent: 4,
    left: 4,
  },
  {
    home: 'kitchen-plug',
    name: 'Coffee machine',
    type: 'Router',
    vendor: 'Example Power',
    model: 'EP-16',
    about: 'Smart plug',
    signal: 133,
  },
  { ...LIGHT, home: 'bedroom-light', name: 'Bedside light', signal: 74, ota: [21, 21] },
  {
    home: 'bedroom-window',
    name: 'Window bedroom',
    type: 'EndDevice',
    vendor: 'Example Sensors',
    model: 'EC-3',
    about: 'Door and window sensor',
    signal: 51,
    battery: 77,
    parent: 7,
  },
  { ...LIGHT, home: 'hall-light', name: 'Ceiling light hallway', signal: 155, ota: [21, 21] },
];
const RADIO = '0x00124b0000000001';
const address = (i: number) => `0x00158d00000000${(i + 16).toString(16).padStart(2, '0')}`;
export const simulatedAddress = (home: string) => {
  const i = DEVICES.findIndex((d) => d.home === home);
  return i < 0 ? null : address(i);
};
export const simulatedRef = (ieee: string) => DEVICES.find((_, i) => address(i) === ieee)?.home ?? null;

const OPTIONS: Expose[] = [
  { type: 'numeric', name: 'transition', property: 'transition', label: 'Transition', value_min: 0 },
  { type: 'binary', name: 'state_action', property: 'state_action', label: 'State action' },
];
const SCHEMA = {
  type: 'object',
  properties: {
    availability: {
      type: 'object',
      title: 'Availability',
      description: 'Checks whether devices are online',
      properties: {
        enabled: { type: 'boolean', title: 'Enabled', default: false, requiresRestart: true },
        active: {
          type: 'object',
          title: 'Mains powered devices',
          properties: {
            timeout: {
              type: 'number',
              title: 'Timeout',
              description: 'Minutes after which a silent device is offline',
              default: 10,
              minimum: 1,
              requiresRestart: true,
            },
          },
        },
      },
    },
    mqtt: {
      type: 'object',
      title: 'MQTT',
      properties: {
        base_topic: { type: 'string', title: 'Base topic', default: 'zigbee2mqtt', requiresRestart: true },
        server: { type: 'string', title: 'MQTT server', requiresRestart: true },
      },
    },
    ota: {
      type: 'object',
      title: 'Firmware updates',
      properties: {
        update_check_interval: {
          type: 'number',
          title: 'Update check interval',
          description: 'Minutes between two checks for the same device',
          default: 1440,
          minimum: 0,
        },
        disable_automatic_update_check: {
          type: 'boolean',
          title: 'Ignore update checks from devices',
          default: false,
        },
      },
    },
    advanced: {
      type: 'object',
      title: 'Advanced',
      properties: {
        log_level: {
          type: 'string',
          title: 'Log level',
          enum: ['error', 'warning', 'info', 'debug'],
          default: 'info',
        },
        last_seen: {
          type: 'string',
          title: 'Last seen',
          description: 'Adds when a device was last heard to its messages',
          enum: ['disable', 'ISO_8601', 'ISO_8601_local', 'epoch'],
          default: 'disable',
        },
        channel: { type: 'number', title: 'Zigbee channel', minimum: 11, maximum: 26, requiresRestart: true },
        transmit_power: { type: ['number', 'null'], title: 'Transmit power', requiresRestart: true },
      },
    },
  },
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
function merge(into: Obj, from: Obj): Obj {
  const made = { ...into };
  for (const [k, v] of Object.entries(from)) {
    const old = made[k];
    made[k] = isObj(v) && isObj(old) ? merge(old, v) : v;
  }
  return made;
}

export function simulatedZigbee(hear: (topic: string, text: string, retained: boolean) => void) {
  const names = new Map(DEVICES.map((d, i) => [address(i), d.name]));
  const removed = new Set<string>();
  const firmware = new Map(DEVICES.flatMap((d, i) => (d.ota ? [[address(i), [...d.ota]]] : [])));
  const updates = new Map<string, Obj>();
  let bindings: { from: string; to: { ref: string } | { group: number }; clusters: string[] }[] = [
    { from: address(3), to: { ref: address(1) }, clusters: ['genOnOff', 'genLevelCtrl'] },
  ];
  let groups = [{ id: 1, friendly_name: 'Living room lamps', members: [address(0), address(1)] }];
  let restart = false;
  let config: Obj = {
    availability: { enabled: true, active: { timeout: 10 } },
    mqtt: { base_topic: 'zigbee2mqtt', server: 'mqtt://127.0.0.1:1883' },
    ota: { update_check_interval: 1440, disable_automatic_update_check: false },
    advanced: { log_level: 'info', last_seen: 'ISO_8601', channel: 15 },
    devices: Object.fromEntries(DEVICES.map((d, i) => [address(i), { friendly_name: d.name }])),
  };
  const timers = new Set<NodeJS.Timeout>();
  const later = (ms: number, work: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      work();
    }, ms);
    timers.add(t);
  };
  const say = (topic: string, message: unknown, retained = false) =>
    hear(topic, typeof message === 'string' ? message : JSON.stringify(message), retained);
  const log = (level: string, message: string) => say('bridge/logging', { level, message, namespace: 'z2m' });
  const here = () => DEVICES.map((d, i) => ({ ...d, ref: address(i) })).filter((d) => !removed.has(d.ref));

  const info = () =>
    say('bridge/info', {
      version: '2.7.0',
      coordinator: { type: 'Example radio', ieee_address: RADIO, meta: {} },
      network: { channel: (config.advanced as Obj).channel, pan_id: 6754 },
      permit_join: false,
      restart_required: restart,
      config,
      config_schema: SCHEMA,
    });
  const devices = () =>
    say('bridge/devices', [
      { ieee_address: RADIO, type: 'Coordinator', friendly_name: 'Coordinator', definition: null },
      ...here().map((d) => ({
        ieee_address: d.ref,
        type: d.type,
        friendly_name: names.get(d.ref),
        supported: true,
        disabled: false,
        interview_state: 'SUCCESSFUL',
        power_source: d.battery === undefined ? 'Mains (single phase)' : 'Battery',
        software_build_id: `1.${firmware.get(d.ref)?.[0] ?? 0}`,
        definition: {
          vendor: d.vendor,
          model: d.model,
          description: d.about,
          supports_ota: d.ota !== undefined,
          options: OPTIONS,
          exposes: [],
        },
        endpoints: {
          1: {
            bindings: bindings
              .filter((b) => b.from === d.ref)
              .flatMap((b) =>
                b.clusters.map((cluster) => ({
                  cluster,
                  target:
                    'group' in b.to
                      ? { type: 'group', id: b.to.group }
                      : { type: 'endpoint', ieee_address: b.to.ref, endpoint: 1 },
                })),
              ),
            clusters: { input: ['genBasic'], output: d.out ?? [] },
          },
        },
      })),
    ]);
  const groupList = () =>
    say(
      'bridge/groups',
      groups.map((g) => ({ ...g, members: g.members.map((m) => ({ ieee_address: m, endpoint: 1 })) })),
    );
  const state = (ref: string) => {
    const d = here().find((x) => x.ref === ref);
    const [installed, latest] = firmware.get(ref) ?? [];
    if (!d) return;
    say(names.get(ref) ?? ref, {
      linkquality: d.signal,
      ...(d.battery !== undefined && { battery: d.battery }),
      ...(d.ota && {
        update: {
          state: installed === latest ? 'idle' : 'available',
          installed_version: installed,
          latest_version: latest,
          ...updates.get(ref),
        },
      }),
    });
  };
  const health = () =>
    say('bridge/health', {
      response_time: Date.now(),
      os: { load_average: [0.2, 0.3, 0.2], memory_percent: 31 },
      process: { uptime_sec: Math.round(process.uptime()), memory_percent: 4 },
      mqtt: { connected: true, queued: 0 },
      devices: Object.fromEntries(
        here().map((d) => [d.ref, { messages: 100, messages_per_sec: 0.02, leave_count: d.left ?? 0 }]),
      ),
    });

  function map() {
    const nodes = here();
    return {
      nodes: [
        { ieeeAddr: RADIO, friendlyName: 'Coordinator', type: 'Coordinator' },
        ...nodes.map((d) => ({ ieeeAddr: d.ref, friendlyName: names.get(d.ref), type: d.type })),
      ],
      links: nodes.flatMap((d, i) => {
        const link = (to: string, lqi: number, relationship: number) => ({
          source: { ieeeAddr: d.ref },
          target: { ieeeAddr: to },
          lqi,
          relationship,
        });
        if (d.type === 'EndDevice') return [link(address(d.parent ?? 0), d.signal, 1)];
        const next = nodes.slice(i + 1).find((n) => n.type === 'Router');
        return [link(RADIO, d.signal, 1), ...(next ? [link(next.ref, 90, 2)] : [])];
      }),
    };
  }

  /** Answers one request the way Zigbee2MQTT does. Throws what it would refuse. */
  function work(topic: string, m: Obj): unknown {
    const ref = (v: unknown) => {
      const found = here().find((d) => d.ref === v);
      if (!found) throw new Error(`Device '${v}' does not exist`);
      return found.ref;
    };
    const group = (v: unknown) => {
      const found = groups.find((g) => g.friendly_name === v);
      if (!found) throw new Error(`Group '${v}' does not exist`);
      return found;
    };
    const free = (name: unknown) => {
      if ([...names.values(), ...groups.map((g) => g.friendly_name)].includes(String(name)))
        throw new Error(`friendly_name '${name}' is already in use`);
      return String(name);
    };
    const [installed = 0, latest = 0] = firmware.get(String(m.id)) ?? [];
    switch (topic) {
      case 'options':
        config = merge(config, isObj(m.options) ? m.options : {});
        restart = true;
        info();
        return { restart_required: true };
      case 'restart':
        later(300, () => say('bridge/state', { state: 'offline' }));
        later(2500, () => {
          restart = false;
          say('bridge/state', { state: 'online' });
          info();
          log('info', 'Zigbee2MQTT started');
        });
        return {};
      case 'health_check':
        return { healthy: true };
      case 'coordinator_check':
        return { missing_routers: [] };
      case 'networkmap':
        return { type: 'raw', routes: false, value: map() };
      case 'backup':
        return { zip: Buffer.from('This is a made-up backup').toString('base64') };
      case 'permit_join':
        return { time: m.time };
      case 'device/rename': {
        const own = ref(m.from);
        names.set(own, free(m.to));
        devices();
        state(own);
        return { from: m.from, to: m.to };
      }
      case 'device/options': {
        const own = ref(m.id);
        config = merge(config, { devices: { [own]: m.options } });
        info();
        return { id: own, to: m.options, restart_required: false };
      }
      case 'device/configure':
      case 'device/interview':
        return { id: ref(m.id) };
      case 'device/remove': {
        const own = ref(m.id);
        removed.add(own);
        for (const g of groups) g.members = g.members.filter((x) => x !== own);
        devices();
        groupList();
        return { id: own };
      }
      case 'device/ota_update/check':
        ref(m.id);
        return { id: m.id, update_available: installed < latest };
      case 'device/ota_update/schedule':
      case 'device/ota_update/unschedule': {
        const own = ref(m.id);
        updates.set(own, topic.endsWith('unschedule') ? {} : { state: 'scheduled' });
        state(own);
        return { id: own };
      }
      case 'device/bind':
      case 'device/unbind': {
        const from = ref(m.from);
        const inGroup = groups.find((g) => g.friendly_name === m.to);
        const to = inGroup ? { group: inGroup.id } : { ref: ref(m.to) };
        bindings = bindings.filter((b) => b.from !== from || JSON.stringify(b.to) !== JSON.stringify(to));
        if (topic === 'device/bind') bindings.push({ from, to, clusters: ['genOnOff', 'genLevelCtrl'] });
        devices();
        return { from, to: m.to, clusters: ['genOnOff', 'genLevelCtrl'], failed: [] };
      }
      case 'group/add': {
        const id = Math.max(0, ...groups.map((g) => g.id)) + 1;
        groups.push({ id, friendly_name: free(m.friendly_name), members: [] });
        groupList();
        return { id, friendly_name: m.friendly_name };
      }
      case 'group/rename':
        group(m.from).friendly_name = free(m.to);
        groupList();
        return {};
      case 'group/remove': {
        const own = group(m.id);
        groups = groups.filter((g) => g !== own);
        groupList();
        return {};
      }
      case 'group/members/add':
      case 'group/members/remove': {
        const own = group(m.group);
        const member = ref(m.device);
        own.members = own.members.filter((x) => x !== member);
        if (topic.endsWith('add')) own.members.push(member);
        groupList();
        return {};
      }
      default:
        throw new Error(`Unknown request ${topic}`);
    }
  }

  /** Firmware that arrives in seconds and not in hours. */
  function update(m: Obj) {
    const own = String(m.id);
    const now = firmware.get(own);
    if (!now || now[0] === now[1]) throw new Error('No update available');
    const reply = { status: 'ok', data: { id: own }, transaction: m.transaction };
    for (let i = 0; i < 5; i++)
      later(i * 2000, () => {
        updates.set(own, { state: 'updating', progress: i * 20, remaining: 10 - i * 2 });
        state(own);
      });
    later(10_000, () => {
      firmware.set(own, [now[1] ?? 0, now[1] ?? 0]);
      updates.delete(own);
      devices();
      state(own);
      log('info', `Finished update of '${names.get(own)}'`);
      say('bridge/response/device/ota_update/update', reply);
    });
  }

  let pulse: NodeJS.Timeout | undefined;
  return {
    start() {
      say('bridge/state', { state: 'online' }, true);
      info();
      devices();
      groupList();
      health();
      for (const d of here()) state(d.ref);
      log('info', 'Zigbee2MQTT started');
      log('warning', `Failed to ping '${DEVICES[5]?.name}' (attempt 1/1): no answer`);
      pulse = setInterval(() => {
        for (const d of here()) if (d.home !== 'kitchen-leak') state(d.ref);
        health();
      }, 60_000);
    },
    async send(topic: string, message: object) {
      const name = topic.replace('bridge/request/', '');
      const m = message as Obj;
      later(name === 'networkmap' ? 2000 : 150, () => {
        const back = (rest: Obj) => say(`bridge/response/${name}`, { ...rest, transaction: m.transaction });
        try {
          if (name === 'device/ota_update/update') update(m);
          else back({ status: 'ok', data: work(name, m) });
        } catch (error) {
          const text = (error as Error).message;
          log('error', `Request '${topic}' failed with error: '${text}'`);
          back({ status: 'error', data: {}, error: text });
        }
      });
    },
    stop() {
      clearInterval(pulse);
      for (const t of timers) clearTimeout(t);
    },
  };
}
