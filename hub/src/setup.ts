import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { Adapter } from './adapters/adapter.ts';
import { copyAutomation, copyDashboard } from './adapters/home-assistant-import.ts';
import { type SimulatedHome, simulatedHome } from './adapters/simulated-home.ts';
import { type VirtualHome, virtualSwitches } from './adapters/virtual.ts';
import { isNamed } from './areas.ts';
import { help } from './assistant.ts';
import { entry, fromActivity, fromEvent, fromRequest } from './audit.ts';
import { problems, RUNS_KEPT, runAutomations } from './automations.ts';
import type { Bus } from './bus.ts';
import {
  type AiSettings,
  Automation,
  type Connection,
  Dashboard,
  type Run,
  Scene,
  Settings,
  type Target,
} from './config.ts';
import { openService } from './adapters/open.ts';
import { lookAround } from './discovery.ts';
import { draftAutomation, draftDashboard, startDashboard } from './draft.ts';
import { findIssues } from './health.ts';
import { HISTORY_DAYS, type History, thin } from './history.ts';
import type { Hub } from './hub.ts';
import type { Journal } from './journal.ts';
import { type Answer, assertAtHome, localModel } from './local-model.ts';
import { type ClientRequest, FOR_OWNERS } from './request.ts';
import { CONNECTION_TYPES, missing, service } from './services.ts';
import type {
  Advice,
  CarriedService,
  ConnectionView,
  ForeignAutomation,
  Health,
  Notice,
  Sample,
  ServerMessage,
  Setup,
  Tried,
} from './types.ts';
import type { Member, Vault } from './vault.ts';

const DAY = 86_400_000;
const NOTICES_KEPT = 100;
const BACKUPS_KEPT = 14;
const NO_AI = 'No AI is connected yet. Add your local model in Settings.';
const VIRTUAL = 'virtual';
const TRY_MS = 15_000;
/** Devices can follow a moment after the connection itself. */
const TRY_SETTLE_MS = 1_200;

/** A backup holds what people set up. It has no passwords, tokens or history. */
const Backup = z.object({
  homehub: z.literal(1),
  at: z.string(),
  settings: Settings,
  dashboards: z.array(Dashboard),
  automations: z.array(Automation),
  scenes: z.array(Scene),
  /** Which device each id was, so a backup also fits a hub that learned the devices anew. */
  devices: z.record(z.string(), z.object({ adapter: z.string(), ref: z.string() })),
});

const host = (address: string) => new URL(address.includes('://') ? address : `http://${address}`).hostname;

/** Everything people can set up, and every request the app can make. */
export async function openSetup(options: {
  bus: Bus;
  hub: Hub;
  vault: Vault;
  history: History;
  journal: Journal;
  /** Where the daily backups go. None are made without it. */
  backupDir?: string;
  /** Used the first time only. After that, what people saved counts. */
  first: { settings: Settings; ai: AiSettings; connections: Connection[] };
  madeUp: boolean;
  version: string;
  aiTimeoutMs?: number;
}) {
  const { bus, hub, vault, history, journal, backupDir } = options;
  const kept = {
    settings: await bus.store<Settings>('settings'),
    dashboards: await bus.store<Dashboard>('dashboards'),
    automations: await bus.store<Automation>('automations'),
    scenes: await bus.store<Scene>('scenes'),
    runs: await bus.store<Run>('runs'),
    notices: await bus.store<Notice>('notices'),
    hidden: await bus.store<{ id: string }>('hidden'),
  };
  const byId = <T extends { id: string }>(items: T[]) => new Map(items.map((i) => [i.id, i]));
  /** Fills in what an older version did not know yet. */
  const upToDate = <T>(items: T[], shape: { safeParse(v: unknown): { success: boolean; data?: T } }) =>
    items.map((i) => shape.safeParse(i).data ?? i);
  const dashboards = byId(upToDate(await kept.dashboards.all(), Dashboard));
  const automations = byId(upToDate(await kept.automations.all(), Automation));
  const hidden = new Set((await kept.hidden.all()).map((h) => h.id));
  const scenes = byId(await kept.scenes.all());
  let runs = (await kept.runs.all()).sort((a, b) => b.at.localeCompare(a.at));
  let notices = (await kept.notices.all()).sort((a, b) => b.at.localeCompare(a.at));
  const since = new Date().toISOString();
  const clients = new Map<(message: ServerMessage) => void, Member>();
  let simulated: SimulatedHome | null = null;
  let virtual: VirtualHome | null = null;
  let answer: Answer | null = null;
  let foreign: ForeignAutomation[] = [];
  const warn = (error: unknown) => console.warn(error instanceof Error ? error.message : String(error));

  // Waits and runs from before a restart are over.
  for (const run of runs)
    if (run.result === 'running') {
      run.result = 'stopped';
      kept.runs.put(run.id, run).catch(warn);
    }

  const stored = (await kept.settings.all())[0];
  hub.useSettings(stored ? Settings.parse(stored) : options.first.settings);
  if (!stored) await kept.settings.put('all', options.first.settings);

  // --- Telling the app -------------------------------------------------------------------------------

  const ai = () => vault.ai() ?? options.first.ai;
  const list = () => [...automations.values()].sort((a, b) => a.name.localeCompare(b.name));

  function view(me: Member): Setup {
    const owner = me.role === 'owner';
    const { url, model, effort, callsPerDay, key } = ai();
    const devices = hub.house.snapshot().devices;
    return {
      me,
      settings: hub.settings(),
      dashboards: [...dashboards.values()].sort((a, b) => a.order - b.order),
      automations: list(),
      scenes: [...scenes.values()].sort((a, b) => a.name.localeCompare(b.name)),
      runs,
      connections: vault.connections().map((c): ConnectionView => ({
        id: c.id,
        type: c.type,
        name: c.name,
        address: owner ? (c.address ?? null) : null,
        hasSecret: !!c.secret,
        user: owner ? (c.user ?? '') : '',
        topic: c.topic ?? '',
        options: owner ? (c.options ?? {}) : {},
        mode: c.mode,
        off: c.off ?? false,
        devices: devices.filter((d) => d.connection.adapter === c.id && !d.virtual).length,
        canPair: hub.adapter(c.id)?.pair !== undefined,
        canImport: hub.adapter(c.id)?.automations !== undefined,
        zigbee: !!zigbeeOf(c.id),
      })),
      notices,
      accounts: owner ? vault.accounts() : [me],
      ai: owner
        ? { url, model, effort, callsPerDay, hasKey: key !== '' }
        : { url: '', model: '', effort: '', callsPerDay, hasKey: false },
      system: { version: options.version, since, madeUp: options.madeUp, historyDays: HISTORY_DAYS },
    };
  }

  let pushing = false;
  /** Several changes at once reach the app as one. */
  function push() {
    if (pushing) return;
    pushing = true;
    setTimeout(() => {
      pushing = false;
      for (const [client, member] of clients) client({ type: 'setup', setup: view(member) });
    }, 20);
  }

  function notify(text: string, from: string) {
    const notice: Notice = { id: randomUUID(), at: new Date().toISOString(), text, from, read: false };
    notices = [notice, ...notices];
    for (const old of notices.splice(NOTICES_KEPT)) kept.notices.delete(old.id).catch(warn);
    kept.notices.put(notice.id, notice).catch(warn);
    push();
  }

  // --- Automations -----------------------------------------------------------------------------------

  async function turn(id: string, on: boolean) {
    const automation = automations.get(id);
    if (!automation) throw new Error('That automation is no longer there');
    if (on && !automation.triggers.length) throw new Error('Nothing starts it yet. Add a trigger first.');
    const next = { ...automation, on };
    automations.set(id, next);
    await kept.automations.put(id, next);
    push();
  }

  const engine = runAutomations(hub, {
    automations: list,
    scenes: () => [...scenes.values()],
    turn,
    notify,
    keepRun(run) {
      runs = [run, ...runs.filter((r) => r.id !== run.id)].sort((a, b) => b.at.localeCompare(a.at));
      for (const old of runs.splice(RUNS_KEPT)) kept.runs.delete(old.id).catch(warn);
      kept.runs.put(run.id, run).catch(warn);
      push();
    },
  });

  async function draft(wish: string) {
    if (!answer) throw new Error(NO_AI);
    return draftAutomation(answer, wish, hub.house.snapshot(), [...scenes.values()]);
  }

  hub.tellMind({
    standing: engine.lines,
    /** People asked the AI for something that must happen later or every time. It waits for their check. */
    onLater(wish) {
      draft(wish).then(
        async ({ automation, missing }) => {
          if (!automation.actions.length) throw new Error('nothing to do came out of it');
          automations.set(automation.id, automation);
          await kept.automations.put(automation.id, automation);
          push();
          const gap = missing.length ? ` I could not include: ${missing.join('; ')}.` : '';
          hub.speak(`I drafted the automation "${automation.name}". Check it and turn it on.${gap}`);
        },
        (error) => hub.speak(`I could not draft that automation: ${error.message}`),
      );
    },
  });

  // --- History ---------------------------------------------------------------------------------------

  const historyKey = (t: Target) => `${t.deviceId}/${t.point}`;
  const stopHistory = hub.onEvents((events) => {
    const house = hub.house.snapshot();
    for (const event of events) {
      const told = fromEvent(event, house);
      if (told) journal.audit(told);
      if (event.type === 'point')
        history.keep(historyKey({ deviceId: event.device.id, point: event.point.ref }), event.point);
      if (event.type === 'doubt')
        for (const point of event.device.points)
          history.keep(historyKey({ deviceId: event.device.id, point: point.ref }), {
            ...point,
            known: point.known && !event.device.doubt,
          });
    }
  });
  /** Catches what was already so when the hub started. */
  function keepAll() {
    for (const device of hub.house.snapshot().devices)
      if (!device.doubt)
        for (const point of device.points)
          history.keep(historyKey({ deviceId: device.id, point: point.ref }), point);
  }
  const hourly = setInterval(() => {
    keepAll();
    history.forgetOld();
    journal.forgetOld();
    dailyBackup().catch(warn);
  }, 3_600_000);

  async function read(target: Target, from: number, to: number): Promise<Sample[]> {
    const own = history.read(historyKey(target), from, to);
    const found = hub.find(target.deviceId, target.point);
    const start = own[0]?.at ?? to;
    if (!found || start <= from) return thin(own);
    // The system behind the connection may remember longer than Homehub has been running.
    const older = await hub
      .adapter(found.device.connection.adapter)
      ?.history?.(target.point, Math.max(from, to - 31 * DAY), start)
      .catch(() => []);
    return thin([...(older ?? []).filter((s) => s.at < start), ...own]);
  }

  // --- Connections -----------------------------------------------------------------------------------

  async function makeAdapter(c: Connection): Promise<Adapter> {
    const control = c.mode !== 'watch';
    if (c.type === 'simulated') {
      const home = simulatedHome({ control });
      simulated = home;
      return control ? { ...home, id: c.id } : { ...home, id: c.id, execute: undefined, pair: undefined };
    }
    if (c.type === 'virtual') {
      virtual = await virtualSwitches(c.id, bus);
      return virtual;
    }
    const { type, address } = c;
    const gap = missing(type, c);
    if (gap) throw new Error(`Fill in: ${gap.label}`);
    if (!address) throw new Error('Fill in: Address');
    await assertAtHome(host(address));
    return openService({ ...c, type, address }, control);
  }

  async function open(c: Connection) {
    if (c.off) return hub.turnOff(c.id);
    await hub.connectAdapter(await makeAdapter(c), c.mode);
    setTimeout(() => {
      keepAll();
      makeFirstDashboard().catch(warn);
    }, 1500).unref();
  }

  async function importDashboards(connection: string) {
    const found = (await hub.adapter(connection)?.dashboards?.()) ?? [];
    const results: { id: string; title: string; lost: number }[] = [];
    for (const { title, config } of found) {
      // Home Assistant calls its own one Overview, which is a page of Homehub as well.
      const name =
        title === 'Overview' ? (vault.connections().find((c) => c.id === connection)?.name ?? title) : title;
      const { dashboard, lost } = copyDashboard(name, config, hub.house.snapshot());
      if (!dashboard.sections.length) continue;
      const order = Math.max(0, ...[...dashboards.values()].map((d) => d.order)) + 1;
      dashboards.set(dashboard.id, { ...dashboard, order });
      await kept.dashboards.put(dashboard.id, { ...dashboard, order });
      results.push({ id: dashboard.id, title: dashboard.title, lost });
    }
    push();
    return results;
  }

  /** Nobody starts with an empty screen. What people already made elsewhere comes first. */
  async function makeFirstDashboard() {
    if (dashboards.size) return;
    for (const c of vault.connections()) await importDashboards(c.id).catch(warn);
    if (dashboards.size) return;
    const made = startDashboard(hub.house.snapshot());
    if (!made.sections.length) return;
    dashboards.set(made.id, made);
    await kept.dashboards.put(made.id, made);
    push();
  }

  /** What people sent, on top of what was there. Anything they leave out stays, and an empty text clears it. */
  function complete(wanted: Omit<Connection, 'id'> & { id?: string }): Connection {
    const old = vault.connections().find((c) => c.id === wanted.id);
    if (wanted.id && !old) throw new Error('That connection is no longer there');
    if (old && old.type !== wanted.type) throw new Error('A connection cannot become another kind');
    const taken = new Set(vault.connections().map((c) => c.id));
    let id = old?.id ?? wanted.type;
    for (let n = 2; !old && taken.has(id); n++) id = `${wanted.type}-${n}`;
    const next: Connection = { ...old, ...wanted, id };
    // A token must never be sent to another address than the one it was given for.
    next.secret = wanted.secret || (old?.address === next.address ? old?.secret : undefined);
    for (const key of ['address', 'user', 'secret', 'topic'] as const) if (!next[key]) delete next[key];
    return next;
  }

  async function saveConnection(wanted: Omit<Connection, 'id'> & { id?: string }) {
    const next = complete(wanted);
    const { id } = next;
    const old = vault.connections().some((c) => c.id === id);
    const adapter = await makeAdapter(next);
    if (old) await hub.disconnect(id, false);
    vault.keepConnection(next);
    if (next.off) await hub.turnOff(id);
    else await hub.connectAdapter(adapter, next.mode);
    setTimeout(keepAll, 1500).unref();
    push();
    return { id };
  }

  const connection = (id: string) => {
    const found = vault.connections().find((c) => c.id === id);
    if (!found) throw new Error('That connection is no longer there');
    return found;
  };

  /** Listens to a service for a moment, so people know that it works before they keep it. */
  async function tryConnection(wanted: Omit<Connection, 'id'> & { id?: string }): Promise<Tried> {
    const adapter = await makeAdapter({ ...complete(wanted), mode: 'watch' });
    const names = new Map<string, string>();
    let facts: Record<string, string> = {};
    try {
      await new Promise<void>((resolve, reject) => {
        const late = setTimeout(() => reject(new Error('It did not answer in time')), TRY_MS);
        const started = adapter.start((message) => {
          if (message.type === 'devices') for (const d of message.devices) names.set(d.ref, d.name);
          if (message.type !== 'link') return;
          facts = message.facts ?? facts;
          clearTimeout(late);
          if (message.up) setTimeout(resolve, TRY_SETTLE_MS);
          else reject(new Error(message.detail ?? 'It does not answer'));
        });
        started.catch(reject);
      });
    } finally {
      await adapter.stop();
    }
    return { devices: [...names.values()].sort().slice(0, 12), count: names.size, facts };
  }

  /** What other systems bring along, and which of it Homehub could talk to directly. */
  async function carriedServices(): Promise<CarriedService[]> {
    const all = await Promise.all(
      vault.connections().map(async (c) =>
        ((await hub.adapter(c.id)?.carries?.()) ?? []).map((s) => ({
          ...s,
          connection: c.id,
          type: CONNECTION_TYPES.find((t) => service(t).inHomeAssistant?.includes(s.domain)) ?? null,
        })),
      ),
    );
    return all.flat();
  }

  async function loadForeign() {
    const house = hub.house.snapshot();
    const all = await Promise.all(
      vault.connections().map(async (c) => {
        const found =
          (await hub
            .adapter(c.id)
            ?.automations?.()
            .catch(() => [])) ?? [];
        return found.map((a) => copyAutomation(a, c.id, house));
      }),
    );
    foreign = all.flat().sort((a, b) => a.name.localeCompare(b.name));
    for (const [client, member] of clients)
      if (member.role === 'owner') client({ type: 'foreign', automations: foreign });
    return foreign.length;
  }

  // --- The AI ----------------------------------------------------------------------------------------

  function useAi() {
    const { url, model, key, effort, callsPerDay } = ai();
    if (!url || !model) {
      answer = null;
      hub.useMind({ think: null, mindDetail: NO_AI, callLimit: callsPerDay });
      return;
    }
    const made = localModel({
      url,
      model,
      key: key || undefined,
      effort: effort || undefined,
      timeoutMs: options.aiTimeoutMs,
    });
    answer = made.answer;
    return hub.useMind({
      think: made.think,
      mindDetail: 'Watching the house',
      callLimit: callsPerDay,
      checkMind: made.check,
    });
  }

  // --- Settings --------------------------------------------------------------------------------------

  async function useSettings(next: Settings) {
    hub.useSettings(Settings.parse(next));
    await kept.settings.put('all', hub.settings());
    push();
  }

  /** Renames a room everywhere, and remembers the old name for devices that still use it. */
  async function saveRoom(was: string | null, room: { name: string; icon: string }) {
    const s = structuredClone(hub.settings());
    const old = s.rooms.find((r) => r.name === was);
    if (room.name !== was && s.rooms.some((r) => r.name === room.name))
      throw new Error('There is already a room with that name');
    const before = was && was !== room.name ? [was] : [];
    const next = {
      ...room,
      was: [...new Set([...(old?.was ?? []), ...before])].filter((n) => n !== room.name),
    };
    s.rooms = old ? s.rooms.map((r) => (r === old ? next : r)) : [...s.rooms, next];
    if (was && was !== room.name) {
      for (const d of Object.values(s.devices)) if (d.room === was) d.room = room.name;
      for (const n of Object.values(s.names)) if (n.room === was) n.room = room.name;
      for (const d of dashboards.values()) {
        const changed = {
          ...d,
          sections: d.sections.map((x) => ({
            ...x,
            cards: x.cards.map((c) => (c.type === 'room' && c.room === was ? { ...c, room: room.name } : c)),
          })),
        };
        if (JSON.stringify(changed) === JSON.stringify(d)) continue;
        dashboards.set(d.id, changed);
        await kept.dashboards.put(d.id, changed);
      }
    }
    await useSettings(s);
  }

  async function savePoint(r: Extract<ClientRequest, { type: 'save-point' }>) {
    const found = hub.find(r.target.deviceId, r.target.point);
    if (!found) throw new Error('That device is not here');
    const { device, point } = found;
    const s = structuredClone(hub.settings());
    const key = `${device.connection.ref}/${point.ref}`;
    /** Settings may name the same point in a shorter way. Both mean this one. */
    const take = <T>(all: Record<string, T>): T | undefined => {
      let value: T | undefined;
      for (const name of Object.keys(all))
        if (isNamed(name, device, point)) {
          value = all[name];
          delete all[name];
        }
      return value;
    };
    if (r.name !== undefined || r.room !== undefined) {
      const old = take(s.names);
      const name = r.name || (r.name === '' ? point.sourceName : old?.name) || point.name;
      const room = r.room === undefined ? old?.room : (r.room ?? undefined);
      if (name !== (point.sourceName ?? point.name) || room) s.names[key] = { name, ...(room && { room }) };
    }
    if (r.powers !== undefined) {
      if (r.powers && point.kind !== 'switch') throw new Error('Only a switch can power a light');
      take(s.lightSwitches);
      if (r.powers) s.lightSwitches[key] = r.powers;
    }
    if (r.policy !== undefined) {
      take(s.ai.policies);
      if (r.policy) s.ai.policies[key] = r.policy;
    }
    if (r.hidden !== undefined) {
      s.hiddenPoints = s.hiddenPoints.filter((n) => !isNamed(n, device, point));
      if (r.hidden) s.hiddenPoints.push(key);
    }
    await useSettings(s);
  }

  // --- Backup ----------------------------------------------------------------------------------------

  const backup = () => ({
    homehub: 1 as const,
    at: new Date().toISOString(),
    settings: hub.settings(),
    dashboards: [...dashboards.values()],
    automations: list(),
    scenes: [...scenes.values()],
    devices: Object.fromEntries(hub.house.snapshot().devices.map((d) => [d.id, d.connection])),
  });

  async function restore(raw: unknown) {
    const parsed = Backup.safeParse(raw);
    if (!parsed.success) throw new Error('This file is not a Homehub backup');
    const now = new Map(
      hub.house.snapshot().devices.map((d) => [`${d.connection.adapter} ${d.connection.ref}`, d.id]),
    );
    let text = JSON.stringify(parsed.data);
    for (const [id, c] of Object.entries(parsed.data.devices)) {
      const current = now.get(`${c.adapter} ${c.ref}`);
      if (current && current !== id) text = text.replaceAll(id, current);
    }
    const data = Backup.parse(JSON.parse(text));
    const replace = async <T extends { id: string }>(
      target: Map<string, T>,
      store: { put(key: string, value: T): Promise<void>; delete(key: string): Promise<void> },
      next: T[],
    ) => {
      for (const id of target.keys()) if (!next.some((n) => n.id === id)) await store.delete(id);
      target.clear();
      for (const item of next) {
        target.set(item.id, item);
        await store.put(item.id, item);
      }
    };
    await replace(dashboards, kept.dashboards, data.dashboards);
    await replace(automations, kept.automations, data.automations);
    await replace(scenes, kept.scenes, data.scenes);
    await useSettings(data.settings);
  }

  const hash = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 32);

  function backups(): { file: string; at: string; size: number }[] {
    if (!backupDir || !existsSync(backupDir)) return [];
    return readdirSync(backupDir)
      .filter((f) => /^homehub-[\d-]+\.json$/.test(f))
      .map((file) => {
        const { mtime, size } = statSync(join(backupDir, file));
        return { file, at: mtime.toISOString(), size };
      })
      .sort((a, b) => b.at.localeCompare(a.at));
  }
  function makeBackup() {
    if (!backupDir) throw new Error('This Homehub has no place for backups');
    mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const file = `homehub-${new Date().toLocaleString('sv').replace(/[ :]/g, '-')}.json`;
    writeFileSync(join(backupDir, file), JSON.stringify(backup(), null, 2), { mode: 0o600 });
    for (const old of backups().slice(BACKUPS_KEPT)) rmSync(join(backupDir, old.file));
    pushHealth();
    return { file };
  }
  async function dailyBackup() {
    const [last] = backups();
    if (backupDir && (!last || Date.now() - Date.parse(last.at) > DAY - 3_600_000)) makeBackup();
  }

  // --- Health ----------------------------------------------------------------------------------------

  const zigbeeOf = (id: string) => hub.adapter(id)?.zigbee;
  function zigbee(id: string) {
    const found = zigbeeOf(id);
    if (!found) throw new Error('This service has no Zigbee network');
    return found;
  }
  const allZigbee = () =>
    new Map(
      vault.connections().flatMap((c) => (zigbeeOf(c.id) ? [[c.id, zigbee(c.id).view()] as const] : [])),
    );

  function health(): Health {
    const space = backupDir ? statfsSync(dirname(backupDir)) : null;
    const free = space && space.bavail * space.bsize;
    const lastBackup = backups()[0]?.at ?? null;
    const megabytes = (n: number) => Math.round((n / 1024 ** 2) * 10) / 10;
    return {
      at: new Date().toISOString(),
      issues: findIssues({
        house: hub.house.snapshot(),
        connections: vault.connections(),
        zigbee: allZigbee(),
        automations: list(),
        scenes: [...scenes.values()],
        runs,
        mind: hub.mind(),
        hasAi: answer !== null,
        free,
        lastBackup,
        hidden,
        now: Date.now(),
      }),
      system: {
        since,
        memory: megabytes(process.memoryUsage().rss),
        history: megabytes(history.size()),
        journal: megabytes(journal.size()),
        free: free && megabytes(free),
        node: process.version,
        messagesPerMinute: hub.messagesPerMinute(),
        lastBackup,
        errorsToday: journal.troubles(new Date().setHours(0, 0, 0, 0)),
      },
    };
  }
  function pushHealth() {
    if (!clients.size) return;
    const now = health();
    for (const client of clients.keys()) client({ type: 'health', health: now });
  }
  const healthTimer = setInterval(pushHealth, 20_000);

  // --- Help on every page ----------------------------------------------------------------------------

  async function consult(r: Extract<ClientRequest, { type: 'consult' }>, me: Member): Promise<Advice> {
    if (!answer) throw new Error(NO_AI);
    hub.spend();
    const made = await help(answer, r, {
      house: hub.house.snapshot(),
      rooms: hub.settings().rooms.map((x) => x.name),
      automations: list(),
      scenes: [...scenes.values()],
      runs,
      issues: health().issues.filter((i) => !i.hidden),
      // The log can name addresses and accounts, which are for the owners.
      logs: me.role === 'owner' ? journal.logs({ level: 'warn', limit: 10 }) : [],
      zigbee: allZigbee(),
      services: vault.connections().map(({ id, name, type, mode }) => ({ id, name, type, mode })),
    });
    const owner = me.role === 'owner';
    const { wish } = made;
    if (wish?.kind === 'house') hub.people.ask(wish.text);
    const house = hub.house.snapshot();
    return {
      say: made.say,
      changes: owner ? made.changes : [],
      automation: owner && wish?.kind === 'automation' ? await draft(wish.text) : null,
      dashboard:
        owner && wish?.kind === 'dashboard'
          ? await draftDashboard(answer, wish.text, house, [...scenes.values()])
          : null,
      asked: wish?.kind === 'house',
    };
  }

  // --- Requests --------------------------------------------------------------------------------------

  async function remove<T>(all: Map<string, T>, store: { delete(key: string): Promise<void> }, id: string) {
    all.delete(id);
    await store.delete(id);
    push();
  }

  /** Carries out a request, and writes down who asked for it and whether it worked. */
  async function handle(r: ClientRequest, me: Member): Promise<unknown> {
    if (FOR_OWNERS.has(r.type) && me.role !== 'owner')
      throw new Error('Only an owner of the home can do that');
    const told = fromRequest(r, view(me), hub.house.snapshot(), (id) => zigbeeOf(id)?.view());
    try {
      const result = await carryOut(r, me);
      if (told) journal.audit(entry(me.name, told));
      return result;
    } catch (error) {
      if (told) journal.audit(entry(me.name, { ...told, why: warnText(error) }, 'failed'));
      throw error;
    }
  }

  async function carryOut(r: ClientRequest, me: Member): Promise<unknown> {
    switch (r.type) {
      case 'change':
        return hub.people.change(r.deviceId, r.point, r.set);
      case 'undo':
        return hub.people.undo(r.id);
      case 'answer':
        return hub.people.answer(r.id, r.yes);
      case 'ask':
        return hub.people.ask(r.text);
      case 'pause':
        return hub.people.pause(r.on);
      case 'scenario':
        return simulated?.play(r.id);
      case 'run-scene': {
        const scene = scenes.get(r.id);
        if (!scene) throw new Error('That scene is no longer there');
        const results = await Promise.allSettled(
          scene.states.map((s) => hub.people.change(s.target.deviceId, s.target.point, s.set)),
        );
        const failed = results.flatMap((x) => (x.status === 'rejected' ? [warnText(x.reason)] : []));
        if (failed.length)
          throw new Error(`${failed.length} of ${results.length} did not follow. ${failed[0]}.`);
        return;
      }
      case 'run-automation': {
        const automation = automations.get(r.id);
        if (!automation) throw new Error('That automation is no longer there');
        // It may hold long waits, so the answer does not wait for the end.
        engine.start(automation, `${me.name} started it`, true).catch(warn);
        return;
      }
      case 'consult':
        return consult(r, me);
      case 'audit': {
        const { type: _, ...q } = r;
        const everyone = ['person', 'ai', 'rule', 'automation', 'event'] as const;
        // What was set up and who logged in is for the owners.
        const kinds =
          me.role === 'owner'
            ? q.kinds
            : q.kinds?.length
              ? everyone.filter((k) => q.kinds?.includes(k))
              : [...everyone];
        if (kinds && !kinds.length && q.kinds?.length) return { entries: [], actors: [] };
        return {
          entries: journal.audits({ ...q, kinds }),
          actors: me.role === 'owner' ? journal.actors() : [],
        };
      }
      case 'logs':
        return journal.logs(r);
      case 'thoughts':
        return journal.thoughts(r.before, r.limit);
      case 'hide-issue':
        if (r.hidden) {
          hidden.add(r.id);
          await kept.hidden.put(hash(r.id), { id: r.id });
        } else {
          hidden.delete(r.id);
          await kept.hidden.delete(hash(r.id));
        }
        return pushHealth();
      case 'zigbee':
        return zigbee(r.connection).view();
      case 'zigbee-settings':
        return zigbee(r.connection).settings();
      case 'zigbee-do': {
        const { act } = zigbee(r.connection);
        if (!act)
          throw new Error(
            'Homehub may only watch this service. An owner can change that under Settings, Services.',
          );
        const result = await act(r.action);
        setTimeout(pushHealth, 500).unref();
        return result ?? {};
      }
      case 'backups':
        return backups();
      case 'make-backup':
        return makeBackup();
      case 'read-backup':
        if (!backupDir || !backups().some((b) => b.file === r.file)) throw new Error('That backup is gone');
        return JSON.parse(readFileSync(join(backupDir, r.file), 'utf8'));
      case 'history':
        return Promise.all(r.targets.map((t) => read(t, r.from, r.to)));
      case 'read-notices':
        for (const n of notices)
          if (!n.read) {
            n.read = true;
            kept.notices.put(n.id, n).catch(warn);
          }
        return push();
      case 'my-password':
        if (!(await vault.check(me.name, r.old))) throw new Error('The old password is not right');
        return vault.setPassword(me.id, r.new);

      case 'save-settings':
        return useSettings(r.settings);
      case 'save-room':
        return saveRoom(r.was, r.room);
      case 'remove-room': {
        const s = structuredClone(hub.settings());
        s.rooms = s.rooms.filter((x) => x.name !== r.name);
        for (const d of Object.values(s.devices)) if (d.room === r.name) delete d.room;
        for (const n of Object.values(s.names)) if (n.room === r.name) delete n.room;
        return useSettings(s);
      }
      case 'save-device':
      case 'save-devices': {
        const s = structuredClone(hub.settings());
        for (const d of r.type === 'save-devices' ? r.devices : [r]) {
          const device = hub.house.device(d.id);
          if (!device) throw new Error('That device is not here');
          const own = { ...s.devices[d.id] };
          if (d.name !== undefined) own.name = d.name && d.name !== device.sourceName ? d.name : undefined;
          if (d.room !== undefined) own.room = d.room;
          if (d.hidden !== undefined) own.hidden = d.hidden || undefined;
          s.devices[d.id] = JSON.parse(JSON.stringify(own));
        }
        return useSettings(s);
      }
      case 'save-point':
        return savePoint(r);
      case 'forget-device': {
        const device = hub.house.device(r.id);
        if (device?.connection.adapter === VIRTUAL && virtual) {
          await virtual.remove(device.connection.ref);
          // The removal travels over the bus first.
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return hub.forgetDevice(r.id);
      }

      case 'save-dashboard':
        dashboards.set(r.dashboard.id, r.dashboard);
        await kept.dashboards.put(r.dashboard.id, r.dashboard);
        return push();
      case 'remove-dashboard':
        if (dashboards.size === 1) throw new Error('Keep at least one dashboard');
        return remove(dashboards, kept.dashboards, r.id);

      case 'save-automation': {
        const { automation } = r;
        if (automation.on) {
          if (!automation.triggers.length)
            throw new Error('Nothing starts it yet. Add a trigger, or save it turned off.');
          const [wrong] = problems(automation, hub.house.snapshot(), [...scenes.values()], list());
          if (wrong) throw new Error(`${wrong}. Change that, or save it turned off.`);
        }
        engine.cancel(automation.id);
        automations.set(automation.id, automation);
        await kept.automations.put(automation.id, automation);
        return push();
      }
      case 'remove-automation':
        engine.cancel(r.id);
        return remove(automations, kept.automations, r.id);
      case 'turn-automation':
        if (!r.on) engine.cancel(r.id);
        return turn(r.id, r.on);
      case 'draft-automation':
        return draft(r.wish);
      case 'draft-dashboard':
        if (!answer) throw new Error(NO_AI);
        return draftDashboard(answer, r.wish, hub.house.snapshot(), [...scenes.values()]);

      case 'save-scene':
        scenes.set(r.scene.id, r.scene);
        await kept.scenes.put(r.scene.id, r.scene);
        return push();
      case 'remove-scene':
        return remove(scenes, kept.scenes, r.id);

      case 'save-connection':
        return saveConnection(r.connection);
      case 'test-connection':
        return tryConnection(r.connection);
      case 'turn-connection':
        return saveConnection({ ...connection(r.id), off: !r.on });
      case 'reconnect':
        return saveConnection(connection(r.id));
      case 'carried-services':
        return carriedServices();
      case 'remove-connection':
        await hub.disconnect(r.id, true);
        vault.dropConnection(r.id);
        return push();
      case 'look-around':
        return lookAround((address) =>
          vault.connections().some((c) => c.address && host(c.address) === host(address)),
        );
      case 'pair': {
        const adapter = hub.adapter(r.connection);
        if (!adapter?.pair)
          throw new Error('Homehub may only watch this connection, so it cannot add devices');
        return adapter.pair(r.seconds);
      }
      case 'add-virtual': {
        if (!hub.adapter(VIRTUAL))
          await saveConnection({ type: 'virtual', name: 'Virtual switches', mode: 'all' });
        await virtual?.add(randomUUID(), r.name);
        return;
      }
      case 'load-foreign':
        return loadForeign();
      case 'import-dashboards':
        return importDashboards(r.connection);

      case 'save-ai': {
        const old = ai();
        // The key belongs to one server. Another address starts without it.
        const key = r.ai.key ?? (old.url === r.ai.url ? old.key : '');
        if (r.ai.url) await assertAtHome(host(r.ai.url));
        vault.keepAi({ ...r.ai, key });
        useAi();
        return push();
      }
      case 'add-account':
        await vault.addAccount(r.name, r.password, r.role);
        return push();
      case 'remove-account':
        if (r.id === me.id) throw new Error('You cannot remove yourself');
        vault.removeAccount(r.id);
        return push();
      case 'reset-password':
        return vault.setPassword(r.id, r.password);
      case 'backup':
        return backup();
      case 'restore':
        return restore(r.backup);
    }
  }
  const warnText = (error: unknown) => (error instanceof Error ? error.message : String(error));

  for (const c of vault.connections().length ? [] : options.first.connections) vault.keepConnection(c);
  for (const c of vault.connections())
    await open(c).catch((error) => warn(`The connection ${c.name} did not start: ${warnText(error)}`));
  useAi();
  hub.keepJournal({
    record(a) {
      const told = fromActivity(a);
      if (told) journal.audit(told);
    },
    thought: (t) => journal.think({ id: randomUUID(), ...t }),
    log: (source, level, text) => journal.log(level, source, text),
  });
  journal.log('info', 'homehub', `Homehub ${options.version} started`);
  // Devices need a moment to report before an automation can look at them.
  const starting = setTimeout(() => {
    engine.started();
    pushHealth();
    dailyBackup().catch(warn);
  }, 5000);

  return {
    handle,
    engine,
    vault,
    health,
    /** Who came in, and who tried to. */
    access(who: string, what: string, ok: boolean) {
      journal.audit(entry(who, { kind: 'access', what }, ok ? 'done' : 'failed'));
      if (!ok) journal.log('warn', 'homehub', `${who}: ${what}`);
    },
    connect(client: (message: ServerMessage) => void, me: Member) {
      clients.set(client, me);
      client({ type: 'setup', setup: view(me) });
      client({ type: 'scenarios', scenarios: simulated?.scenarios ?? [] });
      if (me.role === 'owner' && foreign.length) client({ type: 'foreign', automations: foreign });
      client({ type: 'health', health: health() });
      const stop = hub.connect(client);
      return () => {
        clients.delete(client);
        stop();
      };
    },
    async stop() {
      clearInterval(hourly);
      clearInterval(healthTimer);
      clearTimeout(starting);
      stopHistory();
      engine.stop();
      history.close();
      journal.close();
    },
  };
}
export type OpenSetup = Awaited<ReturnType<typeof openSetup>>;
