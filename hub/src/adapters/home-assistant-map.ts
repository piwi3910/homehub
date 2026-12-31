import type { DeviceReport, Kind, Point, Surroundings, Value } from '../types.ts';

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
  fan: 'switch',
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
  } else if (kind === 'switch') pairs.on = s.state === 'on';
  else if (kind === 'climate') {
    pairs.value = s.state;
    pairs.target = num(a.temperature);
    pairs.current = num(a.current_temperature);
  } else if (kind === 'lock') pairs.locked = s.state === 'locked';
  else if (kind === 'cover' || kind === 'garage') {
    pairs.value = s.state;
    pairs.level = num(a.current_position);
  } else pairs.value = s.state;
  return Object.fromEntries(Object.entries(pairs).filter((p): p is [string, Value] => p[1] !== undefined));
}

export function toPoint(s: HaState, deviceName: string): Point | null {
  const domain = s.entity_id.split('.')[0] ?? '';
  const kind = kindOf(domain, text(s.attributes.device_class));
  if (!kind) return null;
  const known = s.state !== 'unknown' && s.state !== 'unavailable';
  const full = text(s.attributes.friendly_name) ?? s.entity_id;
  const name = full.startsWith(`${deviceName} `) ? full.slice(deviceName.length + 1) : full;
  return {
    ref: s.entity_id,
    kind,
    name,
    unit: text(s.attributes.unit_of_measurement),
    state: known ? stateOf(kind, domain, s) : {},
    known,
    changedAt: s.last_changed,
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
  return {
    people: all
      .filter((s) => s.entity_id.startsWith('person.'))
      .map((s) => ({
        ref: s.entity_id,
        name: text(s.attributes.friendly_name) ?? s.entity_id,
        home: s.state === 'unknown' || s.state === 'unavailable' ? null : s.state === 'home',
      })),
    sun: sun === 'above_horizon' ? 'up' : sun === 'below_horizon' ? 'down' : null,
    weather: weather
      ? { condition: weather.state, temperature: num(weather.attributes.temperature) ?? null }
      : null,
  };
}
