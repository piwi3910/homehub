import type { Automation, ConnectionType, Dashboard, Mode, Role, Run, Scene, Settings } from './config.ts';

/** What a thing is, which decides how it is shown and how risky it is to change. */
export type Kind =
  | 'light'
  | 'switch'
  | 'fan'
  /** A remote or doorbell. It has no state, only presses. */
  | 'button'
  | 'climate'
  | 'cover'
  | 'garage'
  | 'lock'
  | 'alarm'
  | 'valve'
  | 'media'
  | 'motion'
  | 'contact'
  | 'leak'
  | 'temperature'
  | 'humidity'
  | 'illuminance'
  | 'power'
  | 'battery'
  | 'other';

export type Value = string | number | boolean;

/** The parts of a point's state that can be set. */
export interface Change {
  on?: boolean;
  /** Brightness or position, 0 to 100. */
  level?: number;
  /** Target temperature in °C. */
  target?: number;
  locked?: boolean;
  /** Heating mode, such as heat or off. */
  mode?: string;
  /** Colour temperature in kelvin. */
  kelvin?: number;
  /** Colour as #rrggbb. */
  color?: string;
  /** Volume, 0 to 100. */
  volume?: number;
  playing?: boolean;
}

/** Whether the AI may change a point by itself, must ask first, or must leave it alone. */
export type Policy = 'alone' | 'ask' | 'never';

/** One thing a device measures or controls. */
export interface Point {
  ref: string;
  kind: Kind;
  name: string;
  unit?: string;
  /** Settable parts use the names in Change. Readings use `value`, sensors `active`. */
  state: Record<string, Value>;
  /** What it can do beyond the usual for its kind. */
  can?: { modes?: string[]; kelvin?: [min: number, max: number]; color?: boolean };
  /** False when the source itself says it has no value. */
  known: boolean;
  changedAt: string;
  /** Set when the source knows that an automation made the last change, and not a person. */
  changedBy?: 'automation';
  /** The point's own room, when it differs from its device's. */
  room?: string;
  /** The light this switch powers, from the settings. Other switches could power anything. */
  powers?: string;
  /** Set when people decided what the AI may do with it. */
  policy?: Policy;
  /** What the source calls it, when people gave it another name. */
  sourceName?: string;
  /** Left out of rooms and of what the AI sees. */
  hidden?: boolean;
}

/** What an adapter says about one device. */
export interface DeviceReport {
  /** The adapter's own name for the device. */
  ref: string;
  name: string;
  room: string | null;
  /** When the device itself last spoke. Null when there is no evidence yet. */
  heardAt: string | null;
  /** True when the source notices by itself that the device is gone, so silence is normal. */
  noticesLoss: boolean;
  /** True for groups and helpers, which are not devices and would only repeat what others say. */
  virtual?: boolean;
  points: Point[];
}

export interface Person {
  ref: string;
  name: string;
  home: boolean | null;
}

export interface Surroundings {
  people: Person[];
  sun: 'up' | 'down' | null;
  /** When it next comes up and goes down. */
  sunrise?: string | null;
  sunset?: string | null;
  weather: { condition: string; temperature: number | null } | null;
}

/** Everything an adapter can tell the hub. */
export type AdapterMessage =
  /** `facts` are worth showing about the service itself, such as its version. */
  | { type: 'link'; up: boolean; detail?: string; facts?: Record<string, string> }
  | { type: 'devices'; devices: DeviceReport[] }
  /** The full list of devices the source has. Anything else is gone. */
  | { type: 'present'; refs: string[] }
  | { type: 'surroundings'; surroundings: Surroundings }
  | { type: 'pairing'; pairing: Pairing }
  | { type: 'log'; level: LogLevel; text: string };

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** What happens while the home is open for new devices. */
export interface Pairing {
  /** When it stops looking by itself. Null when it is not looking. */
  until: string | null;
  found: { ref: string; name: string; stage: 'joining' | 'ready' | 'failed' }[];
}

export interface Command {
  /** The adapter's name for the device. */
  ref: string;
  point: string;
  set: Change;
}

/** Why a device's state cannot be trusted. */
export type Doubt = 'not-heard-yet' | 'silent' | 'offline' | 'link-down' | 'gone';

export interface Device {
  /** Homehub's own identity. It stays when the connection behind it changes. */
  id: string;
  connection: { adapter: string; ref: string };
  name: string;
  /** What the source calls it. */
  sourceName: string;
  room: string | null;
  heardAt: string | null;
  points: Point[];
  virtual: boolean;
  hidden: boolean;
  /** Null when the state can be trusted. Otherwise it is unknown, never normal. */
  doubt: Doubt | null;
  /** Whether people and their automations may change this device through Homehub. */
  canAct: boolean;
  /** Whether the AI may too. */
  aiMayAct: boolean;
}

export interface Link {
  up: boolean;
  canAct: boolean;
  aiMayAct: boolean;
  detail?: string;
  /** People turned it off, so silence is not a problem. */
  off?: boolean;
  facts?: Record<string, string>;
}

export interface HouseState extends Surroundings {
  at: string;
  links: Record<string, Link>;
  devices: Device[];
}

/** `would` is what Homehub would do in a home it may only watch. `seen` is what people or other automations did. */
export type ActivityStatus =
  'would' | 'seen' | 'done' | 'asked' | 'declined' | 'blocked' | 'failed' | 'undone' | 'ended';

export interface Activity {
  id: string;
  at: string;
  /** `rule` is an instant rule, which does not wait for the AI. */
  by: 'ai' | 'rule' | 'you' | 'automation';
  /** What was noticed, what was done about it, and the reason. */
  saw: string;
  did: string;
  why: string;
  status: ActivityStatus;
  action?: {
    deviceId: string;
    point: string;
    set: Change;
    /** What undo goes back to. */
    before: Change;
    /** What it goes back to when it ends. Differs from before when the AI changed the same thing twice. */
    rest: Change;
  };
  /** When the change ends by itself. */
  until?: string;
}

export interface MindStatus {
  state: 'off' | 'watching' | 'thinking' | 'paused' | 'error';
  detail: string;
  callsToday: number;
  callLimit: number;
}

/** Hub to app. */
export type ServerMessage =
  | { type: 'house'; house: HouseState }
  | { type: 'activity'; activity: Activity[] }
  | { type: 'mind'; mind: MindStatus; say: string | null }
  | { type: 'scenarios'; scenarios: { id: string; label: string }[] }
  | { type: 'setup'; setup: Setup }
  | { type: 'foreign'; automations: ForeignAutomation[] }
  | { type: 'pairing'; adapter: string; pairing: Pairing }
  | { type: 'health'; health: Health }
  /** The answer to one request, with the number the app gave it. */
  | { type: 'reply'; id: number; result?: unknown; error?: string }
  | { type: 'error'; message: string };

/** A connection as the app sees it. Secrets never leave the hub. */
export interface ConnectionView {
  id: string;
  type: ConnectionType;
  name: string;
  address: string | null;
  hasSecret: boolean;
  /** What owners filled in, apart from the address and the secret. */
  user: string;
  topic: string;
  options: Record<string, string>;
  mode: Mode;
  off: boolean;
  devices: number;
  /** What it can do besides reading and controlling. */
  canPair: boolean;
  canImport: boolean;
  /** Whether it has a Zigbee network that Homehub can show. */
  zigbee: boolean;
}

export interface Notice {
  id: string;
  at: string;
  text: string;
  from: string;
  read: boolean;
}

/** An automation that lives in another system. Homehub shows it and can copy it. */
export interface ForeignAutomation {
  id: string;
  connection: string;
  name: string;
  on: boolean;
  lastRun: string | null;
  when: string[];
  onlyIf: string[];
  does: string[];
  /** The same automation for Homehub, as far as it can be copied. */
  copy: Omit<Automation, 'id'>;
  /** What could not be copied. */
  lost: string[];
}

/** Everything people set up, as opposed to what the house is doing. */
export interface Setup {
  me: { id: string; name: string; role: Role };
  settings: Settings;
  dashboards: Dashboard[];
  automations: Automation[];
  scenes: Scene[];
  runs: Run[];
  connections: ConnectionView[];
  notices: Notice[];
  accounts: { id: string; name: string; role: Role }[];
  ai: AiView;
  system: { version: string; since: string; madeUp: boolean; historyDays: number };
}

export interface AiView {
  url: string;
  model: string;
  hasKey: boolean;
  effort: string;
  callsPerDay: number;
}

export interface Sample {
  at: number;
  /** Null when it was unknown. */
  value: number | null;
}

/** What Homehub heard while it tried a service out. */
export interface Tried {
  devices: string[];
  count: number;
  facts: Record<string, string>;
}

/** A service that reaches Homehub through another system. */
export interface CarriedService {
  /** The connection it comes through. */
  connection: string;
  domain: string;
  title: string;
  devices: number;
  /** Set when Homehub can talk to it without that system. */
  type: ConnectionType | null;
}

/** A device on the network that could be connected. */
export interface Found {
  name: string;
  address: string;
  what: string;
  /** Null when Homehub cannot connect to it yet. */
  type: ConnectionType | null;
  connected: boolean;
}

// --- Zigbee ------------------------------------------------------------------------------------------

/** A device that controls another one directly, also when everything else is off. */
export interface ZigbeeLink {
  to: { ref: string } | { group: number };
  name: string;
  clusters: string[];
}

export interface ZigbeeDeviceView {
  /** Its address in the Zigbee network. */
  ref: string;
  /** Its reference in the connection Homehub has, to find the device page. */
  source: string | null;
  name: string;
  type: 'coordinator' | 'router' | 'end';
  vendor: string | null;
  model: string | null;
  about: string | null;
  power: string | null;
  firmware: string | null;
  built: string | null;
  supported: boolean;
  disabled: boolean;
  interview: string | null;
  heardAt: string | null;
  /** 0 to 255. */
  signal: number | null;
  battery: number | null;
  messagesPerMinute: number | null;
  /** How often it left the network since Zigbee2MQTT started. */
  left: number | null;
  /** Null when its firmware cannot be updated this way. */
  update: {
    state: string;
    progress: number | null;
    /** Seconds. */
    remaining: number | null;
    installed: string | null;
    latest: string | null;
  } | null;
  links: ZigbeeLink[];
  /** Whether it can control other devices directly, as a remote does. */
  canLink: boolean;
  options: Record<string, unknown>;
  /** Settings for this kind of device. */
  choices: {
    key: string;
    label: string;
    about: string | null;
    type: string;
    values?: string[];
    min?: number;
    max?: number;
    unit?: string;
  }[];
}

export interface ZigbeeMap {
  at: string;
  nodes: { ref: string; name: string; type: 'coordinator' | 'router' | 'end'; failed: boolean }[];
  /** `parent` marks the way a device without its own routing takes. */
  links: { from: string; to: string; quality: number; parent: boolean }[];
}

export interface ZigbeeView {
  online: boolean | null;
  version: string | null;
  coordinator: string | null;
  channel: number | null;
  permitJoin: boolean;
  restartRequired: boolean;
  canChange: boolean;
  devices: ZigbeeDeviceView[];
  groups: { id: number; name: string; members: string[] }[];
  /** The last map people asked for. Making one keeps the network busy. */
  map: ZigbeeMap | null;
  health: {
    at: string;
    /** Seconds. */
    uptime: number | null;
    memory: number | null;
    load: number | null;
    mqtt: boolean | null;
    queued: number | null;
  } | null;
}

// --- What happened, and how the home is doing ---------------------------------------------------------

export interface LogEntry {
  id: number;
  /** The last time it was said, and the first. */
  at: number;
  first: number;
  level: LogLevel;
  /** `homehub`, or the id of a connection. */
  source: string;
  text: string;
  times: number;
}

/** `event` is what the house did by itself or by hand. The rest is what someone or something did with it. */
export type AuditKind = 'person' | 'ai' | 'rule' | 'automation' | 'event' | 'setup' | 'service' | 'access';

export interface AuditEntry {
  id: string;
  at: number;
  who: string;
  kind: AuditKind;
  what: string;
  why: string;
  status: ActivityStatus;
  /** The device, automation or other thing it is about. */
  item: string | null;
  /** What people set up, before and after. */
  before: unknown;
  after: unknown;
}

/** One decision of the AI, with everything it knew. */
export interface Thought {
  id: string;
  at: number;
  why: string[];
  knew: string;
  answer: unknown;
  problem: string | null;
  /** Milliseconds. */
  took: number;
}

export interface Issue {
  /** Stays the same while the problem does, so people can hide it. */
  id: string;
  level: 'bad' | 'warn' | 'info';
  area: 'connections' | 'devices' | 'zigbee' | 'automations' | 'ai' | 'system';
  title: string;
  text: string;
  /** What it is about, when there is more than one. */
  items?: { name: string; detail: string; href?: string }[];
  /** Where it can be solved. */
  fix?: { label: string; href: string };
  hidden: boolean;
}

export interface Health {
  at: string;
  issues: Issue[];
  system: {
    since: string;
    /** Megabytes. */
    memory: number;
    history: number;
    journal: number;
    free: number | null;
    node: string;
    messagesPerMinute: number;
    lastBackup: string | null;
    errorsToday: number;
  };
}

/** What people talk about when they ask the AI on a page. */
export type About =
  | { kind: 'page'; page: string }
  | { kind: 'device'; id: string }
  | { kind: 'automation'; id: string }
  | { kind: 'run'; id: string }
  | { kind: 'service'; id: string }
  | { kind: 'health' }
  | { kind: 'log'; text: string };

/** What the AI suggests to set up. Nothing of it happens before someone says yes. */
export interface Advice {
  say: string;
  /** Names and rooms it would change. */
  changes: { deviceId: string; device: string; name?: string; room?: string }[];
  automation: { automation: Automation; missing: string[] } | null;
  dashboard: Dashboard | null;
  /** Whether the house itself was asked to do something. */
  asked: boolean;
}
