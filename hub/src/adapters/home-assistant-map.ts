import type { Change, DeviceReport, Kind, Point, Surroundings, Value } from '../types.ts';

/** The parts of Home Assistant's answers that Homehub uses. */
export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_reported?: string;
  last_updated: string;
  context?: { id: string; parent_id: string | null };
  /** Added by Homehub when an automation caused this state. */
  automatic?: boolean;
}
export interface HaEntity {
  entity_id: string;
  device_id: string | null;
  area_id: string | null;
  platform: string;
  disabled_by: string | null;
  hidden_by: string | null;
  entity_category: string | null;
}
export interface HaDevice {
  id: string;
  name: string | null;
  name_by_user: string | null;
  area_id: string | null;
  entry_type: string | null;
  disabled_by: string | null;
  identifiers: [string, string][];
}
export interface HaArea {
  area_id: string;
  name: string;
}

const CONTROLS: Record<string, Kind> = {
  light: 'light',
  switch: 'switch',
  climate: 'climate',
  cover: 'cover',
  lock: 'lock',
  alarm_control_panel: 'alarm',
  valve: 'valve',
  siren: 'alarm',
  media_player: 'media',
  fan: 'fan',
  event: 'button',
  input_boolean: 'switch',
  vacuum: 'other',
};
const BINARY: Record<string, Kind> = {
  motion: 'motion',
  occupancy: 'motion',
  presence: 'motion',
  door: 'contact',
  window: 'contact',
  opening: 'contact',
  garage_door: 'contact',
  moisture: 'leak',
};
const READINGS = new Set(['temperature', 'humidity', 'illuminance', 'power', 'battery']);

const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
const percent = (v: unknown, max: number) =>
  typeof v === 'number' ? Math.round((v / max) * 100) : undefined;

function kindOf(domain: string, deviceClass: string | undefined): Kind | null {
  if (domain === 'cover' && ['garage', 'gate', 'door'].includes(deviceClass ?? '')) return 'garage';
  if (domain === 'binary_sensor') return BINARY[deviceClass ?? ''] ?? 'other';
  if (domain === 'sensor') return READINGS.has(deviceClass ?? '') ? (deviceClass as Kind) : 'other';
  return CONTROLS[domain] ?? null;
}

function stateOf(kind: Kind, domain: string, s: HaState): Record<string, Value> {
  const a = s.attributes;
  const pairs: Record<string, Value | undefined> = {};
  if (domain === 'sensor') {
    const n = s.state.trim() === '' ? Number.NaN : Number(s.state);
    pairs.value = Number.isNaN(n) ? s.state : n;
  } else if (domain === 'binary_sensor') pairs.active = s.state === 'on';
  else if (kind === 'light') {
    pairs.on = s.state === 'on';
    pairs.level = percent(a.brightness, 255);
    pairs.kelvin = num(a.color_temp_kelvin);
    pairs.color = Array.isArray(a.rgb_color) && a.color_mode !== 'color_temp' ? hex(a.rgb_color) : undefined;
  } else if (kind === 'switch') pairs.on = s.state === 'on';
  else if (kind === 'fan') {
    pairs.on = s.state === 'on';
    pairs.level = num(a.percentage);
  } else if (kind === 'button') pairs.value = text(a.event_type);
  else if (kind === 'media') {
    pairs.value = s.state;
    pairs.playing = s.state === 'playing';
    pairs.volume = percent(a.volume_level, 1);
  } else if (kind === 'climate') {
    pairs.mode = s.state;
    pairs.value = s.state;
    pairs.target = num(a.temperature);
    pairs.current = num(a.current_temperature);
  } else if (kind === 'lock') pairs.locked = s.state === 'locked';
  else if (kind === 'cover' || kind === 'garage') {
    pairs.value = s.state;
    // A cover without a position can still only be open or closed.
    pairs.level = num(a.current_position) ?? { open: 100, closed: 0 }[s.state];
  } else pairs.value = s.state;
  return Object.fromEntries(Object.entries(pairs).filter((p): p is [string, Value] => p[1] !== undefined));
}

const hex = (rgb: unknown[]) =>
  `#${rgb
    .slice(0, 3)
    .map((n) => Math.round(Number(n)).toString(16).padStart(2, '0'))
    .join('')}`;

function abilities(kind: Kind, { attributes: a }: HaState): Point['can'] {
  if (kind === 'climate' && Array.isArray(a.hvac_modes)) return { modes: a.hvac_modes.map(String) };
  if (kind !== 'light' || !Array.isArray(a.supported_color_modes)) return undefined;
  const modes = a.supported_color_modes;
  const color = modes.some((m) => ['hs', 'rgb', 'rgbw', 'rgbww', 'xy'].includes(m));
  const white = modes.includes('color_temp');
  if (!color && !white) return undefined;
  return {
    ...(color && { color }),
    ...(white && { kelvin: [num(a.min_color_temp_kelvin) ?? 2200, num(a.max_color_temp_kelvin) ?? 6500] }),
  };
}

/** The services that make a change. Most changes are one call, and a light takes all its parts at once. */
export function toServices(
  state: HaState,
  set: Change,
): { service: string; data: Record<string, unknown> }[] {
  const domain = state.entity_id.split('.')[0] ?? '';
  const calls: { service: string; data: Record<string, unknown> }[] = [];
  const add = (name: string, data: Record<string, unknown> = {}) =>
    calls.push({ service: `${domain}.${name}`, data });
  switch (domain) {
    case 'light':
      if (set.on === false || set.level === 0) add('turn_off');
      else
        add('turn_on', {
          ...(set.level !== undefined && { brightness_pct: set.level }),
          ...(set.kelvin !== undefined && { color_temp_kelvin: set.kelvin }),
          ...(set.color !== undefined && {
            rgb_color: [1, 3, 5].map((i) => Number.parseInt(set.color?.slice(i, i + 2) ?? '0', 16)),
          }),
        });
      break;
    case 'switch':
    case 'input_boolean':
      add(set.on ? 'turn_on' : 'turn_off');
      break;
    case 'fan':
      if (set.on === false) add('turn_off');
      else if (set.level !== undefined) add('set_percentage', { percentage: set.level });
      else add('turn_on');
      break;
    case 'climate':
      if (set.mode !== undefined) add('set_hvac_mode', { hvac_mode: set.mode });
      if (set.target !== undefined) add('set_temperature', { temperature: set.target });
      break;
    case 'cover':
      if (set.level === 0) add('close_cover');
      else if (set.level === 100) add('open_cover');
      else if (set.level !== undefined && typeof state.attributes.current_position === 'number')
        add('set_cover_position', { position: set.level });
      break;
    case 'lock':
      add(set.locked ? 'lock' : 'unlock');
      break;
    case 'media_player':
      if (set.volume !== undefined) add('volume_set', { volume_level: set.volume / 100 });
      if (set.playing !== undefined) add(set.playing ? 'media_play' : 'media_pause');
      break;
  }
  if (!calls.length) throw new Error('Home Assistant cannot do that with this device');
  return calls;
}

export function toPoint(s: HaState, deviceName: string): Point | null {
  const domain = s.entity_id.split('.')[0] ?? '';
  const kind = kindOf(domain, text(s.attributes.device_class));
  if (!kind) return null;
  const known = s.state !== 'unknown' && s.state !== 'unavailable';
  const can = abilities(kind, s);
  const full = text(s.attributes.friendly_name) ?? s.entity_id;
  const name = full.startsWith(`${deviceName} `) ? full.slice(deviceName.length + 1) : full;
  return {
    ref: s.entity_id,
    kind,
    name,
    unit: text(s.attributes.unit_of_measurement),
    state: known ? stateOf(kind, domain, s) : {},
    known,
    ...(can && { can }),
    // A button has no state. Its entity holds the time of the last press.
    changedAt: kind === 'button' && !Number.isNaN(Date.parse(s.state)) ? s.state : s.last_changed,
    ...(s.automatic && { changedBy: 'automation' as const }),
  };
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');

/** A room from Home Assistant, or else one whose name is part of the device's name. */
function roomFor(device: HaDevice, name: string, areas: HaArea[]): string | null {
  const set = areas.find((a) => a.area_id === device.area_id);
  if (set) return set.name;
  const inName = areas
    .filter((a) => ` ${plain(name)} `.includes(` ${plain(a.name).trim()} `))
    .sort((a, b) => b.name.length - a.name.length);
  return inName[0]?.name ?? null;
}

export interface Registry {
  devices: HaDevice[];
  entities: HaEntity[];
  areas: HaArea[];
}

/** Which entities belong to each device that Homehub shows. */
export function deviceEntities({ devices, entities }: Registry): Map<string, HaEntity[]> {
  const shown = new Set(devices.filter((d) => !d.disabled_by && d.entry_type !== 'service').map((d) => d.id));
  const result = new Map<string, HaEntity[]>();
  for (const e of entities) {
    if (!e.device_id || !shown.has(e.device_id) || e.disabled_by || e.hidden_by) continue;
    // Settings and diagnostics are noise, except the battery level.
    if (e.entity_category && !/battery/.test(e.entity_id)) continue;
    result.set(e.device_id, [...(result.get(e.device_id) ?? []), e]);
  }
  return result;
}

/** Which integrations bring devices, and how many. Helpers and calculations are not services. */
export function carriedBy(
  { devices, entities }: Registry,
  manifests: { domain: string; name: string; integration_type?: string }[],
) {
  const real = new Set(devices.filter((d) => !d.disabled_by && d.entry_type !== 'service').map((d) => d.id));
  const found = new Map<string, Set<string>>();
  for (const e of entities)
    if (e.platform && e.device_id && real.has(e.device_id) && !e.disabled_by)
      found.set(e.platform, (found.get(e.platform) ?? new Set()).add(e.device_id));
  return [...found]
    .flatMap(([domain, own]) => {
      const about = manifests.find((m) => m.domain === domain);
      if (!about || !['hub', 'device', undefined].includes(about.integration_type)) return [];
      return [{ domain, title: about.name, devices: own.size }];
    })
    .sort((a, b) => b.devices - a.devices || a.title.localeCompare(b.title));
}

const LOOSE = /^(input_boolean|binary_sensor|sensor|light|switch|climate|cover|media_player|lock|fan)\./;
/** Entities without a device: helpers, groups and calculated sensors. Dashboards and automations use them. */
export const isLoose = (s: HaState, { entities }: Registry, owned: Map<string, string>) => {
  if (!LOOSE.test(s.entity_id) || owned.has(s.entity_id)) return false;
  const entry = entities.find((e) => e.entity_id === s.entity_id);
  return !entry?.device_id && !entry?.hidden_by;
};

export function looseReport(s: HaState): DeviceReport | null {
  const name = text(s.attributes.friendly_name) ?? s.entity_id;
  const point = toPoint(s, name);
  if (!point) return null;
  return {
    ref: s.entity_id,
    name,
    room: null,
    heardAt: new Date(s.last_reported ?? s.last_updated).toISOString(),
    noticesLoss: true,
    virtual: true,
    points: [point],
  };
}

/**
 * MQTT devices never appear as offline by themselves, and Home Assistant's report time can come from its
 * own restart. So for them only messages Homehub heard count, passed in as `heardOverMqtt`.
 */
export function toReport(
  device: HaDevice,
  entities: HaEntity[],
  states: Map<string, HaState>,
  areas: HaArea[],
  heardOverMqtt: string | null,
): DeviceReport | null {
  const name = device.name_by_user ?? device.name ?? 'Unnamed device';
  const own = entities.map((e) => states.get(e.entity_id)).filter((s): s is HaState => s !== undefined);
  const points = own.map((s) => toPoint(s, name)).filter((p): p is Point => p !== null);
  if (!points.some((p) => p.kind !== 'battery')) return null;
  const overMqtt = device.identifiers.some(([source]) => source === 'mqtt');
  const reported = own
    .map((s) => s.last_reported ?? s.last_updated)
    .sort()
    .at(-1);
  return {
    ref: device.id,
    name,
    room: roomFor(device, name, areas),
    heardAt: overMqtt ? heardOverMqtt : reported ? new Date(reported).toISOString() : null,
    noticesLoss: !overMqtt,
    points,
  };
}

export function toSurroundings(states: Map<string, HaState>): Surroundings {
  const all = [...states.values()];
  const weather = all.find((s) => s.entity_id.startsWith('weather.') && s.state !== 'unknown');
  const sun = states.get('sun.sun')?.state;
  const next = states.get('sun.sun')?.attributes ?? {};
  return {
    people: all
      .filter((s) => s.entity_id.startsWith('person.'))
      .map((s) => ({
        ref: s.entity_id,
        name: text(s.attributes.friendly_name) ?? s.entity_id,
        home: s.state === 'unknown' || s.state === 'unavailable' ? null : s.state === 'home',
      })),
    sun: sun === 'above_horizon' ? 'up' : sun === 'below_horizon' ? 'down' : null,
    sunrise: text(next.next_rising) ?? null,
    sunset: text(next.next_setting) ?? null,
    weather: weather
      ? { condition: weather.state, temperature: num(weather.attributes.temperature) ?? null }
      : null,
  };
}
