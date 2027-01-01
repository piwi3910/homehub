import { problems } from './automations.ts';
import type { Automation, Connection, Run, Scene } from './config.ts';
import { triggerText } from './sentences.ts';
import type { HouseState, Issue, MindStatus, ZigbeeView } from './types.ts';

const DAY = 86_400_000;
export const LOW_BATTERY = 15;
const WEAK = 40;
const LITTLE_SPACE = 2 * 1024 ** 3;

const list = (names: string[]) =>
  names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const days = (iso: string | null, now: number) => {
  if (!iso) return 'Never heard';
  const n = Math.floor((now - Date.parse(iso)) / DAY);
  return n < 1 ? 'Heard today' : `Last heard ${many(n, 'day')} ago`;
};

/** Everything that is wrong or needs someone, each with a way to solve it. Worst first. */
export function findIssues(at: {
  house: HouseState;
  connections: Connection[];
  zigbee: Map<string, ZigbeeView>;
  automations: Automation[];
  scenes: Scene[];
  runs: Run[];
  mind: MindStatus;
  hasAi: boolean;
  free: number | null;
  lastBackup: string | null;
  hidden: ReadonlySet<string>;
  now: number;
}): Issue[] {
  const { house, now } = at;
  const found: Omit<Issue, 'hidden'>[] = [];
  const own = house.devices.filter((d) => !d.hidden && !d.virtual);
  const device = (d: { id: string; name: string; room: string | null }, detail: string) => ({
    name: d.room ? `${d.name}, ${d.room}` : d.name,
    detail,
    href: `#/device/${d.id}`,
  });

  for (const c of at.connections) {
    if (c.off) continue;
    const link = house.links[c.id];
    const service = { label: `Open ${c.name}`, href: `#/service/${c.id}` };
    if (!link?.up)
      found.push({
        id: `link/${c.id}`,
        level: 'bad',
        area: 'connections',
        title: `${c.name} is not connected`,
        text: `${link?.detail ?? 'It does not answer'}. The state of its devices is unknown until it is back. Homehub keeps trying.`,
        fix: service,
      });
    const z = at.zigbee.get(c.id);
    if (!z || !link?.up) continue;
    const zigbee = (page: string) => ({ label: 'Open Zigbee', href: `#/service/${c.id}/${page}` });
    if (z.online === false)
      found.push({
        id: `zigbee/offline/${c.id}`,
        level: 'bad',
        area: 'zigbee',
        title: 'Zigbee2MQTT is not running',
        text: 'Zigbee devices cannot be reached. Start it again on the computer it runs on.',
        fix: zigbee(''),
      });
    if (z.health?.mqtt === false)
      found.push({
        id: `zigbee/mqtt/${c.id}`,
        level: 'bad',
        area: 'zigbee',
        title: 'Zigbee2MQTT lost its MQTT server',
        text: 'Messages from Zigbee devices wait until it is back.',
        fix: zigbee(''),
      });
    if (z.restartRequired)
      found.push({
        id: `zigbee/restart/${c.id}`,
        level: 'warn',
        area: 'zigbee',
        title: 'Zigbee2MQTT needs a restart',
        text: 'Some of its settings only count after that. Zigbee devices do not answer for about a minute.',
        fix: zigbee('settings'),
      });
    const real = z.devices.filter((d) => !d.disabled);
    const item = (d: (typeof real)[number], detail: string) => ({
      name: d.name,
      detail,
      href: `#/service/${c.id}/devices/${d.ref}`,
    });
    const group = (
      id: string,
      level: Issue['level'],
      some: typeof real,
      title: string,
      text: string,
      detail: (d: (typeof real)[number]) => string,
      page = 'devices',
    ) =>
      some.length &&
      found.push({
        id: `zigbee/${id}/${c.id}`,
        level,
        area: 'zigbee',
        title: `${title}: ${many(some.length, 'device')}`,
        text,
        items: some.map((d) => item(d, detail(d))),
        fix: zigbee(page),
      });
    group(
      'interview',
      'warn',
      real.filter((d) => d.interview && !/successful/i.test(d.interview)),
      'Not fully set up',
      'Zigbee2MQTT has not learned everything about these. Wake the device and ask it again.',
      (d) => `Setup is ${d.interview?.toLowerCase().replaceAll('_', ' ')}`,
    );
    group(
      'unsupported',
      'info',
      real.filter((d) => !d.supported),
      'Not supported yet',
      'Zigbee2MQTT does not know these models. A newer version may.',
      (d) => d.model ?? 'Unknown model',
    );
    group(
      'weak',
      'warn',
      real.filter((d) => d.signal !== null && d.signal < WEAK),
      'Weak Zigbee signal',
      'A plug or lamp on mains power between these and the radio passes their messages on.',
      (d) => `Signal ${d.signal} of 255`,
      'map',
    );
    group(
      'unstable',
      'warn',
      real.filter((d) => (d.left ?? 0) >= 3),
      'Keeps leaving the network',
      'This is often a weak signal or an almost empty battery.',
      (d) => `Left ${d.left} times`,
    );
    group(
      'updates',
      'info',
      real.filter((d) => d.update?.state === 'available'),
      'New firmware',
      'An update takes up to two hours. Update one device at a time.',
      (d) => `${d.update?.installed ?? '?'} to ${d.update?.latest ?? '?'}`,
      'updates',
    );
  }

  const up = (d: (typeof own)[number]) => house.links[d.connection.adapter]?.up;
  const quiet = own.filter((d) => up(d) && (d.doubt === 'silent' || d.doubt === 'offline'));
  if (quiet.length)
    found.push({
      id: `devices/silent/${quiet
        .map((d) => d.id)
        .sort()
        .join()}`,
      level: 'warn',
      area: 'devices',
      title: `${many(quiet.length, 'device')} ${quiet.length === 1 ? 'is' : 'are'} silent`,
      text: 'Their state is unknown, so automations and the AI do not count on them. Check the battery or the power.',
      items: quiet.map((d) => device(d, days(d.heardAt, now))),
      fix: { label: 'Show silent devices', href: '#/devices' },
    });
  const gone = own.filter((d) => up(d) && d.doubt === 'gone');
  if (gone.length)
    found.push({
      id: `devices/gone/${gone
        .map((d) => d.id)
        .sort()
        .join()}`,
      level: 'info',
      area: 'devices',
      title: `${many(gone.length, 'device')} ${gone.length === 1 ? 'is' : 'are'} gone`,
      text: 'The connection no longer has them. Forget them if they will not come back.',
      items: gone.map((d) => device(d, days(d.heardAt, now))),
      fix: { label: 'Show devices', href: '#/devices' },
    });
  const low = own.flatMap((d) =>
    d.points
      .filter(
        (p) =>
          p.kind === 'battery' &&
          p.known &&
          typeof p.state.value === 'number' &&
          p.state.value <= LOW_BATTERY,
      )
      .slice(0, 1)
      .map((p) => device(d, `${p.state.value}% left`)),
  );
  if (low.length)
    found.push({
      id: 'devices/battery',
      level: 'warn',
      area: 'devices',
      title: `${many(low.length, 'battery', 'batteries')} almost empty`,
      text: 'Replace these soon, before the devices go silent.',
      items: low,
    });
  const roomless = own.filter((d) => !d.room && d.doubt !== 'gone' && d.points.some((p) => !p.room));
  if (roomless.length)
    found.push({
      id: 'devices/rooms',
      level: 'info',
      area: 'devices',
      title: `${many(roomless.length, 'device')} without a room`,
      text: 'The AI and the overview understand the house better when every device has a room.',
      items: roomless.slice(0, 50).map((d) => device(d, 'No room')),
      fix: { label: 'Show devices', href: '#/devices' },
    });

  const names = { house, scenes: at.scenes, automations: at.automations };
  for (const a of at.automations) {
    if (!a.on) continue;
    const [wrong, ...rest] = problems(a, house, at.scenes, at.automations);
    const fix = { label: 'Open the automation', href: `#/automation/${a.id}` };
    if (wrong)
      found.push({
        id: `automation/broken/${a.id}`,
        level: 'bad',
        area: 'automations',
        title: `${a.name} cannot work as it is`,
        text: `${[wrong, ...rest].join('. ')}.`,
        fix,
      });
    const last = at.runs.find((r) => r.automationId === a.id && r.result !== 'not-met');
    if (last?.result === 'failed')
      found.push({
        id: `automation/failed/${last.id}`,
        level: 'warn',
        area: 'automations',
        title: `${a.name} failed the last time`,
        text: `${list(last.steps.filter((s) => !s.ok).map((s) => `${s.text}: ${s.detail ?? 'it did not work'}`))}.`,
        fix: { label: 'See what happened', href: `#/run/${last.id}` },
      });
    const sunless = a.triggers.find((t) => t.type === 'sun' && t.offset && !house.sunset && !house.sunrise);
    if (sunless)
      found.push({
        id: `automation/sun/${a.id}`,
        level: 'bad',
        area: 'automations',
        title: `${a.name} waits for a time nobody knows`,
        text: `"${triggerText(sunless, names)}" needs sunrise and sunset times, and no connection gives them.`,
        fix,
      });
  }

  const ai = { label: 'AI settings', href: '#/settings/ai' };
  if (at.mind.state === 'error')
    found.push({
      id: 'ai/error',
      level: 'bad',
      area: 'ai',
      title: 'The AI cannot think right now',
      text: `${at.mind.detail}. Automations and instant rules keep running without it.`,
      fix: ai,
    });
  else if (!at.hasAi)
    found.push({
      id: 'ai/none',
      level: 'warn',
      area: 'ai',
      title: 'No AI is connected',
      text: 'Give Homehub a model on your home network, so it can think along.',
      fix: ai,
    });

  if (at.free !== null && at.free < LITTLE_SPACE)
    found.push({
      id: 'system/space',
      level: 'bad',
      area: 'system',
      title: 'The disk is almost full',
      text: `${Math.round(at.free / 1024 ** 2)} MB is left. Without space Homehub cannot save anything.`,
      fix: { label: 'System', href: '#/settings/system' },
    });
  if (at.lastBackup && now - Date.parse(at.lastBackup) > 3 * DAY)
    found.push({
      id: 'system/backup',
      level: 'warn',
      area: 'system',
      title: 'Backups have stopped',
      text: 'Homehub makes one every day, and the last is more than three days old.',
      fix: { label: 'System', href: '#/settings/system' },
    });

  const order = { bad: 0, warn: 1, info: 2 };
  return found
    .map((i) => ({ ...i, hidden: at.hidden.has(i.id) }))
    .sort((a, b) => order[a.level] - order[b.level]);
}
