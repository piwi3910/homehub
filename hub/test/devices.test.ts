import { createServer } from 'node:http';
import { type AddressInfo, createServer as createTcp } from 'node:net';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { afterEach, expect, it } from 'vitest';
import type { Adapter } from '../src/adapters/adapter.ts';
import { shelly } from '../src/adapters/shelly.ts';
import { zigbee2mqtt } from '../src/adapters/zigbee2mqtt.ts';
import { House } from '../src/house.ts';
import type { Pairing } from '../src/types.ts';
import { until } from './nats.ts';

const open: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

async function follow(adapter: Adapter) {
  const house = new House();
  house.addLink(adapter.id, adapter.execute ? 'all' : 'watch');
  const pairings: Pairing[] = [];
  open.push(() => adapter.stop());
  await adapter.start((m) => {
    if (m.type === 'pairing') pairings.push(m.pairing);
    house.apply(adapter.id, m);
  });
  const point = (name: string, kind: string) =>
    house
      .snapshot()
      .devices.find((d) => d.name === name)
      ?.points.find((p) => p.kind === kind);
  return { house, pairings, point };
}

const EXPOSES = {
  lamp: [
    {
      type: 'light',
      features: [
        { name: 'state', property: 'state', value_on: 'ON', value_off: 'OFF' },
        { name: 'brightness', property: 'brightness', value_max: 254 },
        { name: 'color_temp', property: 'color_temp', value_min: 153, value_max: 454 },
      ],
    },
    { type: 'numeric', name: 'linkquality', property: 'linkquality' },
  ],
  door: [
    { type: 'binary', name: 'contact', property: 'contact', value_on: false, value_off: true },
    { type: 'enum', name: 'action', property: 'action', values: ['single'] },
  ],
};
const device = (name: string, exposes: object[]) => ({
  ieee_address: `0x${name}`,
  friendly_name: name,
  type: 'EndDevice',
  definition: { description: name, exposes },
});

it('runs Zigbee devices without Home Assistant', async () => {
  const broker = await Aedes.createBroker();
  const server = createTcp(broker.handle).listen(0, '127.0.0.1');
  await until(() => server.listening);
  open.push(
    () => server.close(),
    () => new Promise<void>((resolve) => broker.close(() => resolve())),
  );
  const url = `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const z2m = await mqtt.connectAsync(url);
  open.push(() => z2m.endAsync(true));
  const heard: [string, unknown][] = [];
  z2m.on('message', (topic, payload) => heard.push([topic, JSON.parse(String(payload))]));
  await z2m.subscribeAsync(['zigbee2mqtt/+/set', 'zigbee2mqtt/bridge/request/#']);
  const say = (topic: string, message: unknown, retain = false) =>
    z2m.publishAsync(`zigbee2mqtt/${topic}`, JSON.stringify(message), { retain });
  await say('bridge/devices', [device('lamp', EXPOSES.lamp), device('door', EXPOSES.door)], true);
  await say('bridge/state', { state: 'online' }, true);

  const adapter = zigbee2mqtt({ id: 'z', url, control: true });
  const { house, pairings, point } = await follow(adapter);
  await until(() => house.snapshot().links.z?.up && house.snapshot().devices.length === 2);
  // Nothing was heard from them yet, so nothing may count on them.
  expect(house.snapshot().devices.every((d) => d.doubt !== null)).toBe(true);

  await say('lamp', { state: 'ON', brightness: 127, color_temp: 250 });
  await until(() => point('lamp', 'light')?.known);
  expect(point('lamp', 'light')).toMatchObject({
    state: { on: true, level: 50, kelvin: 4000 },
    can: { kelvin: [2203, 6536] },
  });
  // Zigbee's "contact" is true while a door is closed. Here the device says so with its own values.
  await say('door', { contact: false });
  await until(() => point('door', 'contact')?.state.active !== undefined);

  await say('door', { action: 'single' });
  const press = await until(() => point('door', 'button')?.state.value && point('door', 'button')?.changedAt);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await say('door', { action: 'single' });
  await until(() => point('door', 'button')?.changedAt !== press);

  await adapter.execute?.({ ref: '0xlamp', point: 'state', set: { level: 20 } });
  await until(() => heard.length === 1);
  expect(heard[0]).toEqual(['zigbee2mqtt/lamp/set', { state: 'ON', brightness: 51 }]);

  await adapter.pair?.(60);
  await until(() => heard.length === 2);
  expect(heard[1]).toEqual(['zigbee2mqtt/bridge/request/permit_join', { time: 60 }]);
  await say('bridge/event', {
    type: 'device_joined',
    data: { ieee_address: '0xnew', friendly_name: '0xnew' },
  });
  await until(() => pairings.at(-1)?.found[0]?.stage === 'joining');
});

it('reads and switches a Shelly on the home network', async () => {
  const asked: string[] = [];
  let on = false;
  const server = createServer((req, res) => {
    asked.push(req.url ?? '');
    if (req.url?.startsWith('/rpc/Switch.Set')) on = req.url.includes('on=true');
    const answers: Record<string, object> = {
      'Shelly.GetDeviceInfo': { id: 'shelly-1', name: 'Pump' },
      'Shelly.GetConfig': { 'switch:0': { name: 'Pump switch' } },
      'Shelly.GetStatus': { 'switch:0': { output: on, apower: 12.5 }, sys: {} },
    };
    res.end(JSON.stringify(answers[req.url?.split(/[/?]/)[2] ?? ''] ?? {}));
  }).listen(0, '127.0.0.1');
  await until(() => server.listening);
  open.push(() => server.close());
  const address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const watching = shelly({ id: 'w', address });
  expect(watching.execute).toBeUndefined();
  const adapter = shelly({ id: 's', address, control: true });
  const { point } = await follow(adapter);
  expect(point('Pump', 'switch')).toMatchObject({ name: 'Pump switch', state: { on: false } });
  expect(point('Pump', 'power')?.state.value).toBe(12.5);
  await adapter.execute?.({ ref: 'shelly-1', point: 'switch:0', set: { on: true } });
  expect(point('Pump', 'switch')?.state.on).toBe(true);
  expect(asked).toContain('/rpc/Switch.Set?id=0&on=true');
});
