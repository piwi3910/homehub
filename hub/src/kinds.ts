import type { Change, Kind, Point, Policy } from './types.ts';

/** What each kind of point can do, and what the AI may do with it. The hub and the app share these. */

/** Changes people always confirm, whatever they set for a point. Coming home to an open door is worse than a question. */
export const ALWAYS_ASK: ReadonlySet<Kind> = new Set(['lock', 'garage', 'alarm', 'valve']);

/**
 * What the AI may change by itself. Everything not listed must ask, including plain switches,
 * because Homehub cannot tell whether a plug powers a lamp or a freezer.
 */
const ALONE: ReadonlySet<Kind> = new Set(['light', 'cover', 'media', 'climate']);

export const isLight = (point: Point) => point.kind === 'light' || point.powers !== undefined;

/** Whether the AI may change it without asking. */
export const alone = (point: Point) =>
  point.policy === 'alone'
    ? !ALWAYS_ASK.has(point.kind)
    : !point.policy && (ALONE.has(point.kind) || isLight(point));

/** What the AI may do with a point, for people to see. */
export const policyOf = (point: Point): Policy => point.policy ?? (alone(point) ? 'alone' : 'ask');

/** Which changes make sense for each kind. */
export const SETTABLE: Partial<Record<Kind, (keyof Change)[]>> = {
  light: ['on', 'level', 'kelvin', 'color'],
  switch: ['on'],
  fan: ['on', 'level'],
  media: ['playing', 'volume'],
  climate: ['target', 'mode'],
  cover: ['level'],
  garage: ['level'],
  lock: ['locked'],
};
