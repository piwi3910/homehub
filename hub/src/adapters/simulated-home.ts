import { Settings } from '../areas.ts';
import type {
  AdapterMessage,
  Change,
  DeviceReport,
  Kind,
  Pairing,
  Point,
  Surroundings,
  Value,
} from '../types.ts';
import type { Adapter } from './adapter.ts';
import { simulatedRef, simulatedZigbee } from './simulated-zigbee.ts';
import { zigbeeBridge } from './zigbee-bridge.ts';

const DAY = 86_400_000;

type Spec = [
  ref: string,
  name: string,
  room: string | null,
  points: [ref: string, kind: Kind, state: Record<string, Value>, unit?: string][],
  silentForDays?: number,
];

/** A made-up home. Nothing in it describes a real one. */
const HOME: Spec[] = [
  ['living-light', 'Ceiling light', 'Living room', [['light', 'light', { on: true, level: 60 }]]],
  ['living-lamp', 'Reading lamp', 'Living room', [['light', 'light', { on: false, level: 40 }]]],
  [
    'living-heat',
    'Radiator',
    'Living room',
    [['heat', 'climate', { value: 'heat', target: 21, current: 20.6 }]],
  ],
  [
    'living-sensor',
    'Room sensor',
    'Living room',
    [
      ['temperature', 'temperature', { value: 20.6 }, '°C'],
      ['illuminance', 'illuminance', { value: 310 }, 'lx'],
      ['motion', 'motion', { active: true }],
      ['battery', 'battery', { value: 84 }, '%'],
    ],
  ],
  [
    'living-tv',
    'Television',
    'Living room',
    [['player', 'media', { value: 'idle', playing: false, volume: 25 }]],
  ],
  ['living-blind', 'Blind', 'Living room', [['cover', 'cover', { level: 100 }]]],
  ['living-remote', 'Remote', 'Living room', [['action', 'button', {}]]],
  ['living-wall', 'Wall switch', 'Living room', [['switch', 'switch', { on: false }]]],
  ['kitchen-light', 'Worktop light', 'Kitchen', [['light', 'light', { on: true, level: 80 }]]],
  ['kitchen-leak', 'Sink leak sensor', 'Kitchen', [['leak', 'leak', { active: false }]], 96],
  ['kitchen-plug', 'Coffee machine', 'Kitchen', [['plug', 'switch', { on: false }]]],
  ['bedroom-light', 'Bedside light', 'Bedroom', [['light', 'light', { on: false, level: 30 }]]],
  [
    'bedroom-heat',
    'Radiator',
    'Bedroom',
    [['heat', 'climate', { value: 'heat', target: 19, current: 18.9 }]],
  ],
  ['bedroom-window', 'Window', 'Bedroom', [['contact', 'contact', { active: false }]]],
  ['bath-light', 'Mirror light', 'Bathroom', [['light', 'light', { on: false, level: 100 }]]],
  [
    'bath-sensor',
    'Room sensor',
    'Bathroom',
    [
      ['temperature', 'temperature', { value: 22.1 }, '°C'],
      ['humidity', 'humidity', { value: 58 }, '%'],
    ],
  ],
  ['hall-wall', 'Hall switch', 'Hallway', [['switch', 'switch', { on: false }]]],
  ['hall-light', 'Ceiling light', 'Hallway', [['light', 'light', { on: false, level: 50 }]]],
  [
    'hall-lock',
    'Front door',
    'Hallway',
    [
      ['lock', 'lock', { locked: true }],
      ['battery', 'battery', { value: 12 }, '%'],
    ],
  ],
  ['garage-sensor', 'Garage door sensor', 'Garage', [['contact', 'contact', { active: false }]], 41],
];

export const SIMULATED_SETTINGS = Settings.parse({
  rooms: ['Living room', 'Kitchen', 'Bedroom', 'Bathroom', 'Hallway', 'Garage'].map((name, i) => ({
    name,
    icon: ['sofa', 'cooking-pot', 'bed', 'bath', 'door-open', 'car'][i] ?? 'house',
  })),
  // One light with a button in each room.
  lightSwitches: { 'living-wall/switch': 'Wall lights', 'hall-wall/switch': 'Wall lights' },
  names: { 'hall-wall/switch': { name: 'Wall lights', room: 'Living room' } },
  areas: [
    {
      name: 'living room',
      presence: ['living-sensor/motion'],
      illuminance: 'living-sensor/illuminance',
      lights: ['living-light/light', 'living-lamp/light', 'living-wall/switch', 'hall-wall/switch'],
      fallback: { light: 'living-lamp/light', level: 40 },
    },
  ],
});

const CAN: Record<string, Point['can']> = {
  'living-lamp/light': { kelvin: [2200, 6500], color: true },
  'bedroom-light/light': { kelvin: [2200, 4000] },
  'living-heat/heat': { modes: ['heat', 'off'] },
  'bedroom-heat/heat': { modes: ['heat', 'off'] },
};
/** What turns up when someone opens the made-up home for new devices. */
const NEW: Spec[] = [
  [
    'new-plug',
    'Smart plug',
    null,
    [
      ['plug', 'switch', { on: false }],
      ['power', 'power', { value: 0 }, 'W'],
    ],
  ],
  ['new-lamp', 'Table lamp', null, [['light', 'light', { on: true, level: 60 }]]],
];

const NAMES: Partial<Record<Kind, string>> = { climate: 'Heating', contact: 'Opening', switch: 'Power' };
const named = (kind: Kind) => NAMES[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1);

export interface SimulatedHome extends Adapter {
  scenarios: { id: string; label: string }[];
  play(id: string): void;
  /** Changes a device from outside Homehub, as a person would. */
  set(ref: string, point: string, change: Record<string, Value>, changedBy?: 'automation'): void;
  isOn(ref: string): boolean;
  execute(command: { ref: string; point: string; set: Change }): Promise<void>;
  pair(seconds: number): Promise<void>;
}

/** A home to try control on, so nothing real is touched while Homehub learns to act. */
export function simulatedHome({ control = true } = {}): SimulatedHome {
  let report: (message: AdapterMessage) => void = () => {};
  let timer: NodeJS.Timeout | undefined;
  const start = Date.now();
  const bridge = zigbeeBridge({
    ...(control && { send: (topic, message) => radio.send(topic, message) }),
    log: (level, text) => report({ type: 'log', level, text }),
    refOf: simulatedRef,
  });
  const radio = simulatedZigbee(bridge.hear);
  let pairTimers: NodeJS.Timeout[] = [];
  let joined: Pairing['found'] = [];
  const make = ([ref, name, room, points, silentForDays]: Spec): [string, DeviceReport] => [
    ref,
    {
      ref,
      name,
      room,
      heardAt: new Date(start - (silentForDays ?? 0) * DAY).toISOString(),
      noticesLoss: false,
      points: points.map(([pointRef, kind, state, unit]): Point => ({
        ref: pointRef,
        kind,
        name: named(kind),
        unit,
        ...(CAN[`${ref}/${pointRef}`] && { can: CAN[`${ref}/${pointRef}`] }),
        state,
        known: true,
        changedAt: new Date(start - (silentForDays ?? 0) * DAY).toISOString(),
      })),
    },
  ];
  const devices = new Map<string, DeviceReport>(HOME.map(make));
  const silent = new Set(HOME.filter((d) => d[4]).map((d) => d[0]));
  let surroundings: Surroundings = {
    people: [
      { ref: 'alex', name: 'Alex', home: true },
      { ref: 'sam', name: 'Sam', home: true },
    ],
    sun: 'up',
    sunrise: new Date(new Date(start).setHours(24 + 7, 48, 0, 0)).toISOString(),
    sunset: new Date(new Date(start).setHours(17, 12, 0, 0)).toISOString(),
    weather: { condition: 'partly cloudy', temperature: 9 },
  };

  function set(ref: string, pointRef: string, change: Record<string, Value>, changedBy?: 'automation') {
    const device = devices.get(ref);
    if (!device?.points.some((p) => p.ref === pointRef))
      throw new Error(`No ${ref}/${pointRef} in this home`);
    const now = new Date().toISOString();
    const next = {
      ...device,
      heardAt: now,
      points: device.points.map((p) =>
        p.ref === pointRef ? { ...p, state: { ...p.state, ...change }, changedAt: now, changedBy } : p,
      ),
    };
    devices.set(ref, next);
    report({ type: 'devices', devices: [next] });
  }

  function around(change: Partial<Surroundings>) {
    surroundings = { ...surroundings, ...change };
    report({ type: 'surroundings', surroundings });
  }

  const everyone = (home: boolean) => surroundings.people.map((p) => ({ ...p, home }));

  const plays: Record<string, { label: string; run: () => void }> = {
    clouds: {
      label: 'Clouds roll in',
      run: () => {
        set('living-sensor', 'motion', { active: true });
        set('living-sensor', 'illuminance', { value: 70 });
      },
    },
    sun: { label: 'Sun comes out', run: () => set('living-sensor', 'illuminance', { value: 640 }) },
    window: { label: 'Bedroom window opens', run: () => set('bedroom-window', 'contact', { active: true }) },
    'window-close': {
      label: 'Bedroom window closes',
      run: () => set('bedroom-window', 'contact', { active: false }),
    },
    'dark-empty': {
      label: 'Dark, empty living room',
      run: () => {
        set('living-light', 'light', { on: false });
        set('living-sensor', 'illuminance', { value: 4 });
        set('living-sensor', 'motion', { active: false });
      },
    },
    'walk-in': {
      label: 'Someone walks into the living room',
      run: () => set('living-sensor', 'motion', { active: true }),
    },
    remote: {
      label: 'Press the remote',
      run: () => set('living-remote', 'action', { value: 'single' }),
    },
    unlocked: {
      label: 'Front door is left unlocked',
      run: () => set('hall-lock', 'lock', { locked: false }),
    },
    leave: {
      label: 'Everyone leaves',
      run: () => {
        set('living-sensor', 'motion', { active: false });
        around({ people: everyone(false) });
      },
    },
    return: { label: 'Someone comes home', run: () => around({ people: everyone(true) }) },
    night: {
      label: 'Night falls',
      run: () => {
        set('living-sensor', 'illuminance', { value: 4 });
        around({ sun: 'down' });
      },
    },
  };

  return {
    id: 'simulated-home',
    zigbee: bridge,
    scenarios: Object.entries(plays).map(([id, { label }]) => ({ id, label })),
    play(id) {
      plays[id]?.run();
    },
    set,
    isOn: (ref) => devices.get(ref)?.points[0]?.state.on === true,
    async start(send) {
      report = send;
      report({ type: 'devices', devices: [...devices.values()] });
      report({ type: 'present', refs: [...devices.keys()] });
      report({ type: 'surroundings', surroundings });
      report({ type: 'link', up: true });
      radio.start();
      // Working devices check in, as real ones do. The silent ones stay silent.
      timer = setInterval(() => {
        const now = new Date().toISOString();
        for (const [ref, d] of devices) if (!silent.has(ref)) devices.set(ref, { ...d, heardAt: now });
        report({ type: 'devices', devices: [...devices.values()] });
      }, 60_000);
    },
    async execute({ ref, point, set: change }) {
      if (silent.has(ref)) throw new Error('The device did not answer');
      const isLight = devices.get(ref)?.points.find((p) => p.ref === point)?.kind === 'light';
      const lit =
        isLight && change.on === undefined ? { on: change.level === undefined || change.level > 0 } : {};
      set(ref, point, { ...lit, ...change });
    },
    async pair(seconds) {
      for (const t of pairTimers) clearTimeout(t);
      pairTimers = [];
      const next = NEW.find(([ref]) => !devices.has(ref));
      const until = new Date(Date.now() + seconds * 1000).toISOString();
      if (seconds) joined = [];
      // What just joined stays on the screen after the search ends, because it still needs a name and a room.
      report({ type: 'pairing', pairing: { until: seconds ? until : null, found: joined } });
      if (!seconds) return;
      const close = () => report({ type: 'pairing', pairing: { until: null, found: joined } });
      pairTimers.push(setTimeout(close, seconds * 1000));
      if (!next) return;
      const [ref, name] = next;
      const say = (stage: 'joining' | 'ready') => {
        joined = [{ ref, name, stage }];
        report({ type: 'pairing', pairing: { until, found: joined } });
      };
      pairTimers.push(
        setTimeout(() => say('joining'), 1500),
        setTimeout(() => {
          const [, device] = make(next);
          devices.set(ref, { ...device, heardAt: new Date().toISOString() });
          report({ type: 'devices', devices: [...devices.values()] });
          report({ type: 'present', refs: [...devices.keys()] });
          say('ready');
        }, 3500),
      );
    },
    /** As if some of its devices came through another system, like in a real home. */
    async carries() {
      return [
        { domain: 'hue', title: 'Philips Hue', devices: 6 },
        { domain: 'sonos', title: 'Sonos', devices: 2 },
        { domain: 'wled', title: 'WLED', devices: 1 },
      ];
    },

    async stop() {
      for (const t of pairTimers) clearTimeout(t);
      clearInterval(timer);
      radio.stop();
      bridge.stop();
    },
  };
}
