import { isLight } from '../../hub/src/kinds.ts';
import { shown, splitByRoom } from '../../hub/src/rooms.ts';
import type { ActivityStatus, Device, Doubt, Kind, Point } from '../../hub/src/types.ts';

/** Shown wherever a value is not known. Never a zero, and never the last known value as if it were current. */
export const UNKNOWN = '—';

export const NO_ROOM = 'No room set';

const MINUTE = 60_000;
/** Points that are only on or off. Their history is steps, never an average. */
export const isStep = ({ kind, state }: Point) =>
  ['light', 'switch', 'fan', 'contact', 'motion', 'leak', 'lock', 'media'].includes(kind) ||
  typeof (state.on ?? state.active ?? state.locked) === 'boolean';

export function ago(iso: string | null, now: number): string {
  if (!iso) return 'never';
  const minutes = Math.floor((now - Date.parse(iso)) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} days ago`;
}

/** With the day, unless it is today. */
export const moment = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString()
    ? clock(iso)
    : new Date(iso).toLocaleString([], {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });

export const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function whyUnknown(doubt: Doubt, heardAt: string | null, now: number): string {
  switch (doubt) {
    case 'not-heard-yet':
      return 'Not heard yet';
    case 'silent':
      return `Silent, last heard ${ago(heardAt, now)}`;
    case 'offline':
      return 'Offline';
    case 'link-down':
      return 'Connection lost';
    case 'gone':
      return 'No longer there';
  }
}

const tidy = (value: string) => {
  const text = value.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** What a point says, in a few words. */
export function reading(point: Point, device: Pick<Device, 'doubt'>): string {
  const { on, level, locked, active, value, current, target, playing } = point.state;
  if (device.doubt || !point.known) return UNKNOWN;
  switch (point.kind) {
    case 'light':
      if (on === undefined) return UNKNOWN;
      return on ? (level === undefined ? 'On' : `On, ${level}%`) : 'Off';
    case 'fan':
      return on ? (level === undefined ? 'On' : `On, ${level}%`) : 'Off';
    case 'button':
      return value ? `Last press: ${String(value).replaceAll('_', ' ')}` : 'No press yet';
    case 'media':
      return playing === undefined
        ? tidy(String(value ?? UNKNOWN))
        : playing
          ? 'Playing'
          : tidy(String(value ?? 'Not playing'));
    case 'lock':
      return locked === undefined ? UNKNOWN : locked ? 'Locked' : 'Unlocked';
    case 'cover':
    case 'garage':
      if (level === undefined) return UNKNOWN;
      return level === 0 ? 'Closed' : level === 100 ? 'Open' : `${level}% open`;
    case 'climate':
      if (current === undefined && target === undefined) return UNKNOWN;
      if (target === undefined) return `${current} °C`;
      return current === undefined ? `Set to ${target} °C` : `${current} °C, set to ${target} °C`;
    case 'contact':
      return active === undefined ? UNKNOWN : active ? 'Open' : 'Closed';
    case 'motion':
      return active === undefined ? UNKNOWN : active ? 'Motion' : 'No motion';
    case 'leak':
      return active === undefined ? UNKNOWN : active ? 'Leak' : 'Dry';
  }
  if (typeof on === 'boolean') return on ? 'On' : 'Off';
  if (typeof active === 'boolean') return active ? 'Yes' : 'No';
  if (value === undefined) return UNKNOWN;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return `${value}${point.unit ? ` ${point.unit}` : ''}`;
  return tidy(value);
}

/** Things that deserve attention when they are true. */
export function alarming(point: Point, device: Pick<Device, 'doubt'>): boolean {
  if (device.doubt || !point.known) return false;
  const { active, locked, level } = point.state;
  if (point.kind === 'leak') return active === true;
  if (point.kind === 'lock') return locked === false;
  return point.kind === 'garage' && typeof level === 'number' && level > 0;
}

const ORDER: Kind[] = [
  'lock',
  'garage',
  'leak',
  'alarm',
  'light',
  'climate',
  'cover',
  'media',
  'fan',
  'contact',
  'motion',
  'temperature',
  'humidity',
  'illuminance',
  'switch',
  'valve',
  'power',
  'button',
  'battery',
  'other',
];
/** The points worth showing first. The rest are counted, not hidden without a word. */
export function mainPoints(device: Device, most = 3): { shown: Point[]; more: number } {
  const sorted = device.points
    .filter((p) => !p.hidden)
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const shown = sorted.slice(0, most);
  return { shown, more: sorted.length - shown.length };
}

export interface Room {
  name: string;
  devices: Device[];
  /** Unknown devices, which the room must own up to. */
  unknown: number;
  temperature: string;
  lightsOn: number;
  lights: number;
  alarms: { device: Device; point: Point }[];
}

export function rooms(devices: Device[]): Room[] {
  const byName = Map.groupBy(splitByRoom(shown(devices)), (d) => d.room ?? NO_ROOM);
  return [...byName]
    .map(([name, inside]) => {
      const points = inside.flatMap((device) => device.points.map((point) => ({ device, point })));
      const live = points.filter(({ device, point }) => !device.doubt && point.known);
      // Buttons with the same light name are one light.
      const lights = [
        ...new Map(
          live
            .filter(({ point }) => isLight(point))
            .map((l) => [l.point.powers ?? `${l.device.id}/${l.point.ref}`, l]),
        ).values(),
      ];
      const thermometer = live.find(({ point }) => point.kind === 'temperature');
      const heating = live.find(({ point }) => point.kind === 'climate' && point.state.current !== undefined);
      return {
        name,
        devices: inside,
        unknown: inside.filter((d) => d.doubt).length,
        temperature: thermometer
          ? reading(thermometer.point, thermometer.device)
          : heating
            ? `${heating.point.state.current} °C`
            : UNKNOWN,
        lights: lights.length,
        lightsOn: lights.filter(({ point }) => point.state.on).length,
        alarms: live.filter(({ point, device }) => alarming(point, device)),
      };
    })
    .sort((a, b) => Number(a.name === NO_ROOM) - Number(b.name === NO_ROOM) || a.name.localeCompare(b.name));
}

export const STATUS: Record<
  ActivityStatus,
  { label: string; tone: 'good' | 'info' | 'warn' | 'bad' | 'neutral' }
> = {
  seen: { label: 'By hand', tone: 'neutral' },
  would: { label: 'Would do', tone: 'info' },
  done: { label: 'Done', tone: 'good' },
  asked: { label: 'Needs you', tone: 'warn' },
  declined: { label: 'You said no', tone: 'neutral' },
  blocked: { label: 'Held back', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'bad' },
  undone: { label: 'Undone', tone: 'neutral' },
  ended: { label: 'Ended', tone: 'neutral' },
};

/** Such as “1 device” or “3 devices”. */
export const many = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
