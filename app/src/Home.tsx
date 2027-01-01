import { CircleHelp, Lightbulb, Send, Sparkles, Thermometer, TriangleAlert } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { shown } from '../../hub/src/rooms.ts';
import type { HouseState } from '../../hub/src/types.ts';
import { ActivityList, Question } from './Activity.tsx';
import { Badge, Button } from './azrty/ui.tsx';
import type { Ready } from './hub.ts';
import { iconOf } from './parts.tsx';
import { ago, NO_ROOM, type Room, reading, rooms, UNKNOWN, whyUnknown } from './words.ts';

function headline(house: HouseState, all: Room[], questions: number): string {
  const alarms = all.flatMap((r) => r.alarms);
  if (alarms.some(({ point }) => point.kind === 'leak')) return 'There is a leak.';
  if (questions) return questions === 1 ? 'I need you for one thing.' : `I need you for ${questions} things.`;
  const [first] = alarms;
  if (first && alarms.length === 1)
    return `${first.device.name} is ${reading(first.point, first.device).toLowerCase()}.`;
  if (alarms.length) return `${alarms.length} things are open or unlocked.`;
  const unknown = shown(house.devices).filter((d) => d.doubt).length;
  if (unknown) return `${unknown} ${unknown === 1 ? 'device is' : 'devices are'} unknown. The rest is fine.`;
  return 'Everything is as it should be.';
}

function around(house: HouseState): string {
  const parts: string[] = [];
  const known = house.people.filter((p) => p.home !== null);
  if (known.length) {
    const home = known.filter((p) => p.home).map((p) => p.name);
    parts.push(home.length ? `${home.join(', ')} at home` : 'Nobody home');
  }
  if (house.weather) {
    const { condition, temperature } = house.weather;
    parts.push(
      `${condition.replaceAll('-', ' ')}${temperature === null ? '' : `, ${temperature} °C`} outside`,
    );
  }
  if (house.sun) parts.push(house.sun === 'up' ? 'sun is up' : 'sun is down');
  return parts.join(' · ');
}

export const Around = ({ house }: { house: HouseState }) => (
  <p className="around">{around(house) || 'No connection tells me about the weather.'}</p>
);

export function RoomCard({ hub, room }: { hub: Ready; room: Room }) {
  const Icon = iconOf(hub.setup.settings.rooms.find((r) => r.name === room.name)?.icon);
  return (
    <a className="az-card room" href={`#/devices/${encodeURIComponent(room.name)}`}>
      <span className="room__head">
        <strong>
          <Icon size={15} aria-hidden /> {room.name}
        </strong>
        <small>
          {room.devices.length} {room.devices.length === 1 ? 'device' : 'devices'}
        </small>
      </span>
      <span className="room__facts">
        <span>
          <Thermometer size={14} aria-label="Temperature" /> {room.temperature}
        </span>
        <span>
          <Lightbulb size={14} aria-label="Lights" />{' '}
          {room.lights ? (room.lightsOn ? `${room.lightsOn} of ${room.lights} on` : 'All off') : UNKNOWN}
        </span>
      </span>
      {(room.alarms.length > 0 || room.unknown > 0) && (
        <span className="room__notes">
          {room.alarms.map(({ device, point }) => (
            <Badge
              key={`${device.id}/${point.ref}`}
              tone={point.kind === 'leak' ? 'bad' : 'warn'}
              icon={TriangleAlert}
            >
              {device.name}: {reading(point, device).toLowerCase()}
            </Badge>
          ))}
          {room.unknown > 0 && <Badge icon={CircleHelp}>{room.unknown} unknown</Badge>}
        </span>
      )}
    </a>
  );
}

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
          aria-label="Ask or tell Homehub something"
          placeholder={
            off ? 'Connect a local model to talk to the house' : 'Ask or tell me anything about the house'
          }
          value={text}
          maxLength={500}
          disabled={off}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" icon={Send} disabled={off || !text.trim()}>
          Send
        </Button>
      </form>
    </section>
  );
}

export function HomePage({ hub, now }: { hub: Ready; now: number }) {
  const { house, setup } = hub;
  const last = setup.runs[0];
  const all = rooms(house.devices);
  const questions = hub.activity.filter((a) => a.status === 'asked');
  const rest = hub.activity.filter((a) => a.status !== 'asked');
  const unknown = shown(house.devices).filter((d) => d.doubt);
  return (
    <>
      <h1 className="type-h1">{headline(house, all, questions.length)}</h1>
      <p className="lead">{around(house)}</p>
      <Talk hub={hub} />
      <div className="home">
        <div className="home__main">
          {questions.length > 0 && (
            <section>
              <h2 className="type-h2">I need you for this</h2>
              <ul className="questions">
                {questions.map((q) => (
                  <Question key={q.id} item={q} send={hub.send} />
                ))}
              </ul>
            </section>
          )}
          <section>
            <h2 className="type-h2">The house</h2>
            <div className="rooms">
              {all.map((room) => (
                <RoomCard key={room.name} hub={hub} room={room} />
              ))}
            </div>
          </section>
          {setup.scenes.length > 0 && (
            <section>
              <h2 className="type-h2">Scenes</h2>
              <div className="scenarios">
                {setup.scenes.map((s) => (
                  <Button
                    key={s.id}
                    variant="secondary"
                    icon={iconOf(s.icon)}
                    onClick={() => hub.send({ type: 'run-scene', id: s.id })}
                  >
                    {s.name}
                  </Button>
                ))}
              </div>
            </section>
          )}
          {hub.scenarios.length > 0 && (
            <section>
              <h2 className="type-h2">Make something happen in the made-up home</h2>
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
          <section className="az-card panel">
            <h2 className="type-h2">
              {house.devices.every((d) => !d.canAct) ? 'What I would do' : "What I've done"}
            </h2>
            {rest.length ? (
              <>
                <ActivityList items={rest.slice(0, 5)} send={hub.send} />
                <a className="more" href="#/activity">
                  See all activity
                </a>
              </>
            ) : (
              <p className="quiet">Nothing yet.</p>
            )}
          </section>
          <section className="az-card panel">
            <h2 className="type-h2">Automations</h2>
            <p className="quiet">
              {setup.automations.filter((a) => a.on).length} of {setup.automations.length} are on.
              {last && ` Last run ${ago(last.at, now)}: ${last.because}.`}
            </p>
            <a className="more" href="#/automations">
              See your automations
            </a>
          </section>
          <section className="az-card panel">
            <h2 className="type-h2">What I can't see</h2>
            {unknown.length ? (
              <ul className="unseen">
                {unknown.slice(0, 6).map((d) => (
                  <li key={d.id}>
                    <a href={`#/device/${d.id}`}>{d.name}</a>
                    <small>
                      {d.room ?? NO_ROOM} · {d.doubt && whyUnknown(d.doubt, d.heardAt, now)}
                    </small>
                  </li>
                ))}
                {unknown.length > 6 && (
                  <li>
                    <a className="more" href="#/devices">
                      And {unknown.length - 6} more
                    </a>
                  </li>
                )}
              </ul>
            ) : (
              <p className="quiet">I hear every device.</p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
