import { z } from 'zod';
import type { Change, Device, HouseState, Point } from './types.ts';

const MINUTE = 60_000;
/** An area must be empty this long before the AI may turn its lights off. People sit still. */
export const EMPTY_MINUTES = 15;

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 23:30');

/**
 * What Homehub cannot find out by itself. A point is named by its own reference, such as an entity id in
 * Home Assistant, or by `device/point` where that is not unique.
 */
export const Settings = z.strictObject({
  /** What people call a point, and its room where the source has it wrong. */
  names: z.record(z.string(), z.strictObject({ name: z.string(), room: z.string().optional() })).default({}),
  /**
   * Wall switches that power a light, with the light's name. Buttons with the same name are one light.
   * Any other switch could power a freezer.
   */
  lightSwitches: z.record(z.string(), z.string()).default({}),
  areas: z
    .array(
      z.strictObject({
        name: z.string(),
        presence: z.array(z.string()).min(1),
        illuminance: z.string(),
        darkBelow: z.number().default(50),
        lights: z.array(z.string()).min(1),
        /** Lights the AI only makes suggestions about. */
        suggestOnly: z.array(z.string()).default([]),
        /** Comes on when the AI made no recent choice. */
        fallback: z.strictObject({ light: z.string(), level: z.number().min(1).max(100).optional() }),
        /** Between these times walking in turns nothing on. */
        stayDark: z.strictObject({ from: clock, to: clock.or(z.literal('sunrise')) }).optional(),
      }),
    )
    .default([]),
});
export type Settings = z.infer<typeof Settings>;
export type Area = Settings['areas'][number];

/** The lighting the AI chose ahead of time, so walking in never waits for it. */
export interface WalkIn {
  area: string;
  /** Empty means that it should stay dark. */
  lights: { deviceId: string; point: string; set: Change }[];
  why: string;
  at: string;
  until: string;
}

type Found = { device: Device; point: Point };

export const isNamed = (name: string, device: Pick<Device, 'connection'>, point: Pick<Point, 'ref'>) =>
  name === point.ref || name === `${device.connection.ref}/${point.ref}`;

export function findNamed(house: HouseState, name: string): Found | null {
  for (const device of house.devices)
    for (const point of device.points) if (isNamed(name, device, point)) return { device, point };
  return null;
}

/** Every name in the settings that matches nothing in the house. A typing mistake must not go unnoticed. */
export function unknownNames(settings: Settings, house: HouseState): string[] {
  const names = [
    ...Object.keys(settings.names),
    ...Object.keys(settings.lightSwitches),
    ...settings.areas.flatMap((a) => [
      ...a.presence,
      a.illuminance,
      ...a.lights,
      ...a.suggestOnly,
      a.fallback.light,
    ]),
  ];
  return [...new Set(names)].filter((name) => !findNamed(house, name));
}

export const areaOf = (
  settings: Settings,
  { device, point }: Found,
  names: (area: Area) => string[] = (a) => a.lights,
): Area | undefined => settings.areas.find((a) => names(a).some((name) => isNamed(name, device, point)));

const trusted = (found: Found | null): found is Found => found?.point.known === true && !found.device.doubt;

/** Minutes since anyone was seen. 0 while someone is there, null when a sensor cannot tell. */
export function emptyFor(area: Area, house: HouseState, now: number): number | null {
  const sensors = area.presence.map((name) => findNamed(house, name));
  if (sensors.some((s) => trusted(s) && s.point.state.active === true)) return 0;
  if (!sensors.every(trusted)) return null;
  const last = Math.max(...sensors.map((s) => Date.parse(s.point.changedAt)));
  return Math.max(0, Math.floor((now - last) / MINUTE));
}

export function lightLevel(area: Area, house: HouseState): number | null {
  const sensor = findNamed(house, area.illuminance);
  const value = trusted(sensor) ? sensor.point.state.value : null;
  return typeof value === 'number' ? value : null;
}

export function staysDark({ stayDark }: Area, sun: HouseState['sun'], now: Date): boolean {
  if (!stayDark) return false;
  const { from, to } = stayDark;
  return to === 'sunrise' ? sun !== 'up' && within({ from, to: '12:00' }, now) : within({ from, to }, now);
}

function within({ from, to }: { from: string; to: string }, now: Date): boolean {
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return from <= to ? time >= from && time < to : time >= from || time < to;
}

/** A switch can only be on or off, whatever brightness was wanted. */
export const lit = (point: Point, level: number | null | undefined): Change =>
  point.kind === 'light' && level != null
    ? { level: Math.round(Math.min(100, Math.max(1, level))) }
    : { on: true };

/**
 * What to turn on when someone walks in, without asking the AI. Null when the rule does not apply.
 * It never turns anything off.
 */
export function walkIn(
  area: Area,
  house: HouseState,
  choice: WalkIn | undefined,
  now: number,
): { lights: WalkIn['lights']; why: string } | null {
  const lux = lightLevel(area, house);
  if (lux === null || lux >= area.darkBelow) return null;
  if (staysDark(area, house.sun, new Date(now))) return null;
  // One light too many does no harm, so a light that cannot be read does not stop the rule.
  if (area.lights.some((name) => findNamed(house, name)?.point.state.on === true)) return null;
  if (choice && Date.parse(choice.until) > now) return { lights: choice.lights, why: choice.why };
  const found = findNamed(house, area.fallback.light);
  if (!found) return null;
  const { device, point } = found;
  return {
    lights: [{ deviceId: device.id, point: point.ref, set: lit(point, area.fallback.level) }],
    why: 'It is dark, and the AI made no recent choice.',
  };
}
