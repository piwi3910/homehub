import { describe, expect, it } from 'vitest';
import { met, passes, starts } from '../src/automations.ts';
import type { Condition, Trigger } from '../src/config.ts';
import { nextTime, truth } from '../src/logic.ts';
import { automationText } from '../src/sentences.ts';
import type { Device, HouseState, Kind, Point, Value } from '../src/types.ts';

const point = (kind: Kind, state: Record<string, Value>, extra: Partial<Point> = {}): Point => ({
  ref: 'p',
  kind,
  name: 'Point',
  state,
  known: true,
  changedAt: '2026-01-10T12:00:00Z',
  ...extra,
});
const device = (p: Point, extra: Partial<Device> = {}): Device => ({
  id: 'd',
  connection: { adapter: 'a', ref: 'r' },
  name: 'Door',
  sourceName: 'Door',
  room: null,
  heardAt: null,
  points: [p],
  virtual: false,
  hidden: false,
  doubt: null,
  canAct: true,
  aiMayAct: true,
  ...extra,
});
const home = (d: Device[], homeNow: (boolean | null)[] = []): HouseState => ({
  at: '',
  links: {},
  devices: d,
  people: homeNow.map((h, i) => ({ ref: `p${i}`, name: `P${i}`, home: h })),
  sun: 'down',
  weather: null,
});
const target = { deviceId: 'd', point: 'p' };

describe('what starts an automation', () => {
  const opens: Trigger = { type: 'state', target, test: { key: 'active', is: true }, forMinutes: 0 };
  const event = (before: Point | null, now: Point) =>
    ({ type: 'point', device: device(now), point: now, before }) as const;

  it('is the moment a state becomes true, and not every message after it', () => {
    const [shut, open] = [point('contact', { active: false }), point('contact', { active: true })];
    expect(starts(opens, event(shut, open), home([]))).toBe(true);
    expect(starts(opens, event(open, open), home([]))).toBe(false);
  });

  it('is never a device coming back from unknown', () => {
    const open = point('contact', { active: true });
    expect(starts(opens, event(point('contact', {}, { known: false }), open), home([]))).toBe(false);
  });

  it('is a number crossing its limit', () => {
    const hot: Trigger = { type: 'state', target, test: { key: 'value', above: 25 }, forMinutes: 0 };
    const at = (value: number) => point('temperature', { value });
    expect(starts(hot, event(at(24), at(26)), home([]))).toBe(true);
    expect(starts(hot, event(at(26), at(27)), home([]))).toBe(false);
  });

  it('is each press of a button, also the same one twice', () => {
    const press: Trigger = { type: 'button', target, press: 'single' };
    const first = point('button', { value: 'single' });
    const second = { ...first, changedAt: '2026-01-10T12:00:05Z' };
    expect(starts(press, event(first, second), home([]))).toBe(true);
    expect(starts({ ...press, press: 'double' }, event(first, second), home([]))).toBe(false);
  });

  it('is the last person only when everyone else is surely away', () => {
    const leaves: Trigger = { type: 'person', who: 'last', does: 'leaves' };
    const gone = { type: 'person', person: { ref: 'p0', name: '', home: false }, before: true } as const;
    expect(starts(leaves, gone, home([], [false, false]))).toBe(true);
    expect(starts(leaves, gone, home([], [false, true]))).toBe(false);
    expect(starts(leaves, gone, home([], [false, null]))).toBe(false);
  });
});

describe('conditions', () => {
  it('treat unknown as not met, both ways', () => {
    const unknown = point('contact', {}, { known: false });
    expect(passes(unknown, { key: 'active', is: false })).toBe(false);
    const closed: Condition = { type: 'state', target, test: { key: 'active', is: false }, forMinutes: 0 };
    const silent = device(point('contact', { active: false }), { doubt: 'silent' });
    expect(met(closed, home([silent]), new Date())).toBe(false);
  });

  it('count the hours after midnight to the evening before', () => {
    // 10 January 2026 is a Saturday.
    const night: Condition = { type: 'time', from: '22:00', to: '06:00', days: [6] };
    expect(met(night, home([]), new Date(2026, 0, 10, 23))).toBe(true);
    expect(met(night, home([]), new Date(2026, 0, 11, 3))).toBe(true);
    expect(met(night, home([]), new Date(2026, 0, 10, 3))).toBe(false);
  });

  it('know that nobody is home only when everyone is known', () => {
    const away: Condition = { type: 'people', are: 'away' };
    expect(met(away, home([], [false, false]), new Date())).toBe(true);
    expect(met(away, home([], [false, null]), new Date())).toBe(false);
    expect(met(away, home([]), new Date())).toBe(false);
  });
});

it('never turns unknown into true by asking for the opposite', () => {
  const closed: Condition = { type: 'state', target, test: { key: 'active', is: false }, forMinutes: 0 };
  const not: Condition = { type: 'group', match: 'none', conditions: [closed] };
  const at = (d: Device) => truth(not, home([d]), new Date());
  expect(at(device(point('contact', { active: true })))).toBe(true);
  expect(at(device(point('contact', { active: false })))).toBe(false);
  expect(at(device(point('contact', { active: true }), { doubt: 'silent' }))).toBeNull();
});

it('knows when the clock starts something next', () => {
  const at = (h: number, m = 0, day = 10) => new Date(2026, 0, day, h, m).getTime();
  const house = { ...home([]), sunset: new Date(at(17)).toISOString() };
  const late: Trigger = { type: 'sun', is: 'down', offset: 60 };
  expect(nextTime(late, house, at(12))).toBe(at(18));
  // The source already tells tomorrow's sunset, while today's is not an hour ago.
  const next = { ...house, sunset: new Date(at(17, 0, 11)).toISOString() };
  expect(nextTime(late, next, at(17, 30))).toBe(at(18));
  expect(nextTime({ type: 'every', minutes: 30 }, house, at(12, 10))).toBe(at(12, 30));
  expect(nextTime({ type: 'time', at: '06:00', days: [1] }, house, at(12))).toBe(at(6, 0, 12));
  expect(nextTime(late, home([]), at(12))).toBeNull();
});

it('reads as a sentence', () => {
  const text = automationText(
    {
      id: 'a',
      name: 'A',
      note: '',
      group: '',
      on: true,
      triggers: [{ type: 'state', target, test: { key: 'active', is: true }, forMinutes: 10 }],
      match: 'all',
      conditions: [{ type: 'sun', is: 'down' }],
      actions: [{ type: 'notify', text: 'Close it' }],
      again: 'restart',
      from: 'you',
    },
    { house: home([device(point('contact', { active: false }))]), scenes: [], automations: [] },
  );
  expect(text).toBe('Door is open for 10 minutes, only if the sun is down: Tell you "Close it"');
});
