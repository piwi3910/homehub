import type { Action, Automation, Condition, Scene, Target, Test, Trigger } from './config.ts';
import type { Change, Device, HouseState, Kind, Point } from './types.ts';

/** Automations in plain words. The app, the run log and the AI all read the same sentences. */

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface Names {
  house: HouseState;
  scenes: Scene[];
  automations: Pick<Automation, 'id' | 'name'>[];
}

export function findTarget(house: HouseState, target: Target): { device: Device; point: Point } | null {
  const device = house.devices.find((d) => d.id === target.deviceId);
  const point = device?.points.find((p) => p.ref === target.point);
  return device && point ? { device, point } : null;
}

const MAIN: ReadonlySet<Kind> = new Set([
  'light',
  'switch',
  'fan',
  'lock',
  'garage',
  'cover',
  'media',
  'climate',
]);

/** The shortest name that is still clear. */
export function pointName(device: Device, point: Point): string {
  if (point.powers) return point.powers;
  const main = device.points.filter((p) => MAIN.has(p.kind));
  if (device.points.length === 1 || (main.length === 1 && main[0]?.ref === point.ref)) return device.name;
  return point.name.toLowerCase().includes(device.name.toLowerCase())
    ? point.name
    : `${device.name} ${point.name.charAt(0).toLowerCase()}${point.name.slice(1)}`;
}

/** Names that can stand next to each other. Two sensors with one name get their room added. */
export function distinctNames(house: HouseState, targets: Target[]): string[] {
  const found = targets.map((t) => findTarget(house, t));
  const names = found.map((f) => (f ? pointName(f.device, f.point) : 'Gone'));
  return names.map((name, i) => {
    const room = found[i]?.device.room;
    return room && names.indexOf(name) !== names.lastIndexOf(name) ? `${name}, ${room}` : name;
  });
}

const nameOf = (names: Names, target: Target) => {
  const found = findTarget(names.house, target);
  return found ? pointName(found.device, found.point) : 'a device that is gone';
};

const YES_NO: Partial<Record<Kind, [yes: string, no: string]>> = {
  contact: ['opens', 'closes'],
  motion: ['sees movement', 'sees no more movement'],
  leak: ['detects water', 'is dry'],
};
const IS: Partial<Record<Kind, [yes: string, no: string]>> = {
  contact: ['is open', 'is closed'],
  motion: ['sees movement', 'sees no movement'],
  leak: ['detects water', 'is dry'],
};
const WHAT: Record<string, string> = {
  level: ' level',
  target: ' target',
  current: ' temperature',
  volume: ' volume',
};

function testText(names: Names, target: Target, test: Test, becomes: boolean): string {
  const found = findTarget(names.house, target);
  const name = nameOf(names, target);
  const unit =
    test.key === 'level' || test.key === 'volume' ? '%' : found?.point.unit ? ` ${found.point.unit}` : '';
  if (test.above !== undefined || test.below !== undefined) {
    const limits = [
      test.above !== undefined && `above ${test.above}${unit}`,
      test.below !== undefined && `below ${test.below}${unit}`,
    ].filter(Boolean);
    return `${name}${WHAT[test.key] ?? ''} ${becomes ? 'goes' : 'is'} ${limits.join(' and ')}`;
  }
  const verb = becomes ? 'turns' : 'is';
  if (test.key === 'on') return `${name} ${verb} ${test.is ? 'on' : 'off'}`;
  if (test.key === 'locked') return `${name} ${becomes ? 'is' : 'is'} ${test.is ? 'locked' : 'unlocked'}`;
  if (test.key === 'playing')
    return `${name} ${becomes ? '' : 'is '}${test.is ? 'plays' : 'stops'}`
      .replace('is plays', 'is playing')
      .replace('is stops', 'is not playing');
  if (test.key === 'active') {
    const words = (becomes ? YES_NO : IS)[found?.point.kind ?? 'other'] ?? ['is active', 'is not active'];
    return `${name} ${words[test.is ? 0 : 1]}`;
  }
  return `${name}${WHAT[test.key] ?? ''} ${becomes ? 'becomes' : 'is'} ${String(test.is).replaceAll('_', ' ')}`;
}

const minutesText = (minutes: number) =>
  minutes < 1
    ? `${Math.round(minutes * 60)} seconds`
    : minutes === 1
      ? '1 minute'
      : minutes % 60 === 0
        ? `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`
        : `${minutes} minutes`;

export function daysText(days: number[] | undefined): string {
  if (!days?.length || days.length === 7) return '';
  const sorted = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  const key = sorted.join('');
  if (key === '12345') return ' on weekdays';
  if (key === '60') return ' at weekends';
  return ` on ${sorted.map((d) => DAYS[d]?.slice(0, 3)).join(', ')}`;
}

export function triggerText(trigger: Trigger, names: Names): string {
  switch (trigger.type) {
    case 'state':
      return `${testText(names, trigger.target, trigger.test, trigger.forMinutes === 0)}${trigger.forMinutes ? ` for ${minutesText(trigger.forMinutes)}` : ''}`;
    case 'button':
      return `${nameOf(names, trigger.target)} is pressed${trigger.press ? ` (${trigger.press.replaceAll('_', ' ')})` : ''}`;
    case 'time':
      return `It is ${trigger.at}${daysText(trigger.days)}`;
    case 'sun':
      return trigger.is === 'up' ? 'The sun comes up' : 'The sun goes down';
    case 'person': {
      const person = names.house.people.find((p) => p.ref === trigger.who)?.name;
      if (trigger.does === 'arrives')
        return trigger.who === 'first' ? 'The first person comes home' : `${person ?? 'Someone'} comes home`;
      return trigger.who === 'last' ? 'The last person leaves' : `${person ?? 'Someone'} leaves`;
    }
    case 'silent':
      return trigger.deviceId
        ? `${names.house.devices.find((d) => d.id === trigger.deviceId)?.name ?? 'A device that is gone'} goes silent`
        : 'Any device goes silent';
  }
}

export function conditionText(condition: Condition, names: Names): string {
  switch (condition.type) {
    case 'state':
      return testText(names, condition.target, condition.test, false);
    case 'time':
      return `It is between ${condition.from} and ${condition.to}${daysText(condition.days)}`;
    case 'sun':
      return condition.is === 'up' ? 'The sun is up' : 'The sun is down';
    case 'people':
      return condition.are === 'home' ? 'Someone is home' : 'Nobody is home';
  }
}

export function changeText(name: string, set: Change): string {
  const parts: string[] = [];
  if (set.locked !== undefined) return `${set.locked ? 'Lock' : 'Unlock'} ${name}`;
  if (set.playing !== undefined) return `${set.playing ? 'Play' : 'Pause'} ${name}`;
  if (set.level !== undefined) parts.push(`${set.level}%`);
  if (set.target !== undefined) parts.push(`${set.target} °C`);
  if (set.mode !== undefined) parts.push(set.mode.replaceAll('_', ' '));
  if (set.kelvin !== undefined) parts.push(`${set.kelvin} K`);
  if (set.color !== undefined) parts.push(`colour ${set.color}`);
  if (set.volume !== undefined) parts.push(`volume ${set.volume}%`);
  if (parts.length && set.on !== false) return `Set ${name} to ${parts.join(', ')}`;
  return `Turn ${set.on ? 'on' : 'off'} ${name}`;
}

export function actionText(action: Action, names: Names): string {
  switch (action.type) {
    case 'change':
      return changeText(nameOf(names, action.target), action.set);
    case 'scene':
      return `Start the scene ${names.scenes.find((s) => s.id === action.sceneId)?.name ?? 'that is gone'}`;
    case 'wait':
      return `Wait ${minutesText(action.minutes)}`;
    case 'notify':
      return `Tell you "${action.text}"`;
    case 'ai':
      return `Let the AI decide: "${action.wish}"`;
    case 'automation':
      return `Turn ${action.on ? 'on' : 'off'} the automation ${names.automations.find((a) => a.id === action.automationId)?.name ?? 'that is gone'}`;
  }
}

/** One line for the AI, and for lists. */
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

export function automationText(a: Automation, names: Names): string {
  const when = a.triggers.map((t) => triggerText(t, names)).join(', or ');
  const only = a.conditions
    .map((c) => conditionText(c, names).replace(/^(The|It|Someone|Nobody) /, (w) => w.toLowerCase()))
    .join(a.match === 'any' ? ', or ' : ', and ');
  return `${when || 'Only by hand'}${only ? `, only if ${only}` : ''}: ${a.actions.map((x, i) => (i ? lower(actionText(x, names)) : actionText(x, names))).join(', then ')}`;
}
