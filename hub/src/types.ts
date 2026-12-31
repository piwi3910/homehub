/** What a thing is, which decides how it is shown and how risky it is to change. */
export type Kind =
  | 'light'
  | 'switch'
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
}

/** One thing a device measures or controls. */
export interface Point {
  ref: string;
  kind: Kind;
  name: string;
  unit?: string;
  /** Settable parts use the names in Change. Readings use `value`, sensors `active`. */
  state: Record<string, Value>;
  /** False when the source itself says it has no value. */
  known: boolean;
  changedAt: string;
  /** Set when the source knows that an automation made the last change, and not a person. */
  changedBy?: 'automation';
  /** The point's own room, when it differs from its device's. */
  room?: string;
  /** The light this switch powers, from the settings. Other switches could power anything. */
  powers?: string;
  /** The AI may only make suggestions about it. */
  suggestOnly?: boolean;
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
  | { type: 'surroundings'; surroundings: Surroundings };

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
  room: string | null;
  heardAt: string | null;
  points: Point[];
  /** Null when the state can be trusted. Otherwise it is unknown, never normal. */
  doubt: Doubt | null;
  /** Whether Homehub may send this device commands. */
  canAct: boolean;
}

export interface HouseState extends Surroundings {
  at: string;
  links: Record<string, { up: boolean; canAct: boolean; detail?: string }>;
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
  | { type: 'error'; message: string };
