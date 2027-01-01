/**
 * Every service Homehub can talk to, described as data. The catalog, the form, the search on the network
 * and the check of what people filled in all follow from this list, so a new service needs an entry here
 * and an adapter in adapters/open.ts, and no changes to the pages.
 */

export interface ServiceField {
  /** `address`, `user`, `secret` and `topic` have their own place. Any other key is kept with the options. */
  key: string;
  label: string;
  hint?: string;
  placeholder?: string;
  /** What a new service starts with. */
  start?: string;
  needed?: boolean;
}

export interface ServiceInfo {
  title: string;
  group: 'systems' | 'lights' | 'music' | 'own';
  /** What people get from it, in one or two sentences. */
  about: string;
  /** What to do on the other side before connecting. */
  before?: string;
  fields: ServiceField[];
  /** How it announces itself on the network, and what its address looks like then. */
  announces?: { type: string; address?: (host: string, port: number) => string };
  /** What Home Assistant calls the same service. */
  inHomeAssistant?: string[];
  /** Left out of the catalog, because it is made in another way. */
  unlisted?: boolean;
}

const AT_HOME = 'Homehub only connects to addresses on your home network.';
const MQTT_FIELDS: ServiceField[] = [
  {
    key: 'address',
    label: 'MQTT server',
    hint: AT_HOME,
    placeholder: 'mqtt://mqtt.local:1883',
    needed: true,
  },
  { key: 'user', label: 'MQTT user', hint: 'Empty if your server needs none.' },
  { key: 'secret', label: 'MQTT password' },
];

export const SERVICES = {
  'home-assistant': {
    title: 'Home Assistant',
    group: 'systems',
    about:
      'Brings in every device, room, automation and dashboard you already have, so you can move over step by step.',
    before: 'In Home Assistant, open your profile, then Security, and create a long-lived access token.',
    fields: [
      {
        key: 'address',
        label: 'Address',
        hint: AT_HOME,
        placeholder: 'http://homeassistant.local:8123',
        needed: true,
      },
      { key: 'secret', label: 'Access token', needed: true },
      {
        key: 'topic',
        label: 'Zigbee2MQTT base topic',
        hint: 'Only if you changed it in Zigbee2MQTT.',
        placeholder: 'zigbee2mqtt',
      },
    ],
    announces: { type: 'home-assistant', address: (host, port) => `http://${host}:${port}` },
  },
  zigbee2mqtt: {
    title: 'Zigbee2MQTT',
    group: 'systems',
    about:
      'Your Zigbee network without Home Assistant in between: devices, groups, links, updates, the map and pairing.',
    fields: [...MQTT_FIELDS, { key: 'topic', label: 'Base topic', placeholder: 'zigbee2mqtt' }],
    announces: { type: 'mqtt', address: (host, port) => `mqtt://${host}:${port}` },
  },
  mqtt: {
    title: 'MQTT devices',
    group: 'systems',
    about:
      'Devices that describe themselves over MQTT, as ESPHome, Tasmota, OpenBeken and many bridges can. New ones show up by themselves.',
    before:
      'Turn on “Home Assistant discovery” in the device or the bridge. Homehub reads the same messages.',
    fields: [
      ...MQTT_FIELDS,
      {
        key: 'prefix',
        label: 'Discovery topic',
        hint: 'Only if you changed it on your devices.',
        placeholder: 'homeassistant',
      },
    ],
  },
  shelly: {
    title: 'Shelly',
    group: 'lights',
    about: 'One Shelly switch, dimmer, cover or plug of the second generation or later, without the cloud.',
    fields: [{ key: 'address', label: 'Address', hint: AT_HOME, placeholder: '192.168.1.50', needed: true }],
    announces: { type: 'shelly' },
    inHomeAssistant: ['shelly'],
  },
  wled: {
    title: 'WLED',
    group: 'lights',
    about: 'An LED strip or lamp that runs WLED: on and off, brightness and colour.',
    fields: [{ key: 'address', label: 'Address', hint: AT_HOME, placeholder: 'wled.local', needed: true }],
    announces: { type: 'wled' },
    inHomeAssistant: ['wled'],
  },
  sonos: {
    title: 'Sonos',
    group: 'music',
    about: 'All Sonos speakers in the house: what plays, play and pause, and the volume of each.',
    fields: [
      {
        key: 'address',
        label: 'Address of one speaker',
        hint: 'One is enough. It knows the others.',
        placeholder: '192.168.1.60',
        needed: true,
      },
    ],
    announces: { type: 'sonos' },
    inHomeAssistant: ['sonos'],
  },
  virtual: {
    title: 'Virtual switches',
    group: 'own',
    about: 'Switches without a device, such as “Guests are here”. Automations and the AI can use them.',
    fields: [],
    unlisted: true,
  },
  simulated: {
    title: 'Made-up home',
    group: 'own',
    about: 'A home that does not exist, to try things without touching yours.',
    fields: [],
    unlisted: true,
  },
} satisfies Record<string, ServiceInfo>;

export type ConnectionType = keyof typeof SERVICES;
export const CONNECTION_TYPES = Object.keys(SERVICES) as [ConnectionType, ...ConnectionType[]];
export const service = (type: ConnectionType): ServiceInfo => SERVICES[type];

interface Filled {
  address?: string;
  user?: string;
  secret?: string;
  topic?: string;
  options?: Record<string, string>;
}
const OWN_PLACE = ['address', 'user', 'secret', 'topic'] as const;
const isOwn = (key: string): key is (typeof OWN_PLACE)[number] =>
  (OWN_PLACE as readonly string[]).includes(key);

/** What is filled in for a field, wherever it is kept. */
export const filled = (c: Filled, key: string): string => (isOwn(key) ? c[key] : c.options?.[key]) ?? '';

/** Puts what people typed where it belongs. */
export function fill(type: ConnectionType, values: Record<string, string>): Filled {
  const result: Filled = {};
  const options: Record<string, string> = {};
  for (const { key } of service(type).fields) {
    const value = (values[key] ?? '').trim();
    if (isOwn(key)) result[key] = value;
    else if (value) options[key] = value;
  }
  return { ...result, options };
}

/** The first field that must be filled in and is not. */
export const missing = (type: ConnectionType, c: Filled): ServiceField | undefined =>
  service(type).fields.find((f) => f.needed && !filled(c, f.key));
