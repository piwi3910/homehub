import { randomUUID } from 'node:crypto';
import type { Action, Automation, Condition, Run, Scene, Step, Target, Trigger } from './config.ts';
import { possible } from './guard.ts';
import type { HouseEvent } from './house.ts';
import type { Hub } from './hub.ts';
import { allMet, nextTime, passes, starts, truth } from './logic.ts';
import {
  actionText,
  automationText,
  changeText,
  conditionText,
  findTarget,
  pointName,
  triggerText,
  withReadings,
} from './sentences.ts';
import type { HouseState } from './types.ts';

const MINUTE = 60_000;
/** A moment that passed while the computer slept is only made up for when it is this recent. */
const LATE_MS = 10 * MINUTE;
const RUNS_KEPT = 200;
/** An automation that starts itself over and over is stopped. */
const TOO_MANY = { runs: 20, within: 5 * MINUTE };
/** How many may run or wait at once, for automations that queue or run together. */
const AT_ONCE = 10;
const MOST_STEPS = 300;

/** Everything inside an automation that people can nest: the actions, and the conditions in them. */
export function inside(actions: Action[]): { actions: Action[]; conditions: Condition[] } {
  const found: { actions: Action[]; conditions: Condition[] } = { actions: [], conditions: [] };
  const conditions = (all: Condition[]) => {
    for (const c of all) {
      found.conditions.push(c);
      if (c.type === 'group') conditions(c.conditions);
    }
  };
  const walk = (all: Action[]) => {
    for (const a of all) {
      found.actions.push(a);
      if (a.type === 'if') {
        conditions(a.conditions);
        walk(a.then);
        walk(a.else);
      }
      if (a.type === 'repeat') {
        conditions(a.while);
        walk(a.actions);
      }
      if (a.type === 'until') conditions(a.conditions);
    }
  };
  walk(actions);
  return found;
}
const flat = (all: Condition[]): Condition[] =>
  all.flatMap((c) => (c.type === 'group' ? [c, ...flat(c.conditions)] : [c]));

/** Everything in an automation that cannot work in this house. */
export function problems(
  automation: Automation,
  house: HouseState,
  scenes: Scene[],
  others?: Pick<Automation, 'id'>[],
): string[] {
  const found: string[] = [];
  const check = (target: Target) => {
    const hit = findTarget(house, target);
    if (!hit) found.push('It uses a device that is no longer there');
    return hit;
  };
  const deep = inside(automation.actions);
  for (const part of [...automation.triggers, ...flat(automation.conditions), ...deep.conditions])
    if ('target' in part) check(part.target);
  for (const action of deep.actions) {
    if (action.type === 'scene' && !scenes.some((s) => s.id === action.sceneId))
      found.push('It starts a scene that is no longer there');
    if (
      (action.type === 'automation' || action.type === 'run') &&
      others &&
      !others.some((a) => a.id === action.automationId)
    )
      found.push('It uses an automation that is no longer there');
    if (action.type !== 'change' && action.type !== 'toggle') continue;
    const hit = check(action.target);
    // Whether it can be reached right now says nothing about the automation.
    const wrong =
      hit &&
      possible({
        device: { ...hit.device, canAct: true, doubt: null },
        point: { ...hit.point, known: true },
        set: action.type === 'change' ? action.set : { on: true },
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

/** Ends a run from inside its actions, without that being a failure. */
class Stop extends Error {}

/** Runs the automations people made. They work without the AI, and can hand a moment to it. */
export function runAutomations(hub: Hub, store: AutomationStore, tickMs = 5000) {
  const active = new Map<string, Set<{ run: Run; stop: AbortController }>>();
  const queues = new Map<string, Promise<unknown>>();
  const waitingRuns = new Map<string, number>();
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

  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(new Error('Stopped'));
      };
      if (signal.aborted) return reject(new Error('Stopped'));
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', stop);
        resolve();
      }, ms);
      signal.addEventListener('abort', stop, { once: true });
    });

  function save(run: Run) {
    store.keepRun({ ...run, steps: run.steps.map((s) => ({ ...s })) });
  }

  /** Carries out the actions of one run and writes down each step. */
  async function carryOut(automation: Automation, run: Run, signal: AbortSignal) {
    const outcome = { would: false, failed: false };
    const why = `Your automation ${automation.name}.`;
    const holds = (match: 'all' | 'any', conditions: Condition[]) =>
      allMet(match, conditions, hub.house.snapshot(), new Date());
    const change = async (target: Target, set: Parameters<Hub['perform']>[1]) => {
      const found = hub.find(target.deviceId, target.point);
      const name = found ? pointName(found.device, found.point) : 'a device';
      return hub.perform(target, set, { saw: run.because, did: changeText(name, set), why });
    };

    async function one(action: Action, step: Step, depth: number): Promise<string | undefined> {
      switch (action.type) {
        case 'change':
          return change(action.target, action.set);
        case 'toggle': {
          const on = hub.find(action.target.deviceId, action.target.point)?.point;
          if (!on?.known || typeof on.state.on !== 'boolean')
            throw new Error('Nobody knows if it is on, so it cannot be turned around');
          return change(action.target, { on: !on.state.on });
        }
        case 'scene': {
          const scene = store.scenes().find((s) => s.id === action.sceneId);
          if (!scene) throw new Error('That scene is no longer there');
          const results = await Promise.allSettled(scene.states.map((s) => change(s.target, s.set)));
          const failed = results.filter((r) => r.status === 'rejected');
          if (failed.length) throw new Error(`${failed.length} of ${results.length} devices did not follow`);
          return results.some((r) => r.status === 'fulfilled' && r.value === 'would') ? 'would' : 'done';
        }
        case 'wait':
          save(run);
          await sleep(action.minutes * MINUTE, signal);
          return;
        case 'until': {
          const end = Date.now() + action.minutes * MINUTE;
          save(run);
          while (!holds(action.match, action.conditions)) {
            if (Date.now() >= end) {
              step.detail = `It did not happen within ${action.minutes} minutes`;
              if (action.late === 'stop') throw new Stop();
              return;
            }
            await sleep(Math.min(1000, Math.max(20, end - Date.now())), signal);
          }
          step.detail = 'It happened';
          return;
        }
        case 'notify':
          store.notify(withReadings(action.text, hub.house.snapshot()), automation.name);
          return;
        case 'ai':
          hub.wake(`${run.because}. The people's automation "${automation.name}" asks you: ${action.wish}`);
          return;
        case 'automation':
          await store.turn(action.automationId, action.on);
          return;
        case 'run': {
          const other = store.automations().find((a) => a.id === action.automationId);
          if (!other) throw new Error('That automation is no longer there');
          start(other, `${automation.name} started it`).catch(warn);
          return;
        }
        case 'if': {
          const yes = holds(action.match, action.conditions);
          step.detail = yes ? 'Yes' : 'No';
          await all(yes ? action.then : action.else, depth + 1);
          return;
        }
        case 'repeat': {
          let n = 0;
          while (n < action.times && (!action.while.length || holds(action.match, action.while))) {
            n++;
            await all(action.actions, depth + 1);
          }
          step.detail = `${n} ${n === 1 ? 'time' : 'times'}`;
          return;
        }
        case 'stop':
          throw new Stop();
      }
    }

    async function all(actions: Action[], depth: number) {
      for (const action of actions) {
        if (signal.aborted) throw new Error('Stopped');
        if (run.steps.length >= MOST_STEPS) throw new Error(`It stopped after ${MOST_STEPS} steps`);
        const began = Date.now();
        const step: Step = {
          text: actionText(action, names()),
          ok: true,
          at: new Date(began).toISOString(),
          ...(depth && { depth }),
        };
        run.steps.push(step);
        try {
          const result = await one(action, step, depth);
          if (result === 'would') {
            outcome.would = true;
            step.detail = 'Only watching, so nothing changed';
          }
          if (result === 'same') step.detail = 'It already was';
        } catch (error) {
          if (error instanceof Stop) throw error;
          step.ok = false;
          step.detail = error instanceof Error ? error.message : String(error);
          if (signal.aborted || run.steps.length >= MOST_STEPS) throw error;
          // One lamp that does not answer must not stop the rest.
          outcome.failed = true;
        } finally {
          step.took = Date.now() - began;
        }
      }
    }

    try {
      await all(automation.actions, 0);
    } catch (error) {
      if (!(error instanceof Stop) && !signal.aborted) outcome.failed = true;
    }
    return outcome;
  }

  const warn = (error: unknown) => console.warn(error instanceof Error ? error.message : String(error));

  /** Starts a run. By hand the conditions do not count, because the person is there to see. */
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
    if (automation.conditions.length) {
      const house = hub.house.snapshot(now);
      const { scenes, automations } = names();
      run.checks = automation.conditions.map((c) => ({
        text: conditionText(c, { house, scenes, automations }),
        ok: truth(c, house, new Date(now)) === true,
      }));
      const ok = automation.match === 'all' ? run.checks.every((c) => c.ok) : run.checks.some((c) => c.ok);
      if (!ok && !byHand) {
        run.result = 'not-met';
        save(run);
        return run;
      }
    }
    const running = active.get(automation.id) ?? new Set();
    active.set(automation.id, running);
    const queued = waitingRuns.get(automation.id) ?? 0;
    if (running.size) {
      if (automation.again === 'ignore' && !byHand) return run;
      if (automation.again === 'restart' || automation.again === 'ignore')
        for (const earlier of running) earlier.stop.abort();
      else if (running.size + queued >= AT_ONCE) {
        save({ ...run, result: 'stopped', steps: [{ text: 'Too many were already running', ok: false }] });
        return run;
      }
    }
    const times = [...(lastStarts.get(automation.id) ?? []).filter((t) => now - t < TOO_MANY.within), now];
    lastStarts.set(automation.id, times);
    if (times.length > TOO_MANY.runs) {
      lastStarts.delete(automation.id);
      await store.turn(automation.id, false);
      store.notify(
        `I turned off ${automation.name}, because it ran ${TOO_MANY.runs} times in five minutes.`,
        'Homehub',
      );
      save({ ...run, result: 'stopped' });
      return run;
    }
    if (automation.again !== 'queue') return go();
    waitingRuns.set(automation.id, queued + 1);
    const mine = (queues.get(automation.id) ?? Promise.resolve()).then(() => {
      waitingRuns.set(automation.id, (waitingRuns.get(automation.id) ?? 1) - 1);
      // It may have been turned off or changed while this one waited.
      if (!byHand && !store.automations().some((a) => a.id === automation.id && a.on)) return run;
      return go();
    });
    queues.set(
      automation.id,
      mine.catch(() => {}),
    );
    return mine;

    async function go() {
      const began = Date.now();
      const stop = new AbortController();
      const own = { run, stop };
      running.add(own);
      try {
        const { would, failed } = await carryOut(automation, run, stop.signal);
        run.result = stop.signal.aborted ? 'stopped' : failed ? 'failed' : would ? 'would' : 'done';
      } finally {
        running.delete(own);
        run.took = Date.now() - began;
        save(run);
      }
      return run;
    }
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
        const at = nextTime(trigger, house, since);
        const clock = trigger.type !== 'sun' || trigger.offset !== 0;
        if (clock && at !== null && at <= now) go(automation, triggerText(trigger, names()));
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
    cancel(id: string) {
      for (const { stop } of active.get(id) ?? []) stop.abort();
    },
    /** For automations that run when Homehub starts. */
    started() {
      for (const automation of store.automations())
        if (automation.on && automation.triggers.some((t) => t.type === 'start'))
          go(automation, 'Homehub started');
    },
    lines: () =>
      store
        .automations()
        .filter((a) => a.on)
        .slice(0, 40)
        .map((a) => `${a.name}: ${automationText(a, names())}`.slice(0, 300)),
    stop() {
      stopListening();
      clearInterval(ticker);
      for (const all of active.values()) for (const { stop } of all) stop.abort();
    },
  };
}
export { RUNS_KEPT };
export { met, passes, starts } from './logic.ts';
