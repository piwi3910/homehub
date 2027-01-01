import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { afterEach, describe, expect, it } from 'vitest';
import type { Adapter } from '../src/adapters/adapter.ts';
import { carriedBy } from '../src/adapters/home-assistant-map.ts';
import { inFull, mqttDevices, picker, toEntity } from '../src/adapters/mqtt-devices.ts';
import { openService } from '../src/adapters/open.ts';
import { sonos } from '../src/adapters/sonos.ts';
import { wled } from '../src/adapters/wled.ts';
import { CONNECTION_TYPES, fill, missing, service } from '../src/services.ts';
import type { DeviceReport } from '../src/types.ts';
import { fakeSonos, fakeWled } from './fakes.ts';
import { until } from './nats.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

/** Runs an adapter and keeps the last thing it said about each device. */
async function run(adapter: Adapter) {
  const devices = new Map<string, DeviceReport>();
  const said = {
    up: null as boolean | null,
    detail: '',
    facts: {} as Record<string, string>,
    present: [] as string[],
  };
  cleanup.push(() => adapter.stop());
  await adapter.start((m) => {
    if (m.type === 'devices') for (const d of m.devices) devices.set(d.ref, d);
    if (m.type === 'present') said.present = m.refs;
    if (m.type === 'link')
      Object.assign(said, { up: m.up, detail: m.detail ?? '', facts: m.facts ?? said.facts });
  });
  return { devices, said };
}
const stateOf = (d: DeviceReport | undefined, ref: string) => d?.points.find((p) => p.ref === ref)?.state;

describe('the list of services', () => {
  it('can open every service with an address, and never with control while watching', () => {
    for (const type of CONNECTION_TYPES) {
      if (type === 'virtual' || type === 'simulated') continue;
      const c = { id: 'x', type, name: 'x', mode: 'watch' as const, address: '127.0.0.1' };
      const adapter = openService(c, false);
      expect([type, adapter.id, adapter.execute, adapter.pair]).toEqual([type, 'x', undefined, undefined]);
      expect(openService(c, true).execute).toBeTypeOf('function');
    }
  });

  it('puts what people typed in its place, and says what is missing', () => {
    const c = fill('mqtt', { address: ' mqtt://here ', prefix: 'disco' });
    expect(c).toMatchObject({ address: 'mqtt://here', options: { prefix: 'disco' } });
    expect(missing('mqtt', c)).toBeUndefined();
    expect(missing('home-assistant', { address: 'http://here' })?.label).toBe('Access token');
    expect(service('wled').fields).toHaveLength(1);
  });

  it('counts what Home Assistant brings along, without helpers', () => {
    const device = (id: string, entry_type: string | null = null) =>
      ({ id, entry_type, disabled_by: null, identifiers: [] }) as never;
    const entity = (platform: string, device_id: string) =>
      ({ platform, device_id, disabled_by: null }) as never;
    expect(
      carriedBy(
        {
          devices: [device('a'), device('b'), device('c', 'service')],
          entities: [
            entity('wled', 'a'),
            entity('wled', 'a'),
            entity('hue', 'b'),
            entity('sun', 'c'),
            entity('group', 'a'),
          ],
          areas: [],
        },
        [
          { domain: 'wled', name: 'WLED', integration_type: 'device' },
          { domain: 'hue', name: 'Philips Hue', integration_type: 'hub' },
          { domain: 'sun', name: 'Sun', integration_type: 'service' },
          { domain: 'group', name: 'Group', integration_type: 'helper' },
        ],
      ),
    ).toEqual([
      { domain: 'hue', title: 'Philips Hue', devices: 1 },
      { domain: 'wled', title: 'WLED', devices: 1 },
    ]);
  });
});

describe('WLED', () => {
  it('shows the light, and changes every part of the strip', async () => {
    const lamp = await fakeWled();
    cleanup.push(lamp.close);
    const adapter = wled({ id: 'w', address: lamp.address, control: true });
    const { devices, said } = await run(adapter);
    expect(stateOf(devices.get('aabbccddeeff'), 'light')).toEqual({ on: true, level: 50, color: '#ff0000' });
    expect(said).toMatchObject({ up: true, facts: { LEDs: '60', Version: '0.15.0' } });
    await adapter.execute?.({ ref: 'aabbccddeeff', point: 'light', set: { color: '#00ff10', level: 100 } });
    expect(lamp.state).toMatchObject({ on: true, bri: 255 });
    expect(lamp.state.seg.map((s) => s.col)).toEqual([[[0, 255, 16]], [[0, 255, 16]]]);
    await adapter.execute?.({ ref: 'aabbccddeeff', point: 'light', set: { on: false } });
    expect(stateOf(devices.get('aabbccddeeff'), 'light')).toMatchObject({ on: false, level: 100 });
  });

  it('says when nothing answers', async () => {
    const { said } = await run(wled({ id: 'w', address: '127.0.0.1:9' }));
    expect(said).toMatchObject({ up: false, detail: 'It does not answer at this address' });
  });
});

describe('Sonos', () => {
  it('finds every speaker through one, and plays through the leader', async () => {
    const house = await fakeSonos();
    cleanup.push(house.close);
    const adapter = sonos({ id: 's', address: house.address, control: true });
    const { devices, said } = await run(adapter);
    expect([...devices.values()].map((d) => d.name)).toEqual(['Kitchen & bar', 'Study']);
    expect(said.facts).toEqual({ Speakers: '2', 'Groups playing together': '1' });
    expect(stateOf(devices.get('S2'), 'player')).toEqual({ playing: false, value: 'paused', volume: 20 });
    await adapter.execute?.({ ref: 'S2', point: 'player', set: { playing: true, volume: 35 } });
    expect(stateOf(devices.get('S2'), 'player')).toEqual({ playing: true, value: 'playing', volume: 35 });
  });

  it('only asks while it watches', async () => {
    const house = await fakeSonos();
    cleanup.push(house.close);
    await run(sonos({ id: 's', address: house.address }));
    expect(house.asked.every((a) => a.startsWith('Get'))).toBe(true);
  });
});

describe('MQTT devices', () => {
  async function broker() {
    const aedes = await Aedes.createBroker();
    const server = createServer(aedes.handle);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `mqtt://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = await mqtt.connectAsync(url);
    cleanup.push(async () => {
      await client.endAsync(true);
      await new Promise<void>((resolve) => aedes.close(() => resolve()));
      server.close();
    });
    const say = (topic: string, message: object | string, retain = true) =>
      client.publishAsync(topic, typeof message === 'string' ? message : JSON.stringify(message), { retain });
    return { url, client, say };
  }

  it('shows a device from its announcement, follows it, and controls it', async () => {
    const { url, client, say } = await broker();
    const device = { ids: ['plug1'], name: 'Heater plug', sa: 'Study' };
    await say('homeassistant/switch/plug1/relay/config', {
      '~': 'plug1',
      name: 'Relay',
      uniq_id: 'plug1_relay',
      cmd_t: '~/set',
      stat_t: '~/state',
      avty_t: '~/online',
      dev: device,
    });
    await say('homeassistant/device/plug1b/config', {
      dev: device,
      o: { name: 'Example firmware' },
      cmps: {
        power: {
          p: 'sensor',
          dev_cla: 'power',
          unit_of_meas: 'W',
          stat_t: 'plug1/energy',
          val_tpl: '{{ value_json.power | round(1) }}',
          uniq_id: 'plug1_power',
        },
      },
    });
    await say('homeassistant/sensor/0x01/t/config', {
      o: { name: 'Zigbee2MQTT' },
      stat_t: 'z',
      dev: { ids: ['z'] },
    });
    await say('plug1/online', 'online');
    await say('plug1/state', 'ON');
    const adapter = mqttDevices({ id: 'm', url, control: true });
    const { devices, said } = await run(adapter);
    await until(() => stateOf(devices.get('plug1'), 'plug1_relay')?.on === true);
    expect(devices.get('plug1')).toMatchObject({ name: 'Heater plug', room: 'Study' });
    await until(() => said.present.join() === 'plug1');
    await until(() => said.facts['Left to Zigbee2MQTT'] === '1');
    await say('plug1/energy', { power: 41.26 }, false);
    await until(() => stateOf(devices.get('plug1'), 'plug1_power')?.value === 41.3);

    const sent: string[] = [];
    client.on('message', (topic, payload) => sent.push(`${topic} ${payload}`));
    await client.subscribeAsync('plug1/set');
    await adapter.execute?.({ ref: 'plug1', point: 'plug1_relay', set: { on: false } });
    await until(() => sent.includes('plug1/set OFF'));

    // Offline means unknown, never off.
    await say('plug1/online', 'offline');
    await until(() => devices.get('plug1')?.points.find((p) => p.ref === 'plug1_relay')?.known === false);
    // An empty announcement takes the device back.
    await say('homeassistant/switch/plug1/relay/config', '');
    await say('homeassistant/device/plug1b/config', '');
    await until(() => said.present.length === 0);
  });

  it('reads simple templates and refuses the ones it would have to guess', () => {
    expect(picker("{{ value_json['ENERGY'].Power | float }}")?.('{"ENERGY":{"Power":"12.5"}}')).toBe(12.5);
    expect(picker('{{ value }}')?.('on')).toBe('on');
    expect(picker('{{ value_json.list[1] }}')?.('{"list":[4,5]}')).toBe(5);
    expect(picker('{{ value_json.a }}')?.('not json')).toBeUndefined();
    expect(picker("{{ 'ON' if value_json.a > 3 else 'OFF' }}")).toBeNull();
  });

  it('knows covers and dimmers by their own scale', () => {
    const cover = toEntity(
      'cover',
      'c',
      inFull({ cmd_t: 'c/set', pos_t: 'c/pos', set_pos_t: 'c/go', pos_open: 0, pos_clsd: 50 }),
    );
    expect(cover?.reads[0]?.read('25')).toBe(50);
    expect(cover?.write?.({ level: 20 })).toEqual([['c/go', '40']]);
    const lamp = toEntity(
      'light',
      'l',
      inFull({ cmd_t: 'l/set', stat_t: 'l', bri_cmd_t: 'l/b', bri_stat_t: 'l/b', bri_scl: 100 }),
    );
    expect(lamp?.write?.({ level: 30 })).toEqual([
      ['l/set', 'ON'],
      ['l/b', '30'],
    ]);
    expect(lamp?.write?.({ level: 0 })).toEqual([['l/set', 'OFF']]);
    expect(toEntity('vacuum', 'v', {})).toBeNull();
  });
});
