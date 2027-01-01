import { randomUUID } from 'node:crypto';
import type { Action, Automation, Card, Condition, Dashboard, Target, Trigger } from '../config.ts';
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
  const rawActions = list(config.actions ?? config.action);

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
    else if (kind === 'sun' && !t.offset)
      triggers.push({ type: 'sun', is: t.event === 'sunrise' ? 'up' : 'down' });
    if (triggers.length === before) lose(`When: ${sayTrigger(t, find)}`);
  }

  const takeCondition = (c: unknown): boolean => {
    if (!isObj(c)) return false;
    const kind = str(c.condition);
    if (kind === 'and') {
      const parts = list(c.conditions);
      const kept = conditions.length;
      if (parts.every(takeCondition)) return true;
      conditions.length = kept;
      return false;
    }
    if (kind === 'time') {
      const [from, to] = [clock(c.after) ?? '00:00', clock(c.before) ?? '23:59'];
      if ((c.after && !clock(c.after)) || (c.before && !clock(c.before))) return false;
      conditions.push({ type: 'time', from, to, ...weekdays(c.weekday) });
      return true;
    }
    if (kind === 'sun' && !c.after_offset && !c.before_offset) {
      const night = c.after === 'sunset' || c.before === 'sunrise';
      conditions.push({ type: 'sun', is: night ? 'down' : 'up' });
      return true;
    }
    if ((kind !== 'state' && kind !== 'numeric_state') || c.for || c.value_template) return false;
    const found = entities(c).map(find);
    if (!found.length || found.some((f) => !f)) return false;
    const made = (found as Found[]).map((f): Condition | null => {
      if (kind === 'numeric_state') {
        const key = numberKey(str(c.attribute));
        const limits = limitsOf(c);
        return key && limits && { type: 'state', target: target(f), test: { key, ...limits } };
      }
      const words = list(c.state);
      const test = words.length === 1 && !c.attribute ? stateTest(f.point, String(words[0])) : null;
      return test && { type: 'state', target: target(f), test };
    });
    if (made.some((m) => !m)) return false;
    conditions.push(...(made as Condition[]));
    return true;
  };
  const [only] = rawConditions;
  let match: Automation['match'] = 'all';
  if (rawConditions.length === 1 && isObj(only) && only.condition === 'or') {
    match = 'any';
    // Each side must become exactly one condition, or "any" would mean something else.
    for (const part of list(only.conditions)) {
      const before = conditions.length;
      if (!takeCondition(part) || conditions.length !== before + 1) {
        conditions.length = before;
        lose(`Only if: ${sayCondition(part, find)}`);
      }
    }
  } else for (const c of rawConditions) if (!takeCondition(c)) lose(`Only if: ${sayCondition(c, find)}`);

  for (const a of rawActions) {
    const made = isObj(a) ? takeAction(a, find) : null;
    if (made) actions.push(...made);
    else lose(`Then: ${sayAction(a, find)}`);
  }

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
      // Both would run at the same time, so a copy starts turned off.
      on: false,
      triggers: triggers.slice(0, 20),
      match,
      conditions: conditions.slice(0, 20),
      actions: actions.slice(0, 30),
      again: config.mode === 'restart' ? 'restart' : 'ignore',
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

function takeAction(a: Obj, find: Find): Action[] | null {
  if (a.enabled === false) return [];
  const service = str(a.action) ?? str(a.service);
  if (!service) {
    const wait = 'delay' in a && !template(a.delay) ? minutes(a.delay) : null;
    return wait ? [{ type: 'wait', minutes: Math.max(0.1, round(wait)) }] : null;
  }
  const data = isObj(a.data) ? a.data : {};
  const [domain = '', verb = ''] = service.split('.');
  if (domain === 'notify' || service === 'persistent_notification.create') {
    const text = str(data.message);
    return text && !template(text) ? [{ type: 'notify', text: text.slice(0, 300) }] : null;
  }
  if (isObj(a.target) && (a.target.area_id || a.target.device_id || a.target.label_id)) return null;
  const found = entities(a).map(find);
  if (!found.length || found.some((f) => !f) || JSON.stringify(data).includes('{{')) return null;
  const made = (found as Found[]).map((f): Action | null => {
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
