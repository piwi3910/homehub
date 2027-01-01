import { describe, expect, it } from 'vitest';
import { emptyFor, Settings, staysDark, unknownNames, walkIn } from '../src/areas.ts';
import type { Device, HouseState, Kind, Value } from '../src/types.ts';

const NOW = new Date(2026, 0, 10, 19, 0).getTime();
const settings = Settings.parse({
  lightSwitches: { wall: 'Wall lights' },
  areas: [
    {
      name: 'den',
      presence: ['seen'],
      illuminance: 'lux',
      lights: ['lamp', 'wall'],
      fallback: { light: 'lamp', level: 40 },
      stayDark: { from: '23:30', to: 'sunrise' },
    },
  ],
});
const area = settings.areas[0] as Settings['areas'][number];

function thing(ref: string, kind: Kind, state: Record<string, Value>, extra: Partial<Device> = {}): Device {
  const changedAt = new Date(NOW - 20 * 60_000).toISOString();
  return {
    id: `id-${ref}`,
    connection: { adapter: 'a', ref: `d-${ref}` },
    name: ref,
    room: null,
    heardAt: null,
    doubt: null,
    canAct: true,
    aiMayAct: true,
    sourceName: 'thing',
    virtual: false,
    hidden: false,
    points: [{ ref, kind, name: ref, state, known: true, changedAt }],
    ...extra,
  };
}
const home = (lux: number, extra: Partial<Record<'lamp' | 'wall' | 'seen', Device>> = {}): HouseState => ({
  at: '',
  links: {},
  people: [],
  sun: 'down',
  weather: null,
  devices: [
    thing('lux', 'illuminance', { value: lux }),
    extra.seen ?? thing('seen', 'motion', { active: false }),
    extra.lamp ?? thing('lamp', 'light', { on: false }),
    extra.wall ?? thing('wall', 'switch', { on: false }),
  ],
});
const at = (hour: number, minute = 0) => new Date(2026, 0, 10, hour, minute);

describe('an area', () => {
  it('lights the standard lamp in the dark, and nothing when it is light or a light is on', () => {
    expect(walkIn(area, home(49), undefined, NOW)?.lights).toEqual([
      { deviceId: 'id-lamp', point: 'lamp', set: { level: 40 } },
    ]);
    expect(walkIn(area, home(50), undefined, NOW)).toBeNull();
    expect(walkIn(area, home(5, { wall: thing('wall', 'switch', { on: true }) }), undefined, NOW)).toBeNull();
  });

  it('follows a recent choice, also to stay dark, and forgets an old one', () => {
    const choice = { area: 'den', lights: [], why: 'Late', at: '', until: new Date(NOW + 1).toISOString() };
    expect(walkIn(area, home(5), choice, NOW)?.lights).toEqual([]);
    expect(walkIn(area, home(5), choice, NOW + 1)?.lights).toHaveLength(1);
  });

  it('stays dark from its time until sunrise', () => {
    expect(staysDark(area, 'down', at(23, 29))).toBe(false);
    expect(staysDark(area, 'down', at(23, 30))).toBe(true);
    expect(staysDark(area, 'down', at(7))).toBe(true);
    expect(staysDark(area, null, at(3))).toBe(true);
    expect(staysDark(area, 'up', at(7))).toBe(false);
    expect(staysDark(area, 'down', at(18))).toBe(false);
    expect(walkIn(area, home(5), undefined, at(23, 45).getTime())).toBeNull();
  });

  it('knows how long it has been empty, and admits when it cannot tell', () => {
    expect(emptyFor(area, home(5), NOW)).toBe(20);
    expect(emptyFor(area, home(5, { seen: thing('seen', 'motion', { active: true }) }), NOW)).toBe(0);
    const silent = thing('seen', 'motion', { active: false }, { doubt: 'silent' });
    expect(emptyFor(area, home(5, { seen: silent }), NOW)).toBeNull();
  });

  it('finds names in the settings that match nothing', () => {
    expect(unknownNames(settings, home(5))).toEqual([]);
    const typo = Settings.parse({ lightSwitches: { wal: 'Wall lights' } });
    expect(unknownNames(typo, home(5))).toEqual(['wal']);
  });
});
