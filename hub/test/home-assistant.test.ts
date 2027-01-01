import { once } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { homeAssistant } from '../src/adapters/home-assistant.ts';
import type { HaDevice, HaEntity, HaState } from '../src/adapters/home-assistant-map.ts';
import { House } from '../src/house.ts';
import type { AdapterMessage } from '../src/types.ts';
import { until } from './nats.ts';

// A made-up Home Assistant.
const OLD = '2026-01-01T00:00:00+00:00';
const state = (entity_id: string, value: string, attributes = {}): HaState => ({
  entity_id,
  state: value,
  attributes,
  last_changed: OLD,
  last_updated: OLD,
  last_reported: OLD,
});
const entity = (entity_id: string, device_id: string | null, extra = {}): HaEntity => ({
  entity_id,
  device_id,
  area_id: null,
  platform: 'x',
  disabled_by: null,
  hidden_by: null,
  entity_category: null,
  ...extra,
});
const device = (id: string, name: string, extra = {}): HaDevice => ({
  id,
  name,
  name_by_user: null,
  area_id: null,
  entry_type: null,
  disabled_by: null,
  identifiers: [['x', id]],
  ...extra,
});

const answers: Record<string, unknown> = {
  get_states: [
    state('light.desk', 'on', { friendly_name: 'Desk lamp', brightness: 128 }),
    state('binary_sensor.shed_leak', 'off', {
      friendly_name: 'Shed leak Moisture',
      device_class: 'moisture',
    }),
    state('sensor.shed_signal', '80'),
    state('climate.attic', 'heat', { temperature: 20, current_temperature: 19.5 }),
    state('switch.lost', 'unavailable'),
    state('person.robin', 'not_home', { friendly_name: 'Robin' }),
    state('sun.sun', 'below_horizon'),
  ],
  'config/device_registry/list': [
    device('lamp', 'Desk lamp', { area_id: 'study' }),
    device('leak', 'Shed-leak', { identifiers: [['mqtt', 'zigbee2mqtt_0x01']] }),
    device('attic', 'Attic heating'),
    device('lost', 'Lost plug'),
    device('service', 'Some service', { entry_type: 'service' }),
  ],
  'config/entity_registry/list': [
    entity('light.desk', 'lamp'),
    entity('binary_sensor.shed_leak', 'leak'),
    entity('sensor.shed_signal', 'leak', { entity_category: 'diagnostic' }),
    entity('climate.attic', 'attic'),
    entity('switch.lost', 'lost'),
    entity('light.desk', 'service'),
  ],
  'config/area_registry/list': [
    { area_id: 'study', name: 'Study' },
    { area_id: 'shed', name: 'Shed' },
  ],
  subscribe_events: null,
  'mqtt/subscribe': null,
};

async function fakeHomeAssistant(token = 'good') {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  const requests: { id: number; type: string }[] = [];
  const emit = (type: string, event: unknown) => {
    const id = requests.findLast((r) => r.type === type)?.id;
    for (const ws of server.clients) ws.send(JSON.stringify({ id, type: 'event', event }));
  };
  server.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'auth_required' }));
    ws.on('message', (data) => {
      const m = JSON.parse(String(data));
      if (m.type === 'auth')
        return ws.send(JSON.stringify({ type: m.access_token === token ? 'auth_ok' : 'auth_invalid' }));
      requests.push(m);
      ws.send(JSON.stringify({ id: m.id, type: 'result', success: true, result: answers[m.type] }));
    });
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return { url: `http://127.0.0.1:${port}`, requests, emit, server };
}

const open: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

async function connected(token = 'good', control = false) {
  const ha = await fakeHomeAssistant();
  const adapter = homeAssistant({ url: ha.url, token, control });
  const house = new House();
  house.addLink(adapter.id, adapter.execute ? 'all' : 'watch');
  const messages: AdapterMessage[] = [];
  open.push(
    () => adapter.stop(),
    () => ha.server.close(),
  );
  await adapter.start((m) => {
    messages.push(m);
    house.apply(adapter.id, m);
  });
  const named = (name: string) => house.snapshot().devices.find((d) => d.name === name);
  return { ha, house, named, messages, adapter };
}

describe('Home Assistant', () => {
  it('builds the house from what Home Assistant knows', async () => {
    const { house, named } = await connected();
    expect(house.snapshot().devices.map((d) => d.name)).toEqual([
      'Attic heating',
      'Desk lamp',
      'Lost plug',
      'Shed-leak',
    ]);
    expect(named('Desk lamp')).toMatchObject({
      room: 'Study',
      doubt: null,
      points: [{ kind: 'light', state: { on: true, level: 50 } }],
    });
    expect(named('Attic heating')?.points[0]?.state).toEqual({
      mode: 'heat',
      value: 'heat',
      target: 20,
      current: 19.5,
    });
    expect(named('Lost plug')?.doubt).toBe('offline');
    expect(named('Shed-leak')).toMatchObject({ room: 'Shed', points: [{ kind: 'leak' }] });
    expect(house.snapshot()).toMatchObject({ people: [{ name: 'Robin', home: false }], sun: 'down' });
  });

  it('believes a Zigbee device only once it hears it, not on stored messages', async () => {
    const { ha, named } = await connected();
    expect(named('Shed-leak')?.doubt).toBe('not-heard-yet');
    const mqtt = (topic: string, payload: unknown, retain = false) =>
      ha.emit('mqtt/subscribe', { topic: `zigbee2mqtt/${topic}`, payload: JSON.stringify(payload), retain });
    mqtt('bridge/devices', [{ friendly_name: 'shed/leak', ieee_address: '0x01' }], true);
    mqtt('shed/leak', { water_leak: false }, true);
    mqtt('bridge/health', { devices: { '0x01': { messages: 7 } } });
    mqtt('bridge/health', { devices: { '0x01': { messages: 7 } } });
    ha.emit('subscribe_events', { data: { entity_id: 'light.desk', new_state: state('light.desk', 'off') } });
    await until(() => named('Desk lamp')?.points[0]?.state.on === false);
    expect(named('Shed-leak')?.doubt).toBe('not-heard-yet');
    mqtt('shed/leak', { water_leak: false });
    await until(() => named('Shed-leak')?.doubt === null);
  });

  it('knows what an automation changed, and what a person did', async () => {
    const { ha, named } = await connected();
    const change = (id: string, value: string, context: HaState['context']) =>
      ha.emit('subscribe_events', { data: { entity_id: id, new_state: { ...state(id, value), context } } });
    const by = () => named('Desk lamp')?.points[0]?.changedBy;
    change('automation.evening', 'on', { id: 'run-1', parent_id: 'x' });
    change('light.desk', 'off', { id: 'run-1', parent_id: 'x' });
    await until(() => named('Desk lamp')?.points[0]?.state.on === false);
    expect(by()).toBe('automation');
    change('light.desk', 'on', { id: 'phone', parent_id: null });
    await until(() => named('Desk lamp')?.points[0]?.state.on === true);
    expect(by()).toBeUndefined();
    change('light.desk', 'off', { id: 'scene', parent_id: 'run-1' });
    await until(() => by() === 'automation');
  });

  it('hears a Zigbee device that only repeats itself, through the message count', async () => {
    const { ha, named } = await connected();
    for (const messages of [7, 8])
      ha.emit('mqtt/subscribe', {
        topic: 'zigbee2mqtt/bridge/health',
        payload: JSON.stringify({ devices: { '0x01': { messages } } }),
        retain: false,
      });
    await until(() => named('Shed-leak')?.doubt === null);
  });

  it('ignores the old states Zigbee2MQTT repeats after it starts', async () => {
    const { ha, named } = await connected();
    const mqtt = (topic: string, payload: string) =>
      ha.emit('mqtt/subscribe', { topic: `zigbee2mqtt/${topic}`, payload, retain: false });
    mqtt('bridge/devices', JSON.stringify([{ friendly_name: 'leak', ieee_address: '0x01' }]));
    mqtt('bridge/state', '{"state":"offline"}');
    mqtt('leak', '{}');
    mqtt('bridge/state', '{"state":"online"}');
    mqtt('leak', '{}');
    ha.emit('subscribe_events', { data: { entity_id: 'light.desk', new_state: state('light.desk', 'off') } });
    await until(() => named('Desk lamp')?.points[0]?.state.on === false);
    expect(named('Shed-leak')?.doubt).toBe('not-heard-yet');
  });

  it('only ever sends requests that read, and offers no way to act', async () => {
    const { ha, house, adapter } = await connected();
    expect(adapter.execute).toBeUndefined();
    expect(house.snapshot().devices.every((d) => !d.canAct)).toBe(true);
    expect(new Set(ha.requests.map((r) => r.type))).toEqual(
      new Set([
        'subscribe_events',
        'config/device_registry/list',
        'config/entity_registry/list',
        'config/area_registry/list',
        'get_states',
        'mqtt/subscribe',
      ]),
    );
  });

  it('says so when the token is refused', async () => {
    const { messages } = await connected('bad');
    expect(messages).toEqual([
      { type: 'link', up: false, detail: 'Home Assistant refused the access token' },
    ]);
  });

  it('makes the house unknown when Home Assistant goes away', async () => {
    const { ha, house } = await connected();
    for (const ws of ha.server.clients) ws.terminate();
    await until(() => house.snapshot().devices.every((d) => d.doubt === 'link-down'));
  });
});

describe('Home Assistant, once an owner allows control', () => {
  it('sends one service call per change, and can open Zigbee for new devices', async () => {
    const { ha, adapter, messages } = await connected('good', true);
    await adapter.execute?.({ ref: 'lamp', point: 'light.desk', set: { level: 40 } });
    await adapter.execute?.({ ref: 'attic', point: 'climate.attic', set: { target: 21 } });
    await adapter.pair?.(60);
    const calls = ha.requests.filter((r) => r.type === 'call_service');
    expect(calls).toMatchObject([
      {
        domain: 'light',
        service: 'turn_on',
        service_data: { brightness_pct: 40 },
        target: { entity_id: 'light.desk' },
      },
      { domain: 'climate', service: 'set_temperature', service_data: { temperature: 21 } },
      { domain: 'mqtt', service: 'publish', service_data: { payload: '{"time":60}' } },
    ]);
    const event = (data: object) =>
      ha.emit('mqtt/subscribe', {
        topic: 'zigbee2mqtt/bridge/event',
        payload: JSON.stringify(data),
        retain: false,
      });
    event({ type: 'device_joined', data: { friendly_name: '0x9', ieee_address: '0x9' } });
    event({
      type: 'device_interview',
      data: {
        friendly_name: '0x9',
        ieee_address: '0x9',
        status: 'successful',
        definition: { description: 'Plug' },
      },
    });
    await until(() =>
      messages.some(
        (m) =>
          m.type === 'pairing' && m.pairing.found[0]?.stage === 'ready' && m.pairing.found[0].name === 'Plug',
      ),
    );
  });
});
