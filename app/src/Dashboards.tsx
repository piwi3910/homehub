import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Download,
  LayoutDashboard,
  Pencil,
  Play,
  Plus,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { useState } from 'react';
import type { Card, Dashboard } from '../../hub/src/config.ts';
import { findTarget, pointName } from '../../hub/src/sentences.ts';
import type { Point } from '../../hub/src/types.ts';
import { ActivityList } from './Activity.tsx';
import { Alert, Badge, Button, EmptyState, Switch } from './azrty/ui.tsx';
import { Graph } from './Chart.tsx';
import { Controls } from './Controls.tsx';
import { Wish } from './editors.tsx';
import { Around, RoomCard, Talk } from './Home.tsx';
import type { Ready } from './hub.ts';
import {
  choices,
  Confirm,
  Field,
  IconButton,
  IconPicker,
  Input,
  iconOf,
  Modal,
  newId,
  NumberInput,
  PageHead,
  Problem,
  Select,
  TargetSelect,
  useTask,
} from './parts.tsx';
import { alarming, NO_ROOM, reading, rooms, UNKNOWN } from './words.ts';

type Section = Dashboard['sections'][number];

const CARD_TYPES: [Card['type'], string][] = [
  ['point', 'A device'],
  ['graph', 'A graph'],
  ['gauge', 'A gauge'],
  ['room', 'A room'],
  ['scene', 'A scene to start'],
  ['automation', 'An automation'],
  ['people', 'Who is home'],
  ['weather', 'The weather'],
  ['talk', 'Talk to Homehub'],
  ['activity', 'What happened'],
  ['note', 'A note'],
];

const numeric = (p: Point) =>
  typeof (p.state.value ?? p.state.current ?? p.state.level) === 'number' && !p.hidden;
const visible = (p: Point) => !p.hidden;

const Gone = ({ what }: { what: string }) => (
  <p className="quiet">
    <TriangleAlert size={13} aria-hidden /> {what}
  </p>
);

function CardBody({ hub, card }: { hub: Ready; card: Card }) {
  const { house, setup } = hub;
  switch (card.type) {
    case 'point': {
      const found = findTarget(house, card.target);
      if (!found) return <Gone what="This device is gone" />;
      const { device, point } = found;
      return (
        <div className={`tile${alarming(point, device) ? ' tile--alarm' : ''}`}>
          <a href={`#/device/${device.id}`}>{card.title || pointName(device, point)}</a>
          <span className="tile__value">{reading(point, device)}</span>
          <Controls device={device} point={point} send={hub.send} />
        </div>
      );
    }
    case 'graph':
      return (
        <>
          {card.title && <h3 className="cardtitle">{card.title}</h3>}
          <Graph
            hub={hub}
            house={house}
            targets={card.targets}
            hours={card.hours}
            label={card.title || 'Graph'}
          />
        </>
      );
    case 'gauge': {
      const found = findTarget(house, card.target);
      if (!found) return <Gone what="This device is gone" />;
      const { device, point } = found;
      // A light remembers its level while it is off.
      const value =
        point.state.on === false ? 0 : (point.state.value ?? point.state.current ?? point.state.level);
      const known = typeof value === 'number' && !device.doubt && point.known;
      const part = known ? Math.max(0, Math.min(1, (value - card.min) / (card.max - card.min || 1))) : 0;
      return (
        <div className="az-meter az-meter--lg">
          <div className="az-meter__head">
            <a href={`#/device/${device.id}`}>{card.title || pointName(device, point)}</a>
            <span className="az-meter__value">{known ? `${value} ${point.unit ?? ''}` : UNKNOWN}</span>
          </div>
          <div className="az-meter__track">
            <div
              className="az-meter__bar"
              style={{ width: `${part * 100}%`, background: 'var(--az-indicator)' }}
            />
          </div>
          <div className="az-meter__head">
            <small>{card.min}</small>
            <small>{card.max}</small>
          </div>
        </div>
      );
    }
    case 'room': {
      const room = rooms(house.devices).find((r) => r.name === card.room);
      return room ? <RoomCard hub={hub} room={room} /> : <Gone what={`There is nothing in ${card.room}`} />;
    }
    case 'scene': {
      const scene = setup.scenes.find((s) => s.id === card.sceneId);
      if (!scene) return <Gone what="This scene is gone" />;
      const Icon = iconOf(scene.icon);
      return (
        <div className="tile">
          <span>
            <Icon size={16} aria-hidden /> {card.title || scene.name}
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={Play}
            onClick={() => hub.send({ type: 'run-scene', id: scene.id })}
          >
            Start
          </Button>
        </div>
      );
    }
    case 'automation': {
      const a = setup.automations.find((x) => x.id === card.automationId);
      if (!a) return <Gone what="This automation is gone" />;
      return (
        <div className="tile">
          <a href={`#/automation/${a.id}`}>{card.title || a.name}</a>
          <span className="controls">
            <Button
              size="sm"
              variant="ghost"
              icon={Play}
              aria-label={`Run ${a.name} now`}
              onClick={() => hub.send({ type: 'run-automation', id: a.id })}
            />
            <Switch
              label={a.name}
              checked={a.on}
              disabled={setup.me.role !== 'owner'}
              onChange={(e) => hub.send({ type: 'turn-automation', id: a.id, on: e.target.checked })}
            />
          </span>
        </div>
      );
    }
    case 'note':
      return (
        <>
          {card.title && <h3 className="cardtitle">{card.title}</h3>}
          <p className="note">{card.text}</p>
        </>
      );
    case 'people':
      return house.people.length ? (
        <ul className="people">
          {house.people.map((p) => (
            <li key={p.ref}>
              {p.name}
              <Badge tone={p.home ? 'good' : 'neutral'}>
                {p.home === null ? UNKNOWN : p.home ? 'Home' : 'Away'}
              </Badge>
            </li>
          ))}
        </ul>
      ) : (
        <p className="quiet">No connection tells me who is home.</p>
      );
    case 'weather':
      return <Around house={{ ...house, people: [] }} />;
    case 'talk':
      return <Talk hub={hub} plain />;
    case 'activity':
      return hub.activity.length ? (
        <ActivityList items={hub.activity.filter((a) => a.status !== 'asked').slice(0, 5)} send={hub.send} />
      ) : (
        <p className="quiet">Nothing yet.</p>
      );
  }
}

/** Cards that bring their own frame. */
const BARE: ReadonlySet<Card['type']> = new Set(['room']);

function CardForm({
  hub,
  start,
  onDone,
  onClose,
}: {
  hub: Ready;
  start: Card | null;
  onDone: (card: Card) => void;
  onClose: () => void;
}) {
  const { house, setup } = hub;
  const [card, setCard] = useState<Card | null>(start);
  const firstOf = (fits: (p: Point) => boolean) => [...choices(house, fits).values()].flat()[0];
  const allRooms = rooms(house.devices).filter((r) => r.name !== NO_ROOM);

  function make(type: Card['type']): Card | null {
    const base = { id: start?.id ?? newId(), width: 1 };
    const any = firstOf(visible);
    const number = firstOf((p) => numeric(p) && typeof p.state.value === 'number') ?? firstOf(numeric);
    switch (type) {
      case 'point':
        return any ? { ...base, type, target: any.target } : null;
      case 'graph':
        return number ? { ...base, width: 2, type, targets: [number.target], hours: 24 } : null;
      case 'gauge':
        return number ? { ...base, type, target: number.target, min: 0, max: 100 } : null;
      case 'room':
        return allRooms[0] ? { ...base, type, room: allRooms[0].name } : null;
      case 'scene':
        return setup.scenes[0] ? { ...base, type, sceneId: setup.scenes[0].id } : null;
      case 'automation':
        return setup.automations[0] ? { ...base, type, automationId: setup.automations[0].id } : null;
      case 'note':
        return { ...base, type, text: '' };
      case 'talk':
      case 'activity':
        return { ...base, width: 2, type };
      default:
        return { ...base, type };
    }
  }
  const possible = CARD_TYPES.filter(([type]) => make(type));
  const named = card && ['point', 'graph', 'gauge', 'scene', 'automation', 'note'].includes(card.type);
  return (
    <Modal
      title={start ? 'Change this card' : 'Add a card'}
      onClose={onClose}
      onSubmit={() => card && onDone(card)}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!card}>
            {start ? 'Done' : 'Add'}
          </Button>
        </>
      }
    >
      <Field label="What it shows">
        <Select
          value={card?.type ?? ''}
          options={[...(card ? [] : [['', 'Choose'] as [string, string]]), ...possible]}
          onChange={(e) => setCard(make(e.target.value as Card['type']))}
        />
      </Field>
      {(card?.type === 'point' || card?.type === 'gauge') && (
        <Field label="Device">
          <TargetSelect
            house={house}
            fits={card.type === 'gauge' ? numeric : visible}
            value={card.target}
            onChange={(c) => setCard({ ...card, target: c.target })}
          />
        </Field>
      )}
      {card?.type === 'gauge' && (
        <div className="halves">
          <Field label="Lowest">
            <NumberInput value={card.min} onValue={(v) => setCard({ ...card, min: v ?? 0 })} />
          </Field>
          <Field label="Highest">
            <NumberInput value={card.max} onValue={(v) => setCard({ ...card, max: v ?? 100 })} />
          </Field>
        </div>
      )}
      {card?.type === 'graph' && (
        <>
          <div className="az-field">
            <span className="az-field__label">Devices</span>
            {card.targets.map((t, i) => (
              <div className="editor__item" key={i}>
                <div className="editor__fields">
                  <TargetSelect
                    house={house}
                    fits={visible}
                    value={t}
                    onChange={(c) => setCard({ ...card, targets: card.targets.with(i, c.target) })}
                  />
                </div>
                {card.targets.length > 1 && (
                  <IconButton
                    icon={Trash2}
                    label="Remove"
                    onClick={() => setCard({ ...card, targets: card.targets.toSpliced(i, 1) })}
                  />
                )}
              </div>
            ))}
            {card.targets.length < 6 && (
              <Button
                size="sm"
                variant="ghost"
                icon={Plus}
                onClick={() => {
                  const [last] = card.targets;
                  if (last) setCard({ ...card, targets: [...card.targets, last] });
                }}
              >
                Another device
              </Button>
            )}
          </div>
          <Field label="How long">
            <Select
              value={String(card.hours)}
              options={[
                ['6', '6 hours'],
                ['24', 'A day'],
                ['48', 'Two days'],
                ['168', 'A week'],
                ['720', '30 days'],
                ...([6, 24, 48, 168, 720].includes(card.hours)
                  ? []
                  : [[String(card.hours), `${card.hours} hours`] as [string, string]]),
              ]}
              onChange={(e) => setCard({ ...card, hours: Number(e.target.value) })}
            />
          </Field>
        </>
      )}
      {card?.type === 'room' && (
        <Field label="Room">
          <Select
            value={card.room}
            options={allRooms.map((r) => [r.name, r.name])}
            onChange={(e) => setCard({ ...card, room: e.target.value })}
          />
        </Field>
      )}
      {card?.type === 'scene' && (
        <Field label="Scene">
          <Select
            value={card.sceneId}
            options={setup.scenes.map((s) => [s.id, s.name])}
            onChange={(e) => setCard({ ...card, sceneId: e.target.value })}
          />
        </Field>
      )}
      {card?.type === 'automation' && (
        <Field label="Automation">
          <Select
            value={card.automationId}
            options={setup.automations.map((a) => [a.id, a.name])}
            onChange={(e) => setCard({ ...card, automationId: e.target.value })}
          />
        </Field>
      )}
      {named && (
        <Field label="Title">
          <Input
            value={card.title ?? ''}
            maxLength={80}
            placeholder="Its own name"
            onChange={(e) => setCard({ ...card, title: e.target.value || undefined })}
          />
        </Field>
      )}
      {card?.type === 'note' && (
        <Field label="Text">
          <textarea
            className="az-input az-textarea"
            maxLength={2000}
            value={card.text}
            onChange={(e) => setCard({ ...card, text: e.target.value })}
          />
        </Field>
      )}
      {card && (
        <Field label="Width">
          <Select
            value={String(card.width)}
            options={[
              ['1', 'Small'],
              ['2', 'Half'],
              ['3', 'Three quarters'],
              ['4', 'Full width'],
            ]}
            onChange={(e) => setCard({ ...card, width: Number(e.target.value) })}
          />
        </Field>
      )}
    </Modal>
  );
}

const moved = <T,>(items: T[], from: number, to: number) => {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

export function DashboardPage({ hub, id }: { hub: Ready; id: string }) {
  const saved = hub.setup.dashboards.find((d) => d.id === id);
  // While someone edits, updates from elsewhere must not throw their work away.
  const [work, setWork] = useState<Dashboard | null>(null);
  const [form, setForm] = useState<{ section: string; card: Card | null } | null>(null);
  const [removing, setRemoving] = useState(false);
  const task = useTask();
  const board = work ?? saved;
  if (!board)
    return (
      <EmptyState
        icon={LayoutDashboard}
        title="This dashboard is not here"
        text="It may have been removed."
      />
    );
  const owner = hub.setup.me.role === 'owner';
  const put = (part: Partial<Dashboard>) => setWork({ ...board, ...part });
  const putSection = (sid: string, part: Partial<Section>) =>
    put({ sections: board.sections.map((s) => (s.id === sid ? { ...s, ...part } : s)) });
  const save = () =>
    task.run(async () => {
      if (work) await hub.ask({ type: 'save-dashboard', dashboard: work });
      setWork(null);
    });
  return (
    <>
      <PageHead title={board.title}>
        {work ? (
          <>
            <Button variant="ghost" icon={Trash2} onClick={() => setRemoving(true)}>
              Remove
            </Button>
            <Button variant="secondary" onClick={() => setWork(null)}>
              Cancel
            </Button>
            <Button onClick={save} disabled={task.busy}>
              Save
            </Button>
          </>
        ) : (
          owner && (
            <Button variant="secondary" icon={Pencil} onClick={() => setWork(board)}>
              Edit
            </Button>
          )
        )}
      </PageHead>
      <Problem error={task.error} />
      {work && (
        <section className="az-card panel block editor__head">
          <Field label="Name">
            <Input value={work.title} maxLength={80} onChange={(e) => put({ title: e.target.value })} />
          </Field>
          <IconPicker value={work.icon} onChange={(icon) => put({ icon })} />
        </section>
      )}
      {board.sections.map((section, si) => (
        <section key={section.id} className="board block">
          {work ? (
            <div className="board__head">
              <Input
                aria-label="Section title"
                placeholder="Section title"
                maxLength={80}
                value={section.title}
                onChange={(e) => putSection(section.id, { title: e.target.value })}
              />
              <IconButton
                icon={ArrowUp}
                label="Move section up"
                disabled={si === 0}
                onClick={() => put({ sections: moved(board.sections, si, si - 1) })}
              />
              <IconButton
                icon={ArrowDown}
                label="Move section down"
                disabled={si === board.sections.length - 1}
                onClick={() => put({ sections: moved(board.sections, si, si + 1) })}
              />
              <IconButton
                icon={Trash2}
                label="Remove section"
                onClick={() => put({ sections: board.sections.filter((s) => s.id !== section.id) })}
              />
            </div>
          ) : (
            section.title && <h2 className="type-h2">{section.title}</h2>
          )}
          <div className="board__cards">
            {section.cards.map((card, ci) => (
              <div
                key={card.id}
                className={`${BARE.has(card.type) ? '' : 'az-card boardcard '}w${card.width}${work ? ' boardcard--edit' : ''}`}
              >
                {/* While someone edits, a click must not switch a light. */}
                <div inert={!!work}>
                  <CardBody hub={hub} card={card} />
                </div>
                {work && (
                  <div className="boardcard__tools">
                    <IconButton
                      icon={ArrowLeft}
                      label="Move earlier"
                      disabled={ci === 0}
                      onClick={() => putSection(section.id, { cards: moved(section.cards, ci, ci - 1) })}
                    />
                    <IconButton
                      icon={ArrowRight}
                      label="Move later"
                      disabled={ci === section.cards.length - 1}
                      onClick={() => putSection(section.id, { cards: moved(section.cards, ci, ci + 1) })}
                    />
                    <IconButton
                      icon={Pencil}
                      label="Change"
                      onClick={() => setForm({ section: section.id, card })}
                    />
                    <IconButton
                      icon={Trash2}
                      label="Remove"
                      onClick={() =>
                        putSection(section.id, { cards: section.cards.filter((c) => c.id !== card.id) })
                      }
                    />
                  </div>
                )}
              </div>
            ))}
            {work && (
              <button
                type="button"
                className="boardcard boardcard--add"
                onClick={() => setForm({ section: section.id, card: null })}
              >
                <Plus size={16} aria-hidden /> Add a card
              </button>
            )}
          </div>
        </section>
      ))}
      {work && (
        <Button
          variant="secondary"
          icon={Plus}
          onClick={() => put({ sections: [...board.sections, { id: newId(), title: '', cards: [] }] })}
        >
          Add a section
        </Button>
      )}
      {!work && !board.sections.some((s) => s.cards.length) && (
        <EmptyState icon={LayoutDashboard} title="Nothing on it yet" text="Choose Edit to add cards." />
      )}
      {form && (
        <CardForm
          hub={hub}
          start={form.card}
          onClose={() => setForm(null)}
          onDone={(card) => {
            const section = board.sections.find((s) => s.id === form.section);
            if (section)
              putSection(section.id, {
                cards: form.card
                  ? section.cards.map((c) => (c.id === card.id ? card : c))
                  : [...section.cards, card],
              });
            setForm(null);
          }}
        />
      )}
      {removing && (
        <Confirm
          title={`Remove ${board.title}?`}
          text="Only the dashboard goes away. Your devices stay."
          yes="Remove"
          onClose={() => setRemoving(false)}
          run={async () => {
            await hub.ask({ type: 'remove-dashboard', id: board.id });
            location.hash = '#/dashboards';
          }}
        />
      )}
    </>
  );
}

export function DashboardsPage({ hub }: { hub: Ready }) {
  const { setup, mind } = hub;
  const owner = setup.me.role === 'owner';
  const drafting = useTask();
  const importing = useTask();
  const [found, setFound] = useState<{ id: string; title: string; lost: number }[] | null>(null);
  const sources = setup.connections.filter((c) => c.canImport);
  const nextOrder = Math.max(0, ...setup.dashboards.map((d) => d.order)) + 1;
  const open = async (dashboard: Dashboard) => {
    await hub.ask({ type: 'save-dashboard', dashboard: { ...dashboard, order: nextOrder } });
    location.hash = `#/dashboard/${dashboard.id}`;
  };
  const swap = (i: number, j: number) => {
    const order = moved(setup.dashboards, i, j);
    order.forEach((dashboard, n) => {
      if (dashboard.order !== n) hub.send({ type: 'save-dashboard', dashboard: { ...dashboard, order: n } });
    });
  };
  return (
    <>
      <PageHead title="Dashboards" text="Your own screens, with what you want to see and touch.">
        {owner &&
          sources.map((c) => (
            <Button
              key={c.id}
              variant="secondary"
              icon={Download}
              disabled={importing.busy}
              onClick={() =>
                importing.run(async () =>
                  setFound(await hub.ask({ type: 'import-dashboards', connection: c.id })),
                )
              }
            >
              {importing.busy ? 'Copying…' : `Copy from ${c.name}`}
            </Button>
          ))}
        {owner && (
          <Button
            icon={Plus}
            disabled={drafting.busy}
            onClick={() =>
              drafting.run(() =>
                open({
                  id: newId(),
                  title: 'New dashboard',
                  icon: 'layout-dashboard',
                  order: 0,
                  sections: [{ id: newId(), title: '', cards: [] }],
                }),
              )
            }
          >
            New dashboard
          </Button>
        )}
      </PageHead>
      <Problem error={importing.error ?? drafting.error} />
      {found && (
        <Alert
          tone={found.length ? 'good' : 'warn'}
          title={
            found.length
              ? `Copied ${found.length} ${found.length === 1 ? 'dashboard' : 'dashboards'}`
              : 'I found no dashboards to copy'
          }
        >
          {found
            .filter((f) => f.lost)
            .map((f) => `${f.title}: ${f.lost} cards have no match in Homehub.`)
            .join(' ')}
        </Alert>
      )}
      {owner && (
        <section className="az-card panel block">
          <Wish
            label="Say what you want on it"
            placeholder="A screen for the hallway with the lights, the doors and who is home"
            busy={drafting.busy}
            off={!mind || mind.state === 'off'}
            onAsk={(wish) =>
              drafting.run(async () => open(await hub.ask<Dashboard>({ type: 'draft-dashboard', wish })))
            }
          />
        </section>
      )}
      <div className="stack">
        {setup.dashboards.map((d, i) => {
          const Icon = iconOf(d.icon, LayoutDashboard);
          const cards = d.sections.reduce((n, s) => n + s.cards.length, 0);
          return (
            <article className="az-card row" key={d.id}>
              <Icon size={18} aria-hidden />
              <div className="row__main">
                <a href={`#/dashboard/${d.id}`}>{d.title}</a>
                <small>{cards === 1 ? '1 card' : `${cards} cards`}</small>
              </div>
              {owner && (
                <>
                  <IconButton
                    icon={ArrowUp}
                    label="Move up"
                    disabled={i === 0}
                    onClick={() => swap(i, i - 1)}
                  />
                  <IconButton
                    icon={ArrowDown}
                    label="Move down"
                    disabled={i === setup.dashboards.length - 1}
                    onClick={() => swap(i, i + 1)}
                  />
                </>
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}
