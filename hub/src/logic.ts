import type { Automation, Condition, Target, Test, Trigger } from './config.ts';
import type { HouseEvent } from './house.ts';
import { findTarget } from './sentences.ts';
import type { HouseState, Point } from './types.ts';

/** What starts an automation and whether its conditions hold. The app shows the same answers live. */

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Whether a point's state is as wanted, or null when nobody can know. */
function compare(point: Point | null | undefined, { key, is, above, below }: Test): boolean | null {
  if (!point?.known) return null;
  const value = point.state[key];
  if (value === undefined) return null;
  if (above !== undefined || below !== undefined)
    return typeof value === 'number'
      ? (above === undefined || value > above) && (below === undefined || value < below)
      : null;
  return value === is;
}
export const passes = (point: Point | null | undefined, test: Test) => compare(point, test) === true;

const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const onDay = (days: number[] | undefined, at: Date) => !days?.length || days.includes(at.getDay());

/** True, false, or null when it depends on something unknown. Unknown never counts as either. */
export function truth(condition: Condition, house: HouseState, now: Date): boolean | null {
  switch (condition.type) {
    case 'state': {
      const found = findTarget(house, condition.target);
      if (!found || found.device.doubt) return null;
      const now_ = compare(found.point, condition.test);
      if (!now_ || !condition.forMinutes) return now_;
      return now.getTime() - Date.parse(found.point.changedAt) >= condition.forMinutes * MINUTE;
    }
    case 'time': {
      const at = now.getHours() * 60 + now.getMinutes();
      const [from, to] = [minuteOf(condition.from), minuteOf(condition.to)];
      if (from <= to) return onDay(condition.days, now) && at >= from && at < to;
      // After midnight it still belongs to the evening before.
      const evening = new Date(now.getTime() - (at < to ? DAY : 0));
      return onDay(condition.days, evening) && (at >= from || at < to);
    }
    case 'sun':
      return house.sun === null ? null : house.sun === condition.is;
    case 'people': {
      const some = house.people.some((p) => p.home === true);
      // Nobody home is only sure when everyone is known to be away.
      const none = house.people.length > 0 && house.people.every((p) => p.home === false);
      return some ? condition.are === 'home' : none ? condition.are === 'away' : null;
    }
    case 'person': {
      const home = house.people.find((p) => p.ref === condition.who)?.home ?? null;
      return home === null ? null : home === (condition.is === 'home');
    }
    case 'group': {
      const all = condition.conditions.map((c) => truth(c, house, now));
      if (condition.match === 'all') return all.includes(false) ? false : all.includes(null) ? null : true;
      const any = all.includes(true) ? true : all.includes(null) ? null : false;
      return condition.match === 'any' || any === null ? any : !any;
    }
  }
}
export const met = (condition: Condition, house: HouseState, now: Date) =>
  truth(condition, house, now) === true;

export const allMet = (match: 'all' | 'any', conditions: Condition[], house: HouseState, now: Date) =>
  !conditions.length ||
  (match === 'all'
    ? conditions.every((c) => met(c, house, now))
    : conditions.some((c) => met(c, house, now)));

/** Whether something that just happened starts a trigger. The clock handles times and states that must last. */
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
    case 'changed':
      return (
        event.type === 'point' &&
        own(trigger.target) &&
        event.point.known &&
        event.before?.known === true &&
        event.before.state[trigger.key] !== event.point.state[trigger.key]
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
      return !trigger.offset && event.type === 'sun' && event.sun === trigger.is;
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
    case 'every':
    case 'start':
      return false;
  }
}

/** The first moment after `after` at which the clock starts this trigger, or null. */
export function nextTime(trigger: Trigger, house: HouseState, after: number): number | null {
  if (trigger.type === 'every') {
    // Counted from midnight, so "every 30 minutes" is at the hour and the half hour.
    const midnight = new Date(after).setHours(0, 0, 0, 0);
    const step = trigger.minutes * MINUTE;
    const next = midnight + (Math.floor((after - midnight) / step) + 1) * step;
    const tomorrow = new Date(midnight);
    tomorrow.setDate(tomorrow.getDate() + 1);
    return Math.min(next, tomorrow.getTime());
  }
  if (trigger.type === 'time') {
    for (let day = 0; day <= 7; day++) {
      const at = new Date(after);
      at.setDate(at.getDate() + day);
      at.setHours(0, minuteOf(trigger.at), 0, 0);
      if (at.getTime() > after && onDay(trigger.days, at)) return at.getTime();
    }
    return null;
  }
  if (trigger.type !== 'sun') return null;
  const sun = trigger.is === 'up' ? house.sunrise : house.sunset;
  if (!sun) return null;
  const next = Date.parse(sun) + trigger.offset * MINUTE;
  // The source moves on to tomorrow once the sun is past, while "an hour after sunset" is still to come.
  return [next - DAY, next, next + DAY].find((t) => t > after) ?? null;
}

/** What the clock starts next, soonest first. */
export function upcoming(
  automations: Automation[],
  house: HouseState,
  now: number,
): { automation: Automation; at: number }[] {
  return automations
    .filter((a) => a.on)
    .flatMap((automation) => {
      const times = automation.triggers.flatMap((t) => nextTime(t, house, now) ?? []);
      return times.length ? [{ automation, at: Math.min(...times) }] : [];
    })
    .sort((a, b) => a.at - b.at);
}
