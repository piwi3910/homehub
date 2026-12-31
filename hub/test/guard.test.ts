import { describe, expect, it } from 'vitest';
import { endsByItself, judge } from '../src/guard.ts';
import type { Activity, Change, Device, HouseState, Kind, Value } from '../src/types.ts';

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

  it.each<[Kind, Change, boolean]>([
    ['light', { level: 40 }, true],
    ['climate', { target: 21 }, true],
    ['light', { on: false }, false],
    ['garage', { level: 0 }, false],
    ['lock', { locked: true }, false],
    ['switch', { on: true }, false],
  ])('lets a changed %s to %j go back by itself: %s', (kind, set, back) => {
    expect(endsByItself(kind, set)).toBe(back);
  });
});
