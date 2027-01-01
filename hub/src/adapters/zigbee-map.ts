import type { Change, Kind, Pairing, Point, Value } from '../types.ts';

/** The parts of Zigbee2MQTT's messages that Homehub uses. */
export interface ZigbeeDevice {
  ieee_address: string;
  friendly_name: string;
  type: string;
  disabled?: boolean;
  interview_state?: string;
  definition: { model?: string; vendor?: string; description?: string; exposes: Expose[] } | null;
}
export interface Expose {
  type: string;
  property?: string;
  name?: string;
  label?: string;
  endpoint?: string;
  unit?: string;
  /** Bits: 1 is reported, 2 can be set, 4 can be asked for. */
  access?: number;
  category?: string;
  value_on?: string | boolean;
  value_off?: string | boolean;
  value_min?: number;
  value_max?: number;
  values?: string[];
  features?: Expose[];
}
export interface BridgeEvent {
  type?: string;
  data?: {
    friendly_name?: string;
    ieee_address?: string;
    status?: string;
    definition?: { description?: string } | null;
  };
}

/** Follows new devices while they join. */
export function afterEvent(found: Pairing['found'], { type, data }: BridgeEvent): Pairing['found'] {
  if (!data?.ieee_address || (type !== 'device_joined' && type !== 'device_interview')) return found;
  const ref = data.ieee_address;
  const stage = data.status === 'successful' ? 'ready' : data.status === 'failed' ? 'failed' : 'joining';
  const name =
    data.definition?.description ??
    found.find((f) => f.ref === ref)?.name ??
    (data.friendly_name === ref ? 'New device' : (data.friendly_name ?? 'New device'));
  return [...found.filter((f) => f.ref !== ref), { ref, name, stage }];
}

/** How one point is read from a device's message, and set. */
interface Wire {
  ref: string;
  kind: Kind;
  name: string;
  unit?: string;
  can?: Point['can'];
  read(message: Record<string, unknown>): Record<string, Value>;
  write?(set: Change): Record<string, unknown>;
}

const SENSORS: Record<string, Kind> = {
  temperature: 'temperature',
  humidity: 'humidity',
  illuminance: 'illuminance',
  illuminance_lux: 'illuminance',
  power: 'power',
  battery: 'battery',
};
const BINARY: Record<string, Kind> = {
  occupancy: 'motion',
  presence: 'motion',
  motion: 'motion',
  contact: 'contact',
  water_leak: 'leak',
};
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
const clean = (state: Record<string, Value | undefined>) =>
  Object.fromEntries(Object.entries(state).filter((e): e is [string, Value] => e[1] !== undefined));
const title = (name: string) => `${name.charAt(0).toUpperCase()}${name.slice(1).replaceAll('_', ' ')}`;

/** Zigbee gives the colour as a place on the CIE chart. Screens need red, green and blue. */
function xyToHex({ x, y }: { x?: unknown; y?: unknown }): string | undefined {
  if (typeof x !== 'number' || typeof y !== 'number' || y === 0) return undefined;
  const [X, Z] = [x / y, (1 - x - y) / y];
  const rgb = [
    X * 1.656492 - 0.354851 - Z * 0.255038,
    -X * 0.707196 + 1.655397 + Z * 0.036152,
    X * 0.051713 - 0.121364 + Z * 1.01153,
  ].map((c) => Math.max(0, c));
  const most = Math.max(...rgb, 1);
  return `#${rgb
    .map((c) => c / most)
    .map((c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055))
    .map((c) =>
      Math.round(Math.min(1, c) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

export function wiresOf(device: ZigbeeDevice): Wire[] {
  const wires: Wire[] = [];
  for (const e of device.definition?.exposes ?? []) {
    const part = (name: string) => e.features?.find((f) => f.name === name);
    const prop = (name: string) => part(name)?.property ?? name;
    const suffix = e.endpoint ? ` ${e.endpoint}` : '';
    const state = part('state');
    const onValue = state?.value_on ?? 'ON';
    const offValue = state?.value_off ?? 'OFF';
    const isOn = (m: Record<string, unknown>) =>
      m[prop('state')] === undefined ? undefined : m[prop('state')] === onValue;
    const power = (set: Change) =>
      set.on === undefined ? {} : { [prop('state')]: set.on ? onValue : offValue };
    switch (e.type) {
      case 'light': {
        const top = part('brightness')?.value_max ?? 254;
        const temp = part('color_temp');
        const color = part('color_xy') ?? part('color_hs');
        wires.push({
          ref: prop('state'),
          kind: 'light',
          name: `Light${suffix}`,
          can: {
            ...(temp && {
              kelvin: [
                Math.round(1e6 / (temp.value_max ?? 454)),
                Math.round(1e6 / (temp.value_min ?? 153)),
              ] as [number, number],
            }),
            ...(color && { color: true }),
          },
          read: (m) => {
            const level = num(m[prop('brightness')]);
            const mired = num(m[prop('color_temp')]);
            const colored = m.color_mode === 'xy' || m.color_mode === 'hs';
            return clean({
              on: isOn(m),
              level: level === undefined ? undefined : Math.round((level / top) * 100),
              kelvin: mired && !colored ? Math.round(1e6 / mired) : undefined,
              color: colored && typeof m.color === 'object' && m.color ? xyToHex(m.color) : undefined,
            });
          },
          write: (set) => ({
            ...power(set.level === undefined ? set : { on: set.level > 0 }),
            ...(set.level && { [prop('brightness')]: Math.max(1, Math.round((set.level / 100) * top)) }),
            ...(set.kelvin && { [prop('color_temp')]: Math.round(1e6 / set.kelvin) }),
            ...(set.color && { color: { hex: set.color } }),
          }),
        });
        break;
      }
      case 'switch':
        wires.push({
          ref: prop('state'),
          kind: 'switch',
          name: `Switch${suffix}`,
          read: (m) => clean({ on: isOn(m) }),
          write: power,
        });
        break;
      case 'lock':
        wires.push({
          ref: prop('state'),
          kind: 'lock',
          name: 'Lock',
          read: (m) =>
            clean({ locked: m[prop('state')] === undefined ? undefined : m[prop('state')] === 'LOCK' }),
          write: (set) => ({ [prop('state')]: set.locked ? 'LOCK' : 'UNLOCK' }),
        });
        break;
      case 'cover':
        wires.push({
          ref: part('position') ? prop('position') : prop('state'),
          kind: 'cover',
          name: 'Cover',
          read: (m) =>
            clean({
              level: num(m[prop('position')]) ?? { OPEN: 100, CLOSE: 0 }[String(m[prop('state')])],
            }),
          write: (set) =>
            part('position')
              ? { [prop('position')]: set.level }
              : { [prop('state')]: (set.level ?? 0) > 0 ? 'OPEN' : 'CLOSE' },
        });
        break;
      case 'climate': {
        const wanted = ['occupied_heating_setpoint', 'current_heating_setpoint'].find(part);
        const mode = part('system_mode');
        wires.push({
          ref: 'climate',
          kind: 'climate',
          name: 'Heating',
          ...(mode?.values && { can: { modes: mode.values } }),
          read: (m) =>
            clean({
              current: num(m[prop('local_temperature')]),
              target: wanted ? num(m[prop(wanted)]) : undefined,
              mode: typeof m[prop('system_mode')] === 'string' ? String(m[prop('system_mode')]) : undefined,
            }),
          write: (set) => ({
            ...(set.target !== undefined && wanted && { [prop(wanted)]: set.target }),
            ...(set.mode !== undefined && { [prop('system_mode')]: set.mode }),
          }),
        });
        break;
      }
      default: {
        const key = e.property;
        // Settings and diagnostics of the device itself are noise, except the battery.
        if (!key || (e.category && e.name !== 'battery') || key === 'linkquality') break;
        if (e.name === 'action') {
          wires.push({
            ref: key,
            kind: 'button',
            name: 'Button',
            read: (m) => clean({ value: m[key] ? String(m[key]) : undefined }),
          });
        } else if (e.type === 'binary') {
          const kind = BINARY[e.name ?? ''] ?? 'other';
          const on = e.value_on ?? true;
          wires.push({
            ref: key,
            kind,
            name: e.label ?? title(key),
            // Zigbee says "contact" when a door is closed. Homehub's active means open.
            read: (m) =>
              clean({ active: m[key] === undefined ? undefined : (m[key] === on) !== (kind === 'contact') }),
          });
        } else if (e.type === 'numeric' || e.type === 'enum')
          wires.push({
            ref: key,
            kind: SENSORS[e.name ?? ''] ?? 'other',
            name: e.label ?? title(key),
            unit: e.unit,
            read: (m) => {
              const v = m[key];
              return clean({ value: typeof v === 'number' || typeof v === 'string' ? v : undefined });
            },
          });
      }
    }
  }
  return wires;
}
