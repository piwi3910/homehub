import { randomUUID } from 'node:crypto';
import type { Adapter } from './adapters/adapter.ts';
import type { Bus } from './bus.ts';
import {
  type Area,
  areaOf,
  EMPTY_MINUTES,
  emptyFor,
  findNamed,
  isNamed,
  lit,
  Settings,
  unknownNames,
  type WalkIn,
  walkIn,
} from './areas.ts';
import type { Mode } from './config.ts';
import { beforeOf, duration, endsByItself, holds, judge, pointKey, possible } from './guard.ts';
import { type DeviceRecord, House, type HouseEvent } from './house.ts';
import { isLight } from './kinds.ts';
import { type Decision, describe, type Think, toChange } from './mind.ts';
import type {
  Activity,
  AdapterMessage,
  Change,
  Device,
  LogLevel,
  MindStatus,
  Point,
  ServerMessage,
  Thought,
} from './types.ts';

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
const PATIENCE_MS = 3 * SECOND;
const MAX_ACTIONS = 8;
const ACTIVITY_KEPT = 200;
const WOULD_REPEAT_MS = 6 * 60 * MINUTE;
const BURST = 20;
const REASONS_KEPT = 20;
const CONTROLLED = new Set(['light', 'switch', 'fan', 'media', 'climate', 'cover', 'garage', 'lock']);

export interface HubOptions {
  bus: Bus;
  /** Connections to start with. One that can act may be used by the AI too. Others come with `connect`. */
  adapters?: Adapter[];
  /** Null when no AI is connected. The house keeps working without it. */
  think: Think | null;
  mindDetail: string;
  callLimit: number;
  /** What Homehub cannot find out by itself, such as which switches power lights. */
  settings?: Settings;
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
  adapters = [],
  think,
  mindDetail,
  callLimit,
  settings = Settings.parse({}),
  checkMind,
  timing,
}: HubOptions) {
  const time = { ...TIMING, ...timing };
  const devices = await bus.store<DeviceRecord>('devices');
  const activities = await bus.store<Activity>('activity');
  const meta = await bus.store<{ day: string; calls: number }>('meta');

  const choices = await bus.store<WalkIn>('walkin');
  const hands = await bus.store<{ key: string; at: number }>('hands');

  const house = new House(await devices.all(), settings);
  const running = new Map<string, Adapter>();
  let activity = (await activities.all()).sort((a, b) => b.at.localeCompare(a.at));
  let calls = (await meta.all())[0] ?? { day: '', calls: 0 };

  const clients = new Set<(message: ServerMessage) => void>();
  const saved = new Map<string, string>();
  const byHand = new Map((await hands.all()).map((h) => [h.key, h.at]));
  const chosen = new Map((await choices.all()).map((c) => [c.area, c]));
  /** Areas whose emptiness the AI already heard about. */
  const toldEmpty = new Set<string>();
  let settingsChecked = false;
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

  const listeners = new Set<(events: HouseEvent[]) => void>();
  let onRecord: (entry: Activity) => void = () => {};
  let onThought: (thought: Omit<Thought, 'id'>) => void = () => {};
  let onLog: (adapter: string, level: LogLevel, text: string) => void = () => {};
  let messages: number[] = [];
  /** What already happens without the AI, in words, so it does not fight it. */
  let standing: () => string[] = () => [];
  let onLater: (wish: string) => void = () => {};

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
    onRecord(full);
    send({ type: 'activity', activity });
    return full;
  }

  // --- Doing things --------------------------------------------------------------------------------

  function find(deviceId: string, ref: string): { device: Device; point: Point } | null {
    const device = house.device(deviceId);
    const point = device?.points.find((p) => p.ref === ref);
    return device && point ? { device, point } : null;
  }

  /** All buttons of the same light, or just the point itself. */
  function together(target: { device: Device; point: Point }) {
    const { powers } = target.point;
    if (!powers) return [target];
    return house
      .snapshot()
      .devices.flatMap((device) =>
        device.points.filter((p) => p.powers === powers).map((point) => ({ device, point })),
      );
  }

  async function command(device: Device, point: Point, set: Change) {
    for (const button of together({ device, point })) {
      const key = pointKey(button.device.id, button.point.ref);
      expected.set(key, { set, until: Date.now() + time.effect });
      try {
        const { adapter, ref } = button.device.connection;
        await bus.command(adapter, { ref, point: button.point.ref, set });
      } catch (error) {
        expected.delete(key);
        throw error;
      }
    }
  }

  /** A person's hand on a switch wins, also after a restart. */
  function handled(deviceId: string, ref: string) {
    const target = find(deviceId, ref);
    const at = Date.now();
    for (const { device, point } of target ? together(target) : []) {
      const key = pointKey(device.id, point.ref);
      byHand.set(key, at);
      hands.put(key, { key, at }).catch(warn);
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
      ...(endsByItself(point, set, action.rest) ? { until } : {}),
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
      if (!target || !endsByItself(target.point, set, rest) || touched > Date.parse(entry.at)) continue;
      if (!holds(target.point, set) || possible({ ...target, set: rest })) continue;
      await command(target.device, target.point, rest).catch(warn);
    }
    checkSettings();
    for (const area of settings.areas) noticeEmpty(area, now);
    for (const [key, at] of byHand)
      if (now - at > settings.ai.handsOffMinutes * MINUTE) {
        byHand.delete(key);
        hands.delete(key).catch(warn);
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
    for (const event of events)
      if (event.type === 'point') {
        const ours = expected.get(pointKey(event.device.id, event.point.ref));
        event.ours = !!ours && now < ours.until && holds(event.point, ours.set);
      }
    if (events.length) for (const listener of listeners) listener(events);
    for (const event of events) {
      if (event.type === 'point' && CONTROLLED.has(event.point.kind) && event.before?.known) {
        const key = pointKey(event.device.id, event.point.ref);
        const ours = expected.get(key);
        if (ours && now < ours.until && holds(event.point, ours.set)) expected.delete(key);
        else if (settableChanged(event.point, event.before)) {
          const automatic = event.point.changedBy === 'automation';
          if (!automatic) handled(event.device.id, event.point.ref);
          remember(
            `${event.point.powers ?? event.device.name} was changed by ${automatic ? 'an automation' : 'a person or another system'}`,
          );
          noteLight(event.device.id, event.point, event.before);
        }
      }
      if (event.type === 'point' && event.point.kind === 'motion') arrive(event).catch(warn);
      const reason = notable(event);
      if (!reason) continue;
      remember(reason);
      bus.log('noticed', { at: new Date(now).toISOString(), reason }).catch(warn);
      wake(reason);
    }
    if (events.length) pushHouse();
  }

  /** Writes down when people use a light themselves, to compare with what Homehub would have done. */
  function noteLight(deviceId: string, { ref, state, changedBy }: Point, before: Point) {
    const target = find(deviceId, ref);
    const area = target && areaOf(settings, target, (a) => [...a.lights, ...a.suggestOnly]);
    if (!target || !area || !isLight(target.point) || typeof state.on !== 'boolean') return;
    const empty = emptyFor(area, house.snapshot(), Date.now());
    const level = state.on && typeof state.level === 'number' ? state.level : null;
    const set = level === null ? { on: state.on } : { on: state.on, level };
    const what = before.state.on === state.on ? 'changed' : `went ${state.on ? 'on' : 'off'}`;
    record({
      by: changedBy ?? 'you',
      saw: empty === 0 ? `Someone is in the ${area.name}` : `The sensor sees nobody in the ${area.name}`,
      did: `${target.point.powers ?? target.device.name} ${what}${level === null ? '' : `, at ${level}%`}`,
      why: changedBy ? 'An automation did this.' : 'Someone used the switch, or another system did.',
      status: 'seen',
      action: { deviceId, point: ref, set, before: {}, rest: {} },
    });
  }

  /** The instant rule: walking into a dark area turns on the light. It never waits for the AI. */
  async function arrive({ device, point, before }: HouseEvent & { type: 'point' }) {
    if (paused || !point.known || !before?.known || !point.state.active || before.state.active) return;
    const now = Date.now();
    const seen = house.snapshot(now);
    for (const area of settings.areas) {
      const own = area.presence.some((name) => isNamed(name, device, point));
      const others = area.presence.filter((name) => !isNamed(name, device, point));
      if (!own || others.some((name) => findNamed(seen, name)?.point.state.active === true)) continue;
      const plan = walkIn(area, seen, chosen.get(area.name), now);
      for (const light of plan?.lights ?? []) {
        const target = find(light.deviceId, light.point);
        if (!target) continue;
        const { set } = light;
        const verdict = judge(
          { ...target, device: { ...target.device, canAct: true }, set },
          { house: seen, activity, byHand, paused, requested: false, limits: settings.ai, now },
        );
        if (verdict.verdict !== 'do') continue;
        const name = target.point.powers ?? target.device.name;
        const old = beforeOf(target.point, set);
        const entry = {
          id: randomUUID(),
          by: 'rule' as const,
          saw: `Someone walked into the dark ${area.name}`,
          did: set.level ? `Turn on ${name} at ${set.level}%` : `Turn on ${name}`,
          why: plan?.why ?? '',
          action: { deviceId: light.deviceId, point: light.point, set, before: old, rest: old },
        };
        if (target.device.aiMayAct) await carryOut(entry, set, 480);
        else record({ ...entry, status: 'would' });
      }
    }
  }

  /** Tells the AI once when an area has been empty long enough to turn its lights off. */
  function noticeEmpty(area: Area, now: number) {
    const seen = house.snapshot(now);
    const empty = emptyFor(area, seen, now);
    if (empty === null || empty < EMPTY_MINUTES) return void toldEmpty.delete(area.name);
    if (toldEmpty.has(area.name)) return;
    toldEmpty.add(area.name);
    if (area.lights.some((name) => findNamed(seen, name)?.point.state.on === true))
      wake(`The ${area.name} has been empty for ${EMPTY_MINUTES} minutes and lights are on`);
  }

  function checkSettings() {
    const links = Object.values(house.snapshot().links).filter((l) => !l.off);
    if (settingsChecked || !links.length || !links.every((l) => l.up)) return;
    settingsChecked = true;
    const names = unknownNames(settings, house.snapshot());
    if (names.length) warn(`The settings name things that are not in the house: ${names.join(', ')}`);
  }

  /** Keeps the lighting the AI chose for the next time someone walks in. */
  function keepChoice(wanted: Decision['walk_in'][number], handles: ReturnType<typeof describe>['handles']) {
    const area = settings.areas.find((a) => a.name === wanted.area);
    if (!area) return;
    const lights = wanted.lights.flatMap(({ handle, level }) => {
      const found = handles.get(handle);
      if (
        !found ||
        (found.point.policy && found.point.policy !== 'alone') ||
        !area.lights.some((n) => isNamed(n, found.device, found.point))
      )
        return [];
      return [{ deviceId: found.device.id, point: found.point.ref, set: lit(found.point, level) }];
    });
    // Lights were wanted but none can be used. That is a mistake, not a wish for darkness.
    if (wanted.lights.length && !lights.length) return;
    const now = Date.now();
    const hours = Math.min(Math.max(wanted.hours, 1), 12);
    const choice: WalkIn = {
      area: area.name,
      lights,
      why: wanted.why,
      at: new Date(now).toISOString(),
      until: new Date(now + hours * 60 * MINUTE).toISOString(),
    };
    chosen.set(area.name, choice);
    choices.put(settingKey(area.name), choice).catch(warn);
    bus.log('walkin', choice).catch(warn);
  }
  const settingKey = (name: string) => Buffer.from(name).toString('base64url');

  const settableChanged = (a: Point, b: Point) =>
    (['on', 'level', 'target', 'locked'] as const).some((k) => a.state[k] !== b.state[k]);

  function onReport(adapter: string, message: AdapterMessage) {
    // A connection that was just stopped may still have messages under way.
    if (!running.has(adapter)) return;
    messages.push(Date.now());
    if (message.type === 'log') return onLog(adapter, message.level, message.text);
    if (message.type === 'pairing') return send({ type: 'pairing', adapter, pairing: message.pairing });
    const wasUp = house.snapshot().links[adapter]?.up ?? false;
    if (message.type === 'link' && message.up !== wasUp)
      onLog(
        adapter,
        message.up ? 'info' : 'error',
        message.up ? 'Connected' : (message.detail ?? 'The connection was lost'),
      );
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
    const began = Date.now();
    let knew = '';
    try {
      const look = describe(
        house.snapshot(),
        why,
        recent.map((r) => r.text),
        activity,
        request,
        settings.areas.map((area) => ({ area, choice: chosen.get(area.name) })),
        { wishes: settings.ai.wishes, standing: standing(), limits: settings.ai },
      );
      knew = look.text;
      const decision = await think(look);
      onThought({ at: began, why, knew, answer: decision, problem: null, took: Date.now() - began });
      const before = new Set(activity.map((a) => a.id));
      problem = null;
      for (const action of decision.actions.slice(0, MAX_ACTIONS))
        await act(action, look.handles, decision.saw, request !== null);
      for (const wanted of decision.walk_in) keepChoice(wanted, look.handles);
      if (decision.say) say = decision.say;
      if (request && decision.later) onLater(decision.later);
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
      onLog('homehub', 'error', problem);
      onThought({ at: began, why, knew, answer: null, problem: warnText(error), took: Date.now() - began });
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
    const watching = !current.device.aiMayAct;
    const area = areaOf(settings, current);
    const verdict = judge(
      // In a home it may only watch, the guard still says what it would have allowed.
      { ...current, device: { ...current.device, canAct: true }, set },
      {
        house: house.snapshot(),
        activity,
        byHand,
        paused,
        requested,
        limits: settings.ai,
        emptyFor: area && emptyFor(area, house.snapshot(), Date.now()),
        now: Date.now(),
      },
    );
    if (watching && verdict.verdict !== 'no') {
      const repeated = activity.some(
        (a) =>
          a.status === 'would' &&
          a.action?.deviceId === action.deviceId &&
          a.action.point === action.point &&
          JSON.stringify(a.action.set) === JSON.stringify(set) &&
          Date.now() - Date.parse(a.at) < WOULD_REPEAT_MS &&
          // After someone changed it, the same wish is news again.
          current.point.changedAt < a.at,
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
      handled(deviceId, ref);
      await command(target.device, target.point, set);
    },

    async undo(id: string) {
      const entry = activity.find((a) => a.id === id && a.status === 'done');
      if (!entry?.action) throw new Error('That can no longer be undone');
      await people.change(entry.action.deviceId, entry.action.point, entry.action.before);
      record({ ...entry, status: 'undone' });
      say = `I put it back, and I leave it alone for ${duration(settings.ai.handsOffMinutes)}.`;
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
      if (paused) throw new Error('You paused the AI. Resume it first.');
      if (thinking) question = text;
      else consider(text).catch(warn);
    },

    pause(on: boolean) {
      paused = on;
      reasons = [];
      pushMind();
    },
  };

  async function connect(adapter: Adapter, mode: Mode) {
    running.set(adapter.id, adapter);
    house.addLink(adapter.id, adapter.execute ? mode : 'watch');
    // One system that does not answer must not hold up the rest. It keeps trying by itself.
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PATIENCE_MS);
    });
    const started = bus.runAdapter(adapter);
    started.catch(warn);
    await Promise.race([started, patience]);
    clearTimeout(timer);
  }

  /** Stops a connection. Its devices stay known unless they are to be forgotten too. */
  async function disconnect(id: string, forget: boolean) {
    const adapter = running.get(id);
    running.delete(id);
    if (adapter) await bus.stopAdapter(adapter);
    if (!forget) return;
    for (const device of house.removeLink(id)) {
      saved.delete(device);
      devices.delete(device).catch(warn);
    }
    pushHouse();
  }

  /** Leaves a connection alone until people turn it on again. */
  async function turnOff(id: string) {
    await disconnect(id, false);
    house.turnOff(id);
    pushHouse();
  }

  /** Carries out what an automation that people made wants. It is their wish, so the AI's limits do not apply. */
  async function perform(
    target: { deviceId: string; point: string },
    set: Change,
    entry: Pick<Activity, 'saw' | 'did' | 'why'>,
  ): Promise<'done' | 'would' | 'same'> {
    const found = find(target.deviceId, target.point);
    if (!found) throw new Error('That device is not here');
    const watching = !found.device.canAct;
    const wrong = possible({ ...found, device: { ...found.device, canAct: true }, set });
    if (wrong) throw new Error(wrong);
    if (holds(found.point, set)) return 'same';
    const before = beforeOf(found.point, set);
    const action = { deviceId: target.deviceId, point: target.point, set, before, rest: before };
    if (!watching) await command(found.device, found.point, set);
    record({ ...entry, by: 'automation', action, status: watching ? 'would' : 'done' });
    return watching ? 'would' : 'done';
  }

  bus.onReport(onReport);
  for (const adapter of adapters) await connect(adapter, 'all');
  const ticker = setInterval(() => tick().catch(warn), time.tick);
  lastThought = Date.now();
  /** Changes the AI while the hub runs. Tries it at once, so a wrong setting shows now. */
  function useMind(next: Pick<HubOptions, 'think' | 'mindDetail' | 'callLimit' | 'checkMind'>) {
    ({ think, mindDetail, callLimit } = next);
    problem = null;
    pushMind();
    return next.checkMind?.().then(
      () => {
        if (think === next.think) problem = null;
        pushMind();
      },
      (error) => {
        if (think !== next.think) return;
        problem = `The AI could not answer: ${warnText(error)}`;
        pushMind();
      },
    );
  }
  useMind({ think, mindDetail, callLimit, checkMind });

  return {
    house,
    people,
    find,
    perform,
    record,
    wake,
    disconnect,
    turnOff,
    useMind,
    adapter: (id: string) => running.get(id),
    /** Another connection, started while the hub runs. */
    connectAdapter: connect,
    send,
    onEvents(listener: (events: HouseEvent[]) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    settings: () => settings,
    /** Everything worth keeping for later: what was done, what the AI thought, and what connections say. */
    keepJournal(to: { record: typeof onRecord; thought: typeof onThought; log: typeof onLog }) {
      onRecord = to.record;
      onThought = to.thought;
      onLog = to.log;
    },
    /** Counts a question to the AI that is not about the house right now. The daily limit holds for all. */
    spend() {
      if (callsToday() >= callLimit) throw new Error(`Today's limit of ${callLimit} decisions is used up`);
      calls = { day: today(), calls: callsToday() + 1 };
      meta.put('calls', calls).catch(warn);
      pushMind();
    },
    messagesPerMinute() {
      const since = Date.now() - 60_000;
      messages = messages.filter((at) => at > since);
      return messages.length;
    },
    useSettings(next: Settings) {
      settings = next;
      settingsChecked = false;
      house.use(next);
      pushHouse();
    },
    /** What the AI must know about automations, and what to do when people ask for a new one. */
    tellMind(about: { standing: () => string[]; onLater: (wish: string) => void }) {
      ({ standing, onLater } = about);
    },
    speak(text: string) {
      say = text;
      pushMind();
    },
    forgetDevice(id: string) {
      const device = house.device(id);
      if (!device) return;
      if (device.doubt !== 'gone')
        throw new Error('This device is still there, so it would come straight back');
      house.forget(id);
      saved.delete(id);
      devices.delete(id).catch(warn);
      pushHouse();
    },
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
      for (const adapter of running.values()) await bus.stopAdapter(adapter);
    },
  };
}
