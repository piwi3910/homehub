import { afterEach, describe, expect, it } from 'vitest';
import { simulatedAddress, simulatedRef, simulatedZigbee } from '../src/adapters/simulated-zigbee.ts';
import { lockedIn, type ZigbeeAction, zigbeeBridge } from '../src/adapters/zigbee-bridge.ts';
import { until } from './nats.ts';

const open: (() => unknown)[] = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

function network({ control = true } = {}) {
  const said: string[] = [];
  const bridge = zigbeeBridge({
    ...(control && { send: (topic, message) => radio.send(topic, message) }),
    log: (level, text) => said.push(`${level} ${text}`),
    refOf: simulatedRef,
  });
  const radio = simulatedZigbee(bridge.hear);
  radio.start();
  open.push(radio.stop, bridge.stop);
  const act = (action: ZigbeeAction) => bridge.act?.(action) ?? Promise.reject(new Error('may not'));
  const device = (name: string) => {
    const found = bridge.view().devices.find((d) => d.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found;
  };
  return { bridge, said, act, device };
}

describe('the Zigbee network', () => {
  it('shows each device with its signal, battery, firmware and links', () => {
    const { device } = network({ control: false });
    expect(device('Sink leak sensor')).toMatchObject({
      source: 'kitchen-leak',
      type: 'end',
      signal: 22,
      battery: 9,
      left: 4,
      update: null,
    });
    expect(device('Worktop light').update).toMatchObject({ state: 'available', installed: '16' });
    expect(device('Remote')).toMatchObject({
      canLink: true,
      links: [{ name: 'Reading lamp', clusters: ['genOnOff', 'genLevelCtrl'] }],
    });
  });

  it('cannot be changed when it may only be watched', () => {
    const { bridge } = network({ control: false });
    expect(bridge.act).toBeUndefined();
    expect(bridge.view().canChange).toBe(false);
  });

  it('renames, groups, links and removes', async () => {
    const { bridge, act, device } = network();
    const [lamp, remote] = [device('Reading lamp').ref, device('Remote').ref];
    await act({ do: 'rename', ref: lamp, name: 'Corner lamp' });
    expect(device('Corner lamp').signal).toBe(141);
    await expect(act({ do: 'rename', ref: lamp, name: 'Remote' })).rejects.toThrow('already in use');

    await act({ do: 'group-add', name: 'Evening' });
    const group = bridge.view().groups.find((g) => g.name === 'Evening')?.id ?? 0;
    await act({ do: 'group-member', group, ref: lamp, on: true });
    expect(bridge.view().groups.find((g) => g.id === group)?.members).toEqual([lamp]);
    await act({ do: 'link', from: remote, to: { group }, on: true });
    expect(device('Remote').links.map((l) => l.name)).toEqual(['Corner lamp', 'Evening']);
    await act({ do: 'link', from: remote, to: { ref: lamp }, on: false });
    expect(device('Remote').links.map((l) => l.name)).toEqual(['Evening']);

    await act({ do: 'remove', ref: lamp, force: false, block: false });
    expect(bridge.view().devices.some((d) => d.ref === lamp)).toBe(false);
  });

  it('changes settings, but never the ones that could cut the home off', async () => {
    const { bridge, act } = network();
    await act({ do: 'settings', options: { advanced: { last_seen: 'epoch' } } });
    expect(bridge.settings().config).toMatchObject({ advanced: { last_seen: 'epoch', channel: 15 } });
    expect(bridge.view().restartRequired).toBe(true);
    await expect(act({ do: 'settings', options: { advanced: { channel: 20 } } })).rejects.toThrow('itself');
    await expect(act({ do: 'settings', options: { mqtt: { server: 'mqtt://x' } } })).rejects.toThrow(
      'itself',
    );
    expect(lockedIn({ advanced: 'gone' })).toBe('advanced');
  });

  it('never shows a secret, also when the service sends one', () => {
    const bridge = zigbeeBridge({ log: () => {} });
    const config = { mqtt: { server: 'x', password: 'p1' }, advanced: { network_key: [1, 2] } };
    bridge.hear('bridge/info', JSON.stringify({ config }), true);
    expect(bridge.settings().config).toEqual({ mqtt: { server: 'x' }, advanced: {} });
  });

  it('draws the map and keeps what the service logs', async () => {
    const { bridge, act, said } = network();
    await act({ do: 'map' });
    const { map } = bridge.view();
    expect(map?.nodes.filter((n) => n.type === 'coordinator')).toHaveLength(1);
    const leak = simulatedAddress('kitchen-leak');
    expect(map?.links.find((l) => l.from === leak)).toMatchObject({ quality: 22, parent: true });
    expect(said.some((s) => s.startsWith('warn Failed to ping'))).toBe(true);
  });

  it('leaves the line that each reading causes out of the log', () => {
    const { bridge, said } = network({ control: false });
    const before = said.length;
    for (const message of [
      "MQTT publish: topic 'a/Lamp'",
      "z2m:mqtt: MQTT publish: topic 'a/Lamp'",
      'z2m: Starting',
    ])
      bridge.hear('bridge/logging', JSON.stringify({ level: 'info', message }), false);
    expect(said.slice(before)).toEqual(['info z2m: Starting']);
  });

  it('shows how far an update is', async () => {
    const { act, device } = network();
    act({ do: 'update', ref: device('Worktop light').ref }).catch(() => {});
    await until(() => device('Worktop light').update?.state === 'updating');
    expect(device('Worktop light').update?.progress).toBe(0);
  });
});
