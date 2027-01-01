import {
  ArrowRight,
  BatteryLow,
  CalendarClock,
  CircleHelp,
  CloudSun,
  HeartPulse,
  Lightbulb,
  type LucideIcon,
  Play,
  PowerOff,
  Send,
  Shield,
  Sparkles,
  Sunset,
  Thermometer,
  Tv,
  Users,
  Zap,
} from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { isLight } from '../../hub/src/kinds.ts';
import { upcoming } from '../../hub/src/logic.ts';
import { shown } from '../../hub/src/rooms.ts';
import type { HouseState, Kind, Point } from '../../hub/src/types.ts';
import { ActivityList, Question } from './Activity.tsx';
import { Button, EmptyState } from './azrty/ui.tsx';
import { IssueList } from './Health.tsx';
import type { Ready } from './hub.ts';
import { iconOf, IconButton, PageHead } from './parts.tsx';
import { Chip, type Hue, hueOf, iconFor, OPERATE, SENSE, type Thing, Tile, things } from './tiles.tsx';
import { alarming, clock, NO_ROOM, type Room, reading, rooms, UNKNOWN } from './words.ts';

function headline(all: Room[], questions: number, bad: number): string {
  const alarms = all.flatMap((r) => r.alarms);
  if (alarms.some(({ point }) => point.kind === 'leak')) return 'There is a leak';
  if (questions) return questions === 1 ? 'I need you for one thing' : `I need you for ${questions} things`;
  const [first] = alarms;
  if (first && alarms.length === 1)
    return `${first.device.name} is ${reading(first.point, first.device).toLowerCase()}`;
  if (alarms.length) return `${alarms.length} things are open or unlocked`;
  if (bad) return bad === 1 ? 'One thing needs a look' : `${bad} things need a look`;
  return 'Everything is as it should be';
}

const sky = ({ weather }: HouseState) =>
  weather &&
  `${weather.condition.replaceAll('-', ' ')}${weather.temperature === null ? '' : `, ${weather.temperature} °C`}`;

export const Around = ({ house }: { house: HouseState }) => (
  <p className="around">{sky(house) || 'No connection tells me about the weather.'}</p>
);

// --- Groups across the whole house -------------------------------------------------------------------

interface Group {
  id: string;
  label: string;
  icon: LucideIcon;
  hue: Hue;
  wanted: (p: Point) => boolean;
}
const of =
  (...kinds: Kind[]) =>
  (p: Point) =>
    kinds.includes(p.kind);
export const GROUPS: Group[] = [
  { id: 'lights', label: 'Lights', icon: Lightbulb, hue: 'amber', wanted: isLight },
  {
    id: 'climate',
    label: 'Climate',
    icon: Thermometer,
    hue: 'orange',
    wanted: of('climate', 'temperature', 'humidity', 'fan'),
  },
  {
    id: 'security',
    label: 'Security',
    icon: Shield,
    hue: 'mint',
    wanted: of('lock', 'garage', 'alarm', 'contact', 'motion', 'leak'),
  },
  { id: 'media', label: 'Media', icon: Tv, hue: 'purple', wanted: of('media') },
  {
    id: 'power',
    label: 'Power',
    icon: Zap,
    hue: 'sky',
    wanted: (p) => p.kind === 'power' || (p.kind === 'switch' && !p.powers),
  },
  { id: 'batteries', label: 'Batteries', icon: BatteryLow, hue: 'mint', wanted: of('battery') },
];
const live = (all: Thing[]) => all.filter((t) => !t.device.doubt && t.point.known);

/** What a group says in a few words, and whether it deserves a colour. */
function summary(group: Group, house: HouseState): { text: string; hue: Hue } | null {
  const all = things(shown(house.devices), group.wanted);
  const known = live(all);
  if (!all.length) return null;
  const grey = (text: string) => ({ text, hue: 'grey' as const });
  if (!known.length) return grey('Unknown');
  const on = known.filter((t) => t.point.state.on === true || t.point.state.playing === true).length;
  switch (group.id) {
    case 'lights':
      return on ? { text: `${on} on`, hue: group.hue } : grey('All off');
    case 'media':
      return on ? { text: `${on} playing`, hue: group.hue } : grey('Nothing playing');
    case 'climate': {
      const values = known.flatMap(({ point }) =>
        point.kind === 'temperature' && point.unit !== '%' && typeof point.state.value === 'number'
          ? [point.state.value]
          : [],
      );
      const low = Math.min(...values);
      const high = Math.max(...values);
      if (!values.length) return grey(`${known.length} devices`);
      return {
        text: low === high ? `${low} °C` : `${Math.round(low)} to ${Math.round(high)} °C`,
        hue: group.hue,
      };
    }
    case 'security': {
      const bad = known.filter((t) => alarming(t.point, t.device)).length;
      const open = known.filter((t) => t.point.kind === 'contact' && t.point.state.active).length;
      if (bad) return { text: `${bad} to check`, hue: 'red' };
      return open ? { text: `${open} open`, hue: 'orange' } : { text: 'All secure', hue: 'mint' };
    }
    case 'power': {
      const watts = known.reduce(
        (sum, { point }) =>
          sum +
          (point.unit === 'W' && typeof point.state.value === 'number'
            ? point.state.value
            : point.unit === 'kW' && typeof point.state.value === 'number'
              ? point.state.value * 1000
              : 0),
        0,
      );
      return watts ? { text: `${Math.round(watts)} W`, hue: group.hue } : grey(`${on} on`);
    }
    default: {
      const low = known.filter((t) => typeof t.point.state.value === 'number' && t.point.state.value <= 15);
      return low.length
        ? { text: `${low.length} almost empty`, hue: 'red' }
        : { text: 'All good', hue: 'mint' };
    }
  }
}

export function GroupPage({ hub, id }: { hub: Ready; id: string }) {
  const group = GROUPS.find((g) => g.id === id);
  if (!group)
    return <EmptyState icon={CircleHelp} title="There is no such page" text="Go back to the overview." />;
  const byRoom = rooms(hub.house.devices)
    .map((room) => ({ room, inside: things(room.devices, group.wanted) }))
    .filter((r) => r.inside.length);
  const lit = live(byRoom.flatMap((r) => r.inside)).filter(
    (t) => t.point.state.on === true && t.device.canAct,
  );
  if (id === 'batteries')
    for (const r of byRoom)
      r.inside.sort((a, b) => Number(a.point.state.value ?? 999) - Number(b.point.state.value ?? 999));
  return (
    <>
      <PageHead title={group.label} text={summary(group, hub.house)?.text}>
        {id === 'lights' && lit.length > 0 && (
          <Button variant="secondary" icon={PowerOff} onClick={() => turnOff(hub, lit)}>
            All lights off
          </Button>
        )}
      </PageHead>
      {byRoom.length ? (
        <div className="roomgrid">
          {byRoom.map(({ room, inside }) => (
            <RoomFrame key={room.name} hub={hub} room={room}>
              <div className="things">
                {inside.map((t) => (
                  <Tile key={`${t.device.id}/${t.point.ref}`} hub={hub} {...t} />
                ))}
              </div>
            </RoomFrame>
          ))}
        </div>
      ) : (
        <EmptyState icon={group.icon} title="This home has none" text="They show here once you add them." />
      )}
    </>
  );
}

const turnOff = (hub: Ready, some: Thing[]) => {
  for (const { device, point } of some)
    hub.send({ type: 'change', deviceId: device.id, point: point.ref, set: { on: false } });
};

// --- Rooms -------------------------------------------------------------------------------------------

function RoomFrame({
  hub,
  room,
  side,
  children,
}: {
  hub: Ready;
  room: Room;
  side?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const Icon = iconOf(hub.setup.settings.rooms.find((r) => r.name === room.name)?.icon);
  return (
    <section className="az-card roomcard" aria-label={room.name}>
      <header className="roomcard__head">
        <a href={`#/devices/${encodeURIComponent(room.name)}`}>
          <Icon size={16} aria-hidden /> {room.name}
        </a>
        {side}
      </header>
      {children}
    </section>
  );
}

/** A room with everything in it that people operate, and its sensors as small signs. */
export function RoomCard({ hub, room }: { hub: Ready; room: Room }) {
  const operate = things(room.devices, (p) => OPERATE.includes(p.kind));
  const lit = live(operate).filter((t) => isLight(t.point) && t.point.state.on === true && t.device.canAct);
  // Several sensors of one kind would only repeat each other here. What is active goes first.
  const signs = SENSE.flatMap((kind) => {
    const all = live(things(room.devices, (p) => p.kind === kind));
    const active = all.filter((t) => t.point.state.active === true);
    return (active.length ? active : all).slice(0, 1);
  });
  return (
    <RoomFrame
      hub={hub}
      room={room}
      side={
        <span className="signs">
          {signs.map((t) => {
            const Icon = iconFor(t.point);
            return (
              <a
                key={`${t.device.id}/${t.point.ref}`}
                className={`sign hue-${hueOf(t.point, t.device)}`}
                href={`#/device/${t.device.id}`}
                title={`${t.device.name}: ${reading(t.point, t.device)}`}
              >
                <Icon size={13} aria-hidden />
                {['temperature', 'humidity'].includes(t.point.kind) ? (
                  reading(t.point, t.device)
                ) : (
                  <span className="only-read">{reading(t.point, t.device)}</span>
                )}
              </a>
            );
          })}
          {room.unknown > 0 && (
            <a
              className="sign hue-grey"
              href={`#/devices/${encodeURIComponent(room.name)}`}
              title={`${room.unknown} unknown`}
            >
              <CircleHelp size={13} aria-hidden /> {room.unknown}
            </a>
          )}
          {lit.length > 1 && (
            <IconButton
              icon={PowerOff}
              label={`All lights off in ${room.name}`}
              onClick={() => turnOff(hub, lit)}
            />
          )}
        </span>
      }
    >
      {operate.length > 0 ? (
        <div className="things">
          {operate.slice(0, 12).map((t) => (
            <Tile key={`${t.device.id}/${t.point.ref}`} hub={hub} {...t} />
          ))}
        </div>
      ) : (
        <p className="quiet">Only sensors here.</p>
      )}
      {operate.length > 12 && (
        <a className="more" href={`#/devices/${encodeURIComponent(room.name)}`}>
          {operate.length - 12} more
        </a>
      )}
    </RoomFrame>
  );
}

// --- Talking -----------------------------------------------------------------------------------------

export function Talk({ hub, plain }: { hub: Ready; plain?: boolean }) {
  const [text, setText] = useState('');
  const off = !hub.mind || hub.mind.state === 'off';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    hub.send({ type: 'ask', text: text.trim() });
    setText('');
  };
  return (
    <section className={plain ? 'talk talk--plain' : 'az-card talk'} aria-label="Talk to Homehub">
      <p className="talk__say" aria-live="polite">
        <Sparkles size={16} aria-hidden />
        <span>{hub.say ?? hub.mind?.detail ?? 'Connecting to the house.'}</span>
      </p>
      <form onSubmit={submit}>
        <input
          className="az-input"
          aria-label="Tell Homehub what you want in the house"
          placeholder={
            off ? 'Connect a local model to talk to the house' : 'Tell me what you want in the house'
          }
          value={text}
          maxLength={500}
          disabled={off}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" icon={Send} aria-label="Send" disabled={off || !text.trim()} />
      </form>
    </section>
  );
}

// --- The overview ------------------------------------------------------------------------------------

export function HomePage({ hub, now }: { hub: Ready; now: number }) {
  const { house, setup } = hub;
  const all = rooms(house.devices);
  const questions = hub.activity.filter((a) => a.status === 'asked');
  const rest = hub.activity.filter((a) => a.status !== 'asked');
  const issues = (hub.health?.issues ?? []).filter((i) => !i.hidden && i.level !== 'info');
  const next = upcoming(setup.automations, house, now).slice(0, 4);
  const home = house.people.filter((p) => p.home);
  const known = house.people.some((p) => p.home !== null);
  const weather = sky(house);
  const sun = house.sun === 'up' ? house.sunset : house.sunrise;
  return (
    <>
      <h1 className="type-h1 greeting">{headline(all, questions.length, issues.length)}</h1>
      <nav className="summaries" aria-label="The house in short">
        {GROUPS.map((g) => {
          const s = summary(g, house);
          return (
            s && (
              <a key={g.id} className="summary" href={`#/group/${g.id}`}>
                <Chip icon={g.icon} hue={s.hue} />
                <span>
                  <strong>{g.label}</strong>
                  <small>{s.text}</small>
                </span>
              </a>
            )
          );
        })}
        {house.people.length > 0 && (
          <span className="summary">
            <Chip icon={Users} hue={home.length ? 'sky' : 'grey'} />
            <span>
              <strong>People</strong>
              <small>
                {home.length ? home.map((p) => p.name).join(', ') : known ? 'Nobody home' : UNKNOWN}
              </small>
            </span>
          </span>
        )}
        {weather && (
          <span className="summary">
            <Chip icon={CloudSun} hue="amber" />
            <span>
              <strong>Outside</strong>
              <small className="around">{weather}</small>
            </span>
          </span>
        )}
        {sun && (
          <span className="summary">
            <Chip icon={Sunset} hue="orange" />
            <span>
              <strong>{house.sun === 'up' ? 'Sunset' : 'Sunrise'}</strong>
              <small>{clock(sun)}</small>
            </span>
          </span>
        )}
      </nav>
      <div className="home">
        <div className="home__main">
          {questions.length > 0 && (
            <ul className="questions" aria-label="I need you for this">
              {questions.map((q) => (
                <Question key={q.id} item={q} send={hub.send} />
              ))}
            </ul>
          )}
          {setup.scenes.length > 0 && (
            <div className="scenerow">
              {setup.scenes.map((s) => {
                const Icon = iconOf(s.icon);
                return (
                  <button
                    key={s.id}
                    type="button"
                    className="scenebtn"
                    onClick={() => hub.send({ type: 'run-scene', id: s.id })}
                  >
                    <Icon size={15} aria-hidden /> {s.name}
                  </button>
                );
              })}
            </div>
          )}
          <div className="roomgrid">
            {all
              .filter((r) => r.name !== NO_ROOM)
              .map((room) => (
                <RoomCard key={room.name} hub={hub} room={room} />
              ))}
          </div>
          {all.some((r) => r.name === NO_ROOM) && (
            <p className="quiet">
              {all.find((r) => r.name === NO_ROOM)?.devices.length} devices have no room yet.{' '}
              <a className="more" href="#/devices">
                Give them one
              </a>
            </p>
          )}
          {hub.scenarios.length > 0 && (
            <section className="az-card panel">
              <h2 className="type-h3">Make something happen in the made-up home</h2>
              <div className="scenarios">
                {hub.scenarios.map((s) => (
                  <Button
                    key={s.id}
                    size="sm"
                    variant="secondary"
                    onClick={() => hub.send({ type: 'scenario', id: s.id })}
                  >
                    {s.label}
                  </Button>
                ))}
              </div>
            </section>
          )}
        </div>
        <div className="home__side">
          <Talk hub={hub} />
          <section className="az-card panel">
            <h2 className="type-h3">
              <HeartPulse size={15} aria-hidden /> Needs a look
            </h2>
            {issues.length ? (
              <>
                <IssueList issues={issues.slice(0, 4)} />
                <a className="more" href="#/health">
                  Open Health <ArrowRight size={12} aria-hidden />
                </a>
              </>
            ) : (
              <p className="quiet">{hub.health ? 'Nothing. All is well.' : 'Checking.'}</p>
            )}
          </section>
          <section className="az-card panel">
            <h2 className="type-h3">
              <CalendarClock size={15} aria-hidden /> Coming up
            </h2>
            {next.length ? (
              <ul className="lines">
                {next.map(({ automation, at }) => (
                  <li key={automation.id}>
                    <time>{clock(new Date(at).toISOString())}</time>
                    <a href={`#/automation/${automation.id}`}>{automation.name}</a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="quiet">No automation waits for a time.</p>
            )}
          </section>
          <section className="az-card panel">
            <h2 className="type-h3">
              <Play size={15} aria-hidden />{' '}
              {house.devices.every((d) => !d.canAct) ? 'What I would do' : 'Lately'}
            </h2>
            {rest.length ? (
              <>
                <ActivityList items={rest.slice(0, 5)} send={hub.send} brief />
                <a className="more" href="#/activity">
                  Open Activity <ArrowRight size={12} aria-hidden />
                </a>
              </>
            ) : (
              <p className="quiet">Nothing yet.</p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
