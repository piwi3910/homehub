import { EMPTY_MINUTES, Settings } from './areas.ts';
import { alone, isLight, SETTABLE } from './kinds.ts';
import type { Activity, Change, Device, HouseState, Point } from './types.ts';

const MINUTE = 60_000;
const FLAP_WINDOW_MS = 10 * MINUTE;
const FLAP_LIMIT = 2;
const UNDO_WINDOW_MS = 7 * 24 * 60 * MINUTE;
const UNDO_LIMIT = 2;
const USUAL = Settings.parse({}).ai;
/**
 * Whether a change goes back by itself when its time is up. What needs a yes never moves by itself, so a
 * closed garage door stays closed. What was switched off stays off.
 */
export const endsByItself = (point: Point, set: Change, rest: Change) =>
  alone(point) &&
  set.on !== false &&
  // A timer never leaves someone in the dark. The AI turns lights off when nobody is there.
  !(isLight(point) && (turnsOff(set) || turnsOff(rest)));

const turnsOff = (set: Change) => set.on === false || set.level === 0;
export interface Proposal {
  device: Device;
  point: Point;
  set: Change;
}
export type Verdict = { verdict: 'do' } | { verdict: 'ask' | 'no'; because: string };

const no = (because: string): Verdict => ({ verdict: 'no', because });
const ask = (because: string): Verdict => ({ verdict: 'ask', because });

/** Whether this change can be made at all, whoever asks for it. */
export function possible({ device, point, set }: Proposal): string | null {
  const keys = Object.keys(set) as (keyof Change)[];
  const allowed = SETTABLE[point.kind] ?? [];
  if (keys.length === 0 || keys.some((k) => !allowed.includes(k))) return `${device.name} cannot do that`;
  if (set.level !== undefined && !(set.level >= 0 && set.level <= 100)) return 'Levels go from 0 to 100';
  if (set.target !== undefined && !(set.target >= 5 && set.target <= 30))
    return 'That temperature is out of range';
  if (set.mode !== undefined && !point.can?.modes?.includes(set.mode))
    return `${device.name} has no mode ${set.mode}`;
  if (set.kelvin !== undefined && !point.can?.kelvin) return `${device.name} has one colour temperature`;
  if (set.color !== undefined && !point.can?.color) return `${device.name} cannot change colour`;
  if (!device.canAct) return `Homehub may only read ${device.name}`;
  if (device.doubt || !point.known) return `The state of ${device.name} is unknown`;
  return null;
}

/** Decides what happens to a change the AI wants. Plain code, so the AI cannot talk its way past it. */
export function judge(
  proposal: Proposal,
  context: {
    house: HouseState;
    activity: Activity[];
    /** Points a person changed by hand, and when. */
    byHand: ReadonlyMap<string, number>;
    paused: boolean;
    /** The person asked for this just now, in their own words. */
    requested: boolean;
    /** Minutes the light's area has been empty, null when that is unknown. Left out when it has no area. */
    emptyFor?: number | null;
    limits?: Settings['ai'];
    now: number;
  },
): Verdict {
  const { device, point, set } = proposal;
  const { now, limits = USUAL } = context;
  if (context.paused) return no('You paused the AI');
  const impossible = possible(proposal);
  if (impossible) return no(impossible);
  if (
    isLight(point) &&
    turnsOff(set) &&
    !context.requested &&
    context.emptyFor !== undefined &&
    (context.emptyFor ?? 0) < EMPTY_MINUTES
  )
    return no(`Lights go off only after the room has been empty for ${EMPTY_MINUTES} minutes`);
  if (point.policy === 'never') return no(`You told me to leave ${device.name} alone`);
  if (!alone(point)) return ask(`I always ask before I change ${device.name}`);
  if (set.target !== undefined && (set.target < limits.heatingFrom || set.target > limits.heatingTo))
    return no(`Heating stays between ${limits.heatingFrom} and ${limits.heatingTo} °C`);

  const same = context.activity.filter(
    (a) =>
      (a.by === 'ai' || a.by === 'rule') && a.action?.deviceId === device.id && a.action.point === point.ref,
  );
  const within = (a: Activity, ms: number) => now - Date.parse(a.at) < ms;
  if (!context.requested) {
    const touched = context.byHand.get(pointKey(device.id, point.ref));
    if (touched !== undefined && now - touched < limits.handsOffMinutes * MINUTE)
      return no(
        `You changed ${device.name} yourself, so I leave it alone for ${duration(limits.handsOffMinutes)}`,
      );
    const undone = same.filter((a) => a.status === 'undone' && within(a, UNDO_WINDOW_MS));
    if (undone.length >= UNDO_LIMIT) return ask('You undid this twice in the past week');
  }
  const recent = same.filter(
    (a) => ['done', 'ended', 'undone'].includes(a.status) && within(a, FLAP_WINDOW_MS),
  );
  if (recent.length >= FLAP_LIMIT) return no(`I already changed ${device.name} twice in ten minutes`);
  return { verdict: 'do' };
}

export const duration = (minutes: number) =>
  minutes === 120
    ? 'two hours'
    : minutes % 60 === 0 && minutes > 0
      ? `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`
      : `${minutes} minutes`;

export const pointKey = (deviceId: string, point: string) => `${deviceId}/${point}`;

/** The current values of the parts a change would touch, so it can be put back. */
export function beforeOf(point: Point, set: Change): Change {
  const before: Record<string, unknown> = {};
  for (const key of Object.keys(set)) if (key in point.state) before[key] = point.state[key];
  // Turning a light up may also turn it on.
  if (set.level !== undefined && typeof point.state.on === 'boolean') before.on = point.state.on;
  return before as Change;
}

/** Whether the point now is what the change asked for. Devices may round numbers a little. */
export const holds = (point: Point, set: Change) =>
  Object.entries(set).every(([key, value]) => {
    const actual = point.state[key];
    return typeof value === 'number' && typeof actual === 'number'
      ? Math.abs(actual - value) <= 1
      : actual === value;
  });
