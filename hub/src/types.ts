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
  weather: { condition: string; temperature: number | null } | null;
}

/** Everything an adapter can tell the hub. */
export type AdapterMessage =
  | { type: 'link'; up: boolean; detail?: string }
  | { type: 'devices'; devices: DeviceReport[] }
  /** The full list of devices the source has. Anything else is gone. */
  | { type: 'present'; refs: string[] }
  | { type: 'surroundings'; surroundings: Surroundings }
  | { type: 'pairing'; pairing: Pairing };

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
  mode: Mode;
  devices: number;
  /** What it can do besides reading and controlling. */
  canPair: boolean;
  canImport: boolean;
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

/** A device on the network that could be connected. */
export interface Found {
  name: string;
  address: string;
  what: string;
  /** Null when Homehub cannot connect to it yet. */
  type: ConnectionType | null;
  connected: boolean;
}
