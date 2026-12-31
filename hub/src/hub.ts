import { randomUUID } from 'node:crypto';
import type { Adapter } from './adapters/adapter.ts';
import type { Bus } from './bus.ts';
import { endsByItself, beforeOf, holds, judge, pointKey, possible } from './guard.ts';
import { type DeviceRecord, House, type HouseEvent } from './house.ts';
import { type Decision, describe, type Think, toChange } from './mind.ts';
import type { Activity, AdapterMessage, Change, Device, MindStatus, Point, ServerMessage } from './types.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

export const TIMING = {
  /** Events that arrive together are handled in one decision. */
  settle: 3 * SECOND,
  betweenThoughts: 10 * SECOND,
  quiet: 30 * MINUTE,
  tick: 5 * SECOND,
  /** How long a device gets to show the state it was asked for. */
  effect: 10 * SECOND,
  askStays: 120 * MINUTE,
  push: 500,
};
const MAX_ACTIONS = 8;
const ACTIVITY_KEPT = 200;
const WOULD_REPEAT_MS = 6 * 60 * MINUTE;
const BURST = 20;
const REASONS_KEPT = 20;
const CONTROLLED = new Set(['light', 'switch', 'climate', 'cover', 'garage', 'lock']);

export interface HubOptions {
  bus: Bus;
  adapters: Adapter[];
  /** Null when no AI is connected. The house keeps working without it. */
  think: Think | null;
  mindDetail: string;
  callLimit: number;
  /** Tries the AI once at the start, so a wrong setting shows at once and not at the first event. */
  checkMind?: () => Promise<void>;
  timing?: Partial<typeof TIMING>;
}

/**
 * How long after midnight the next decision may be made. A few may come at once, and the rest of the daily
 * limit is spread over the day, so a busy morning does not leave the AI blind in the evening.
 */
export function notBefore(calls: number, limit: number): number {
  // At the limit there is nothing to wait for: the hub then says that it is used up.
  if (calls < BURST || calls >= limit) return 0;
  return ((calls + 1 - BURST) / limit) * 24 * 60 * MINUTE;
}

export type Hub = Awaited<ReturnType<typeof startHub>>;

export async function startHub({
  bus,
  adapters,
  think,
  mindDetail,
  callLimit,
  checkMind,
  timing,
}: HubOptions) {
  const time = { ...TIMING, ...timing };
  const devices = await bus.store<DeviceRecord>('devices');
  const activities = await bus.store<Activity>('activity');
  const meta = await bus.store<{ day: string; calls: number }>('meta');

  const house = new House(await devices.all());
  for (const a of adapters) house.addLink(a.id, a.execute !== undefined);
  let activity = (await activities.all()).sort((a, b) => b.at.localeCompare(a.at));
  let calls = (await meta.all())[0] ?? { day: '', calls: 0 };

  const clients = new Set<(message: ServerMessage) => void>();
  const saved = new Map<string, string>();
  const byHand = new Map<string, number>();
  const expected = new Map<string, { set: Change; until: number }>();
  const checks = new Map<string, number>();
  const lastLight = new Map<string, number>();
  const lastMovement = new Map<string, number>();
  const recent: { at: number; text: string }[] = [];

  let reasons: string[] = [];
  let thinking = false;
  let paused = false;
  let problem: string | null = null;
  let say: string | null = null;
  /** What a person asked while the AI was busy. It goes next. */
  let question: string | null = null;
  let lastThought = 0;
  let thoughtTimer: NodeJS.Timeout | null = null;
  let againTimer: NodeJS.Timeout | null = null;
  let pushTimer: NodeJS.Timeout | null = null;
  let lastPush = 0;
  let stopped = false;

  const warn = (error: unknown) => console.warn(error instanceof Error ? error.message : String(error));
  const send = (message: ServerMessage) => {
    for (const client of clients) client(message);
  };

  // --- What the app sees ---------------------------------------------------------------------------

  function pushHouse() {
    if (pushTimer || stopped) return;
    pushTimer = setTimeout(
      () => {
        pushTimer = null;
        lastPush = Date.now();
        send({ type: 'house', house: house.snapshot() });
      },
      Math.max(0, lastPush + time.push - Date.now()),
    );
  }

  const today = () => new Date().toLocaleDateString('sv');
  const callsToday = () => (calls.day === today() ? calls.calls : 0);

  function mind(): MindStatus {
    const base = { callsToday: callsToday(), callLimit };
    if (!think) return { ...base, state: 'off', detail: mindDetail };
    if (paused) return { ...base, state: 'paused', detail: 'Paused by you' };
    if (problem) return { ...base, state: 'error', detail: problem };
    return thinking
      ? { ...base, state: 'thinking', detail: 'Working out what to do' }
      : { ...base, state: 'watching', detail: mindDetail };
  }
  const pushMind = () => send({ type: 'mind', mind: mind(), say });

  function record(entry: Omit<Activity, 'id' | 'at'> & Partial<Pick<Activity, 'id' | 'at'>>): Activity {
    const full: Activity = { id: randomUUID(), at: new Date().toISOString(), ...entry };
    activity = [full, ...activity.filter((a) => a.id !== full.id)].sort((a, b) => b.at.localeCompare(a.at));
    for (const old of activity.splice(ACTIVITY_KEPT)) activities.delete(old.id).catch(warn);
    activities.put(full.id, full).catch(warn);
    bus.log('activity', full).catch(warn);
    send({ type: 'activity', activity });
    return full;
  }

  // --- Doing things --------------------------------------------------------------------------------

  function find(deviceId: string, ref: string): { device: Device; point: Point } | null {
    const device = house.device(deviceId);
    const point = device?.points.find((p) => p.ref === ref);
    return device && point ? { device, point } : null;
  }

  async function command(device: Device, point: Point, set: Change) {
    const key = pointKey(device.id, point.ref);
    expected.set(key, { set, until: Date.now() + time.effect });
    try {
      await bus.command(device.connection.adapter, { ref: device.connection.ref, point: point.ref, set });
    } catch (error) {
      expected.delete(key);
      throw error;
    }
  }

  /** Carries out something the AI decided, or a person approved, and records it. */
  async function carryOut(entry: Omit<Activity, 'at' | 'status'>, set: Change, minutes: number) {
    const target = entry.action && find(entry.action.deviceId, entry.action.point);
    if (!target) return;
    const { device, point } = target;
    const before = beforeOf(point, set);
    const earlier = activity.find(
      (a) =>
        a.status === 'done' && a.until && a.action?.deviceId === device.id && a.action.point === point.ref,
    );
    const action = {
      deviceId: device.id,
      point: point.ref,
      set,
      before,
      rest: { ...before, ...earlier?.action?.rest },
    };
    try {
      await command(device, point, set);
    } catch (error) {
      record({ ...entry, action, status: 'failed', why: `${device.name}: ${warnText(error)}` });
      return;
    }
    if (earlier) record({ ...earlier, status: 'ended' });
    const until = new Date(Date.now() + Math.min(Math.max(minutes, 15), 480) * MINUTE).toISOString();
    const done = record({
      ...entry,
      action,
      status: 'done',
      ...(endsByItself(point.kind, set) ? { until } : {}),
    });
    checks.set(done.id, Date.now() + time.effect);
  }
  const warnText = (error: unknown) => (error instanceof Error ? error.message : String(error));

  /** Checks results, ends temporary changes and forgets old questions. */
  async function tick() {
    const now = Date.now();
    onEvents(house.checkDoubts(now));
    for (const [id, deadline] of checks) {
      const entry = activity.find((a) => a.id === id);
      const target = entry?.action && find(entry.action.deviceId, entry.action.point);
      if (entry?.status !== 'done' || !entry.action || !target) checks.delete(id);
      else if (holds(target.point, entry.action.set)) checks.delete(id);
      else if (now > deadline) {
        checks.delete(id);
        record({ ...entry, status: 'failed', why: `${target.device.name} did not change` });
        wake(`${target.device.name} did not do what you asked`);
      }
    }
    for (const entry of activity) {
      if (entry.status === 'asked' && now - Date.parse(entry.at) > time.askStays)
        record({ ...entry, status: 'ended' });
      if (entry.status !== 'done' || !entry.until || Date.parse(entry.until) > now || !entry.action) continue;
      record({ ...entry, status: 'ended' });
      const { deviceId, point: ref, set, rest } = entry.action;
      const target = find(deviceId, ref);
      const touched = byHand.get(pointKey(deviceId, ref)) ?? 0;
      if (!target || !endsByItself(target.point.kind, set) || touched > Date.parse(entry.at)) continue;
      if (!holds(target.point, set) || possible({ ...target, set: rest })) continue;
      await command(target.device, target.point, rest).catch(warn);
    }
    if (now - lastThought > time.quiet) wake('Nothing happened for a while. Check that all is well.');
  }

  // --- Noticing things -----------------------------------------------------------------------------

  function remember(text: string) {
    const now = Date.now();
    recent.push({ at: now, text });
    while (recent.length > 60 || (recent[0] && now - recent[0].at > 30 * MINUTE)) recent.shift();
  }

  /** Turns raw changes into the few that are worth the AI's attention. */
  function notable(event: HouseEvent): string | null {
    if (event.type === 'person') {
      const { home } = event.person;
      return home === null ? null : home ? 'Someone came home' : 'Someone left the house';
    }
    if (event.type === 'sun') return event.sun === 'up' ? 'The sun came up' : 'The sun went down';
    const where = `${event.device.name}${event.device.room ? ` (${event.device.room})` : ''}`;
    if (event.type === 'doubt') {
      if (event.device.doubt === 'silent') return `${where} went silent, so its state is unknown`;
      return event.before === 'silent' && !event.device.doubt ? `${where} is back` : null;
    }
    const { point, before } = event;
    if (!before?.known || !point.known) return null;
    const { state } = point;
    if (point.kind === 'contact' && state.active !== before.state.active)
      return `${where} ${state.active ? 'opened' : 'closed'}`;
    if (point.kind === 'leak' && state.active && !before.state.active) return `${where} detects water`;
    if (point.kind === 'lock' && state.locked !== before.state.locked)
      return `${where} was ${state.locked ? 'locked' : 'unlocked'}`;
    if (point.kind === 'motion' && state.active && !before.state.active) {
      const room = event.device.room ?? event.device.id;
      const last = lastMovement.get(room) ?? 0;
      lastMovement.set(room, Date.now());
      return Date.now() - last > 30 * MINUTE ? `Movement at ${where} after a quiet time` : null;
    }
    if (point.kind === 'illuminance' && typeof state.value === 'number') {
      const key = pointKey(event.device.id, point.ref);
      const last = lastLight.get(key) ?? Number(before.state.value);
      if (state.value > last / 2 && state.value < last * 2) return null;
      lastLight.set(key, state.value);
      return `${where} went from ${last} to ${state.value} lx`;
    }
    return null;
  }

  function onEvents(events: HouseEvent[]) {
    const now = Date.now();
    for (const event of events) {
      if (event.type === 'point' && CONTROLLED.has(event.point.kind) && event.before?.known) {
        const key = pointKey(event.device.id, event.point.ref);
        const ours = expected.get(key);
        if (ours && now < ours.until && holds(event.point, ours.set)) expected.delete(key);
        else if (settableChanged(event.point, event.before)) {
          byHand.set(key, now);
          remember(`${event.device.name} was changed by a person or another system`);
        }
      }
      const reason = notable(event);
      if (!reason) continue;
      remember(reason);
      bus.log('noticed', { at: new Date(now).toISOString(), reason }).catch(warn);
      wake(reason);
    }
    if (events.length) pushHouse();
  }

  const settableChanged = (a: Point, b: Point) =>
    (['on', 'level', 'target', 'locked'] as const).some((k) => a.state[k] !== b.state[k]);

  function onReport(adapter: string, message: AdapterMessage) {
    const wasUp = house.snapshot().links[adapter]?.up ?? false;
    const { events, touched } = house.apply(adapter, message);
    for (const item of touched) {
      const json = JSON.stringify(item);
      if (saved.get(item.id) === json) continue;
      saved.set(item.id, json);
      devices.put(item.id, item).catch(warn);
    }
    // While connecting, differences are catching up with the past, not things happening now.
    if (wasUp) onEvents(events);
    pushHouse();
  }

  // --- Thinking ------------------------------------------------------------------------------------

  function wake(reason: string) {
    if (!think || paused || stopped) return;
    if (!reasons.includes(reason)) reasons = [...reasons, reason].slice(-REASONS_KEPT);
    if (thoughtTimer || thinking) return;
    const wait = Math.max(
      time.settle,
      lastThought + time.betweenThoughts - Date.now(),
      new Date().setHours(0, 0, 0, 0) + notBefore(callsToday(), callLimit) - Date.now(),
    );
    thoughtTimer = setTimeout(() => {
      thoughtTimer = null;
      consider(null).catch(warn);
    }, wait);
  }

  async function consider(request: string | null) {
    if (!think || stopped) return;
    if (callsToday() >= callLimit) {
      reasons = [];
      problem = `Today's limit of ${callLimit} decisions is used up`;
      pushMind();
      return;
    }
    if (thoughtTimer) clearTimeout(thoughtTimer);
    thoughtTimer = null;
    thinking = true;
    lastThought = Date.now();
    calls = { day: today(), calls: callsToday() + 1 };
    meta.put('calls', calls).catch(warn);
    const why = request ? [...reasons, 'A person in the house asks you something'] : reasons;
    reasons = [];
    pushMind();
    try {
      const look = describe(
        house.snapshot(),
        why,
        recent.map((r) => r.text),
        activity,
        request,
      );
      const decision = await think(look);
      const before = new Set(activity.map((a) => a.id));
      problem = null;
      for (const action of decision.actions.slice(0, MAX_ACTIONS))
        await act(action, look.handles, decision.saw, request !== null);
      if (decision.say) say = decision.say;
      // The model writes its words before the guard has judged, so the hub adds what is still open.
      const open = activity.filter((a) => a.status === 'asked' && !before.has(a.id)).map((a) => a.did);
      if (open.length)
        say = `${decision.say ?? ''} Not done yet, I need your yes: ${open.join('; ')}.`.trim();
      const minutes = decision.look_again_minutes;
      if (againTimer) clearTimeout(againTimer);
      if (minutes)
        againTimer = setTimeout(
          () => wake(`You wanted to look again: ${decision.saw}`),
          Math.min(Math.max(minutes, 1), 240) * MINUTE,
        );
    } catch (error) {
      problem = `The AI could not answer: ${warnText(error)}`;
      if (request) say = 'I could not work that out just now. Everything else in the house keeps working.';
    } finally {
      thinking = false;
      pushMind();
      const waiting = reasons.shift();
      if (question) {
        const next = question;
        question = null;
        consider(next).catch(warn);
      } else if (waiting) wake(waiting);
    }
  }

  async function act(
    wanted: Decision['actions'][number],
    handles: ReturnType<typeof describe>['handles'],
    saw: string,
    requested: boolean,
  ) {
    const seen = handles.get(wanted.handle);
    const set = toChange(wanted);
    const entry = { id: randomUUID(), by: 'ai' as const, saw, did: wanted.did, why: wanted.why };
    if (!seen || !set) {
      record({ ...entry, status: 'blocked', why: 'That device or change does not exist' });
      return;
    }
    const current = find(seen.device.id, seen.point.ref);
    if (!current) return;
    if (JSON.stringify(current.point.state) !== JSON.stringify(seen.point.state)) {
      wake(`${current.device.name} changed while you were deciding`);
      return;
    }
    const action = {
      deviceId: current.device.id,
      point: current.point.ref,
      set,
      before: beforeOf(current.point, set),
      rest: beforeOf(current.point, set),
    };
    if (holds(current.point, set)) return;
    const watching = !current.device.canAct;
    const verdict = judge(
      // In a home it may only watch, the guard still says what it would have allowed.
      { ...current, device: { ...current.device, canAct: true }, set },
      { house: house.snapshot(), activity, byHand, paused, requested, now: Date.now() },
    );
    if (watching && verdict.verdict !== 'no') {
      const repeated = activity.some(
        (a) =>
          a.status === 'would' &&
          a.action?.deviceId === action.deviceId &&
          a.action.point === action.point &&
          JSON.stringify(a.action.set) === JSON.stringify(set) &&
          Date.now() - Date.parse(a.at) < WOULD_REPEAT_MS,
      );
      const why = verdict.verdict === 'ask' ? `${wanted.why} I would ask you first.` : wanted.why;
      if (!repeated) record({ ...entry, action, status: 'would', why });
    } else if (verdict.verdict === 'do') await carryOut({ ...entry, action }, set, wanted.minutes);
    else if (verdict.verdict === 'no') record({ ...entry, action, status: 'blocked', why: verdict.because });
    else if (
      !activity.some(
        (a) =>
          a.status === 'asked' && a.action?.point === action.point && a.action.deviceId === action.deviceId,
      )
    )
      record({ ...entry, action, status: 'asked' });
  }

  // --- What people can do --------------------------------------------------------------------------

  const people = {
    async change(deviceId: string, ref: string, set: Change) {
      const target = find(deviceId, ref);
      if (!target) throw new Error('That device is not here');
      const problemWith = possible({ ...target, set });
      if (problemWith) throw new Error(problemWith);
      byHand.set(pointKey(deviceId, ref), Date.now());
      await command(target.device, target.point, set);
    },

    async undo(id: string) {
      const entry = activity.find((a) => a.id === id && a.status === 'done');
      if (!entry?.action) throw new Error('That can no longer be undone');
      await people.change(entry.action.deviceId, entry.action.point, entry.action.before);
      record({ ...entry, status: 'undone' });
      say = 'I put it back, and I leave it alone for two hours.';
      pushMind();
    },

    async answer(id: string, yes: boolean) {
      const entry = activity.find((a) => a.id === id && a.status === 'asked');
      if (!entry?.action) throw new Error('That question is no longer open');
      if (!yes) return void record({ ...entry, status: 'declined' });
      const target = find(entry.action.deviceId, entry.action.point);
      const problemWith = target ? possible({ ...target, set: entry.action.set }) : 'That device is not here';
      if (problemWith) throw new Error(problemWith);
      await carryOut(entry, entry.action.set, 480);
    },

    ask(text: string) {
      if (!think) throw new Error(mindDetail);
      if (thinking) question = text;
      else consider(text).catch(warn);
    },

    pause(on: boolean) {
      paused = on;
      reasons = [];
      pushMind();
    },
  };

  bus.onReport(onReport);
  for (const adapter of adapters) await bus.runAdapter(adapter);
  const ticker = setInterval(() => tick().catch(warn), time.tick);
  lastThought = Date.now();
  checkMind?.().catch((error) => {
    problem = `The AI could not answer: ${warnText(error)}`;
    pushMind();
  });

  return {
    house,
    people,
    activity: () => activity,
    mind,
    said: () => say,
    tick,
    connect(client: (message: ServerMessage) => void) {
      clients.add(client);
      client({ type: 'house', house: house.snapshot() });
      client({ type: 'activity', activity });
      client({ type: 'mind', mind: mind(), say });
      return () => clients.delete(client);
    },
    async stop() {
      stopped = true;
      clearInterval(ticker);
      for (const t of [thoughtTimer, againTimer, pushTimer]) if (t) clearTimeout(t);
      for (const adapter of adapters) await adapter.stop();
    },
  };
}
