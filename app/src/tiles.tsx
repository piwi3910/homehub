import {
  Activity,
  BatteryLow,
  BatteryMedium,
  BellRing,
  Blinds,
  CircleDot,
  CircleHelp,
  DoorClosed,
  DoorOpen,
  Droplet,
  Droplets,
  Fan,
  Lightbulb,
  Lock,
  LockOpen,
  type LucideIcon,
  PersonStanding,
  Plug,
  Power,
  Radio,
  Shield,
  Sun,
  Thermometer,
  ToggleRight,
  Tv,
  Warehouse,
  Waves,
  Zap,
} from 'lucide-react';
import { isLight } from '../../hub/src/kinds.ts';
import type { Target } from '../../hub/src/config.ts';
import { pointName } from '../../hub/src/sentences.ts';
import type { Change, Device, Kind, Point } from '../../hub/src/types.ts';
import { Controls } from './Controls.tsx';
import type { Ready } from './hub.ts';
import { alarming, reading } from './words.ts';

/** The colour of a kind of thing when it is on, open or active. Everything at rest is grey. */
export type Hue = 'amber' | 'mint' | 'sky' | 'orange' | 'purple' | 'red' | 'grey';

const HUES: Partial<Record<Kind, Hue>> = {
  light: 'amber',
  switch: 'mint',
  fan: 'sky',
  climate: 'orange',
  cover: 'purple',
  garage: 'red',
  lock: 'mint',
  alarm: 'mint',
  valve: 'sky',
  media: 'purple',
  motion: 'sky',
  contact: 'orange',
  leak: 'red',
  temperature: 'orange',
  humidity: 'sky',
  illuminance: 'amber',
  power: 'amber',
  battery: 'mint',
};

export function iconFor(point: Point): LucideIcon {
  const { active, locked, level, value } = point.state;
  switch (point.kind) {
    case 'light':
      return Lightbulb;
    case 'switch':
      return point.powers ? Lightbulb : Plug;
    case 'fan':
      return Fan;
    case 'button':
      return Radio;
    case 'climate':
    case 'temperature':
      return Thermometer;
    case 'cover':
      return Blinds;
    case 'garage':
      return Warehouse;
    case 'lock':
      return locked === false ? LockOpen : Lock;
    case 'alarm':
      return Shield;
    case 'valve':
      return Waves;
    case 'media':
      return Tv;
    case 'motion':
      return PersonStanding;
    case 'contact':
      return active ? DoorOpen : DoorClosed;
    case 'leak':
      return Droplet;
    case 'humidity':
      return Droplets;
    case 'illuminance':
      return Sun;
    case 'power':
      return Zap;
    case 'battery':
      return typeof value === 'number' && value <= 20 ? BatteryLow : BatteryMedium;
  }
  if (typeof point.state.on === 'boolean') return Power;
  if (typeof active === 'boolean') return active ? BellRing : CircleDot;
  return level === undefined ? Activity : ToggleRight;
}

/** Whether it is doing something worth a colour. */
function lively(point: Point): boolean {
  const { on, active, level, locked, playing, mode, value } = point.state;
  switch (point.kind) {
    case 'cover':
    case 'garage':
      return typeof level === 'number' && level > 0;
    case 'lock':
      return true;
    case 'media':
      return playing === true || on === true;
    case 'climate':
      return mode !== 'off' && (point.state.target !== undefined || point.state.current !== undefined);
    case 'temperature':
    case 'humidity':
    case 'illuminance':
      return true;
    case 'power':
      return typeof value === 'number' && value > 0;
    case 'battery':
      return typeof value === 'number';
  }
  return on === true || active === true || locked === false;
}

export function hueOf(point: Point, device: Pick<Device, 'doubt'>): Hue {
  if (device.doubt || !point.known) return 'grey';
  if (alarming(point, device)) return 'red';
  if (point.kind === 'battery' && typeof point.state.value === 'number' && point.state.value <= 15)
    return 'red';
  if (!lively(point)) return 'grey';
  return isLight(point) ? 'amber' : (HUES[point.kind] ?? 'mint');
}

/** What one tap on the icon does. Null when a tap should not change anything by accident. */
export function tap(point: Point): Change | null {
  const { on, level, playing } = point.state;
  switch (point.kind) {
    case 'light':
    case 'switch':
    case 'fan':
      return typeof on === 'boolean' ? { on: !on } : null;
    case 'cover':
      return typeof level === 'number' ? { level: level > 0 ? 0 : 100 } : null;
    case 'media':
      return typeof playing === 'boolean' ? { playing: !playing } : null;
    default:
      return null;
  }
}

export const Chip = ({ icon: Icon, hue }: { icon: LucideIcon; hue: Hue }) => (
  <span className={`chip hue-${hue}`}>
    <Icon size={17} aria-hidden />
  </span>
);

/** One thing in the house: its state in colour, one tap to switch it, and its page behind the name. */
export function Tile({
  hub,
  device,
  point,
  title,
  bare,
}: {
  hub: Ready;
  device: Device;
  point: Point;
  title?: string;
  /** Without its own frame, for a card that has one. */
  bare?: boolean;
}) {
  // A wall switch with buttons for several rooms is split, and its name depends on all its buttons.
  const whole = hub.house.devices.find((d) => d.id === device.id) ?? device;
  const name = title || pointName(whole, point);
  const unknown = !!device.doubt || !point.known;
  const hue = hueOf(point, device);
  const set = !unknown && device.canAct ? tap(point) : null;
  const Icon = unknown ? CircleHelp : iconFor(point);
  const { on, level } = point.state;
  const slides =
    !unknown && device.canAct && typeof level === 'number' && (point.kind === 'cover' || on === true);
  return (
    <div className={`thing hue-${hue}${bare ? ' thing--bare' : ''}${unknown ? ' thing--unknown' : ''}`}>
      {set ? (
        <button
          type="button"
          className="chip chip--tap"
          aria-label={`${name}: ${reading(point, device)}. ${set.on === undefined ? 'Change' : set.on ? 'Turn on' : 'Turn off'}`}
          aria-pressed={typeof on === 'boolean' ? on : undefined}
          onClick={() => hub.send({ type: 'change', deviceId: device.id, point: point.ref, set })}
        >
          <Icon size={17} aria-hidden />
        </button>
      ) : (
        <span className="chip">
          <Icon size={17} aria-hidden />
        </span>
      )}
      <a className="thing__text" href={`#/device/${device.id}`}>
        <span className="thing__name">{name}</span>
        <span className="thing__state">{unknown ? 'Unknown' : reading(point, device)}</span>
      </a>
      {['climate', 'lock', 'garage'].includes(point.kind) && (
        <Controls device={device} point={point} send={hub.send} />
      )}
      {slides && <Controls device={device} point={point} send={hub.send} slide />}
    </div>
  );
}

export interface Thing {
  device: Device;
  point: Point;
}

/** Things people operate, in the order they look for them. */
export const OPERATE: Kind[] = [
  'light',
  'switch',
  'cover',
  'climate',
  'media',
  'fan',
  'lock',
  'garage',
  'alarm',
  'valve',
];
/** What a room's head says in a few signs. */
export const SENSE: Kind[] = ['temperature', 'humidity', 'motion', 'contact', 'leak', 'illuminance'];

const order = (t: Thing) => (isLight(t.point) ? 0 : OPERATE.indexOf(t.point.kind));

/** All points of some kinds. Buttons for the same light are one light. */
export function things(devices: Device[], wanted: (point: Point) => boolean): Thing[] {
  const lights = new Set<string>();
  return devices
    .flatMap((device) => device.points.map((point) => ({ device, point })))
    .filter(({ point }) => {
      if (point.hidden || !wanted(point) || (point.powers && lights.has(point.powers))) return false;
      if (point.powers) lights.add(point.powers);
      return true;
    })
    .sort((a, b) => order(a) - order(b) || a.device.name.localeCompare(b.device.name));
}
export const targetOf = ({ device, point }: Thing): Target => ({ deviceId: device.id, point: point.ref });
