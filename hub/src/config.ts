import { z } from 'zod';
import { CONNECTION_TYPES, type ConnectionType as ServiceType } from './services.ts';

/** Everything people can set up. The app edits these, and the hub checks them with the same rules. */

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 23:30');
const name = z.string().trim().min(1, 'Give it a name').max(80);
const id = z.string().min(1).max(80);

const Value = z.union([z.string(), z.number(), z.boolean()]);

export const Change = z.strictObject({
  on: z.boolean().optional(),
  level: z.number().min(0).max(100).optional(),
  target: z.number().optional(),
  locked: z.boolean().optional(),
  mode: z.string().max(40).optional(),
  kelvin: z.number().min(1000).max(12000).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
  volume: z.number().min(0).max(100).optional(),
  playing: z.boolean().optional(),
});

export const Target = z.strictObject({ deviceId: id, point: z.string().min(1) });
export type Target = z.infer<typeof Target>;

// --- Rooms, names and the AI's limits ----------------------------------------------------------------

export const Policy = z.enum(['alone', 'ask', 'never']);

const Area = z.strictObject({
  name,
  presence: z.array(z.string()).min(1, 'Choose at least one presence sensor'),
  illuminance: z.string().min(1, 'Choose a light sensor'),
  darkBelow: z.number().min(0).default(50),
  lights: z.array(z.string()).min(1, 'Choose at least one light'),
  /** Lights the AI only makes suggestions about. */
  suggestOnly: z.array(z.string()).default([]),
  /** Comes on when the AI made no recent choice. */
  fallback: z.strictObject({ light: z.string(), level: z.number().min(1).max(100).optional() }),
  /** Between these times walking in turns nothing on. */
  stayDark: z.strictObject({ from: clock, to: clock.or(z.literal('sunrise')) }).optional(),
});
export type Area = z.infer<typeof Area>;

/**
 * What Homehub cannot find out by itself. A point is named by its own reference, such as an entity id in
 * Home Assistant, or by `device/point` where that is not unique.
 */
export const Settings = z.strictObject({
  home: z.strictObject({ name }).default({ name: 'Home' }),
  /** `was` holds the names that devices and other systems still use for the room. */
  rooms: z
    .array(z.strictObject({ name, icon: z.string(), was: z.array(z.string()).default([]) }))
    .default([]),
  /** By Homehub's own device id. A null room means that the source is wrong to name one. */
  devices: z
    .record(
      z.string(),
      z.strictObject({
        name: name.optional(),
        room: name.nullable().optional(),
        hidden: z.boolean().optional(),
      }),
    )
    .default({}),
  /** What people call a point, and its room where that differs from its device's. */
  names: z.record(z.string(), z.strictObject({ name, room: z.string().optional() })).default({}),
  /**
   * Wall switches that power a light, with the light's name. Buttons with the same name are one light.
   * Any other switch could power a freezer.
   */
  lightSwitches: z.record(z.string(), name).default({}),
  hiddenPoints: z.array(z.string()).default([]),
  areas: z.array(Area).default([]),
  ai: z
    .strictObject({
      policies: z.record(z.string(), Policy).default({}),
      heatingFrom: z.number().min(5).max(30).default(17),
      heatingTo: z.number().min(5).max(30).default(23),
      handsOffMinutes: z.number().min(0).max(1440).default(120),
      /** House rules in the people's own words. */
      wishes: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
    })
    .prefault({}),
});
export type Settings = z.infer<typeof Settings>;

// --- Automations and scenes --------------------------------------------------------------------------

/** What a point's state must be. Exactly one of `is`, `above` and `below`, or both of the last two. */
export const Test = z.strictObject({
  key: z.string().min(1),
  is: Value.optional(),
  above: z.number().optional(),
  below: z.number().optional(),
});
export type Test = z.infer<typeof Test>;

const days = z.array(z.number().int().min(0).max(6)).optional();

export const Trigger = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('state'),
    target: Target,
    test: Test,
    forMinutes: z.number().min(0).max(1440).default(0),
  }),
  z.strictObject({ type: z.literal('button'), target: Target, press: z.string().optional() }),
  z.strictObject({ type: z.literal('time'), at: clock, days }),
  z.strictObject({
    type: z.literal('sun'),
    is: z.enum(['up', 'down']),
    /** Minutes after it, or before it when negative. */
    offset: z.number().min(-720).max(720).default(0),
  }),
  /** Any change of a point, whatever it becomes. */
  z.strictObject({ type: z.literal('changed'), target: Target, key: z.string().min(1) }),
  z.strictObject({ type: z.literal('every'), minutes: z.number().int().min(1).max(1440) }),
  z.strictObject({ type: z.literal('start') }),
  z.strictObject({
    type: z.literal('person'),
    /** A person's reference, or `first` in and `last` out. */
    who: z.string(),
    does: z.enum(['arrives', 'leaves']),
  }),
  z.strictObject({ type: z.literal('silent'), deviceId: id.nullable() }),
]);
export type Trigger = z.infer<typeof Trigger>;

export type Condition =
  | { type: 'state'; target: Target; test: Test; forMinutes: number }
  | { type: 'time'; from: string; to: string; days?: number[] }
  | { type: 'sun'; is: 'up' | 'down' }
  | { type: 'people'; are: 'home' | 'away' }
  | { type: 'person'; who: string; is: 'home' | 'away' }
  /** Several conditions as one. `none` turns them around. */
  | { type: 'group'; match: 'all' | 'any' | 'none'; conditions: Condition[] };
export const Condition: z.ZodType<Condition> = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('state'),
    target: Target,
    test: Test,
    /** How long it must already be so. */
    forMinutes: z.number().min(0).max(1440).default(0),
  }),
  z.strictObject({ type: z.literal('time'), from: clock, to: clock, days }),
  z.strictObject({ type: z.literal('sun'), is: z.enum(['up', 'down']) }),
  z.strictObject({ type: z.literal('people'), are: z.enum(['home', 'away']) }),
  z.strictObject({ type: z.literal('person'), who: z.string(), is: z.enum(['home', 'away']) }),
  z.strictObject({
    type: z.literal('group'),
    match: z.enum(['all', 'any', 'none']),
    get conditions() {
      return z.array(Condition).min(1, 'Add a condition to the group').max(20);
    },
  }),
]);
const match = z.enum(['all', 'any']).default('all');

export type Action =
  | { type: 'change'; target: Target; set: z.infer<typeof Change> }
  | { type: 'toggle'; target: Target }
  | { type: 'scene'; sceneId: string }
  | { type: 'wait'; minutes: number }
  /** Waits until the conditions hold. `minutes` is the longest it waits. */
  | {
      type: 'until';
      match: 'all' | 'any';
      conditions: Condition[];
      minutes: number;
      /** What to do when it took too long. */
      late: 'continue' | 'stop';
    }
  | { type: 'notify'; text: string }
  | { type: 'ai'; wish: string }
  | { type: 'automation'; automationId: string; on: boolean }
  | { type: 'run'; automationId: string }
  | { type: 'if'; match: 'all' | 'any'; conditions: Condition[]; then: Action[]; else: Action[] }
  /** A fixed number of times, or while the conditions hold and at most that often. */
  | { type: 'repeat'; times: number; match: 'all' | 'any'; while: Condition[]; actions: Action[] }
  | { type: 'stop' };
export const Action: z.ZodType<Action> = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('toggle'), target: Target }),
  z.strictObject({
    type: z.literal('until'),
    match,
    conditions: z.array(Condition).min(1, 'Say what to wait for').max(20),
    minutes: z.number().min(0.1).max(1440),
    late: z.enum(['continue', 'stop']).default('continue'),
  }),
  z.strictObject({ type: z.literal('run'), automationId: id }),
  z.strictObject({
    type: z.literal('if'),
    match,
    conditions: z.array(Condition).min(1, 'Add a condition').max(20),
    get then() {
      return z.array(Action).max(30);
    },
    get else() {
      return z.array(Action).max(30);
    },
  }),
  z.strictObject({
    type: z.literal('repeat'),
    times: z.number().int().min(1).max(500),
    match,
    while: z.array(Condition).max(20),
    get actions() {
      return z.array(Action).min(1, 'Add something to repeat').max(30);
    },
  }),
  z.strictObject({ type: z.literal('stop') }),
  z.strictObject({ type: z.literal('change'), target: Target, set: Change }),
  z.strictObject({ type: z.literal('scene'), sceneId: id }),
  z.strictObject({ type: z.literal('wait'), minutes: z.number().min(0.01).max(1440) }),
  z.strictObject({ type: z.literal('notify'), text: z.string().trim().min(1).max(300) }),
  /** Hands the moment to the AI, with what people want from it. */
  z.strictObject({ type: z.literal('ai'), wish: z.string().trim().min(1).max(300) }),
  z.strictObject({ type: z.literal('automation'), automationId: id, on: z.boolean() }),
]);

export const Automation = z.strictObject({
  id,
  name,
  /** What it is for, in the people's own words. */
  note: z.string().trim().max(1000).default(''),
  /** To find it again in a long list. */
  group: z.string().trim().max(40).default(''),
  on: z.boolean(),
  triggers: z.array(Trigger).max(20),
  match,
  conditions: z.array(Condition).max(20),
  actions: z.array(Action).min(1, 'Add at least one thing to do').max(30),
  /** What happens when it is triggered again while it still runs. */
  again: z.enum(['restart', 'ignore', 'queue', 'together']).default('restart'),
  from: z.enum(['you', 'ai', 'home-assistant']).default('you'),
});
export type Automation = z.infer<typeof Automation>;

export interface Run {
  id: string;
  automationId: string;
  at: string;
  because: string;
  result: 'running' | 'done' | 'would' | 'not-met' | 'failed' | 'stopped';
  /** What the conditions were at that moment. */
  checks?: { text: string; ok: boolean }[];
  steps: Step[];
  /** How long it took, in milliseconds. */
  took?: number;
}
export interface Step {
  text: string;
  ok: boolean;
  detail?: string;
  /** How deep it sits inside choices and repeats. */
  depth?: number;
  at?: string;
  took?: number;
}

export const Scene = z.strictObject({
  id,
  name,
  icon: z.string().default('sparkles'),
  states: z
    .array(z.strictObject({ target: Target, set: Change }))
    .min(1, 'Add at least one device')
    .max(200),
});
export type Scene = z.infer<typeof Scene>;

// --- Dashboards --------------------------------------------------------------------------------------

const width = z.number().int().min(1).max(4).default(1);
const base = {
  id,
  width,
  title: z.string().trim().max(80).optional(),
  /** Taller cards show more, such as a larger graph. */
  height: z.number().int().min(1).max(4).optional(),
};

export const Card = z.discriminatedUnion('type', [
  z.strictObject({ ...base, type: z.literal('point'), target: Target }),
  z.strictObject({
    ...base,
    type: z.literal('graph'),
    targets: z.array(Target).min(1).max(6),
    hours: z.number().min(1).max(720).default(24),
  }),
  z.strictObject({ ...base, type: z.literal('gauge'), target: Target, min: z.number(), max: z.number() }),
  z.strictObject({ ...base, type: z.literal('room'), room: z.string() }),
  z.strictObject({ ...base, type: z.literal('scene'), sceneId: id }),
  z.strictObject({ ...base, type: z.literal('automation'), automationId: id }),
  z.strictObject({ ...base, type: z.literal('note'), text: z.string().max(2000) }),
  z.strictObject({ ...base, type: z.literal('people') }),
  z.strictObject({ ...base, type: z.literal('weather') }),
  z.strictObject({ ...base, type: z.literal('clock') }),
  z.strictObject({ ...base, type: z.literal('health') }),
  /** Several points in one card, one line each. */
  z.strictObject({ ...base, type: z.literal('list'), targets: z.array(Target).min(1).max(30) }),
  z.strictObject({ ...base, type: z.literal('talk') }),
  z.strictObject({ ...base, type: z.literal('activity') }),
]);
export type Card = z.infer<typeof Card>;

export const Dashboard = z.strictObject({
  id,
  title: name,
  icon: z.string().default('layout-dashboard'),
  order: z.number().default(0),
  sections: z
    .array(z.strictObject({ id, title: z.string().trim().max(80), cards: z.array(Card).max(100) }))
    .max(60),
});
export type Dashboard = z.infer<typeof Dashboard>;

// --- Connections and people --------------------------------------------------------------------------

export const ConnectionType = z.enum(CONNECTION_TYPES);
export type ConnectionType = ServiceType;

/**
 * `watch`: nothing can be changed through Homehub. `people`: people and their own automations may change
 * things. `all`: the AI may too, within its limits.
 */
export const Mode = z.enum(['watch', 'people', 'all']);
export type Mode = z.infer<typeof Mode>;

export const Connection = z.strictObject({
  id,
  type: ConnectionType,
  name,
  address: z.string().max(300).optional(),
  user: z.string().max(200).optional(),
  secret: z.string().max(4000).optional(),
  /** The MQTT topic Zigbee2MQTT uses. */
  topic: z.string().max(100).optional(),
  /** What only this kind of service asks for. Its fields are in services.ts. */
  options: z.record(z.string().max(40), z.string().max(1000)).optional(),
  mode: Mode,
  /** Kept, with its devices, but not talked to. */
  off: z.boolean().optional(),
});
export type Connection = z.infer<typeof Connection>;

export const Role = z.enum(['owner', 'member']);
export type Role = z.infer<typeof Role>;

export const AiSettings = z.strictObject({
  url: z.string().max(300),
  model: z.string().max(200),
  key: z.string().max(4000),
  effort: z.string().max(40),
  callsPerDay: z.number().int().min(0).max(100_000),
});
export type AiSettings = z.infer<typeof AiSettings>;
