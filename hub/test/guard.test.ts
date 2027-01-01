import { describe, expect, it } from 'vitest';
import { endsByItself, judge } from '../src/guard.ts';
import type { Activity, Change, Device, HouseState, Kind, Policy, Value } from '../src/types.ts';

const NOW = Date.parse('2026-01-10T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const house: HouseState = { at: ago(0), links: {}, people: [], sun: null, weather: null, devices: [] };

function device(kind: Kind, state: Record<string, Value>, extra: Partial<Device> = {}): Device {
  return {
    id: 'd1',
    connection: { adapter: 'a', ref: 'r' },
    name: 'Thing',
    room: null,
    heardAt: ago(1),
    doubt: null,
    canAct: true,
    aiMayAct: true,
    sourceName: 'thing',
    virtual: false,
    hidden: false,
    points: [{ ref: 'p', kind, name: 'P', state, known: true, changedAt: ago(1) }],
    ...extra,
  };
}

const did = (status: Activity['status'], minutes: number): Activity => ({
  id: String(minutes),
  at: ago(minutes),
  by: 'ai',
  saw: '',
  did: '',
  why: '',
  status,
  action: { deviceId: 'd1', point: 'p', set: {}, before: {}, rest: {} },
});

function verdict(d: Device, set: Change, context: Partial<Parameters<typeof judge>[1]> = {}) {
  const point = d.points[0];
  if (!point) throw new Error('no point');
  return judge(
    { device: d, point, set },
    { house, activity: [], byHand: new Map(), paused: false, requested: false, now: NOW, ...context },
  ).verdict;
}

const light = device('light', { on: false, level: 20 });

describe('the guard', () => {
  it('lets the AI use lights and heating by itself', () => {
    expect(verdict(light, { on: true })).toBe('do');
    expect(verdict(device('climate', { target: 20 }), { target: 18 })).toBe('do');
  });

  it.each<[Kind, Change]>([
    ['lock', { locked: false }],
    ['lock', { locked: true }],
    ['garage', { level: 0 }],
    ['switch', { on: false }],
  ])('always asks before changing a %s', (kind, set) => {
    expect(verdict(device(kind, {}), set)).toBe('ask');
    expect(verdict(device(kind, {}), set, { requested: true })).toBe('ask');
  });

  it('refuses kinds nobody has allowed', () => {
    expect(verdict(device('alarm', { value: 'armed' }), { on: false })).toBe('no');
    expect(verdict(device('valve', { value: 'closed' }), { on: true })).toBe('no');
  });

  it('keeps heating within limits', () => {
    expect(verdict(device('climate', { target: 20 }), { target: 24 })).toBe('no');
    expect(verdict(device('climate', { target: 20 }), { target: 16 })).toBe('no');
    expect(verdict(device('climate', { target: 20 }), { target: Number.NaN })).toBe('no');
  });

  it('does nothing when the state is unknown, reading is all it may do, or it is paused', () => {
    expect(verdict({ ...light, doubt: 'silent' }, { on: true })).toBe('no');
    expect(verdict({ ...light, canAct: false }, { on: true })).toBe('no');
    expect(verdict(light, { on: true }, { paused: true })).toBe('no');
  });

  it('leaves alone what a person changed, for two hours', () => {
    const at = (minutes: number) => new Map([['d1/p', NOW - minutes * 60_000]]);
    expect(verdict(light, { on: true }, { byHand: at(119) })).toBe('no');
    expect(verdict(light, { on: true }, { byHand: at(121) })).toBe('do');
    expect(verdict(light, { on: true }, { byHand: at(5), requested: true })).toBe('do');
  });

  it('does not flap', () => {
    expect(verdict(light, { on: true }, { activity: [did('done', 1), did('ended', 9)] })).toBe('no');
    expect(verdict(light, { on: true }, { activity: [did('done', 1), did('done', 11)] })).toBe('do');
  });

  it('asks after two undos in a week', () => {
    const undos = [did('undone', 60 * 24), did('undone', 60 * 48)];
    expect(verdict(light, { on: true }, { activity: undos })).toBe('ask');
    expect(verdict(light, { on: true }, { activity: undos.slice(1) })).toBe('do');
  });

  it('trusts only switches that are marked as powering a light', () => {
    const plug = device('switch', { on: false });
    const [point] = plug.points;
    if (!point) throw new Error('no point');
    expect(verdict(plug, { on: true })).toBe('ask');
    const marked = { ...plug, points: [{ ...point, powers: 'Wall lights' }] };
    expect(verdict(marked, { on: true })).toBe('do');
    const may = (policy: Policy, kind: Kind, set: Change) =>
      verdict({ ...plug, points: [{ ...point, kind, policy }] }, set);
    expect(may('ask', 'light', { on: true })).toBe('ask');
    expect(may('never', 'light', { on: true })).toBe('no');
    expect(may('alone', 'switch', { on: true })).toBe('do');
    expect(may('alone', 'lock', { locked: false })).toBe('ask');
  });

  it.each<[number | null | undefined, boolean, string]>([
    [0, false, 'no'],
    [14, false, 'no'],
    [null, false, 'no'],
    [15, false, 'do'],
    [undefined, false, 'do'],
    [0, true, 'do'],
  ])(
    'with the area empty for %s minutes (asked: %s), turning a light off is: %s',
    (emptyFor, requested, is) => {
      expect(verdict(device('light', { on: true }), { on: false }, { emptyFor, requested })).toBe(is);
      expect(verdict(device('light', { on: true }), { level: 0 }, { emptyFor, requested })).toBe(is);
    },
  );

  it.each<[Kind, Change, Change, boolean]>([
    ['light', { level: 40 }, { level: 80, on: true }, true],
    ['light', { level: 40 }, { level: 80, on: false }, false],
    ['light', { on: false }, { on: true }, false],
    ['climate', { target: 21 }, { target: 19 }, true],
    ['garage', { level: 0 }, { level: 100 }, false],
    ['lock', { locked: true }, { locked: false }, false],
    ['switch', { on: true }, { on: false }, false],
  ])('lets a %s changed to %j from %j go back by itself: %s', (kind, set, rest, back) => {
    const [point] = device(kind, {}).points;
    expect(point && endsByItself(point, set, rest)).toBe(back);
  });
});
