import { randomUUID } from 'node:crypto';
import type { Automation, Dashboard, Scene } from './config.ts';
import type { HouseEvent } from './house.ts';
import type { ClientRequest } from './request.ts';
import { changeText, pointName, triggerText } from './sentences.ts';
import type { Activity, AuditEntry, AuditKind, Change, HouseState, Setup, ZigbeeView } from './types.ts';

type Entry = Pick<AuditEntry, 'kind' | 'what'> &
  Partial<Pick<AuditEntry, 'item' | 'before' | 'after' | 'why'>>;

export const entry = (who: string, e: Entry, status: AuditEntry['status'] = 'done'): AuditEntry => ({
  id: randomUUID(),
  at: Date.now(),
  who,
  why: '',
  status,
  item: null,
  before: null,
  after: null,
  ...e,
});

const ACTORS = { ai: 'AI', rule: 'Instant rule', you: 'Someone', automation: 'Automation' } as const;
const KINDS: Record<Activity['by'], AuditKind> = {
  ai: 'ai',
  rule: 'rule',
  you: 'person',
  automation: 'automation',
};

/** What the AI, a rule or an automation did. What people did by hand comes in as an event. */
export function fromActivity(a: Activity): AuditEntry | null {
  if (a.status === 'seen') return null;
  const automation = a.by === 'automation' && a.why.match(/^Your automation (.*)\.$/)?.[1];
  return {
    id: a.id,
    at: Date.parse(a.at),
    who: automation || ACTORS[a.by],
    kind: KINDS[a.by],
    what: a.did,
    why: [a.saw, automation ? '' : a.why].filter(Boolean).join('. '),
    status: a.status,
    item: a.action?.deviceId ?? null,
    before: a.action?.before ?? null,
    after: a.action?.set ?? null,
  };
}

const TOLD = new Set([
  'light',
  'switch',
  'fan',
  'lock',
  'contact',
  'leak',
  'cover',
  'garage',
  'climate',
  'media',
  'alarm',
  'valve',
]);

/** What happened in the house without Homehub asking for it. */
export function fromEvent(e: HouseEvent, house: HouseState): AuditEntry | null {
  const names = { house, scenes: [], automations: [] };
  const event = (who: string, what: string, item: string | null = null) =>
    entry(who, { kind: 'event', what, item }, 'seen');
  if (e.type === 'person')
    return e.person.home === null || e.before === null
      ? null
      : event(e.person.name, `${e.person.name} ${e.person.home ? 'came home' : 'left'}`);
  if (e.type === 'sun') return event('The sun', e.sun === 'up' ? 'The sun came up' : 'The sun went down');
  if (e.type === 'doubt') {
    if (e.device.doubt === 'silent') return event(e.device.name, `${e.device.name} went silent`, e.device.id);
    if (e.before === 'silent' && !e.device.doubt)
      return event(e.device.name, `${e.device.name} is back`, e.device.id);
    return null;
  }
  const { point, before, device } = e;
  if (e.ours || !TOLD.has(point.kind) || !before?.known || !point.known) return null;
  const name = pointName(device, point);
  const key = (['locked', 'on', 'active', 'playing', 'target', 'mode', 'level'] as const).find(
    (k) => point.state[k] !== undefined && before.state[k] !== point.state[k],
  );
  const now = key && point.state[key];
  if (key === undefined || now === undefined) return null;
  const sensor = key === 'active';
  const who = sensor ? name : point.changedBy ? 'Automation elsewhere' : 'By hand or another app';
  const what =
    key === 'target' || key === 'mode' || key === 'level'
      ? changeText(name, { [key]: now } as Change)
          .replace(/^Set /, '')
          .replace(' to ', ' went to ')
      : triggerText(
          {
            type: 'state',
            target: { deviceId: device.id, point: point.ref },
            test: { key, is: now },
            forMinutes: 0,
          },
          names,
        );
  return event(who, what, device.id);
}

/** Says in words what someone asked for, with what it was before. Null for what changes nothing. */
export function fromRequest(
  r: ClientRequest,
  now: Setup,
  house: HouseState,
  zigbee: (connection: string) => ZigbeeView | undefined,
): Entry | null {
  const device = (id: string) => house.devices.find((d) => d.id === id);
  const named = (id: string) => device(id)?.name ?? 'a device';
  const saved = <T extends { id: string; name?: string; title?: string }>(
    what: string,
    all: T[],
    next: T,
  ): Entry => {
    const old = all.find((x) => x.id === next.id);
    return {
      kind: 'setup',
      what: `${old ? 'Changed' : 'Made'} the ${what} ${next.name ?? next.title}`,
      item: next.id,
      before: old ?? null,
      after: next,
    };
  };
  const removed = (what: string, all: { id: string; name?: string; title?: string }[], id: string): Entry => {
    const old = all.find((x) => x.id === id);
    return {
      kind: 'setup',
      what: `Removed the ${what} ${old?.name ?? old?.title ?? ''}`.trim(),
      item: id,
      before: old,
    };
  };
  switch (r.type) {
    case 'change': {
      const d = device(r.deviceId);
      const p = d?.points.find((x) => x.ref === r.point);
      return {
        kind: 'person',
        what: changeText(d && p ? pointName(d, p) : 'a device', r.set),
        item: r.deviceId,
      };
    }
    case 'undo':
      return { kind: 'person', what: 'Undid what Homehub did' };
    case 'answer':
      return { kind: 'person', what: r.yes ? 'Said yes to the AI' : 'Said no to the AI' };
    case 'ask':
      return { kind: 'person', what: `Asked the AI: "${r.text}"` };
    case 'pause':
      return { kind: 'person', what: r.on ? 'Paused the AI' : 'Resumed the AI' };
    case 'run-scene':
      return {
        kind: 'person',
        what: `Started the scene ${now.scenes.find((s) => s.id === r.id)?.name ?? ''}`,
        item: r.id,
      };
    case 'run-automation':
      return {
        kind: 'person',
        what: `Ran the automation ${now.automations.find((a) => a.id === r.id)?.name ?? ''}`,
        item: r.id,
      };
    case 'my-password':
      return { kind: 'access', what: 'Changed their own password' };
    case 'save-settings':
      return { kind: 'setup', what: 'Changed the settings', before: now.settings, after: r.settings };
    case 'save-room':
      return {
        kind: 'setup',
        what: r.was
          ? r.was === r.room.name
            ? `Changed the room ${r.was}`
            : `Renamed the room ${r.was} to ${r.room.name}`
          : `Added the room ${r.room.name}`,
      };
    case 'remove-room':
      return { kind: 'setup', what: `Removed the room ${r.name}` };
    case 'save-device':
      return deviceText(r, named(r.id), device(r.id)?.room ?? null);
    case 'save-devices':
      return {
        kind: 'setup',
        what: `Changed ${r.devices.length} devices`,
        why: r.devices
          .map((d) => deviceText(d, named(d.id), device(d.id)?.room ?? null).what)
          .join('. ')
          .slice(0, 1500),
      };
    case 'save-point': {
      const { type: _, target, ...rest } = r;
      return {
        kind: 'setup',
        what: `Changed a part of ${named(target.deviceId)}`,
        item: target.deviceId,
        after: rest,
      };
    }
    case 'forget-device':
      return { kind: 'setup', what: `Forgot ${named(r.id)}`, item: r.id };
    case 'save-dashboard':
      return saved<Dashboard>('dashboard', now.dashboards, r.dashboard);
    case 'remove-dashboard':
      return removed('dashboard', now.dashboards, r.id);
    case 'save-automation':
      return saved<Automation>('automation', now.automations, r.automation);
    case 'remove-automation':
      return removed('automation', now.automations, r.id);
    case 'turn-automation':
      return {
        kind: 'setup',
        what: `Turned ${r.on ? 'on' : 'off'} the automation ${now.automations.find((a) => a.id === r.id)?.name ?? ''}`,
        item: r.id,
      };
    case 'save-scene':
      return saved<Scene>('scene', now.scenes, r.scene);
    case 'remove-scene':
      return removed('scene', now.scenes, r.id);
    case 'save-connection': {
      const old = now.connections.find((c) => c.id === r.connection.id);
      // Never the secret itself, only that there is a new one.
      const plain = ({ name, mode, address }: { name: string; mode: string; address?: string | null }) => ({
        name,
        mode,
        address: address ?? null,
      });
      return {
        kind: 'setup',
        what: old
          ? old.mode !== r.connection.mode
            ? `Changed what Homehub may do with ${old.name}`
            : `Changed the service ${old.name}`
          : `Connected ${r.connection.name}`,
        why: r.connection.secret ? 'With a new password or token.' : '',
        item: old?.id ?? null,
        before: old ? plain(old) : null,
        after: plain({ ...r.connection, address: r.connection.address ?? old?.address }),
      };
    }
    case 'turn-connection':
      return {
        kind: 'setup',
        what: `Turned ${r.on ? 'on' : 'off'} the service ${now.connections.find((c) => c.id === r.id)?.name ?? ''}`,
        item: r.id,
      };
    case 'remove-connection':
      return {
        kind: 'setup',
        what: `Removed the service ${now.connections.find((c) => c.id === r.id)?.name ?? ''}`,
        item: r.id,
      };
    case 'pair':
      return r.seconds
        ? { kind: 'service', what: 'Opened the home for new devices', item: r.connection }
        : null;
    case 'add-virtual':
      return { kind: 'setup', what: `Added the virtual switch ${r.name}` };
    case 'import-dashboards':
      return { kind: 'setup', what: 'Copied dashboards', item: r.connection };
    case 'save-ai': {
      const { key, ...rest } = r.ai;
      return {
        kind: 'setup',
        what: 'Changed the AI settings',
        why: key ? 'With a new key.' : '',
        before: {
          url: now.ai.url,
          model: now.ai.model,
          effort: now.ai.effort,
          callsPerDay: now.ai.callsPerDay,
        },
        after: rest,
      };
    }
    case 'add-account':
      return { kind: 'access', what: `Added the account ${r.name} (${r.role})` };
    case 'remove-account':
      return {
        kind: 'access',
        what: `Removed the account ${now.accounts.find((a) => a.id === r.id)?.name ?? ''}`,
      };
    case 'reset-password':
      return {
        kind: 'access',
        what: `Gave ${now.accounts.find((a) => a.id === r.id)?.name ?? 'someone'} a new password`,
      };
    case 'backup':
    case 'read-backup':
      return { kind: 'access', what: 'Downloaded a backup' };
    case 'make-backup':
      return { kind: 'setup', what: 'Made a backup' };
    case 'restore':
      return { kind: 'setup', what: 'Put a backup back' };
    case 'hide-issue':
      return { kind: 'setup', what: r.hidden ? 'Hid a problem' : 'Showed a hidden problem again', why: r.id };
    case 'zigbee-do': {
      const z = zigbee(r.connection);
      const { action } = r;
      const own = (ref: string) => z?.devices.find((d) => d.ref === ref)?.name ?? ref;
      const group = (id: number) => z?.groups.find((g) => g.id === id)?.name ?? `group ${id}`;
      const say = (what: string, more: Partial<Entry> = {}): Entry => ({
        kind: 'service',
        what,
        item: r.connection,
        ...more,
      });
      switch (action.do) {
        case 'settings':
          return say('Changed Zigbee2MQTT settings', { after: action.options });
        case 'restart':
          return say('Restarted Zigbee2MQTT');
        case 'check':
          return null;
        case 'map':
          return say('Made a map of the Zigbee network');
        case 'backup':
          return say('Downloaded a Zigbee2MQTT backup');
        case 'rename':
          return say(`Renamed ${own(action.ref)} to ${action.name} in Zigbee2MQTT`);
        case 'options':
          return say(`Changed the Zigbee settings of ${own(action.ref)}`, {
            before: z?.devices.find((d) => d.ref === action.ref)?.options,
            after: action.options,
          });
        case 'configure':
          return say(`Set up ${own(action.ref)} again`);
        case 'interview':
          return say(`Asked ${own(action.ref)} what it can do`);
        case 'remove':
          return say(
            `Removed ${own(action.ref)} from the Zigbee network${action.force ? ', by force' : ''}${action.block ? ', and blocked it' : ''}`,
          );
        case 'update-check':
          return null;
        case 'update':
          return say(`Started new firmware for ${own(action.ref)}`);
        case 'update-later':
          return say(`${action.on ? 'Planned' : 'Cancelled'} new firmware for ${own(action.ref)}`);
        case 'link':
          return say(
            `${action.on ? 'Linked' : 'Unlinked'} ${own(action.from)} ${action.on ? 'to' : 'from'} ${'group' in action.to ? group(action.to.group) : own(action.to.ref)}`,
          );
        case 'group-add':
          return say(`Made the Zigbee group ${action.name}`);
        case 'group-rename':
          return say(`Renamed the Zigbee group ${group(action.group)} to ${action.name}`);
        case 'group-remove':
          return say(`Removed the Zigbee group ${group(action.group)}`);
        case 'group-member':
          return say(
            `${action.on ? 'Added' : 'Removed'} ${own(action.ref)} ${action.on ? 'to' : 'from'} the Zigbee group ${group(action.group)}`,
          );
      }
    }
  }
  return null;
}

function deviceText(
  r: { id: string; name?: string; room?: string | null; hidden?: boolean },
  name: string,
  room: string | null,
): Entry {
  const parts = [
    r.name !== undefined && r.name !== name && (r.name ? `renamed to ${r.name}` : 'got its own name back'),
    r.room !== undefined && r.room !== room && (r.room ? `moved to ${r.room}` : 'taken out of its room'),
    r.hidden !== undefined && (r.hidden ? 'hidden' : 'shown again'),
  ].filter(Boolean);
  return { kind: 'setup', what: `${name}: ${parts.join(', ') || 'nothing changed'}`, item: r.id };
}
