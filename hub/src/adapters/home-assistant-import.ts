import { randomUUID } from 'node:crypto';
import type { Action, Automation, Card, Condition, Dashboard, Target, Test, Trigger } from '../config.ts';
import { DAYS } from '../sentences.ts';
import type { Change, Device, ForeignAutomation, HouseState, Point } from '../types.ts';

/** An automation as Home Assistant describes it. */
export interface HaAutomation {
  entityId: string;
  name: string;
  on: boolean;
  lastRun: string | null;
  config: Record<string, unknown> | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const template = (v: unknown) => typeof v === 'string' && /\{\{|\{%/.test(v);

type Found = { device: Device; point: Point };
type Find = (entity: string) => Found | null;
const target = ({ device, point }: Found): Target => ({ deviceId: device.id, point: point.ref });

/** Home Assistant names states with words. Homehub's points have a key and a value. */
function stateTest(point: Point, word: string): { key: string; is: string | number | boolean } | null {
  const yes: Record<string, [string, boolean]> = {
    on: ['on', true],
    off: ['on', false],
    locked: ['locked', true],
    unlocked: ['locked', false],
    playing: ['playing', true],
    paused: ['playing', false],
  };
  if (['contact', 'motion', 'leak'].includes(point.kind) || 'active' in point.state)
    return word === 'on' || word === 'off' ? { key: 'active', is: word === 'on' } : null;
  const known = yes[word];
  if (known && (known[0] in point.state || ['light', 'switch', 'fan', 'lock', 'media'].includes(point.kind)))
    return { key: known[0], is: known[1] };
  if ((point.kind === 'cover' || point.kind === 'garage') && (word === 'open' || word === 'closed'))
    return { key: 'value', is: word };
  if (/^(unknown|unavailable)$/.test(word)) return null;
  const number = word.trim() === '' ? Number.NaN : Number(word);
  return { key: 'value', is: Number.isNaN(number) ? word : number };
}

const numberKey = (attribute: string | undefined) =>
  attribute === 'current_temperature'
    ? 'current'
    : attribute === 'temperature'
      ? 'target'
      : attribute
        ? null
        : 'value';

/** "HH:MM", or nothing for a helper or a template. */
const clock = (v: unknown) => {
  const found = str(v)?.match(/^(\d{1,2}):(\d{2})(:\d{2})?$/);
  return found ? `${found[1]?.padStart(2, '0')}:${found[2]}` : null;
};

function minutes(v: unknown): number | null {
  if (v === undefined) return 0;
  if (typeof v === 'number') return v / 60;
  if (typeof v === 'string') {
    const parts = v.split(':').map(Number);
    if (parts.some(Number.isNaN)) return null;
    const [h = 0, m = 0, s = 0] = parts.length === 1 ? [0, 0, parts[0]] : parts;
    return h * 60 + m + s / 60;
  }
  if (!isObj(v)) return null;
  const n = (key: string) => (v[key] === undefined ? 0 : Number(v[key]));
  const total =
    n('days') * 1440 + n('hours') * 60 + n('minutes') + n('seconds') / 60 + n('milliseconds') / 60_000;
  return Number.isNaN(total) ? null : total;
}
const round = (n: number) => Math.round(n * 100) / 100;

const weekdays = (v: unknown) => {
  const found = list(v)
    .map((d) => DAYS.findIndex((day) => day.slice(0, 3).toLowerCase() === d))
    .filter((d) => d >= 0);
  return found.length ? { days: found } : {};
};

const nameOf = (find: Find, entity: unknown) => {
  const found = typeof entity === 'string' ? find(entity) : null;
  return found ? (found.point.powers ?? found.device.name) : String(entity ?? 'something');
};

/** Turns an entity or a list of them, in any of the places Home Assistant allows, into names. */
const entities = (step: Obj) =>
  [
    step.entity_id,
    isObj(step.target) ? step.target.entity_id : undefined,
    isObj(step.data) ? step.data.entity_id : undefined,
  ]
    .flatMap(list)
    .filter((e): e is string => typeof e === 'string');

const kindOf = (o: Obj) => str(o.trigger) ?? str(o.platform) ?? 'unknown';

function sayTrigger(t: Obj, find: Find): string {
  const who = entities(t)
    .map((e) => nameOf(find, e))
    .join(' or ');
  const held = t.for === undefined ? '' : ` for ${round(minutes(t.for) ?? 0)} minutes`;
  switch (kindOf(t)) {
    case 'state':
      return `${who} changes${t.to === undefined ? '' : ` to ${list(t.to).join(' or ')}`}${held}`;
    case 'numeric_state':
      return `${who} goes${t.above === undefined ? '' : ` above ${nameOrValue(t.above, find)}`}${t.below === undefined ? '' : ` below ${nameOrValue(t.below, find)}`}${held}`;
    case 'time':
      return `It is ${list(t.at)
        .map((at) => (isObj(at) ? nameOf(find, at.entity_id) : (clock(at) ?? nameOf(find, at))))
        .join(' or ')}`;
    case 'sun':
      return `The sun ${t.event === 'sunrise' ? 'comes up' : 'goes down'}${t.offset ? ` (${t.offset})` : ''}`;
    case 'homeassistant':
      return `Home Assistant ${t.event === 'shutdown' ? 'stops' : 'starts'}`;
    case 'time_pattern':
      return 'Every so often, by the clock';
    case 'template':
      return 'A calculation becomes true';
    default:
      return `Something happens (${kindOf(t).replaceAll('_', ' ')})`;
  }
}
const nameOrValue = (v: unknown, find: Find) =>
  typeof v === 'string' && v.includes('.') && Number.isNaN(Number(v)) ? nameOf(find, v) : String(v);

function sayCondition(c: unknown, find: Find): string {
  if (!isObj(c)) return 'A calculation is true';
  const who = entities(c)
    .map((e) => nameOf(find, e))
    .join(' and ');
  const inner = () => list(c.conditions).map((x) => sayCondition(x, find));
  switch (str(c.condition)) {
    case 'state':
      return `${who} is ${list(c.state).join(' or ')}`;
    case 'numeric_state':
      return `${who} is${c.above === undefined ? '' : ` above ${nameOrValue(c.above, find)}`}${c.below === undefined ? '' : ` below ${nameOrValue(c.below, find)}`}`;
    case 'time':
      return `It is${c.after ? ` after ${c.after}` : ''}${c.before ? ` before ${c.before}` : ''}${c.weekday ? ` on ${list(c.weekday).join(', ')}` : ''}`;
    case 'sun':
      return `It is${c.after ? ` after ${c.after}` : ''}${c.before ? ` before ${c.before}` : ''}`;
    case 'and':
      return inner().join(' and ');
    case 'or':
      return `One of: ${inner().join('; ')}`;
    case 'not':
      return `Not: ${inner().join('; ')}`;
    case 'trigger':
      return 'It depends on what started it';
    default:
      return 'A calculation is true';
  }
}

function sayAction(a: unknown, find: Find): string {
  if (!isObj(a)) return 'A calculated step';
  const service = str(a.action) ?? str(a.service);
  if (service) {
    const who = entities(a)
      .map((e) => nameOf(find, e))
      .join(', ');
    const [domain = '', verb = ''] = service.split('.');
    if (verb === 'turn_on' && domain === 'scene') return `Start the scene ${who}`;
    if (/^turn_(on|off)$|^toggle$/.test(verb)) return `${verb.replace('_', ' ')} ${who}`.replace(/^t/, 'T');
    if (domain === 'notify') return 'Send a message';
    return `${domain} ${verb}`.replaceAll('_', ' ') + (who ? `: ${who}` : '');
  }
  if ('delay' in a) return `Wait ${round(minutes(a.delay) ?? 0)} minutes`;
  if ('choose' in a) return `Choose between ${list(a.choose).length} cases`;
  if ('if' in a)
    return `If ${list(a.if)
      .map((c) => sayCondition(c, find))
      .join(' and ')}, do one thing, otherwise another`;
  if ('repeat' in a) return 'Repeat some steps';
  if ('parallel' in a) return 'Do several things at once';
  if ('stop' in a) return 'Stop';
  if ('wait_for_trigger' in a || 'wait_template' in a) return 'Wait for something';
  if ('variables' in a) return 'Work something out';
  return 'Another step';
}

/** Describes a Home Assistant automation, and copies as much of it as Homehub can do the same way. */
export function copyAutomation(
  source: HaAutomation,
  connection: string,
  house: HouseState,
): ForeignAutomation {
  const find = finder(house);
  const config = source.config ?? {};
  const triggers: Trigger[] = [];
  const conditions: Condition[] = [];
  const actions: Action[] = [];
  const lost: string[] = [];
  const lose = (what: string) => {
    if (!lost.includes(what)) lost.push(what);
  };

  const rawTriggers = list(config.triggers ?? config.trigger).filter(isObj);
  const rawConditions = list(config.conditions ?? config.condition);
  const rawActions = list(config.actions ?? config.action ?? config.sequence);

  for (const t of rawTriggers) {
    const before = triggers.length;
    const kind = kindOf(t);
    const held = minutes(t.for);
    if ((kind === 'state' || kind === 'numeric_state') && held !== null && !t.value_template)
      for (const entity of entities(t)) {
        if (kind === 'state' && entity.startsWith('person.') && !held) {
          const does =
            t.to === 'home' ? 'arrives' : t.to === 'not_home' || t.from === 'home' ? 'leaves' : null;
          if (does && house.people.some((p) => p.ref === entity))
            triggers.push({ type: 'person', who: entity, does });
          continue;
        }
        const found = find(entity);
        if (!found) continue;
        if (kind === 'numeric_state') {
          const key = numberKey(str(t.attribute));
          const limits = limitsOf(t);
          if (key && limits)
            triggers.push({
              type: 'state',
              target: target(found),
              test: { key, ...limits },
              forMinutes: round(held),
            });
          continue;
        }
        if (t.attribute) continue;
        if (kind === 'state' && t.to === undefined && t.from === undefined && !held) {
          const key = mainKey(found.point);
          if (key) triggers.push({ type: 'changed', target: target(found), key });
          continue;
        }
        for (const word of list(t.to)) {
          const test = stateTest(found.point, String(word));
          if (test) triggers.push({ type: 'state', target: target(found), test, forMinutes: round(held) });
        }
      }
    else if (kind === 'time')
      for (const at of list(t.at)) {
        const time = clock(at);
        if (time) triggers.push({ type: 'time', at: time, ...weekdays(t.weekday) });
      }
    else if (kind === 'sun') {
      const offset = signedMinutes(t.offset);
      if (offset !== null) triggers.push({ type: 'sun', is: t.event === 'sunrise' ? 'up' : 'down', offset });
    } else if (kind === 'homeassistant' && t.event === 'start') triggers.push({ type: 'start' });
    else if (kind === 'time_pattern') {
      const every = pattern(t);
      if (every) triggers.push({ type: 'every', minutes: every });
    } else if (kind === 'template') {
      const made = fromTemplate(t.value_template, find);
      if (made && held !== null)
        triggers.push({ type: 'state', target: made.target, test: made.test, forMinutes: round(held) });
    }
    if (triggers.length === before) lose(`When: ${sayTrigger(t, find)}`);
  }

  const [only] = rawConditions;
  const either = rawConditions.length === 1 && isObj(only) && only.condition === 'or';
  const match: Automation['match'] = either ? 'any' : 'all';
  for (const c of either && isObj(only) ? list(only.conditions) : rawConditions) {
    const made = toCondition(c, find, house);
    if (made) conditions.push(made);
    else lose(`Only if: ${sayCondition(c, find)}`);
  }
  // Losing one side of an "or" would make it stricter, so then none of it is copied.
  if (either && conditions.length < list((only as Obj).conditions).length) conditions.length = 0;
  actions.push(...toActions(rawActions, find, house, lose));

  return {
    id: `${connection}/${source.entityId}`,
    connection,
    name: source.name,
    on: source.on,
    lastRun: source.lastRun,
    when: rawTriggers.map((t) => sayTrigger(t, find)),
    onlyIf: rawConditions.map((c) => sayCondition(c, find)),
    does: rawActions.map((a) => sayAction(a, find)),
    copy: {
      name: source.name.slice(0, 80) || 'Copied automation',
      note: (str(config.description) ?? '').slice(0, 1000),
      group: '',
      // Both would run at the same time, so a copy starts turned off.
      on: false,
      triggers: triggers.slice(0, 20),
      match,
      conditions: conditions.slice(0, 20),
      actions: actions.slice(0, 30),
      again:
        config.mode === 'restart'
          ? 'restart'
          : config.mode === 'queued'
            ? 'queue'
            : config.mode === 'parallel'
              ? 'together'
              : 'ignore',
      from: 'home-assistant',
    },
    lost,
  };
}

function limitsOf(o: Obj): { above?: number; below?: number } | null {
  const limits: { above?: number; below?: number } = {};
  for (const key of ['above', 'below'] as const) {
    if (o[key] === undefined) continue;
    const n = Number(o[key]);
    if (Number.isNaN(n)) return null;
    limits[key] = n;
  }
  return limits;
}

/** The part of a point's state that Home Assistant calls its state. */
const mainKey = (point: Point) =>
  ['on', 'active', 'locked', 'playing', 'value', 'level', 'current'].find((k) => k in point.state) ?? null;

/** Time before or after something, such as "-00:45:00". */
function signedMinutes(v: unknown): number | null {
  if (v === undefined || v === 0) return 0;
  const text = typeof v === 'string' ? v.trim() : v;
  const before = typeof text === 'string' && text.startsWith('-');
  const size = minutes(typeof text === 'string' ? text.replace(/^[+-]/, '') : text);
  return size === null || size > 720 ? null : Math.round(before ? -size : size);
}

function pattern(t: Obj): number | null {
  const each = (v: unknown) => Number(String(v ?? '').match(/^\/(\d+)$/)?.[1] ?? Number.NaN);
  const [m, h] = [each(t.minutes), each(t.hours)];
  if (!Number.isNaN(m) && t.hours === undefined) return m;
  if (!Number.isNaN(h) && Number(t.minutes ?? 0) === 0) return h * 60;
  return t.minutes !== undefined && t.hours === undefined && Number(t.minutes) === 0 ? 60 : null;
}

/** The two calculations people write most: a state that is something, and a number past a limit. */
function fromTemplate(v: unknown, find: Find): { target: Target; test: Test } | null {
  const text = str(v)
    ?.replace(/^\s*\{\{-?|-?\}\}\s*$/g, '')
    .trim();
  const is = text?.match(/^is_state\(\s*['"]([\w.]+)['"]\s*,\s*['"]([^'"]+)['"]\s*\)$/);
  if (is) {
    const found = find(is[1] ?? '');
    const test = found && stateTest(found.point, is[2] ?? '');
    return found && test ? { target: target(found), test } : null;
  }
  const past = text?.match(
    /^\(?\s*states\(\s*['"]([\w.]+)['"]\s*\)\s*\|\s*(?:float|int)(?:\([^)]*\))?\s*\)?\s*([<>])\s*(-?\d+(?:\.\d+)?)$/,
  );
  const found = past ? find(past[1] ?? '') : null;
  if (!past || !found) return null;
  return {
    target: target(found),
    test: { key: 'value', ...(past[2] === '>' ? { above: Number(past[3]) } : { below: Number(past[3]) }) },
  };
}

/** One condition that means exactly the same, or null. */
function toCondition(c: unknown, find: Find, house: HouseState): Condition | null {
  const state = (made: { target: Target; test: Test } | null, forMinutes = 0): Condition | null =>
    made && { type: 'state', ...made, forMinutes };
  if (typeof c === 'string') return state(fromTemplate(c, find));
  if (!isObj(c) || c.enabled === false) return null;
  const group = (match: 'all' | 'any' | 'none', parts: (Condition | null)[]): Condition | null =>
    !parts.length || parts.some((p) => !p)
      ? null
      : parts.length === 1 && match !== 'none'
        ? (parts[0] ?? null)
        : { type: 'group', match, conditions: parts as Condition[] };
  const inner = (v: unknown) => list(v).map((x) => toCondition(x, find, house));
  // The short forms: "and:", "or:" and "not:".
  for (const [word, match] of [
    ['and', 'all'],
    ['or', 'any'],
    ['not', 'none'],
  ] as const)
    if (word in c || c.condition === word) return group(match, inner(c[word] ?? c.conditions));
  const kind = str(c.condition);
  if (kind === 'template') return state(fromTemplate(c.value_template, find));
  if (kind === 'time') {
    const [from, to] = [clock(c.after) ?? '00:00', clock(c.before) ?? '00:00'];
    if ((c.after && !clock(c.after)) || (c.before && !clock(c.before))) return null;
    return { type: 'time', from, to: from === to ? '23:59' : to, ...weekdays(c.weekday) };
  }
  if (kind === 'sun' && !c.after_offset && !c.before_offset) {
    // "After sunset" alone ends at midnight.
    const night: Condition = { type: 'sun', is: 'down' };
    const half = (from: string, to: string): Condition => ({ type: 'time', from, to });
    if (c.after === 'sunset' && c.before === 'sunrise') return night;
    if (c.after === 'sunrise' && c.before === 'sunset') return { type: 'sun', is: 'up' };
    if (c.after === 'sunset' && !c.before) return group('all', [night, half('12:00', '00:00')]);
    if (c.before === 'sunrise' && !c.after) return group('all', [night, half('00:00', '12:00')]);
    if (c.after === 'sunrise' && !c.before)
      return group('any', [{ type: 'sun', is: 'up' }, half('12:00', '00:00')]);
    if (c.before === 'sunset' && !c.after)
      return group('any', [{ type: 'sun', is: 'up' }, half('00:00', '12:00')]);
    return null;
  }
  if ((kind !== 'state' && kind !== 'numeric_state') || c.value_template) return null;
  const held = minutes(c.for);
  if (held === null) return null;
  const parts = entities(c).map((entity): Condition | null => {
    if (kind === 'state' && house.people.some((p) => p.ref === entity)) {
      const where = list(c.state);
      if (where.length !== 1 || held) return null;
      if (where[0] === 'home' || where[0] === 'not_home')
        return { type: 'person', who: entity, is: where[0] === 'home' ? 'home' : 'away' };
      return null;
    }
    const f = find(entity);
    if (!f) return null;
    if (kind === 'numeric_state') {
      const key = numberKey(str(c.attribute));
      const limits = limitsOf(c);
      return key && limits ? state({ target: target(f), test: { key, ...limits } }, round(held)) : null;
    }
    if (c.attribute) return null;
    return group(
      'any',
      list(c.state).map((word) => {
        const test = stateTest(f.point, String(word));
        return test && state({ target: target(f), test }, round(held));
      }),
    );
  });
  return group(c.match === 'any' ? 'any' : 'all', parts);
}

/** Copies steps one by one. What has no match is named, and the steps around it stay. */
function toActions(raw: unknown, find: Find, house: HouseState, lose: (what: string) => void): Action[] {
  const inner = (v: unknown) => toActions(v, find, house, lose);
  const all = (v: unknown) => {
    const made = list(v).map((c) => toCondition(c, find, house));
    return made.length && made.every((c) => c !== null) ? (made as Condition[]) : null;
  };
  return list(raw).flatMap((a): Action[] => {
    const lost = (): Action[] => {
      lose(`Then: ${sayAction(a, find)}`);
      return [];
    };
    if (!isObj(a)) return lost();
    if (a.enabled === false) return [];
    if ('if' in a) {
      const conditions = all(a.if);
      return conditions
        ? [{ type: 'if', match: 'all', conditions, then: inner(a.then), else: inner(a.else) }]
        : lost();
    }
    if ('choose' in a) {
      const options = list(a.choose).filter(isObj);
      const made = options.map((o) => ({ conditions: all(o.conditions), then: o.sequence }));
      // Skipping one case would send its moments to the next.
      if (!made.length || made.some((o) => !o.conditions)) return lost();
      return made.reduceRight<Action[]>(
        (otherwise, o) => [
          { type: 'if', match: 'all', conditions: o.conditions ?? [], then: inner(o.then), else: otherwise },
        ],
        inner(a.default),
      );
    }
    if (isObj(a.repeat)) {
      const { count, while: during, sequence } = a.repeat;
      const conditions = during === undefined ? [] : all(during);
      const actions = inner(sequence);
      if (!conditions || !actions.length || (during === undefined && typeof count !== 'number'))
        return lost();
      return [
        {
          type: 'repeat',
          times: typeof count === 'number' ? Math.min(Math.max(count, 1), 500) : 500,
          match: 'all',
          while: conditions,
          actions,
        },
      ];
    }
    if ('parallel' in a || 'sequence' in a) return inner(a.parallel ?? a.sequence);
    if ('stop' in a) return [{ type: 'stop' }];
    if ('wait_for_trigger' in a || 'wait_template' in a) {
      const limit = minutes(a.timeout);
      const made = list(a.wait_for_trigger ?? { condition: 'template', value_template: a.wait_template }).map(
        (t) =>
          isObj(t) && (kindOf(t) === 'state' ? t.to !== undefined : true)
            ? toCondition(
                { ...t, condition: t.condition ?? kindOf(t), ...(t.to !== undefined && { state: t.to }) },
                find,
                house,
              )
            : null,
      );
      if (limit === null || made.some((c) => !c)) return lost();
      return [
        {
          type: 'until',
          match: 'any',
          conditions: made as Condition[],
          minutes: Math.min(Math.max(round(limit || 1440), 0.1), 1440),
          late: a.continue_on_timeout === false ? 'stop' : 'continue',
        },
      ];
    }
    if ('condition' in a) {
      const condition = toCondition(a, find, house);
      return condition
        ? [{ type: 'if', match: 'all', conditions: [condition], then: [], else: [{ type: 'stop' }] }]
        : lost();
    }
    return takeAction(a, find) ?? lost();
  });
}

/** Keeps readings in a message. Any other calculation has no match. */
function message(v: unknown, find: Find): string | null {
  let whole = true;
  const text = String(v ?? '').replace(/\{\{-?\s*(.*?)\s*-?\}\}/g, (_, inside: string) => {
    const entity = inside.match(
      /^states\(\s*['"]([\w.]+)['"]\s*\)(?:\s*\|\s*(?:float|int|round)(?:\([^)]*\))?)*$/,
    )?.[1];
    const found = entity ? find(entity) : null;
    if (!found) whole = false;
    return found ? `{${found.device.id}/${found.point.ref}}` : '';
  });
  return whole && text.trim() && !text.includes('{%') ? text.slice(0, 300) : null;
}

/** What Homehub does by itself already, so a copy does not need it. */
const NOT_NEEDED = new Set(['logbook.log', 'system_log.write', 'homeassistant.update_entity']);

function takeAction(a: Obj, find: Find): Action[] | null {
  const service = str(a.action) ?? str(a.service);
  if (!service) {
    const wait = 'delay' in a && !template(a.delay) ? minutes(a.delay) : null;
    return wait ? [{ type: 'wait', minutes: Math.min(Math.max(0.1, round(wait)), 1440) }] : null;
  }
  if (NOT_NEEDED.has(service)) return [];
  const data = isObj(a.data) ? a.data : {};
  const [domain = '', verb = ''] = service.split('.');
  if (domain === 'notify' || service === 'persistent_notification.create') {
    const text = message(data.message, find);
    return text ? [{ type: 'notify', text }] : null;
  }
  if (isObj(a.target) && (a.target.area_id || a.target.device_id || a.target.label_id)) return null;
  const found = entities(a).map(find);
  if (!found.length || found.some((f) => !f) || JSON.stringify(data).includes('{{')) return null;
  const made = (found as Found[]).map((f): Action | null => {
    if (verb === 'toggle') return { type: 'toggle', target: target(f) };
    const set = changeFor(verb, data, f.point);
    return set && { type: 'change', target: target(f), set };
  });
  return made.some((m) => !m) ? null : (made as Action[]);
}

function changeFor(verb: string, data: Obj, point: Point): Change | null {
  const n = (key: string) => (typeof data[key] === 'number' ? (data[key] as number) : undefined);
  switch (verb) {
    case 'turn_on': {
      const level =
        n('brightness_pct') ??
        (n('brightness') === undefined ? undefined : Math.round(((n('brightness') ?? 0) / 255) * 100));
      const kelvin = n('color_temp_kelvin') ?? n('kelvin');
      if (point.kind !== 'light') return { on: true };
      return {
        on: true,
        ...(level !== undefined && { level }),
        ...(kelvin && point.can?.kelvin && { kelvin }),
      };
    }
    case 'turn_off':
      return { on: false };
    case 'lock':
    case 'unlock':
      return { locked: verb === 'lock' };
    case 'open_cover':
    case 'close_cover':
      return { level: verb === 'open_cover' ? 100 : 0 };
    case 'set_cover_position':
      return n('position') === undefined ? null : { level: n('position') };
    case 'set_temperature':
      return n('temperature') === undefined ? null : { target: n('temperature') };
    case 'volume_set':
      return n('volume_level') === undefined ? null : { volume: Math.round((n('volume_level') ?? 0) * 100) };
    case 'media_play':
    case 'media_pause':
      return { playing: verb === 'media_play' };
    default:
      return null;
  }
}

export function finder(house: HouseState): Find {
  const all = new Map<string, Found>();
  for (const device of house.devices)
    for (const point of device.points) all.set(point.ref, { device, point });
  return (entity) => all.get(entity) ?? null;
}

const PLAIN_CARDS = new Set([
  'entity',
  'tile',
  'button',
  'light',
  'thermostat',
  'sensor',
  'humidifier',
  'media-control',
]);

/** Makes a Homehub dashboard from one in Home Assistant. Returns what had no match. */
export function copyDashboard(
  title: string,
  config: unknown,
  house: HouseState,
): { dashboard: Dashboard; lost: number } {
  const find = finder(house);
  const sections: Dashboard['sections'] = [];
  let lost = 0;
  let current: Dashboard['sections'][number] | null = null;
  const open = (name: string) => {
    current = { id: randomUUID(), title: name.slice(0, 80), cards: [] };
    sections.push(current);
  };
  const add = (
    card: {
      [K in Card['type']]: Omit<Extract<Card, { type: K }>, 'id' | 'width'> & { width?: number };
    }[Card['type']],
  ) => {
    if (!current) open('');
    // The same light in the same section twice says nothing new.
    const same = (c: Card) =>
      c.type === 'point' && card.type === 'point' && JSON.stringify(c.target) === JSON.stringify(card.target);
    if (!current?.cards.some(same)) current?.cards.push({ width: 1, ...card, id: randomUUID() } as Card);
  };
  const entityOf = (e: unknown) => (isObj(e) ? str(e.entity) : str(e));

  function walk(card: unknown) {
    if (!isObj(card)) return;
    const type = (str(card.type) ?? '').replace('custom:', '');
    const name = str(card.name) ?? str(card.title) ?? str(card.heading);
    const shownName = name && !template(name) ? { title: name.slice(0, 80) } : {};
    if (type === 'heading' || type.endsWith('title-card')) {
      if (name) open(template(name) ? '' : name);
      return;
    }
    const inner = [card.cards, card.chips, card.sections, isObj(card.card) ? [card.card] : undefined].flatMap(
      list,
    );
    if (inner.length) return inner.forEach(walk);
    if (type.startsWith('weather')) return add({ type: 'weather' });
    if (type.includes('person')) {
      if (!current?.cards.some((c) => c.type === 'people')) add({ type: 'people' });
      return;
    }
    const all = [card.entity, ...list(card.entities), ...list(card.series)]
      .map(entityOf)
      .filter((e): e is string => e !== undefined);
    const found = all.map(find);
    lost += found.filter((f) => !f).length;
    const known = found.filter((f): f is Found => f !== null);
    if (!known.length) {
      if (!all.length && type && type !== 'spacer') lost++;
      return;
    }
    if (/apexcharts|history-graph|statistics-graph|mini-graph/.test(type)) {
      const hours = Number(card.hours_to_show ?? str(card.graph_span)?.match(/^(\d+)h/)?.[1] ?? 24);
      return add({
        type: 'graph',
        targets: known.slice(0, 6).map(target),
        hours: hours >= 1 && hours <= 720 ? hours : 24,
        width: 2,
        ...shownName,
      });
    }
    const [first] = known;
    if (type === 'gauge' && first)
      return add({
        type: 'gauge',
        target: target(first),
        min: Number(card.min ?? 0),
        max: Number(card.max ?? 100),
        ...shownName,
      });
    const single =
      known.length === 1 && (PLAIN_CARDS.has(type) || type.includes('mushroom') || type.includes('media'));
    for (const f of known) add({ type: 'point', target: target(f), ...(single ? shownName : {}) });
  }

  const views = isObj(config) ? list(config.views) : [];
  for (const view of views) {
    if (!isObj(view)) continue;
    open(str(view.title) ?? '');
    for (const part of [...list(view.badges), ...list(view.cards), ...list(view.sections)]) walk(part);
  }
  return {
    dashboard: {
      id: randomUUID(),
      title: title.slice(0, 80) || 'From Home Assistant',
      icon: 'layout-dashboard',
      order: 0,
      sections: sections
        .filter((s) => s.cards.length)
        .slice(0, 60)
        .map((s) => ({ ...s, cards: s.cards.slice(0, 100) })),
    },
    lost,
  };
}
