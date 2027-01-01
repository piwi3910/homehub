import mqtt from 'mqtt';
import type { AdapterMessage, Command, DeviceReport, Pairing, Point } from '../types.ts';
import type { Adapter } from './adapter.ts';
import { NOT_A_STATE, zigbeeBridge } from './zigbee-bridge.ts';
import { afterEvent, type BridgeEvent, wiresOf, type ZigbeeDevice } from './zigbee-map.ts';

/** Zigbee without Home Assistant in between: Homehub talks to Zigbee2MQTT over MQTT. */
export function zigbee2mqtt(options: {
  id: string;
  url: string;
  user?: string;
  password?: string;
  topic?: string;
  /** Left out or false: this adapter cannot send a single command. */
  control?: boolean;
}): Adapter {
  const base = options.topic || 'zigbee2mqtt';
  let client: mqtt.MqttClient | null = null;
  let report: (message: AdapterMessage) => void = () => {};
  let devices = new Map<string, ZigbeeDevice>();
  const known = new Map<string, DeviceReport>();
  const states = new Map<string, { message: Record<string, unknown>; heardAt: string | null }>();
  let pairing: Pairing = { until: null, found: [] };
  let pairTimer: NodeJS.Timeout | undefined;

  /** Builds what Homehub knows about a device. A point keeps its time until its own state changes. */
  function build(device: ZigbeeDevice, now: string, live: boolean): DeviceReport {
    const { message = {}, heardAt = null } = states.get(device.friendly_name) ?? {};
    const before = known.get(device.ieee_address);
    const points = wiresOf(device).map((wire): Point => {
      const state = wire.read(message);
      const old = before?.points.find((p) => p.ref === wire.ref);
      const pressed = wire.kind === 'button' && live && state.value !== undefined;
      const same = old && !pressed && JSON.stringify(old.state) === JSON.stringify(state);
      return {
        ref: wire.ref,
        kind: wire.kind,
        name: wire.name,
        unit: wire.unit,
        ...(wire.can && Object.keys(wire.can).length && { can: wire.can }),
        state: wire.kind === 'button' && !pressed ? (old?.state ?? {}) : state,
        known: wire.kind === 'button' || Object.keys(state).length > 0,
        changedAt: same || (wire.kind === 'button' && !pressed) ? (old?.changedAt ?? now) : now,
      };
    });
    const made: DeviceReport = {
      ref: device.ieee_address,
      name:
        device.friendly_name === device.ieee_address
          ? (device.definition?.description ?? 'New Zigbee device')
          : device.friendly_name,
      room: null,
      heardAt,
      noticesLoss: false,
      points,
    };
    known.set(made.ref, made);
    return made;
  }

  function onMessage(topic: string, payload: Buffer, retained: boolean) {
    const name = topic.slice(base.length + 1);
    const text = payload.toString();
    const now = new Date().toISOString();
    bridge.hear(name, text, retained);
    if (name === 'bridge/devices') {
      const list = (JSON.parse(text) as ZigbeeDevice[]).filter(
        (d) => d.type !== 'Coordinator' && !d.disabled,
      );
      devices = new Map(list.map((d) => [d.friendly_name, d]));
      const ready = list.filter((d) => d.definition && wiresOf(d).length);
      report({ type: 'devices', devices: ready.map((d) => build(d, now, false)) });
      report({ type: 'present', refs: ready.map((d) => d.ieee_address) });
    } else if (name === 'bridge/state') {
      const up = text.includes('online');
      report({ type: 'link', up, ...(!up && { detail: 'Zigbee2MQTT is not running' }) });
    } else if (name === 'bridge/event' && !retained) {
      if (!pairing.until) return;
      pairing = { ...pairing, found: afterEvent(pairing.found, JSON.parse(text) as BridgeEvent) };
      report({ type: 'pairing', pairing });
    } else if (!name.startsWith('bridge/') && !NOT_A_STATE.test(name) && text.startsWith('{')) {
      const message: unknown = JSON.parse(text);
      if (typeof message !== 'object' || message === null) return;
      const before = states.get(name);
      // A retained message repeats the last state. It does not mean that the device spoke just now.
      states.set(name, {
        message: { ...before?.message, action: undefined, ...message },
        heardAt: retained ? (before?.heardAt ?? null) : now,
      });
      const device = devices.get(name);
      if (device?.definition) report({ type: 'devices', devices: [build(device, now, !retained)] });
    }
  }

  const publish = (topic: string, message: object) => {
    if (!client?.connected) throw new Error('The MQTT server is not reachable');
    return client.publishAsync(`${base}/${topic}`, JSON.stringify(message), { qos: 1 });
  };

  const bridge = zigbeeBridge({
    ...(options.control === true && { send: async (topic, message) => publish(topic, message) }),
    log: (level, text) => report({ type: 'log', level, text }),
  });

  return {
    id: options.id,
    zigbee: bridge,

    async start(send) {
      report = send;
      client = mqtt.connect(options.url, {
        username: options.user || undefined,
        password: options.password || undefined,
        connectTimeout: 10_000,
        reconnectPeriod: 5_000,
      });
      const open = client;
      open.on('message', (topic, payload, packet) => {
        try {
          onMessage(topic, payload, packet.retain);
        } catch {
          console.warn('Skipped a Zigbee message Homehub could not read');
        }
      });
      open.on('error', (error) => report({ type: 'link', up: false, detail: `MQTT: ${error.message}` }));
      open.on('close', () => report({ type: 'link', up: false, detail: 'The MQTT server is not reachable' }));
      open.on('connect', () => void open.subscribeAsync(`${base}/#`).catch(() => {}));
    },

    ...(options.control === true && {
      async execute({ ref, point, set }: Command) {
        const device = [...devices.values()].find((d) => d.ieee_address === ref);
        const wire = device && wiresOf(device).find((w) => w.ref === point);
        if (!device || !wire?.write) throw new Error('This device cannot do that');
        await publish(`${device.friendly_name}/set`, wire.write(set));
      },
      async pair(seconds: number) {
        clearTimeout(pairTimer);
        await publish('bridge/request/permit_join', { time: seconds });
        pairing = {
          until: seconds ? new Date(Date.now() + seconds * 1000).toISOString() : null,
          found: seconds ? [] : pairing.found,
        };
        report({ type: 'pairing', pairing });
        if (seconds)
          pairTimer = setTimeout(() => {
            pairing = { ...pairing, until: null };
            report({ type: 'pairing', pairing });
          }, seconds * 1000);
      },
    }),

    async stop() {
      clearTimeout(pairTimer);
      bridge.stop();
      report = () => {};
      await client?.endAsync(true);
    },
  };
}
