import { describe, expect, it } from 'vitest';
import type { Device, Point } from '../../hub/src/types.ts';
import { differences } from '../src/Activity.tsx';
import { at, changedOnly, put } from '../src/SchemaForm.tsx';
import { things } from '../src/tiles.tsx';
import { layout } from '../src/ZigbeeMap.tsx';

describe('the settings form', () => {
  const before = { advanced: { channel: 15, log: { level: 'info', lines: 5 } }, online: true };
  it('sends only what someone changed', () => {
    const after = put(before, ['advanced', 'log', 'level'], 'debug');
    expect(changedOnly(before, after)).toEqual({ advanced: { log: { level: 'debug' } } });
    expect(changedOnly(before, before)).toEqual({});
  });
  it('can fill a part that was not there yet', () => {
    const after = put(before, ['ota', 'hours'], 12);
    expect(at(after, ['ota', 'hours'])).toBe(12);
    expect(changedOnly(before, after)).toEqual({ ota: { hours: 12 } });
  });
});

it('the audit names each part that changed, with the old and the new value', () => {
  expect(
    differences(
      { name: 'Lamp', limits: { max: 80 }, on: true },
      { name: 'Desk', limits: { max: 60 }, on: true },
    ),
  ).toEqual([
    { path: 'name', was: 'Lamp', now: 'Desk' },
    { path: 'limits, max', was: '80', now: '60' },
  ]);
  expect(differences(undefined, 'x')).toEqual([{ path: '', was: 'nothing', now: 'x' }]);
});

it('a light with two buttons is one tile, and hidden ones have none', () => {
  const point = (ref: string, extra: Partial<Point> = {}) =>
    ({ ref, kind: 'light', name: ref, state: {}, known: true, changedAt: '', ...extra }) as Point;
  const device = (id: string, points: Point[]) => ({ id, name: id, points }) as Device;
  const found = things(
    [
      device('a', [point('left', { powers: 'lamp' }), point('off', { hidden: true })]),
      device('b', [point('right', { powers: 'lamp' }), point('other')]),
    ],
    () => true,
  );
  expect(found.map((t) => t.point.ref)).toEqual(['left', 'other']);
});

it('the map gives every device its own place', () => {
  const node = (ref: string, type: 'coordinator' | 'router' | 'end') => ({
    ref,
    type,
    name: ref,
    failed: false,
  });
  const nodes = [
    node('radio', 'coordinator'),
    ...['r1', 'r2', 'r3'].map((r) => node(r, 'router')),
    ...['e1', 'e2', 'e3', 'lost'].map((e) => node(e, 'end')),
  ];
  const links = [
    { from: 'r1', to: 'radio', quality: 200 },
    { from: 'e1', to: 'r1', quality: 90 },
    { from: 'e2', to: 'r1', quality: 90 },
    { from: 'e3', to: 'r2', quality: 90 },
  ];
  const places = layout({ at: '', nodes, links } as unknown as Parameters<typeof layout>[0]);
  const spots = nodes.map((n) => {
    const p = places.get(n.ref);
    return p && Number.isFinite(p.x + p.y) ? `${Math.round(p.x)},${Math.round(p.y)}` : 'none';
  });
  expect(spots).not.toContain('none');
  expect(new Set(spots).size).toBe(nodes.length);
});
