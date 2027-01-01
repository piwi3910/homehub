import { describe, expect, it } from 'vitest';
import { learnGap, type Rhythm, silenceLimit } from '../src/freshness.ts';
import { type DeviceRecord, House } from '../src/house.ts';
import type { DeviceReport } from '../src/types.ts';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-01-10T12:00:00Z');
const iso = (t: number) => new Date(t).toISOString();

const leak = (heardAt: string | null, extra: Partial<DeviceReport> = {}): DeviceReport => ({
  ref: 'leak-1',
  name: 'Sink sensor',
  room: 'Kitchen',
  heardAt,
  noticesLoss: false,
  points: [
    { ref: 'leak', kind: 'leak', name: 'Leak', state: { active: false }, known: true, changedAt: iso(T0) },
  ],
  ...extra,
});

function houseWith(report: DeviceReport, now = T0) {
  const house = new House();
  house.addLink('a', 'watch');
  house.apply('a', { type: 'link', up: true }, now);
  const { touched } = house.apply('a', { type: 'devices', devices: [report] }, now);
  return { house, record: touched[0] as DeviceRecord };
}

describe('what the house knows', () => {
  it('treats a silent sensor as unknown, and says so once', () => {
    const { house, record } = houseWith(leak(iso(T0)));
    expect(house.device(record.id, T0)?.doubt).toBeNull();
    expect(house.checkDoubts(T0 + 23 * HOUR)).toEqual([]);
    const events = house.checkDoubts(T0 + 25 * HOUR);
    expect(events).toMatchObject([{ type: 'doubt', device: { doubt: 'silent' }, before: null }]);
    expect(house.checkDoubts(T0 + 26 * HOUR)).toEqual([]);
  });

  it('does not trust a device it has never heard', () => {
    const { house, record } = houseWith(leak(null));
    expect(house.device(record.id, T0)?.doubt).toBe('not-heard-yet');
  });

  it('allows silence when the source notices lost devices itself', () => {
    const { house, record } = houseWith(leak(iso(T0), { noticesLoss: true }));
    expect(house.device(record.id, T0 + 1000 * HOUR)?.doubt).toBeNull();
  });

  it('makes everything unknown when the connection is lost', () => {
    const { house, record } = houseWith(leak(iso(T0)));
    house.apply('a', { type: 'link', up: false }, T0);
    expect(house.device(record.id, T0)?.doubt).toBe('link-down');
  });

  it('keeps a device that disappears, as unknown', () => {
    const { house, record } = houseWith(leak(iso(T0)));
    house.apply('a', { type: 'present', refs: [] }, T0);
    expect(house.device(record.id, T0)?.doubt).toBe('gone');
    house.apply('a', { type: 'devices', devices: [leak(iso(T0))] }, T0);
    expect(house.device(record.id, T0)?.doubt).toBeNull();
  });

  it('keeps the identity and the last sign of life across a restart', () => {
    const { record } = houseWith(leak(iso(T0)));
    const again = new House([record]);
    again.addLink('a', 'watch');
    again.apply('a', { type: 'link', up: true }, T0);
    again.apply('a', { type: 'devices', devices: [leak(null)] }, T0);
    expect(again.snapshot(T0).devices).toMatchObject([{ id: record.id, heardAt: iso(T0), doubt: null }]);
  });
});

describe('learning how often a device speaks', () => {
  const steady = (gap: number, n = 30) =>
    Array.from({ length: n }).reduce<Rhythm>((r) => learnGap(r, gap), { gaps: [] });

  it('waits a day before it knows better', () => {
    expect(silenceLimit(steady(HOUR, 5), ['temperature'])).toBe(24 * HOUR);
  });
  it('notices sooner when a chatty sensor stops', () => {
    expect(silenceLimit(steady(HOUR), ['temperature'])).toBe(3 * HOUR);
  });
  it('never expects regular reports from a door sensor', () => {
    expect(silenceLimit(steady(60_000), ['contact'])).toBe(24 * HOUR);
  });
  it('gives slow devices longer, up to a week', () => {
    expect(silenceLimit(steady(20 * HOUR), ['contact'])).toBe(60 * HOUR);
    expect(silenceLimit(steady(200 * HOUR), ['contact'])).toBe(168 * HOUR);
  });
  it('does not learn that one long outage is normal', () => {
    expect(silenceLimit(learnGap(steady(HOUR), 2000 * HOUR), ['temperature'])).toBe(3 * HOUR);
  });
});
