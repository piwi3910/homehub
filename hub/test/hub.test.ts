import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { SIMULATED_SETTINGS, simulatedHome } from '../src/adapters/simulated-home.ts';
import { type Bus, openBus } from '../src/bus.ts';
import { notBefore, startHub } from '../src/hub.ts';
import type { Decision, Look, Think } from '../src/mind.ts';
import { serve } from '../src/server.ts';
import type { HouseState, ServerMessage } from '../src/types.ts';
import { testNats, until } from './nats.ts';

let nats: Awaited<ReturnType<typeof testNats>>;
beforeAll(async () => {
  nats = await testNats();
});
afterAll(() => nats.stop());

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

const nothing: Decision = {
  saw: 'All is well',
  actions: [],
  walk_in: [],
  say: null,
  look_again_minutes: null,
};
const fast = { settle: 20, betweenThoughts: 20, tick: 3_600_000, push: 10, effect: 1000 };

async function start(
  decide: ((look: Look) => Decision | Promise<Decision>) | null,
  options: { prefix?: string; limit?: number; readOnly?: boolean } = {},
) {
  const bus: Bus = await openBus(nats.url, options.prefix ?? `test-${randomUUID()}`);
  const looks: Look[] = [];
  const think: Think | null =
    decide &&
    (async (look) => {
      looks.push(look);
      return decide(look);
    });
  const home = simulatedHome();
  const hub = await startHub({
    bus,
    adapters: [options.readOnly ? { ...home, execute: undefined } : home],
    think,
    mindDetail: 'test',
    callLimit: options.limit ?? 100,
    settings: SIMULATED_SETTINGS,
    timing: fast,
  });
  const stop = async () => {
    await hub.stop();
    if (!options.prefix) await bus.destroy();
    await bus.close();
  };
  cleanup.push(stop);
  await until(() => hub.house.snapshot().links['simulated-home']?.up);
  const find = (ref: string) => {
    const device = hub.house.snapshot().devices.find((d) => d.connection.ref === ref);
    if (!device) throw new Error(`no ${ref}`);
    return device;
  };
  return { hub, home, bus, looks, find };
}

/** An AI that wants one thing, every time it looks. */
const wants =
  (ref: string, change: Decision['actions'][number]['change'], value: number | null = null) =>
  (look: Look): Decision => {
    const handle = [...look.handles].find(([, h]) => h.device.connection.ref === ref)?.[0] ?? 'c999';
    return { ...nothing, actions: [{ handle, change, value, did: 'Did it', why: 'Because', minutes: 60 }] };
  };

describe('the hub', () => {
  it('shows the whole house, with silent devices as unknown', async () => {
    const { hub, find } = await start(null);
    expect(hub.house.snapshot().devices).toHaveLength(17);
    expect(find('kitchen-leak').doubt).toBe('silent');
    expect(find('garage-sensor').doubt).toBe('silent');
    expect(find('living-light').doubt).toBeNull();
    expect(hub.mind().state).toBe('off');
  });

  it('acts on the house by itself, and can undo it', async () => {
    const { hub, home, looks, find } = await start(wants('living-lamp', 'level', 70));
    home.play('clouds');
    const done = await until(() => hub.activity().find((a) => a.status === 'done'));
    expect(find('living-lamp').points[0]?.state).toEqual({ on: true, level: 70 });
    expect(looks[0]?.text).toContain('from 310 to 70 lx');
    expect(looks[0]?.text).toContain('Sink leak sensor: leak: unknown (silent)');

    await hub.people.undo(done.id);
    await until(() => find('living-lamp').points[0]?.state.on === false);
    expect(find('living-lamp').points[0]?.state.level).toBe(40);

    home.play('sun');
    const blocked = await until(() => hub.activity().find((a) => a.status === 'blocked'));
    expect(blocked.why).toContain('two hours');
  });

  it('never sends people their names', async () => {
    const { home, looks } = await start(() => nothing);
    home.play('leave');
    await until(() => looks.length);
    expect(looks[0]?.text).toContain('person 1 away');
    expect(looks[0]?.text).not.toMatch(/Alex|Sam/);
  });

  it('asks before touching the lock, and acts only on a yes', async () => {
    const { hub, home, find } = await start(wants('hall-lock', 'lock'));
    home.play('unlocked');
    const question = await until(() => hub.activity().find((a) => a.status === 'asked'));
    expect(find('hall-lock').points[0]?.state.locked).toBe(false);
    await until(() => hub.said()?.includes('Not done yet, I need your yes: Did it'));
    await hub.people.answer(question.id, true);
    await until(() => find('hall-lock').points[0]?.state.locked === true);
    expect(hub.activity()[0]).toMatchObject({ status: 'done' });
    expect(hub.activity()[0]?.until).toBeUndefined();
    await expect(hub.people.answer(question.id, true)).rejects.toThrow('no longer open');
  });

  it('lights a dark room at once when someone walks in, without the AI', async () => {
    const { hub, home, find } = await start(null);
    home.play('dark-empty');
    home.play('walk-in');
    await until(() => find('living-lamp').points[0]?.state.on === true);
    expect(find('living-lamp').points[0]?.state.level).toBe(40);
    const mine = hub.activity().find((a) => a.by === 'rule');
    expect(mine).toMatchObject({ status: 'done', did: 'Turn on Reading lamp at 40%' });
    // A timer must not leave someone in the dark.
    expect(mine?.until).toBeUndefined();
    expect(hub.activity().find((a) => a.by === 'you')).toMatchObject({ status: 'seen' });
  });

  it('uses the lighting the AI chose ahead of time, and keeps it after a restart', async () => {
    const prefix = `test-${randomUUID()}`;
    const first = await start(
      (look) => {
        const handle = [...look.handles].find(([, h]) => h.point.powers)?.[0] ?? 'c999';
        const lights = [{ handle, level: 55 }];
        return { ...nothing, walk_in: [{ area: 'living room', lights, why: 'Dinner', hours: 3 }] };
      },
      { prefix },
    );
    first.home.play('unlocked');
    await until(() => first.looks.length === 1 && first.hub.mind().state === 'watching');
    expect(first.looks[0]?.text).toContain('light "Wall lights", only on or off');
    await cleanup.pop()?.();

    const { bus, hub, home, find } = await start(null, { prefix });
    cleanup.unshift(async () => {
      const again = await openBus(nats.url, prefix);
      await again.destroy();
      await again.close();
    });
    expect(bus).toBeDefined();
    home.play('dark-empty');
    home.play('walk-in');
    await until(() => find('living-wall').points[0]?.state.on === true);
    // Both buttons of the light were switched, and it counts once.
    await until(() => bus && home.isOn('hall-wall') && home.isOn('living-wall'));
    expect(hub.activity().filter((a) => a.by === 'rule')).toHaveLength(1);
    expect(find('living-lamp').points[0]?.state.on).toBe(false);
    expect(hub.activity().find((a) => a.by === 'rule')?.why).toBe('Dinner');
  });

  it('treats two buttons with one light name as one light', async () => {
    const { hub, home, looks, find } = await start(() => nothing);
    home.set('hall-wall', 'switch', { on: true });
    await until(() => find('living-wall').points[0]?.state.on === true);
    home.set('living-wall', 'switch', { on: true });
    home.set('hall-wall', 'switch', { on: false });
    home.play('unlocked');
    await until(() => looks.length === 1);
    const byPeople = hub.activity().filter((a) => a.by === 'you');
    expect(byPeople.map((a) => a.did)).toEqual(['Wall lights went on']);
    expect(looks[0]?.text).toMatch(/living room \(lights c\d+, c\d+, c\d+\): someone is there/);
    expect(looks[0]?.text.match(/Wall lights", only on or off: on=true/g)).toHaveLength(1);
    home.set('living-wall', 'switch', { on: false });
    await until(() => hub.activity().filter((a) => a.by === 'you').length === 2);
    expect(hub.activity()[0]?.did).toBe('Wall lights went off');
  });

  it('writes down what an automation did, but does not take it for a person', async () => {
    const { hub, home, find } = await start(null);
    home.set('living-lamp', 'light', { on: true }, 'automation');
    home.set('living-lamp', 'light', { on: false }, 'automation');
    await until(() => hub.activity().length === 2);
    expect(hub.activity()[0]).toMatchObject({ by: 'automation', status: 'seen' });
    home.play('dark-empty');
    home.play('walk-in');
    // After a person's hand the lamp would be left alone.
    await until(() => find('living-lamp').points[0]?.state.on === true);
  });

  it('leaves a light alone that someone just switched', async () => {
    const { hub, home, find } = await start(null);
    await hub.people.change(find('living-lamp').id, 'light', { on: false });
    home.play('dark-empty');
    home.play('walk-in');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(find('living-lamp').points[0]?.state.on).toBe(false);
    expect(hub.activity().some((a) => a.by === 'rule')).toBe(false);
  });

  it('only writes down the instant rule in a home it may only watch', async () => {
    const { hub, home, find } = await start(null, { readOnly: true });
    home.play('dark-empty');
    home.play('walk-in');
    await until(() => hub.activity().some((a) => a.by === 'rule'));
    expect(hub.activity().find((a) => a.by === 'rule')?.status).toBe('would');
    expect(find('living-lamp').points[0]?.state.on).toBe(false);
  });

  it('only writes down what it would do in a home it may only watch', async () => {
    const { hub, home, looks, find } = await start(
      (look) => ({
        ...nothing,
        actions: [
          ...wants('living-lamp', 'level', 70)(look).actions,
          ...wants('hall-lock', 'lock')(look).actions,
        ],
      }),
      { readOnly: true },
    );
    home.play('unlocked');
    await until(() => hub.activity().length === 2);
    expect(hub.activity().map((a) => a.status)).toEqual(['would', 'would']);
    expect(hub.activity().some((a) => a.why.includes('I would ask you first'))).toBe(true);
    expect(looks[0]?.text).toContain('only watch');
    home.play('clouds');
    await until(() => looks.length === 2 && hub.mind().state === 'watching');
    expect(hub.activity()).toHaveLength(2);
    expect(find('living-lamp').points[0]?.state.on).toBe(false);
    expect(find('hall-lock').points[0]?.state.locked).toBe(false);
  });

  it('spreads its decisions over the day', () => {
    const HOUR = 3_600_000;
    expect(notBefore(19, 240)).toBe(0);
    expect(notBefore(20, 240)).toBe(0.1 * HOUR);
    expect(notBefore(139, 240)).toBe(12 * HOUR);
    expect(notBefore(239, 240)).toBe(22 * HOUR);
    expect(notBefore(240, 240)).toBe(0);
  });

  it('drops a decision when the house changed while the AI was thinking', async () => {
    const { hub, home, looks, find } = await start(async (look) => {
      if (looks.length > 1) return nothing;
      await home.execute({ ref: 'living-lamp', point: 'light', set: { level: 10 } });
      await until(() => find('living-lamp').points[0]?.state.level === 10);
      return wants('living-lamp', 'level', 70)(look);
    });
    home.play('clouds');
    await until(() => looks.length === 2);
    expect(looks[1]?.text).toContain('Reading lamp changed while you were deciding');
    expect(find('living-lamp').points[0]?.state.level).toBe(10);
    expect(hub.activity().filter((a) => a.by === 'ai')).toEqual([]);
    expect(hub.activity()[0]).toMatchObject({ by: 'you', did: 'Reading lamp went on, at 10%' });
  });

  it('ends a temporary change, unless someone took over', async () => {
    const { hub, home, find } = await start(wants('living-light', 'level', 70));
    home.play('clouds');
    const done = await until(() => hub.activity().find((a) => a.status === 'done'));
    await until(() => find('living-light').points[0]?.state.level === 70);
    done.until = new Date(Date.now() - 1).toISOString();
    await hub.tick();
    await until(() => find('living-light').points[0]?.state.level === 60);
    expect(hub.activity().find((a) => a.id === done.id)?.status).toBe('ended');
  });

  it('answers a question that came in while it was thinking', async () => {
    let finish = () => {};
    const busy = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { hub, home, looks } = await start(async () => {
      if (looks.length === 1) await busy;
      return nothing;
    });
    home.play('clouds');
    await until(() => looks.length === 1);
    hub.people.ask('Is it dark?');
    finish();
    await until(() => looks.length === 2);
    expect(looks[1]?.text).toContain('REQUEST "Is it dark?"');
  });

  it('stops asking the AI at the daily limit', async () => {
    const { hub, home, looks } = await start(() => nothing, { limit: 1 });
    home.play('clouds');
    await until(() => looks.length === 1 && hub.mind().state === 'watching');
    home.play('window');
    await until(() => hub.mind().state === 'error');
    expect(looks).toHaveLength(1);
  });

  it('keeps people in control when the AI fails', async () => {
    const { hub, home, find } = await start(() => {
      throw new Error('offline');
    });
    home.play('clouds');
    await until(() => hub.mind().state === 'error');
    await hub.people.change(find('living-light').id, 'light', { on: false });
    await until(() => find('living-light').points[0]?.state.on === false);
  });

  it('says at the start when the AI does not work', async () => {
    const bus = await openBus(nats.url, `test-${randomUUID()}`);
    const hub = await startHub({
      bus,
      adapters: [simulatedHome()],
      think: async () => nothing,
      checkMind: () => Promise.reject(new Error('wrong model name')),
      mindDetail: 'test',
      callLimit: 1,
      timing: fast,
    });
    cleanup.push(async () => {
      await hub.stop();
      await bus.destroy();
      await bus.close();
    });
    await until(() => hub.mind().state === 'error');
    expect(hub.mind().detail).toContain('wrong model name');
  });

  it('will not wake while paused', async () => {
    const { hub, home, looks } = await start(() => nothing);
    hub.people.pause(true);
    home.play('clouds');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(looks).toHaveLength(0);
  });

  it('remembers devices and activity after a restart', async () => {
    const prefix = `test-${randomUUID()}`;
    const first = await start(wants('living-lamp', 'on'), { prefix });
    first.home.play('clouds');
    await until(() => first.hub.activity().length);
    const { id } = first.find('living-lamp');
    await cleanup.pop()?.();
    const second = await start(null, { prefix });
    cleanup.push(() => second.bus.destroy());
    expect(second.find('living-lamp').id).toBe(id);
    expect(second.hub.activity()).toMatchObject([{ did: 'Did it' }]);
  });
});

describe('the server', () => {
  async function served() {
    const { hub, home } = await start(null);
    const server = await serve({
      hub,
      simulated: home,
      appDir: '/nowhere',
      host: '127.0.0.1',
      port: 0,
      allowedHosts: [],
    });
    cleanup.push(() => server.close());
    return server.port;
  }

  it('sends the house and takes changes', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${await served()}/ws`);
    let house: HouseState | null = null;
    const errors: string[] = [];
    ws.on('message', (data) => {
      const m: ServerMessage = JSON.parse(String(data));
      if (m.type === 'house') house = m.house;
      if (m.type === 'error') errors.push(m.message);
    });
    const light = () => house?.devices.find((d) => d.connection.ref === 'living-light');
    const deviceId = (await until(light)).id;
    ws.send(JSON.stringify({ type: 'change', deviceId, point: 'light', set: { level: 15 } }));
    await until(() => light()?.points[0]?.state.level === 15);
    ws.send(JSON.stringify({ type: 'change', deviceId, point: 'light', set: { level: 900 } }));
    ws.send(JSON.stringify({ type: 'change', deviceId, point: 'light', set: { colour: 'red' } }));
    ws.send('nonsense');
    await until(() => errors.length === 3);
    ws.close();
  });

  it('turns away other websites', async () => {
    const port = await served();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: 'https://evil.example' });
    await expect(
      new Promise((resolve, reject) => {
        ws.on('open', resolve);
        ws.on('error', reject);
      }),
    ).rejects.toThrow();
  });
});
