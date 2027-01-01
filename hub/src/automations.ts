import { randomUUID } from 'node:crypto';
import type { Action, Automation, Condition, Run, Scene, Target, Test, Trigger } from './config.ts';
import { possible } from './guard.ts';
import type { HouseEvent } from './house.ts';
import type { Hub } from './hub.ts';
import { actionText, automationText, changeText, findTarget, pointName, triggerText } from './sentences.ts';
import type { HouseState, Point } from './types.ts';

const MINUTE = 60_000;
/** A moment that passed while the computer slept is only made up for when it is this recent. */
const LATE_MS = 10 * MINUTE;
const RUNS_KEPT = 200;
/** An automation that starts itself over and over is stopped. */
const TOO_MANY = { runs: 20, within: 5 * MINUTE };

/** Whether a point's state is as wanted. An unknown state never is. */
export function passes(point: Point | null | undefined, { key, is, above, below }: Test): boolean {
  if (!point?.known) return false;
  const value = point.state[key];
  if (value === undefined) return false;
  if (above !== undefined || below !== undefined)
    return (
      typeof value === 'number' &&
      (above === undefined || value > above) &&
      (below === undefined || value < below)
    );
  return value === is;
}

const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const onDay = (days: number[] | undefined, at: Date) => !days?.length || days.includes(at.getDay());

export function met(condition: Condition, house: HouseState, now: Date): boolean {
  switch (condition.type) {
    case 'state': {
      const found = findTarget(house, condition.target);
      return !found?.device.doubt && passes(found?.point, condition.test);
    }
    case 'time': {
      const at = now.getHours() * 60 + now.getMinutes();
      const [from, to] = [minuteOf(condition.from), minuteOf(condition.to)];
      if (from <= to) return onDay(condition.days, now) && at >= from && at < to;
      // After midnight it still belongs to the evening before.
      const evening = new Date(now.getTime() - (at < to ? 86_400_000 : 0));
      return onDay(condition.days, evening) && (at >= from || at < to);
    }
    case 'sun':
      return house.sun === condition.is;
    case 'people': {
      const known = house.people.filter((p) => p.home !== null);
      const home = known.some((p) => p.home);
      // Nobody home is only sure when everyone is known to be away.
      return condition.are === 'home'
        ? home
        : !home && known.length === house.people.length && known.length > 0;
    }
  }
}

/** Whether something that just happened starts a trigger. State that must last is handled by the clock. */
export function starts(trigger: Trigger, event: HouseEvent, house: HouseState): boolean {
  const own = (target: Target) =>
    event.type === 'point' && event.device.id === target.deviceId && event.point.ref === target.point;
  switch (trigger.type) {
    case 'state':
      return (
        trigger.forMinutes === 0 &&
        event.type === 'point' &&
        own(trigger.target) &&
        event.before?.known === true &&
        passes(event.point, trigger.test) &&
        !passes(event.before, trigger.test)
      );
    case 'button':
      return (
        event.type === 'point' &&
        own(trigger.target) &&
        event.point.known &&
        event.before !== null &&
        event.before.changedAt !== event.point.changedAt &&
        (!trigger.press || event.point.state.value === trigger.press)
      );
    case 'sun':
      return event.type === 'sun' && event.sun === trigger.is;
    case 'silent':
      return (
        event.type === 'doubt' &&
        event.device.doubt === 'silent' &&
        (trigger.deviceId === null || trigger.deviceId === event.device.id)
      );
    case 'person': {
      if (event.type !== 'person' || event.before === null) return false;
      if (event.person.home !== (trigger.does === 'arrives')) return false;
      const others = house.people.filter((p) => p.ref !== event.person.ref);
      if (trigger.who === 'first' || trigger.who === 'last') return others.every((p) => p.home === false);
      return trigger.who === 'anyone' || trigger.who === event.person.ref;
    }
    case 'time':
      return false;
  }
}

/** The last time at or before `now` that a clock trigger names. */
function lastTime(trigger: Trigger & { type: 'time' }, now: Date): Date | null {
  const at = new Date(now);
  at.setHours(0, minuteOf(trigger.at), 0, 0);
  if (at > now) at.setDate(at.getDate() - 1);
  return onDay(trigger.days, at) ? at : null;
}

/** Everything in an automation that cannot work in this house. */
export function problems(automation: Automation, house: HouseState, scenes: Scene[]): string[] {
  const found: string[] = [];
  const check = (target: Target) => {
    const hit = findTarget(house, target);
    if (!hit) found.push('It uses a device that is no longer there');
    return hit;
  };
  for (const part of [...automation.triggers, ...automation.conditions])
    if ('target' in part) check(part.target);
  for (const action of automation.actions) {
    if (action.type === 'scene' && !scenes.some((s) => s.id === action.sceneId))
      found.push('It starts a scene that is no longer there');
    if (action.type !== 'change') continue;
    const hit = check(action.target);
    // Whether it can be reached right now says nothing about the automation.
    const wrong =
      hit &&
      possible({
        device: { ...hit.device, canAct: true, doubt: null },
        point: { ...hit.point, known: true },
        set: action.set,
      });
    if (wrong) found.push(wrong);
  }
  return [...new Set(found)];
}

export interface AutomationStore {
  automations: () => Automation[];
  scenes: () => Scene[];
  turn: (id: string, on: boolean) => Promise<void>;
  notify: (text: string, from: string) => void;
  /** Saves a run and shows it in the app. */
  keepRun: (run: Run) => void;
}

/** Runs the automations people made. They work without the AI, and can hand a moment to it. */
export function runAutomations(hub: Hub, store: AutomationStore, tickMs = 5000) {
  const active = new Map<string, { run: Run; stop: AbortController }>();
  const lastStarts = new Map<string, number[]>();
  /** Triggers on a state that must last, and when they already went off for it. */
  const wentOff = new Map<string, string>();
  const pending = new Map<string, number>();
  let checked = Date.now();
  const names = () => ({
    house: hub.house.snapshot(),
    scenes: store.scenes(),
    automations: store.automations(),
  });

  async function act(action: Action, automation: Automation, because: string, signal: AbortSignal) {
    const why = `Your automation ${automation.name}.`;
    const change = async (target: Target, set: Parameters<Hub['perform']>[1]) => {
      const found = hub.find(target.deviceId, target.point);
      const name = found ? pointName(found.device, found.point) : 'a device';
      return hub.perform(target, set, { saw: because, did: changeText(name, set), why });
    };
    switch (action.type) {
      case 'change':
        return change(action.target, action.set);
      case 'scene': {
        const scene = store.scenes().find((s) => s.id === action.sceneId);
        if (!scene) throw new Error('That scene is no longer there');
        const results = await Promise.allSettled(scene.states.map((s) => change(s.target, s.set)));
        const failed = results.filter((r) => r.status === 'rejected');
        if (failed.length) throw new Error(`${failed.length} of ${results.length} devices did not follow`);
        return results.some((r) => r.status === 'fulfilled' && r.value === 'would') ? 'would' : 'done';
      }
      case 'wait':
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, action.minutes * MINUTE);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new Error('Stopped'));
          });
        });
        return 'done';
      case 'notify':
        store.notify(action.text, automation.name);
        return 'done';
      case 'ai':
        hub.wake(`${because}. The people's automation "${automation.name}" asks you: ${action.wish}`);
        return 'done';
      case 'automation':
        await store.turn(action.automationId, action.on);
        return 'done';
    }
  }

  function save(run: Run) {
    store.keepRun({ ...run, steps: [...run.steps] });
  }

  /** Runs the actions. By hand the conditions do not count, because the person is there to see. */
  async function start(automation: Automation, because: string, byHand = false): Promise<Run> {
    const now = Date.now();
    const run: Run = {
      id: randomUUID(),
      automationId: automation.id,
      at: new Date(now).toISOString(),
      because,
      result: 'running',
      steps: [],
    };
    if (!byHand && automation.conditions.length) {
      const house = hub.house.snapshot(now);
      const results = automation.conditions.map((c) => met(c, house, new Date(now)));
      if (automation.match === 'all' ? !results.every(Boolean) : !results.some(Boolean)) {
        save({ ...run, result: 'not-met' });
        return run;
      }
    }
    const earlier = active.get(automation.id);
    if (earlier) {
      if (automation.again === 'ignore' && !byHand) return run;
      earlier.stop.abort();
    }
    const starts = [...(lastStarts.get(automation.id) ?? []).filter((t) => now - t < TOO_MANY.within), now];
    lastStarts.set(automation.id, starts);
    if (starts.length > TOO_MANY.runs) {
      lastStarts.delete(automation.id);
      await store.turn(automation.id, false);
      store.notify(
        `I turned off ${automation.name}, because it ran ${TOO_MANY.runs} times in five minutes.`,
        'Homehub',
      );
      save({ ...run, result: 'stopped' });
      return run;
    }
    const stop = new AbortController();
    active.set(automation.id, { run, stop });
    let would = false;
    let failed = false;
    for (const action of automation.actions) {
      const text = actionText(action, names());
      if (action.type === 'wait') save(run);
      try {
        const result = await act(action, automation, because, stop.signal);
        if (result === 'would') would = true;
        run.steps.push({
          text,
          ok: true,
          ...(result === 'would' && { detail: 'Only watching, so nothing changed' }),
          ...(result === 'same' && { detail: 'It already was' }),
        });
      } catch (error) {
        run.steps.push({ text, ok: false, detail: error instanceof Error ? error.message : String(error) });
        if (stop.signal.aborted) break;
        // One lamp that does not answer must not stop the rest.
        failed = true;
      }
    }
    run.result = stop.signal.aborted ? 'stopped' : failed ? 'failed' : would ? 'would' : 'done';
    if (active.get(automation.id)?.run === run) active.delete(automation.id);
    save(run);
    return run;
  }

  const go = (automation: Automation, because: string) =>
    void start(automation, because).catch((error) => console.warn(`${automation.name}: ${error}`));

  function onEvents(events: HouseEvent[]) {
    const house = hub.house.snapshot();
    for (const automation of store.automations()) {
      if (!automation.on) continue;
      for (const event of events) {
        const trigger = automation.triggers.find((t) => starts(t, event, house));
        if (!trigger) continue;
        go(automation, triggerText(trigger, names()));
        break;
      }
    }
  }

  /** Clock times, and states that lasted long enough. */
  function tick(now = Date.now()) {
    const since = Math.max(checked, now - LATE_MS);
    checked = now;
    const house = hub.house.snapshot(now);
    for (const automation of store.automations()) {
      if (!automation.on) continue;
      for (const [i, trigger] of automation.triggers.entries()) {
        if (trigger.type === 'time') {
          const at = lastTime(trigger, new Date(now));
          if (at && at.getTime() > since) go(automation, triggerText(trigger, names()));
        }
        if (trigger.type !== 'state' || trigger.forMinutes === 0) continue;
        const key = `${automation.id}/${i}/${JSON.stringify(trigger)}`;
        const found = findTarget(house, trigger.target);
        if (!found || found.device.doubt || !passes(found.point, trigger.test)) {
          wentOff.delete(key);
          continue;
        }
        if (wentOff.has(key)) continue;
        // A number keeps changing while it stays past its limit, so the first time it was seen there counts.
        const numeric = trigger.test.is === undefined;
        const first = pending.get(key) ?? (numeric ? now : Date.parse(found.point.changedAt));
        pending.set(key, first);
        const due = first + trigger.forMinutes * MINUTE;
        if (due > now) continue;
        wentOff.set(key, found.point.changedAt);
        // It was already so for a long time, such as before the hub started. Then it is not news.
        if (due > now - LATE_MS) go(automation, triggerText(trigger, names()));
      }
    }
    for (const key of pending.keys()) if (!stillPasses(key, house)) pending.delete(key);
  }
  function stillPasses(key: string, house: HouseState) {
    const trigger = JSON.parse(key.slice(key.indexOf('{'))) as Trigger & { type: 'state' };
    const found = findTarget(house, trigger.target);
    return !!found && !found.device.doubt && passes(found.point, trigger.test);
  }

  const stopListening = hub.onEvents(onEvents);
  const ticker = setInterval(tick, tickMs);

  return {
    start,
    tick,
    /** Running automations are stopped when they are changed or removed. */
    cancel: (id: string) => active.get(id)?.stop.abort(),
    lines: () =>
      store
        .automations()
        .filter((a) => a.on)
        .slice(0, 40)
        .map((a) => `${a.name}: ${automationText(a, names())}`.slice(0, 300)),
    stop() {
      stopListening();
      clearInterval(ticker);
      for (const { stop } of active.values()) stop.abort();
    },
  };
}
export { RUNS_KEPT };
