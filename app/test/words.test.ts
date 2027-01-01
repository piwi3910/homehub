import { describe, expect, it } from 'vitest';
import type { Device, Kind, Point, Value } from '../../hub/src/types.ts';
import { ago, alarming, mainPoints, NO_ROOM, reading, rooms, UNKNOWN, whyUnknown } from '../src/words.ts';

const NOW = Date.parse('2026-01-10T12:00:00Z');
const point = (kind: Kind, state: Record<string, Value>, extra: Partial<Point> = {}): Point => ({
  ref: kind,
  kind,
  name: kind,
  state,
  known: true,
  changedAt: '',
  ...extra,
});
const device = (points: Point[], extra: Partial<Device> = {}): Device => ({
  id: 'd',
  connection: { adapter: 'a', ref: 'r' },
  name: 'Thing',
  room: 'Kitchen',
  heardAt: null,
  points,
  doubt: null,
  canAct: false,
  aiMayAct: false,
  sourceName: 'Thing',
  virtual: false,
  hidden: false,
  ...extra,
});
const fine = { doubt: null };

describe('a room', () => {
  it('gets its own buttons of a shared switch, and counts a light with two buttons once', () => {
    const button = (ref: string, room: string) =>
      point('switch', { on: true }, { ref, room, name: 'Wall lights', powers: 'Wall lights' });
    const all = rooms([
      device([button('a', 'Den'), point('switch', { on: false }, { ref: 'b', room: 'Hall' })], { id: '1' }),
      device([button('c', 'Den')], { id: '2' }),
    ]);
    expect(all.map((r) => [r.name, r.devices.length, r.lights, r.lightsOn])).toEqual([
      ['Den', 2, 1, 1],
      ['Hall', 1, 0, 0],
    ]);
  });
});

describe('what a device says', () => {
  it.each<[Point, string]>([
    [point('light', { on: true, level: 40 }), 'On, 40%'],
    [point('light', { on: false, level: 40 }), 'Off'],
    [point('cover', { level: 0 }), 'Closed'],
    [point('lock', { locked: false }), 'Unlocked'],
    [point('climate', { target: 20, current: 19.5 }), '19.5 °C, set to 20 °C'],
    [point('temperature', { value: 0 }, { unit: '°C' }), '0 °C'],
    [point('leak', { active: false }), 'Dry'],
    [point('alarm', { value: 'armed_away' }), 'Armed away'],
  ])('puts a known state in words', (p, words) => {
    expect(reading(p, fine)).toBe(words);
  });

  it('never shows an old or missing value as if it were current', () => {
    expect(reading(point('leak', { active: false }), { doubt: 'silent' })).toBe(UNKNOWN);
    expect(reading(point('leak', { active: false }, { known: false }), fine)).toBe(UNKNOWN);
    for (const kind of ['light', 'cover', 'lock', 'climate', 'contact', 'motion', 'leak', 'other'] as const)
      expect(reading(point(kind, {}), fine)).toBe(UNKNOWN);
  });

  it('raises an alarm only for something it knows', () => {
    const leak = point('leak', { active: true });
    expect(alarming(leak, fine)).toBe(true);
    expect(alarming(leak, { doubt: 'silent' })).toBe(false);
    expect(alarming(point('lock', { locked: false }), fine)).toBe(true);
    expect(alarming(point('garage', { level: 0 }), fine)).toBe(false);
  });

  it('counts the points it leaves out', () => {
    const d = device([point('other', {}), point('battery', {}), point('light', {}), point('lock', {})]);
    const { shown, more } = mainPoints(d, 2);
    expect(shown.map((p) => p.kind)).toEqual(['lock', 'light']);
    expect(more).toBe(2);
  });
});

it('groups the house by room and owns up to what is unknown', () => {
  const [kitchen, none] = rooms([
    device([point('light', { on: true })], { room: null }),
    device([point('light', { on: true })]),
    device([point('light', { on: true }), point('temperature', { value: 21 })], { doubt: 'silent' }),
  ]);
  expect(kitchen).toMatchObject({
    name: 'Kitchen',
    unknown: 1,
    lights: 1,
    lightsOn: 1,
    temperature: UNKNOWN,
  });
  expect(none?.name).toBe(NO_ROOM);
});

it('says how long ago something was', () => {
  const before = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
  expect(ago(null, NOW)).toBe('never');
  expect(ago(before(0), NOW)).toBe('just now');
  expect(ago(before(59), NOW)).toBe('59 min ago');
  expect(ago(before(60 * 47), NOW)).toBe('47 h ago');
  expect(whyUnknown('silent', before(60 * 24 * 4), NOW)).toBe('Silent, last heard 4 days ago');
});
