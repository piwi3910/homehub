import {
  AlarmClock,
  ArrowDown,
  ArrowUp,
  Bell,
  Bot,
  Brackets,
  CirclePlay,
  CircleStop,
  Clapperboard,
  Clock,
  Copy,
  GitBranch,
  Hourglass,
  type LucideIcon,
  Play,
  Plus,
  Power,
  Radio,
  Repeat,
  Search,
  SlidersHorizontal,
  Sun,
  Timer,
  ToggleRight,
  Trash2,
  Unplug,
  User,
  Users,
  Workflow,
  Zap,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type { Action, Automation, Condition, Trigger } from '../../hub/src/config.ts';
import { truth } from '../../hub/src/logic.ts';
import { actionText, automationText, triggerText } from '../../hub/src/sentences.ts';
import type { Point } from '../../hub/src/types.ts';
import { RunList } from './Automations.tsx';
import { Alert, Badge, Button, EmptyState } from './azrty/ui.tsx';
import { blank, currentDraft, dropDraft, openDraft } from './draft.ts';
import {
  ChangeEditor,
  DaysEditor,
  firstChange,
  firstTest,
  partsOf,
  settable,
  TestEditor,
  testable,
} from './editors.tsx';
import type { Ready } from './hub.ts';
import {
  type Choice,
  choices,
  Confirm,
  Field,
  IconButton,
  Input,
  Modal,
  NumberInput,
  newId,
  PageHead,
  Problem,
  Select,
  TargetSelect,
  useTask,
} from './parts.tsx';
import { Chip, type Hue, iconFor } from './tiles.tsx';

const namesOf = (hub: Ready) => ({
  house: hub.house,
  scenes: hub.setup.scenes,
  automations: hub.setup.automations,
});

// --- What can be added -------------------------------------------------------------------------------

interface Kind<T> {
  type: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  hue: Hue;
  /** Null when this home has nothing it could be about. */
  make: (hub: Ready, chosen?: Choice) => T | null;
}
const firstOf = (hub: Ready, fits: (p: Point) => boolean): Choice | undefined =>
  [...choices(hub.house, fits).values()].flat()[0];
const isButton = (p: Point) => p.kind === 'button' && !p.hidden;

const TRIGGERS: Kind<Trigger>[] = [
  {
    type: 'state',
    label: 'Something becomes',
    hint: 'A light turns on, a door opens, it gets warmer than 25 °C',
    icon: Zap,
    hue: 'amber',
    make: (hub, chosen) => {
      const c = chosen ?? firstOf(hub, testable);
      return c ? { type: 'state', target: c.target, test: firstTest(c.point), forMinutes: 0 } : null;
    },
  },
  {
    type: 'button',
    label: 'A button is pressed',
    hint: 'A remote, a wall button or the doorbell',
    icon: Radio,
    hue: 'mint',
    make: (hub, chosen) => {
      const c = chosen ?? firstOf(hub, isButton);
      return c ? { type: 'button', target: c.target } : null;
    },
  },
  {
    type: 'changed',
    label: 'Something changes',
    hint: 'Any change, whatever it becomes',
    icon: SlidersHorizontal,
    hue: 'amber',
    make: (hub) => {
      const c = firstOf(hub, testable);
      return c ? { type: 'changed', target: c.target, key: partsOf(c.point)[0]?.key ?? 'value' } : null;
    },
  },
  {
    type: 'time',
    label: 'At a time',
    hint: 'Every day or on chosen days',
    icon: AlarmClock,
    hue: 'sky',
    make: () => ({ type: 'time', at: '07:00' }),
  },
  {
    type: 'sun',
    label: 'Sunrise or sunset',
    hint: 'Also some time before or after it',
    icon: Sun,
    hue: 'orange',
    make: () => ({ type: 'sun', is: 'down', offset: 0 }),
  },
  {
    type: 'every',
    label: 'Again and again',
    hint: 'For example every 30 minutes',
    icon: Repeat,
    hue: 'sky',
    make: () => ({ type: 'every', minutes: 30 }),
  },
  {
    type: 'person',
    label: 'Someone comes or goes',
    hint: 'One person, the first or the last',
    icon: User,
    hue: 'purple',
    make: () => ({ type: 'person', who: 'first', does: 'arrives' }),
  },
  {
    type: 'silent',
    label: 'A device goes silent',
    hint: 'It has not been heard for too long',
    icon: Unplug,
    hue: 'red',
    make: () => ({ type: 'silent', deviceId: null }),
  },
  {
    type: 'start',
    label: 'Homehub starts',
    hint: 'To set things right after a power cut',
    icon: Power,
    hue: 'mint',
    make: () => ({ type: 'start' }),
  },
];

const CONDITIONS: Kind<Condition>[] = [
  {
    type: 'state',
    label: 'How something is',
    hint: 'A light is on, it is darker than 20 lx',
    icon: Zap,
    hue: 'amber',
    make: (hub, chosen) => {
      const c = chosen ?? firstOf(hub, testable);
      return c ? { type: 'state', target: c.target, test: firstTest(c.point), forMinutes: 0 } : null;
    },
  },
  {
    type: 'time',
    label: 'Time of day',
    hint: 'Between two times, on chosen days',
    icon: Clock,
    hue: 'sky',
    make: () => ({ type: 'time', from: '22:00', to: '06:00' }),
  },
  {
    type: 'sun',
    label: 'Day or night',
    hint: 'The sun is up or down',
    icon: Sun,
    hue: 'orange',
    make: () => ({ type: 'sun', is: 'down' }),
  },
  {
    type: 'people',
    label: 'Anyone home',
    hint: 'Someone is home, or nobody',
    icon: Users,
    hue: 'purple',
    make: () => ({ type: 'people', are: 'home' }),
  },
  {
    type: 'person',
    label: 'One person',
    hint: 'This person is home or away',
    icon: User,
    hue: 'purple',
    make: (hub) => {
      const [p] = hub.house.people;
      return p ? { type: 'person', who: p.ref, is: 'home' } : null;
    },
  },
  {
    type: 'group',
    label: 'A group',
    hint: 'All, any or none of several conditions',
    icon: Brackets,
    hue: 'grey',
    make: () => ({ type: 'group', match: 'any', conditions: [{ type: 'sun', is: 'down' }] }),
  },
];

const ACTIONS: Kind<Action>[] = [
  {
    type: 'change',
    label: 'Change a device',
    hint: 'Turn on, dim, set a temperature, close',
    icon: SlidersHorizontal,
    hue: 'amber',
    make: (hub, chosen) => {
      const c = chosen ?? firstOf(hub, settable);
      return c ? { type: 'change', target: c.target, set: firstChange(c.point) } : null;
    },
  },
  {
    type: 'toggle',
    label: 'Switch over',
    hint: 'On when it is off, off when it is on',
    icon: ToggleRight,
    hue: 'amber',
    make: (hub) => {
      const c = firstOf(hub, (p) => settable(p) && typeof p.state.on === 'boolean');
      return c ? { type: 'toggle', target: c.target } : null;
    },
  },
  {
    type: 'scene',
    label: 'Start a scene',
    hint: 'Several things at once',
    icon: Clapperboard,
    hue: 'purple',
    make: (hub) => {
      const [s] = hub.setup.scenes;
      return s ? { type: 'scene', sceneId: s.id } : null;
    },
  },
  {
    type: 'notify',
    label: 'Tell me something',
    hint: 'A message in Homehub',
    icon: Bell,
    hue: 'sky',
    make: () => ({ type: 'notify', text: '' }),
  },
  {
    type: 'ai',
    label: 'Let the AI decide',
    hint: 'Say what you want, it looks at the house',
    icon: Bot,
    hue: 'purple',
    make: () => ({ type: 'ai', wish: '' }),
  },
  {
    type: 'wait',
    label: 'Wait',
    hint: 'A number of minutes',
    icon: Timer,
    hue: 'sky',
    make: () => ({ type: 'wait', minutes: 5 }),
  },
  {
    type: 'until',
    label: 'Wait until',
    hint: 'Something is so, or it takes too long',
    icon: Hourglass,
    hue: 'sky',
    make: () => ({
      type: 'until',
      match: 'all',
      conditions: [{ type: 'sun', is: 'down' }],
      minutes: 30,
      late: 'continue',
    }),
  },
  {
    type: 'if',
    label: 'If, otherwise',
    hint: 'Do one thing or another',
    icon: GitBranch,
    hue: 'mint',
    make: () => ({ type: 'if', match: 'all', conditions: [{ type: 'sun', is: 'down' }], then: [], else: [] }),
  },
  {
    type: 'repeat',
    label: 'Repeat',
    hint: 'A number of times, or while something is so',
    icon: Repeat,
    hue: 'mint',
    make: () => ({
      type: 'repeat',
      times: 3,
      match: 'all',
      while: [],
      actions: [{ type: 'wait', minutes: 1 }],
    }),
  },
  {
    type: 'run',
    label: 'Run an automation',
    hint: 'And wait until it is done',
    icon: CirclePlay,
    hue: 'mint',
    make: (hub) => {
      const [a] = hub.setup.automations;
      return a ? { type: 'run', automationId: a.id } : null;
    },
  },
  {
    type: 'automation',
    label: 'Turn an automation on or off',
    hint: 'For example while you are away',
    icon: Workflow,
    hue: 'mint',
    make: (hub) => {
      const [a] = hub.setup.automations;
      return a ? { type: 'automation', automationId: a.id, on: true } : null;
    },
  },
  {
    type: 'stop',
    label: 'Stop here',
    hint: 'Nothing after this runs',
    icon: CircleStop,
    hue: 'red',
    make: () => ({ type: 'stop' }),
  },
];

/** Everything that can be added, and every device by name. Choosing a device fills the card at once. */
function Picker<T>({
  hub,
  title,
  kinds,
  device,
  onAdd,
  onClose,
}: {
  hub: Ready;
  title: string;
  kinds: Kind<T>[];
  device: (choice: Choice) => T | null;
  onAdd: (item: T) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState('');
  const wanted = text.trim().toLowerCase();
  const found = wanted
    ? [...choices(hub.house, () => true)]
        .flatMap(([room, all]) => all.map((c) => ({ room, c })))
        .filter(({ room, c }) => `${c.name} ${room}`.toLowerCase().includes(wanted) && device(c))
        .slice(0, 24)
    : [];
  const add = (item: T | null) => {
    if (!item) return;
    onAdd(item);
    onClose();
  };
  return (
    <Modal wide title={title} onClose={onClose}>
      <span className="az-input-wrap az-input-wrap--icon">
        <Search size={15} className="az-icon" aria-hidden />
        <input
          className="az-input"
          type="search"
          aria-label="Find a device or something to add"
          placeholder="Type the name of a device or room"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </span>
      <div className="pickgrid">
        {found.map(({ room, c }) => (
          <button
            key={`${c.target.deviceId}|${c.target.point}`}
            type="button"
            className="pick"
            onClick={() => add(device(c))}
          >
            <Chip icon={iconFor(c.point)} hue="grey" />
            <span>
              <strong>{c.name}</strong>
              <small>{room}</small>
            </span>
          </button>
        ))}
        {kinds
          .filter((k) => `${k.label} ${k.hint}`.toLowerCase().includes(wanted))
          .map((k) => (
            <button
              key={k.type}
              type="button"
              className="pick"
              disabled={!k.make(hub)}
              onClick={() => add(k.make(hub))}
            >
              <Chip icon={k.icon} hue={k.hue} />
              <span>
                <strong>{k.label}</strong>
                <small>{k.make(hub) ? k.hint : 'This home has nothing for it yet'}</small>
              </span>
            </button>
          ))}
      </div>
    </Modal>
  );
}

// --- Lists of cards ----------------------------------------------------------------------------------

function CardRow({
  icon,
  hue,
  side,
  tools,
  children,
}: {
  icon: LucideIcon;
  hue: Hue;
  side?: ReactNode;
  tools: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="flowcard">
      <Chip icon={icon} hue={hue} />
      <div className="flowcard__body">{children}</div>
      {side}
      <span className="flowcard__tools">{tools}</span>
    </li>
  );
}

const swap = <T,>(items: T[], from: number, to: number) => {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};
function Tools<T>({
  items,
  at,
  onChange,
  ordered,
}: {
  items: T[];
  at: number;
  onChange: (items: T[]) => void;
  ordered?: boolean;
}) {
  return (
    <>
      {ordered && (
        <>
          <IconButton
            icon={ArrowUp}
            label="Earlier"
            disabled={at === 0}
            onClick={() => onChange(swap(items, at, at - 1))}
          />
          <IconButton
            icon={ArrowDown}
            label="Later"
            disabled={at === items.length - 1}
            onClick={() => onChange(swap(items, at, at + 1))}
          />
        </>
      )}
      <IconButton
        icon={Copy}
        label="Copy"
        onClick={() => onChange(items.toSpliced(at + 1, 0, structuredClone(items[at] as T)))}
      />
      <IconButton icon={Trash2} label="Remove" onClick={() => onChange(items.toSpliced(at, 1))} />
    </>
  );
}

function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 5000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Whether a condition is true at this moment, so nobody has to wait for the evening to check it. */
function Truth({ hub, condition }: { hub: Ready; condition: Condition }) {
  const now = useClock();
  const is = truth(condition, hub.house, now);
  return (
    <Badge tone={is === null ? 'warn' : is ? 'good' : 'neutral'}>
      {is === null ? 'Unknown now' : is ? 'True now' : 'Not now'}
    </Badge>
  );
}

const Match = ({ value, onChange }: { value: 'all' | 'any'; onChange: (v: 'all' | 'any') => void }) => (
  <Select
    aria-label="How many must be true"
    value={value}
    options={[
      ['all', 'All of these are true'],
      ['any', 'At least one is true'],
    ]}
    onChange={(e) => onChange(e.target.value as 'all' | 'any')}
  />
);

function Conditions({
  hub,
  items,
  onChange,
  label = 'Add a condition',
}: {
  hub: Ready;
  items: Condition[];
  onChange: (items: Condition[]) => void;
  label?: string;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <ul className="flow">
        {items.map((c, i) => {
          const kind = CONDITIONS.find((k) => k.type === c.type);
          return (
            <CardRow
              key={i}
              icon={kind?.icon ?? Zap}
              hue={kind?.hue ?? 'grey'}
              side={<Truth hub={hub} condition={c} />}
              tools={<Tools items={items} at={i} onChange={onChange} />}
            >
              <ConditionFields hub={hub} condition={c} onChange={(next) => onChange(items.with(i, next))} />
            </CardRow>
          );
        })}
      </ul>
      <button type="button" className="flowadd" onClick={() => setAdding(true)}>
        <Plus size={14} aria-hidden /> {label}
      </button>
      {adding && (
        <Picker
          hub={hub}
          title={label}
          kinds={CONDITIONS}
          device={(c) => (testable(c.point) ? (CONDITIONS[0]?.make(hub, c) ?? null) : null)}
          onAdd={(c) => onChange([...items, c])}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

function Actions({
  hub,
  items,
  self,
  onChange,
  label = 'Add something to do',
}: {
  hub: Ready;
  items: Action[];
  self: string;
  onChange: (items: Action[]) => void;
  label?: string;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      <ol className="flow flow--ordered">
        {items.map((x, i) => {
          const kind = ACTIONS.find((k) => k.type === x.type);
          return (
            <CardRow
              key={i}
              icon={kind?.icon ?? Zap}
              hue={kind?.hue ?? 'grey'}
              tools={<Tools ordered items={items} at={i} onChange={onChange} />}
            >
              <ActionFields
                hub={hub}
                action={x}
                self={self}
                onChange={(next) => onChange(items.with(i, next))}
              />
            </CardRow>
          );
        })}
      </ol>
      <button type="button" className="flowadd" onClick={() => setAdding(true)}>
        <Plus size={14} aria-hidden /> {label}
      </button>
      {adding && (
        <Picker
          hub={hub}
          title={label}
          kinds={ACTIONS}
          device={(c) => (settable(c.point) ? (ACTIONS[0]?.make(hub, c) ?? null) : null)}
          onAdd={(x) => onChange([...items, x])}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}

// --- The editor --------------------------------------------------------------------------------------

export function AutomationPage({ hub, id }: { hub: Ready; id: string }) {
  const saved = hub.setup.automations.find((a) => a.id === id);
  // A reload, or a link to this page, starts an empty one.
  const [empty] = useState(() => ({ automation: blank(), missing: [] as string[] }));
  const start = id === 'new' ? (currentDraft() ?? empty) : saved ? { automation: saved, missing: [] } : null;
  if (!start)
    return (
      <EmptyState
        icon={Workflow}
        title="This automation is not here"
        text="It was removed, or never saved."
      />
    );
  return (
    <Editor
      key={start.automation.id}
      hub={hub}
      start={start.automation}
      missing={start.missing}
      isNew={!saved}
    />
  );
}

function Editor({
  hub,
  start,
  missing,
  isNew,
}: {
  hub: Ready;
  start: Automation;
  missing: string[];
  isNew: boolean;
}) {
  const [a, setA] = useState(start);
  const [removing, setRemoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [tab, setTab] = useState<'edit' | 'runs'>('edit');
  const task = useTask();
  const { setup } = hub;
  const owner = setup.me.role === 'owner';
  const put = (part: Partial<Automation>) => setA((old) => ({ ...old, ...part }));
  const names = namesOf(hub);
  const runs = setup.runs.filter((r) => r.automationId === a.id);
  const changed = isNew || JSON.stringify(a) !== JSON.stringify(start);
  const groups = [...new Set(setup.automations.map((x) => x.group).filter(Boolean))];
  useEffect(() => {
    if (!changed) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [changed]);

  const save = () =>
    task.run(async () => {
      await hub.ask({ type: 'save-automation', automation: a });
      dropDraft();
      location.hash = '#/automations';
    });

  return (
    <>
      <PageHead
        title={a.name || 'New automation'}
        text={
          a.actions.length
            ? automationText(a, names)
            : 'Say when it starts, what must be true, and what happens.'
        }
      >
        {!isNew && owner && (
          <>
            <Button variant="ghost" icon={Trash2} onClick={() => setRemoving(true)}>
              Remove
            </Button>
            <Button
              variant="ghost"
              icon={Copy}
              onClick={() => openDraft({ ...a, id: newId(), name: `${a.name} copy`, on: false })}
            >
              Copy
            </Button>
          </>
        )}
        {!isNew && (
          <Button
            variant="secondary"
            icon={Play}
            disabled={changed}
            title={changed ? 'Save it first' : undefined}
            onClick={() => {
              hub.send({ type: 'run-automation', id: a.id });
              setTab('runs');
            }}
          >
            Run now
          </Button>
        )}
        {owner && (
          <Button onClick={save} disabled={task.busy || !changed}>
            Save
          </Button>
        )}
      </PageHead>
      {missing.length > 0 && (
        <Alert tone="warn" title="Some of it could not be included">
          {missing.join('. ')}.
        </Alert>
      )}
      <Problem error={task.error} />
      {!isNew && (
        <div className="az-tabs tabs">
          {(
            [
              ['edit', 'What it does'],
              ['runs', `What it did (${runs.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`az-tab${tab === id ? ' az-tab--active' : ''}`}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {tab === 'runs' ? (
        runs.length ? (
          <section className="az-card">
            <RunList runs={runs} hub={hub} />
          </section>
        ) : (
          <EmptyState icon={Play} title="It has not run yet" text="Each run shows here step by step." />
        )
      ) : (
        <fieldset className="editor" disabled={!owner}>
          <section className="az-card panel editor__head">
            <div className="thirds">
              <Field label="Name">
                <Input
                  value={a.name}
                  maxLength={80}
                  placeholder="Hall light at night"
                  onChange={(e) => put({ name: e.target.value })}
                />
              </Field>
              <Field label="Group">
                <Input
                  value={a.group}
                  maxLength={40}
                  list="groups"
                  placeholder="None"
                  onChange={(e) => put({ group: e.target.value })}
                />
              </Field>
              <Field label="When it starts again while it runs">
                <Select
                  value={a.again}
                  options={[
                    ['restart', 'Start over, so a wait begins again'],
                    ['ignore', 'Let the first run finish'],
                    ['queue', 'Run again after the first one'],
                    ['together', 'Run both at the same time'],
                  ]}
                  onChange={(e) => put({ again: e.target.value as Automation['again'] })}
                />
              </Field>
              <datalist id="groups">
                {groups.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </div>
            <Input
              aria-label="Note"
              placeholder="A note about what it is for"
              value={a.note}
              maxLength={1000}
              onChange={(e) => put({ note: e.target.value })}
            />
            <label className="tick">
              <input type="checkbox" checked={a.on} onChange={(e) => put({ on: e.target.checked })} />
              Turned on
            </label>
          </section>

          <div className="whenand">
            <section className="az-card panel flowpart flowpart--when">
              <h2 className="type-h2">
                When <small>any of these happens</small>
              </h2>
              <ul className="flow">
                {a.triggers.map((t, i) => {
                  const kind = TRIGGERS.find((k) => k.type === t.type);
                  return (
                    <CardRow
                      key={i}
                      icon={kind?.icon ?? Zap}
                      hue={kind?.hue ?? 'grey'}
                      tools={<Tools items={a.triggers} at={i} onChange={(triggers) => put({ triggers })} />}
                    >
                      <TriggerFields
                        hub={hub}
                        trigger={t}
                        onChange={(next) => put({ triggers: a.triggers.with(i, next) })}
                      />
                    </CardRow>
                  );
                })}
              </ul>
              <button type="button" className="flowadd" onClick={() => setAdding(true)}>
                <Plus size={14} aria-hidden /> Add a start
              </button>
            </section>

            <section className="az-card panel flowpart flowpart--and">
              <h2 className="type-h2">
                And <small>only if</small>
              </h2>
              {a.conditions.length > 1 && <Match value={a.match} onChange={(match) => put({ match })} />}
              <Conditions hub={hub} items={a.conditions} onChange={(conditions) => put({ conditions })} />
            </section>
          </div>

          <section className="az-card panel flowpart flowpart--then">
            <h2 className="type-h2">
              Then <small>do this, in order</small>
            </h2>
            <Actions hub={hub} items={a.actions} self={a.id} onChange={(actions) => put({ actions })} />
          </section>
        </fieldset>
      )}
      {adding && (
        <Picker
          hub={hub}
          title="What starts it?"
          kinds={TRIGGERS}
          device={(c) =>
            isButton(c.point)
              ? (TRIGGERS[1]?.make(hub, c) ?? null)
              : testable(c.point)
                ? (TRIGGERS[0]?.make(hub, c) ?? null)
                : null
          }
          onAdd={(t) => put({ triggers: [...a.triggers, t] })}
          onClose={() => setAdding(false)}
        />
      )}
      {removing && (
        <Confirm
          title={`Remove ${start.name}?`}
          text="It stops at once. You can put it back from Activity."
          yes="Remove"
          onClose={() => setRemoving(false)}
          run={async () => {
            await hub.ask({ type: 'remove-automation', id: a.id });
            location.hash = '#/automations';
          }}
        />
      )}
    </>
  );
}

// --- The fields of each card -------------------------------------------------------------------------

const For = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => (
  <span className="unit">
    for
    <NumberInput
      aria-label="For how many minutes"
      min={0}
      max={1440}
      value={value}
      onValue={(v) => onChange(v ?? 0)}
    />
    minutes
  </span>
);

function TriggerFields({
  hub,
  trigger: t,
  onChange,
}: {
  hub: Ready;
  trigger: Trigger;
  onChange: (t: Trigger) => void;
}) {
  const { house } = hub;
  switch (t.type) {
    case 'state':
      return (
        <div className="editor__line">
          <TestEditor
            house={house}
            target={t.target}
            test={t.test}
            becomes
            onChange={(target, test) => onChange({ ...t, target, test })}
          />
          <For value={t.forMinutes} onChange={(forMinutes) => onChange({ ...t, forMinutes })} />
        </div>
      );
    case 'changed': {
      const point = house.devices
        .find((d) => d.id === t.target.deviceId)
        ?.points.find((p) => p.ref === t.target.point);
      const parts = point ? partsOf(point) : [];
      return (
        <div className="editor__line">
          <TargetSelect
            house={house}
            fits={testable}
            value={t.target}
            onChange={(c) => onChange({ ...t, target: c.target, key: partsOf(c.point)[0]?.key ?? 'value' })}
          />
          {parts.length > 1 && (
            <Select
              aria-label="What changes"
              value={t.key}
              options={parts.map((p) => [p.key, p.label])}
              onChange={(e) => onChange({ ...t, key: e.target.value })}
            />
          )}
          <span className="unit">changes</span>
        </div>
      );
    }
    case 'button':
      return (
        <div className="editor__line">
          <TargetSelect
            house={house}
            fits={isButton}
            value={t.target}
            onChange={(c) => onChange({ type: 'button', target: c.target })}
          />
          <Input
            aria-label="Which press"
            placeholder="Any press"
            value={t.press ?? ''}
            onChange={(e) =>
              onChange({ type: 'button', target: t.target, ...(e.target.value && { press: e.target.value }) })
            }
          />
        </div>
      );
    case 'time':
      return (
        <div className="editor__line">
          <span className="unit">
            at
            <Input
              type="time"
              aria-label="Time"
              value={t.at}
              onChange={(e) => onChange({ ...t, at: e.target.value })}
            />
          </span>
          <DaysEditor
            days={t.days}
            onChange={(days) => onChange({ type: 'time', at: t.at, ...(days && { days }) })}
          />
        </div>
      );
    case 'sun':
      return (
        <div className="editor__line">
          <Select
            aria-label="Before or after"
            value={t.offset === 0 ? 'at' : t.offset < 0 ? 'before' : 'after'}
            options={[
              ['at', 'At'],
              ['before', 'Before'],
              ['after', 'After'],
            ]}
            onChange={(e) => {
              const size = Math.abs(t.offset) || 30;
              onChange({
                ...t,
                offset: e.target.value === 'at' ? 0 : e.target.value === 'before' ? -size : size,
              });
            }}
          />
          <Select
            aria-label="Sun"
            value={t.is}
            options={[
              ['down', 'sunset'],
              ['up', 'sunrise'],
            ]}
            onChange={(e) => onChange({ ...t, is: e.target.value as 'up' | 'down' })}
          />
          {t.offset !== 0 && (
            <span className="unit">
              by
              <NumberInput
                aria-label="By how many minutes"
                min={1}
                max={720}
                value={Math.abs(t.offset)}
                onValue={(v) => onChange({ ...t, offset: Math.sign(t.offset) * (v || 1) })}
              />
              minutes
            </span>
          )}
        </div>
      );
    case 'every':
      return (
        <span className="unit">
          every
          <NumberInput
            aria-label="Every how many minutes"
            min={1}
            max={1440}
            value={t.minutes}
            onValue={(v) => onChange({ ...t, minutes: Math.max(1, Math.round(v ?? 1)) })}
          />
          minutes, counted from midnight
        </span>
      );
    case 'start':
      return <span className="flowcard__plain">{triggerText(t, namesOf(hub))}</span>;
    case 'person':
      return (
        <Select
          aria-label="Who"
          value={`${t.does} ${t.who}`}
          options={[
            ['arrives first', 'The first person comes home'],
            ['leaves last', 'The last person leaves'],
            ['arrives anyone', 'Anyone comes home'],
            ['leaves anyone', 'Anyone leaves'],
            ...house.people.flatMap((p): [string, string][] => [
              [`arrives ${p.ref}`, `${p.name} comes home`],
              [`leaves ${p.ref}`, `${p.name} leaves`],
            ]),
          ]}
          onChange={(e) => {
            const [does, ...who] = e.target.value.split(' ');
            onChange({ type: 'person', does: does as 'arrives' | 'leaves', who: who.join(' ') });
          }}
        />
      );
    case 'silent':
      return (
        <Select
          aria-label="Which device"
          value={t.deviceId ?? ''}
          options={[
            ['', 'Any device goes silent'],
            ...house.devices
              .filter((d) => !d.hidden && !d.virtual)
              .map((d): [string, string] => [d.id, `${d.name} goes silent`]),
          ]}
          onChange={(e) => onChange({ type: 'silent', deviceId: e.target.value || null })}
        />
      );
  }
}

function ConditionFields({
  hub,
  condition: c,
  onChange,
}: {
  hub: Ready;
  condition: Condition;
  onChange: (c: Condition) => void;
}) {
  switch (c.type) {
    case 'state':
      return (
        <div className="editor__line">
          <TestEditor
            house={hub.house}
            target={c.target}
            test={c.test}
            becomes={false}
            onChange={(target, test) => onChange({ ...c, target, test })}
          />
          <For value={c.forMinutes} onChange={(forMinutes) => onChange({ ...c, forMinutes })} />
        </div>
      );
    case 'time':
      return (
        <div className="editor__line">
          <span className="unit">
            between
            <Input
              type="time"
              aria-label="From"
              value={c.from}
              onChange={(e) => onChange({ ...c, from: e.target.value })}
            />
            and
            <Input
              type="time"
              aria-label="To"
              value={c.to}
              onChange={(e) => onChange({ ...c, to: e.target.value })}
            />
          </span>
          <DaysEditor
            days={c.days}
            onChange={(days) => onChange({ type: 'time', from: c.from, to: c.to, ...(days && { days }) })}
          />
        </div>
      );
    case 'sun':
      return (
        <Select
          aria-label="Sun"
          value={c.is}
          options={[
            ['down', 'The sun is down'],
            ['up', 'The sun is up'],
          ]}
          onChange={(e) => onChange({ type: 'sun', is: e.target.value as 'up' | 'down' })}
        />
      );
    case 'people':
      return (
        <Select
          aria-label="Who is home"
          value={c.are}
          options={[
            ['home', 'Someone is home'],
            ['away', 'Nobody is home'],
          ]}
          onChange={(e) => onChange({ type: 'people', are: e.target.value as 'home' | 'away' })}
        />
      );
    case 'person':
      return (
        <div className="editor__line">
          <Select
            aria-label="Who"
            value={c.who}
            options={hub.house.people.map((p) => [p.ref, p.name])}
            onChange={(e) => onChange({ ...c, who: e.target.value })}
          />
          <Select
            aria-label="Home or away"
            value={c.is}
            options={[
              ['home', 'is home'],
              ['away', 'is away'],
            ]}
            onChange={(e) => onChange({ ...c, is: e.target.value as 'home' | 'away' })}
          />
        </div>
      );
    case 'group':
      return (
        <div className="nest">
          <Select
            aria-label="How many of the group"
            value={c.match}
            options={[
              ['any', 'At least one of these is true'],
              ['all', 'All of these are true'],
              ['none', 'None of these is true'],
            ]}
            onChange={(e) => onChange({ ...c, match: e.target.value as 'all' | 'any' | 'none' })}
          />
          <Conditions
            hub={hub}
            items={c.conditions}
            onChange={(conditions) => onChange({ ...c, conditions })}
          />
        </div>
      );
  }
}

function ActionFields({
  hub,
  action: x,
  self,
  onChange,
}: {
  hub: Ready;
  action: Action;
  self: string;
  onChange: (x: Action) => void;
}) {
  const { setup, house } = hub;
  const others: [string, string][] = setup.automations
    .filter((o) => o.id !== self)
    .map((o) => [o.id, o.name]);
  switch (x.type) {
    case 'change':
      return (
        <ChangeEditor
          house={house}
          target={x.target}
          set={x.set}
          onChange={(target, set) => onChange({ type: 'change', target, set })}
        />
      );
    case 'toggle':
      return (
        <div className="editor__line">
          <span className="unit">switch over</span>
          <TargetSelect
            house={house}
            fits={(p) => settable(p) && typeof p.state.on === 'boolean'}
            value={x.target}
            onChange={(c) => onChange({ type: 'toggle', target: c.target })}
          />
        </div>
      );
    case 'scene':
      return (
        <Select
          aria-label="Which scene"
          value={x.sceneId}
          options={setup.scenes.map((s) => [s.id, `Start the scene ${s.name}`])}
          onChange={(e) => onChange({ type: 'scene', sceneId: e.target.value })}
        />
      );
    case 'wait':
      return (
        <span className="unit">
          wait
          <NumberInput
            aria-label="Minutes to wait"
            min={0.1}
            max={1440}
            value={x.minutes}
            onValue={(v) => onChange({ type: 'wait', minutes: v ?? 1 })}
          />
          minutes
        </span>
      );
    case 'until':
      return (
        <div className="nest">
          <div className="editor__line">
            <span className="unit">wait until</span>
            <Match value={x.match} onChange={(match) => onChange({ ...x, match })} />
          </div>
          <Conditions
            hub={hub}
            items={x.conditions}
            onChange={(conditions) => onChange({ ...x, conditions })}
          />
          <div className="editor__line">
            <span className="unit">
              After
              <NumberInput
                aria-label="Longest wait in minutes"
                min={0.1}
                max={1440}
                value={x.minutes}
                onValue={(v) => onChange({ ...x, minutes: v ?? 1 })}
              />
              minutes,
            </span>
            <Select
              aria-label="When it takes too long"
              value={x.late}
              options={[
                ['continue', 'go on anyway'],
                ['stop', 'stop here'],
              ]}
              onChange={(e) => onChange({ ...x, late: e.target.value as 'continue' | 'stop' })}
            />
          </div>
        </div>
      );
    case 'if':
      return (
        <div className="nest">
          {x.conditions.length > 1 && (
            <Match value={x.match} onChange={(match) => onChange({ ...x, match })} />
          )}
          <h3 className="nest__head">If</h3>
          <Conditions
            hub={hub}
            items={x.conditions}
            onChange={(conditions) => onChange({ ...x, conditions })}
          />
          <h3 className="nest__head">Then</h3>
          <Actions hub={hub} self={self} items={x.then} onChange={(next) => onChange({ ...x, then: next })} />
          <h3 className="nest__head">Otherwise</h3>
          <Actions hub={hub} self={self} items={x.else} onChange={(next) => onChange({ ...x, else: next })} />
        </div>
      );
    case 'repeat':
      return (
        <div className="nest">
          <span className="unit">
            {x.while.length ? 'repeat at most' : 'repeat'}
            <NumberInput
              aria-label="How many times"
              min={1}
              max={500}
              value={x.times}
              onValue={(v) => onChange({ ...x, times: Math.max(1, Math.round(v ?? 1)) })}
            />
            times
          </span>
          <h3 className="nest__head">As long as</h3>
          {x.while.length > 1 && <Match value={x.match} onChange={(match) => onChange({ ...x, match })} />}
          <Conditions hub={hub} items={x.while} onChange={(w) => onChange({ ...x, while: w })} />
          <h3 className="nest__head">Do</h3>
          <Actions
            hub={hub}
            self={self}
            items={x.actions}
            onChange={(actions) => onChange({ ...x, actions })}
          />
        </div>
      );
    case 'notify':
      return (
        <div className="nest">
          <Input
            aria-label="What to tell me"
            maxLength={300}
            placeholder="The front door is still open"
            value={x.text}
            onChange={(e) => onChange({ type: 'notify', text: e.target.value })}
          />
          <TargetSelect
            house={house}
            fits={testable}
            value={null}
            label="Put a reading in the text"
            empty="Put the state of a device in the text"
            onChange={(c) =>
              onChange({
                type: 'notify',
                text: `${x.text}${x.text && !x.text.endsWith(' ') ? ' ' : ''}{${c.target.deviceId}/${c.target.point}}`.slice(
                  0,
                  300,
                ),
              })
            }
          />
        </div>
      );
    case 'ai':
      return (
        <Input
          aria-label="What you want from the AI"
          maxLength={300}
          placeholder="Make the living room ready for a quiet evening"
          value={x.wish}
          onChange={(e) => onChange({ type: 'ai', wish: e.target.value })}
        />
      );
    case 'run':
      return (
        <div className="editor__line">
          <span className="unit">run</span>
          <Select
            aria-label="Which automation"
            value={x.automationId}
            options={others}
            onChange={(e) => onChange({ ...x, automationId: e.target.value })}
          />
        </div>
      );
    case 'automation':
      return (
        <div className="editor__line">
          <Select
            aria-label="On or off"
            value={String(x.on)}
            options={[
              ['true', 'Turn on'],
              ['false', 'Turn off'],
            ]}
            onChange={(e) => onChange({ ...x, on: e.target.value === 'true' })}
          />
          <Select
            aria-label="Which automation"
            value={x.automationId}
            options={others}
            onChange={(e) => onChange({ ...x, automationId: e.target.value })}
          />
        </div>
      );
    case 'stop':
      return <span className="flowcard__plain">{actionText(x, namesOf(hub))}. Nothing after this runs.</span>;
  }
}
