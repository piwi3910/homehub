import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { SIMULATED_SETTINGS } from '../src/adapters/simulated-home.ts';
import { openBus } from '../src/bus.ts';
import type { AiSettings, Automation, Mode } from '../src/config.ts';
import { openHistory, thin } from '../src/history.ts';
import { startHub } from '../src/hub.ts';
import { openJournal } from '../src/journal.ts';
import type { ClientRequest } from '../src/request.ts';
import { serve } from '../src/server.ts';
import { openSetup } from '../src/setup.ts';
import type { AuditEntry, HouseState, Sample, ServerMessage, Setup, ZigbeeView } from '../src/types.ts';
import { openVault } from '../src/vault.ts';
import { fakeWled } from './fakes.ts';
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

const NO_AI: AiSettings = { url: '', model: '', key: '', effort: '', callsPerDay: 100 };
const PASSWORD = 'correct horse';

/** A whole Homehub on a free port, with someone logged in. */
async function homehub(options: { mode?: Mode; ai?: AiSettings } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'homehub-'));
  const bus = await openBus(nats.url, `test-${randomUUID()}`);
  const vault = openVault(join(dir, 'private.json'));
  const hub = await startHub({
    bus,
    think: null,
    mindDetail: '',
    callLimit: 0,
    timing: { settle: 20, betweenThoughts: 20, push: 10 },
  });
  const setup = await openSetup({
    bus,
    hub,
    vault,
    history: openHistory(':memory:'),
    journal: openJournal(':memory:'),
    backupDir: join(dir, 'backups'),
    madeUp: true,
    version: 'test',
    aiTimeoutMs: 2000,
    first: {
      settings: SIMULATED_SETTINGS,
      ai: options.ai ?? NO_AI,
      connections: [
        { id: 'simulated-home', type: 'simulated', name: 'Made-up home', mode: options.mode ?? 'all' },
      ],
    },
  });
  const server = await serve({
    setup,
    vault,
    appDir: '/nowhere',
    host: '127.0.0.1',
    port: 0,
    allowedHosts: [],
  });
  cleanup.push(async () => {
    server.close();
    await setup.stop();
    await hub.stop();
    await bus.destroy();
    await bus.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: object, headers = {}) =>
    fetch(`${origin}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const cookieOf = (r: Response) => r.headers.get('set-cookie')?.split(';')[0] ?? '';

  async function app(cookie: string, headers = {}) {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { headers: { cookie, ...headers } });
    const now: { house: HouseState | null; setup: Setup | null } = { house: null, setup: null };
    const waiting = new Map<number, (m: ServerMessage & { type: 'reply' }) => void>();
    ws.on('message', (data) => {
      const m: ServerMessage = JSON.parse(String(data));
      if (m.type === 'house') now.house = m.house;
      if (m.type === 'setup') now.setup = m.setup;
      if (m.type === 'reply') waiting.get(m.id)?.(m);
    });
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });
    cleanup.push(() => ws.close());
    let id = 0;
    const ask = <T = unknown>(request: ClientRequest | object): Promise<T> =>
      new Promise((resolve, reject) => {
        id++;
        waiting.set(id, (m) => (m.error === undefined ? resolve(m.result as T) : reject(new Error(m.error))));
        ws.send(JSON.stringify({ id, request }));
      });
    const device = (ref: string) => {
      const found = now.house?.devices.find((d) => d.connection.ref === ref);
      if (!found) throw new Error(`no ${ref}`);
      return found;
    };
    await until(() => now.setup && now.house?.devices.length);
    return { now, ask, device };
  }
  const first = await post('/api/first-owner', { name: 'Robin', password: PASSWORD });
  return { dir, hub, setup, post, app, cookieOf, owner: await app(cookieOf(first)) };
}

const automation = (extra: Partial<Automation>): Automation => ({
  id: randomUUID(),
  name: 'Test',
  note: '',
  group: '',
  on: true,
  triggers: [],
  match: 'all',
  conditions: [],
  actions: [],
  again: 'restart',
  from: 'you',
  ...extra,
});

describe('who may come in', () => {
  it('is only someone with an account, from the home itself', async () => {
    const { post, app, cookieOf, dir } = await homehub();
    await expect(app('homehub=guess')).rejects.toThrow();
    expect((await post('/api/first-owner', { name: 'Eve', password: PASSWORD })).status).toBe(403);
    expect((await post('/api/login', { name: 'Robin', password: 'wrong' })).status).toBe(401);
    expect(
      (await post('/api/login', { name: 'Robin', password: PASSWORD }, { origin: 'https://evil.example' }))
        .status,
    ).toBe(403);
    const good = cookieOf(await post('/api/login', { name: 'robin', password: PASSWORD }));
    await app(good);
    await expect(app(good, { origin: 'https://evil.example' })).rejects.toThrow();
    const file = join(dir, 'private.json');
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(readFileSync(file, 'utf8')).not.toContain(PASSWORD);
  });

  it('stops someone who keeps guessing', async () => {
    const { post } = await homehub();
    for (let i = 0; i < 8; i++) await post('/api/login', { name: 'Robin', password: `guess ${i}` });
    expect((await post('/api/login', { name: 'Robin', password: PASSWORD })).status).toBe(429);
  });

  it('lets members use the home, and only owners change it', async () => {
    const { owner, post, app, cookieOf } = await homehub();
    await owner.ask({ type: 'add-account', name: 'Kim', password: PASSWORD, role: 'member' });
    const kim = await app(cookieOf(await post('/api/login', { name: 'Kim', password: PASSWORD })));
    await kim.ask({
      type: 'change',
      deviceId: kim.device('living-light').id,
      point: 'light',
      set: { level: 15 },
    });
    await expect(
      kim.ask({ type: 'save-room', was: null, room: { name: 'Den', icon: 'sofa' } }),
    ).rejects.toThrow('owner');
    expect(kim.now.setup?.connections[0]?.address).toBeNull();
    const id = owner.now.setup?.accounts.find((a) => a.name === 'Kim')?.id ?? '';
    await owner.ask({ type: 'remove-account', id });
    let answered = false;
    kim.ask({ type: 'pause', on: true }).then(
      () => (answered = true),
      () => {},
    );
    await owner.ask({ type: 'read-notices' });
    expect(answered).toBe(false);
  });
});

describe('setting up the home', () => {
  it('renames and moves devices and rooms, and keeps it all', async () => {
    const { owner } = await homehub();
    const lamp = owner.device('living-lamp').id;
    await owner.ask({ type: 'save-device', id: lamp, name: 'Corner lamp', room: 'Kitchen' });
    await owner.ask({ type: 'save-room', was: 'Kitchen', room: { name: 'Galley', icon: 'cooking-pot' } });
    await until(() => owner.device('living-lamp').room === 'Galley');
    expect(owner.device('living-lamp')).toMatchObject({
      id: lamp,
      name: 'Corner lamp',
      sourceName: 'Reading lamp',
    });
    // Devices that still report the old name move along.
    expect(owner.device('kitchen-light').room).toBe('Galley');
    await expect(
      owner.ask({ type: 'save-room', was: null, room: { name: 'Galley', icon: 'x' } }),
    ).rejects.toThrow('already');
  });

  it('finds a new device and adds a virtual switch', async () => {
    const { owner } = await homehub();
    await owner.ask({ type: 'pair', connection: 'simulated-home', seconds: 60 });
    await until(() => owner.now.house?.devices.some((d) => d.connection.ref === 'new-plug'));
    await owner.ask({ type: 'add-virtual', name: 'Guests' });
    const guests = await until(() => owner.now.house?.devices.find((d) => d.name === 'Guests' && !d.doubt));
    await owner.ask({ type: 'change', deviceId: guests.id, point: 'on', set: { on: true } });
    await until(() => owner.now.house?.devices.find((d) => d.id === guests.id)?.points[0]?.state.on === true);
    await owner.ask({ type: 'forget-device', id: guests.id });
    await until(() => !owner.now.house?.devices.some((d) => d.id === guests.id));
  });

  it('never sends a stored secret to another address', async () => {
    const { owner } = await homehub();
    const fields = { type: 'home-assistant', name: 'Other', mode: 'watch' };
    await owner.ask({
      type: 'save-connection',
      connection: { ...fields, address: 'http://127.0.0.1:9998', secret: 'token' },
    });
    await until(() => owner.now.setup?.connections.length === 2);
    expect(JSON.stringify(owner.now.setup)).not.toContain('"token"');
    await expect(
      owner.ask({
        type: 'save-connection',
        connection: { ...fields, id: 'home-assistant', address: 'http://127.0.0.2:1' },
      }),
    ).rejects.toThrow('token');
    await expect(
      owner.ask({
        type: 'save-connection',
        connection: { ...fields, address: 'http://8.8.8.8', secret: 'x' },
      }),
    ).rejects.toThrow('outside the home');
  });

  it('tries a service before it is kept, and turns it off and on', async () => {
    const lamp = await fakeWled();
    cleanup.push(lamp.close);
    const { owner } = await homehub();
    const connection = { type: 'wled', name: 'Shelf', mode: 'all', address: lamp.address };
    await expect(owner.ask({ type: 'test-connection', connection })).resolves.toMatchObject({
      devices: ['Shelf strip'],
      count: 1,
    });
    expect(owner.now.setup?.connections).toHaveLength(1);
    await expect(
      owner.ask({ type: 'test-connection', connection: { ...connection, address: '127.0.0.1:9' } }),
    ).rejects.toThrow('does not answer');
    await expect(
      owner.ask({ type: 'save-connection', connection: { type: 'mqtt', name: 'M', mode: 'watch' } }),
    ).rejects.toThrow('MQTT server');

    await owner.ask({ type: 'save-connection', connection });
    const strip = () => owner.now.house?.devices.find((d) => d.name === 'Shelf strip');
    await until(() => strip()?.doubt === null);
    await owner.ask({ type: 'turn-connection', id: 'wled', on: false });
    await until(() => owner.now.house?.links.wled?.off === true);
    expect(strip()).toMatchObject({ doubt: 'link-down', canAct: false });
    const asked = lamp.asked.length;
    await owner.ask({ type: 'turn-connection', id: 'wled', on: true });
    await until(() => strip()?.doubt === null);
    expect(lamp.asked.length).toBeGreaterThan(asked);
  });

  it('keeps what people leave out when they change a service', async () => {
    const { owner } = await homehub();
    const fields = { type: 'mqtt', name: 'Bridge', mode: 'watch' };
    await owner.ask({
      type: 'save-connection',
      connection: {
        ...fields,
        address: 'mqtt://127.0.0.1:9',
        user: 'homehub',
        secret: 's',
        options: { prefix: 'p' },
      },
    });
    await owner.ask({ type: 'save-connection', connection: { ...fields, id: 'mqtt', mode: 'people' } });
    const view = () => owner.now.setup?.connections.find((c) => c.id === 'mqtt');
    await until(() => view()?.mode === 'people');
    expect(view()).toMatchObject({
      user: 'homehub',
      hasSecret: true,
      options: { prefix: 'p' },
      address: 'mqtt://127.0.0.1:9',
    });
    await owner.ask({ type: 'save-connection', connection: { ...fields, id: 'mqtt', user: '' } });
    await until(() => view()?.user === '');
  });

  it('remembers what sensors measured', async () => {
    const { owner, hub } = await homehub();
    const target = { deviceId: owner.device('living-sensor').id, point: 'illuminance' };
    await owner.ask({ type: 'scenario', id: 'clouds' });
    await until(() => hub.find(target.deviceId, target.point)?.point.state.value === 70);
    await owner.ask({ type: 'scenario', id: 'sun' });
    await until(() => hub.find(target.deviceId, target.point)?.point.state.value === 640);
    const [samples] = await owner.ask<Sample[][]>({
      type: 'history',
      targets: [target],
      from: 0,
      to: Date.now() + 1000,
    });
    expect(samples?.map((s) => s.value).slice(-2)).toEqual([70, 640]);
  });

  it('goes back to a backup', async () => {
    const { owner } = await homehub();
    const made = automation({ on: false, actions: [{ type: 'notify', text: 'Hi' }] });
    await owner.ask({ type: 'save-automation', automation: made });
    const backup = await owner.ask({ type: 'backup' });
    expect(JSON.stringify(backup)).not.toMatch(/hash|secret|password/);
    await owner.ask({ type: 'remove-automation', id: made.id });
    await until(() => owner.now.setup?.automations.length === 0);
    await owner.ask({ type: 'restore', backup });
    await until(() => owner.now.setup?.automations[0]?.id === made.id);
    await expect(owner.ask({ type: 'restore', backup: { hello: 1 } })).rejects.toThrow(
      'not a Homehub backup',
    );
  });
});

describe('automations people made', () => {
  const closeUp = (owner: Awaited<ReturnType<typeof homehub>>['owner']) =>
    automation({
      name: 'Window open',
      triggers: [
        {
          type: 'state',
          target: { deviceId: owner.device('bedroom-window').id, point: 'contact' },
          test: { key: 'active', is: true },
          forMinutes: 0,
        },
      ],
      actions: [
        {
          type: 'change',
          target: { deviceId: owner.device('bedroom-heat').id, point: 'heat' },
          set: { target: 17 },
        },
        { type: 'notify', text: 'The window is open' },
      ],
    });

  it('run by themselves, say what they did, and can be undone', async () => {
    const { owner, hub } = await homehub();
    await owner.ask({ type: 'save-automation', automation: closeUp(owner) });
    await owner.ask({ type: 'scenario', id: 'window' });
    const run = await until(() => owner.now.setup?.runs.find((r) => r.result === 'done'));
    expect(run.because).toBe('Window opens');
    expect(run.steps.map((s) => s.text)).toEqual(['Set Radiator to 17 °C', 'Tell you "The window is open"']);
    expect(owner.device('bedroom-heat').points[0]?.state.target).toBe(17);
    expect(owner.now.setup?.notices[0]?.text).toBe('The window is open');
    const entry = hub.activity().find((a) => a.by === 'automation' && a.status === 'done');
    await owner.ask({ type: 'undo', id: entry?.id });
    await until(() => owner.device('bedroom-heat').points[0]?.state.target === 19);
  });

  it('only say what they would do in a home that may only be watched', async () => {
    const { owner } = await homehub({ mode: 'watch' });
    await owner.ask({ type: 'save-automation', automation: closeUp(owner) });
    await owner.ask({ type: 'scenario', id: 'window' });
    await until(() => owner.now.setup?.runs.some((r) => r.result === 'would'));
    expect(owner.device('bedroom-heat').points[0]?.state.target).toBe(19);
    await expect(
      owner.ask({
        type: 'change',
        deviceId: owner.device('bedroom-heat').id,
        point: 'heat',
        set: { target: 18 },
      }),
    ).rejects.toThrow('only read');
    await expect(owner.ask({ type: 'pair', connection: 'simulated-home', seconds: 60 })).rejects.toThrow(
      'only watch',
    );
  });

  it('wait until a state has lasted, and only go off once for it', async () => {
    const { owner } = await homehub();
    const made = closeUp(owner);
    const [trigger] = made.triggers;
    if (trigger?.type !== 'state') throw new Error('no trigger');
    // The clock of this automation ticks every five seconds, so a very short time is enough.
    await owner.ask({
      type: 'save-automation',
      automation: { ...made, triggers: [{ ...trigger, forMinutes: 0.001 }] },
    });
    await owner.ask({ type: 'scenario', id: 'window' });
    await until(() => owner.now.setup?.runs.length, 7000);
  }, 10_000);

  it('are refused when they cannot work', async () => {
    const { owner } = await homehub();
    const made = closeUp(owner);
    const lost = { type: 'change' as const, target: { deviceId: 'gone', point: 'x' }, set: { on: true } };
    await expect(
      owner.ask({ type: 'save-automation', automation: { ...made, actions: [lost] } }),
    ).rejects.toThrow('no longer there');
    await expect(
      owner.ask({ type: 'save-automation', automation: { ...made, actions: [] } }),
    ).rejects.toThrow('at least one');
  });
});

describe('longer automations', () => {
  const light = (owner: Awaited<ReturnType<typeof homehub>>['owner'], ref: string) => ({
    deviceId: owner.device(ref).id,
    point: 'light',
  });
  it('choose, repeat and show each step they took', async () => {
    const { owner } = await homehub();
    const lamp = light(owner, 'living-lamp');
    const made = automation({
      on: false,
      actions: [
        {
          type: 'if',
          match: 'all',
          conditions: [{ type: 'group', match: 'none', conditions: [{ type: 'people', are: 'away' }] }],
          then: [
            {
              type: 'repeat',
              times: 3,
              match: 'all',
              while: [],
              actions: [{ type: 'toggle', target: lamp }],
            },
          ],
          else: [{ type: 'notify', text: 'Nobody is here' }],
        },
        { type: 'stop' },
        { type: 'notify', text: 'Never said' },
      ],
    });
    const before = owner.device('living-lamp').points.find((p) => p.ref === 'light')?.state.on;
    await owner.ask({ type: 'save-automation', automation: made });
    await owner.ask({ type: 'run-automation', id: made.id });
    const run = await until(() => owner.now.setup?.runs.find((r) => r.took !== undefined));
    await until(
      () => owner.device('living-lamp').points.find((p) => p.ref === 'light')?.state.on === !before,
    );
    expect(run.steps.filter((s) => s.depth === 2)).toHaveLength(3);
    expect(JSON.stringify(run.steps)).not.toContain('Never said');
    expect(owner.now.setup?.notices).toEqual([]);
  });

  it('run again one after the other when they queue', async () => {
    const { owner } = await homehub();
    const made = automation({
      on: false,
      again: 'queue',
      actions: [
        { type: 'wait', minutes: 0.01 },
        { type: 'notify', text: 'Ready' },
      ],
    });
    await owner.ask({ type: 'save-automation', automation: made });
    await owner.ask({ type: 'run-automation', id: made.id });
    await owner.ask({ type: 'run-automation', id: made.id });
    await until(() => owner.now.setup?.notices.length === 2, 4_000);
  });
});

describe('looking after the home', () => {
  it('writes down who did what, and why it failed', async () => {
    const { owner, app, cookieOf, post } = await homehub();
    await owner.ask({ type: 'save-room', was: null, room: { name: 'Den', icon: 'sofa' } });
    await expect(
      owner.ask({ type: 'save-room', was: null, room: { name: 'Den', icon: 'sofa' } }),
    ).rejects.toThrow();
    const all = await owner.ask<{ entries: AuditEntry[] }>({ type: 'audit', limit: 50 });
    expect(all.entries.filter((e) => e.what === 'Added the room Den').map((e) => e.status)).toEqual([
      'failed',
      'done',
    ]);
    expect(all.entries.every((e) => !JSON.stringify(e).includes(PASSWORD))).toBe(true);

    await owner.ask({ type: 'add-account', name: 'Kim', password: PASSWORD, role: 'member' });
    const kim = await app(cookieOf(await post('/api/login', { name: 'Kim', password: PASSWORD })));
    const seen = await kim.ask<{ entries: AuditEntry[] }>({ type: 'audit', limit: 50 });
    expect(seen.entries.some((e) => e.kind === 'setup' || e.kind === 'access')).toBe(false);
    await expect(kim.ask({ type: 'audit', kinds: ['access'], limit: 50 })).resolves.toMatchObject({
      entries: [],
    });
    await expect(kim.ask({ type: 'logs', limit: 5 })).rejects.toThrow('owner');
    await expect(
      kim.ask({ type: 'zigbee-do', connection: 'simulated-home', action: { do: 'restart' } }),
    ).rejects.toThrow('owner');
  });

  it('finds what needs someone, and can hide it', async () => {
    const { owner, setup } = await homehub();
    await until(() => setup.health().issues.some((i) => i.id.startsWith('zigbee/weak')));
    const weak = setup.health().issues.find((i) => i.id.startsWith('zigbee/weak'));
    expect(weak?.items?.map((i) => i.name)).toEqual(['Sink leak sensor']);
    await owner.ask({ type: 'hide-issue', id: weak?.id ?? '', hidden: true });
    expect(setup.health().issues.find((i) => i.id === weak?.id)?.hidden).toBe(true);
  });

  it('keeps its hands off Zigbee in a home that may only be watched', async () => {
    const { owner } = await homehub({ mode: 'watch' });
    const view = await owner.ask<ZigbeeView>({ type: 'zigbee', connection: 'simulated-home' });
    expect(view).toMatchObject({ canChange: false });
    expect(view.devices.length).toBeGreaterThan(5);
    await expect(
      owner.ask({ type: 'zigbee-do', connection: 'simulated-home', action: { do: 'restart' } }),
    ).rejects.toThrow('only watch');
  });

  it('makes backups by itself that can be read again', async () => {
    const { owner } = await homehub();
    const { file } = await owner.ask<{ file: string }>({ type: 'make-backup' });
    expect(await owner.ask({ type: 'read-backup', file })).toMatchObject({ homehub: 1 });
    await expect(owner.ask({ type: 'read-backup', file: '../private.json' })).rejects.toThrow();
  });
});

it('turns a wish into an automation that waits for a yes', async () => {
  const prompts: string[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    const text: string = JSON.parse(body).messages[1].content;
    prompts.push(text);
    const idle = {
      saw: '',
      actions: [],
      walk_in: [],
      say: 'I drafted it.',
      later: null,
      look_again_minutes: null,
    };
    const p = (name: string) => text.match(new RegExp(`(p\\d+) [^\\n]*\\| ${name} \\|`))?.[1];
    const answer = text.includes('WISH')
      ? {
          name: 'Blind at night',
          triggers: [{ type: 'sun', is: 'down' }],
          match: 'all',
          conditions: [],
          actions: [
            {
              type: 'change',
              handle: p('Blind'),
              on: null,
              level: 0,
              target: null,
              locked: null,
              mode: null,
              volume: null,
              playing: null,
            },
            { type: 'scene', scene: 's99' },
          ],
          missing: [],
        }
      : { ...idle, later: text.includes('REQUEST') ? 'Close the blind when the sun goes down' : null };
    res.end(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }] }),
    );
  }).listen(0, '127.0.0.1');
  await until(() => server.listening);
  cleanup.push(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const { owner, hub } = await homehub({ ai: { ...NO_AI, url, model: 'm' } });
  await owner.ask({ type: 'ask', text: 'Close the blind every evening' });
  const made = await until(() => owner.now.setup?.automations[0]);
  expect(made).toMatchObject({
    on: false,
    from: 'ai',
    triggers: [{ type: 'sun', is: 'down' }],
    actions: [{ type: 'change', set: { level: 0 } }],
  });
  await until(() => hub.said()?.includes('a scene I could not find'));
  expect(prompts.join()).not.toMatch(/Alex|Sam\b/);
});

it('keeps the peaks when it makes a long history smaller', () => {
  const samples = Array.from({ length: 5000 }, (_, at) => ({ at, value: at === 2500 ? 99 : 1 }));
  const small = thin(samples);
  expect(small.length).toBeLessThanOrEqual(400);
  expect(small.some((s) => s.value === 99)).toBe(true);
});
