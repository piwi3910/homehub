import {
  ArrowDown,
  ArrowUp,
  Bot,
  CircleCheck,
  CircleX,
  Copy,
  Eye,
  Minus,
  Play,
  Plus,
  Square,
  Trash2,
  Workflow,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Action, Automation, Condition, Run, Trigger } from '../../hub/src/config.ts';
import { automationText } from '../../hub/src/sentences.ts';
import type { ForeignAutomation, Point } from '../../hub/src/types.ts';
import { Alert, Badge, Button, EmptyState, Switch, type Tone } from './azrty/ui.tsx';
import {
  ChangeEditor,
  DaysEditor,
  firstChange,
  firstTest,
  settable,
  TestEditor,
  testable,
  Wish,
} from './editors.tsx';
import type { Ready } from './hub.ts';
import {
  type Choice,
  choices,
  Confirm,
  Field,
  IconButton,
  Input,
  NumberInput,
  newId,
  PageHead,
  Problem,
  Select,
  Tabs,
  TargetSelect,
  useTask,
} from './parts.tsx';
import { ago, moment } from './words.ts';

const RESULT: Record<Run['result'], { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'good' },
  would: { label: 'Would do', tone: 'info' },
  'not-met': { label: 'Conditions not met', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'bad' },
  stopped: { label: 'Stopped', tone: 'neutral' },
};

/** What the editor opens with, when it does not come from the hub. It is lost on a reload, as unsaved work is. */
let draft: { automation: Automation; missing: string[] } | null = null;
function openDraft(automation: Automation, missing: string[] = []) {
  draft = { automation, missing };
  location.hash = '#/automation/new';
}
const blank = (): Automation => ({
  id: newId(),
  name: '',
  on: true,
  triggers: [],
  match: 'all',
  conditions: [],
  actions: [],
  again: 'restart',
  from: 'you',
});

const namesOf = (hub: Ready) => ({
  house: hub.house,
  scenes: hub.setup.scenes,
  automations: hub.setup.automations,
});

export function RunList({ runs, hub, named }: { runs: Run[]; hub: Ready; named?: boolean }) {
  return (
    <ol className="activity">
      {runs.map((run) => {
        const result = RESULT[run.result];
        const name =
          hub.setup.automations.find((a) => a.id === run.automationId)?.name ?? 'Removed automation';
        return (
          <li key={run.id}>
            <time dateTime={run.at}>{moment(run.at)}</time>
            <div className="activity__body">
              <strong>{named ? name : run.because}</strong>
              {named && <p>{run.because}</p>}
              <ul className="steps">
                {run.steps.map((step, i) => (
                  <li key={i}>
                    {step.ok ? (
                      run.result === 'would' ? (
                        <Eye size={13} aria-label="Would do" />
                      ) : (
                        <CircleCheck size={13} aria-label="Worked" />
                      )
                    ) : (
                      <CircleX size={13} aria-label="Did not work" />
                    )}
                    {step.text}
                    {step.detail && <small>{step.detail}</small>}
                  </li>
                ))}
              </ul>
            </div>
            <div className="activity__side">
              <Badge tone={result.tone}>{result.label}</Badge>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** What an automation from elsewhere does, short enough to ask the AI for the same. */
const describe = (a: ForeignAutomation) =>
  [
    `Rebuild this automation: ${a.name}.`,
    `When: ${a.when.join(', or ')}.`,
    a.onlyIf.length ? `Only if: ${a.onlyIf.join(', and ')}.` : '',
    `Then: ${a.does.join(', then ')}.`,
  ]
    .filter(Boolean)
    .join(' ')
    .slice(0, 1000);

function Foreign({ hub, item }: { hub: Ready; item: ForeignAutomation }) {
  const whole = item.lost.length === 0;
  /** Without a start or anything to do, a copy would be an empty form. */
  const some = item.copy.triggers.length > 0 && item.copy.actions.length > 0;
  const rebuild = useTask();
  const thinks = hub.mind && hub.mind.state !== 'off';
  const copied = hub.setup.automations.some((a) => a.name === item.copy.name);
  const list = (title: string, lines: string[]) =>
    lines.length > 0 && (
      <div>
        <small>{title}</small>
        <ul>
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </div>
    );
  return (
    <details className="az-card foreign">
      <summary>
        <span>
          <strong>{item.name}</strong>
          <small>{item.lastRun ? `Last ran ${ago(item.lastRun, Date.now())}` : 'Never ran'}</small>
        </span>
        {copied && <Badge tone="good">Copied</Badge>}
        <Badge tone={whole ? 'info' : 'neutral'}>
          {whole ? 'Can be copied' : some ? 'Copies in part' : 'Needs rebuilding'}
        </Badge>
        <Badge tone={item.on ? 'good' : 'neutral'}>{item.on ? 'On' : 'Off'}</Badge>
      </summary>
      <div className="foreign__body">
        {list('When', item.when)}
        {list('Only if', item.onlyIf)}
        {list('Then', item.does)}
        {list('Homehub cannot copy this part', item.lost)}
        <div className="filters">
          <Button size="sm" icon={Copy} onClick={() => openDraft({ ...item.copy, id: newId() }, item.lost)}>
            Open a copy in Homehub
          </Button>
          {!whole && thinks && (
            <Button
              size="sm"
              variant="secondary"
              icon={Bot}
              disabled={rebuild.busy}
              onClick={() =>
                rebuild.run(async () => {
                  const made = await hub.ask<{ automation: Automation; missing: string[] }>({
                    type: 'draft-automation',
                    wish: describe(item),
                  });
                  openDraft(made.automation, made.missing);
                })
              }
            >
              {rebuild.busy ? 'Thinking…' : 'Let the AI rebuild it'}
            </Button>
          )}
        </div>
        <Problem error={rebuild.error} />
      </div>
    </details>
  );
}

export function AutomationsPage({ hub, part }: { hub: Ready; part: string | null }) {
  const { setup, mind } = hub;
  const owner = setup.me.role === 'owner';
  const draftTask = useTask();
  const load = useTask();
  const [filter, setFilter] = useState('');
  const sources = setup.connections.filter((c) => c.canImport);
  const names = namesOf(hub);
  const tab = part === 'runs' || part === 'elsewhere' ? part : '';
  useEffect(() => {
    if (tab === 'elsewhere' && !hub.foreign && owner) load.run(() => hub.ask({ type: 'load-foreign' }));
  }, [tab, hub.foreign, owner, hub.ask, load.run]);
  const foreign = (hub.foreign ?? []).filter((a) => a.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <PageHead
        title="Automations"
        text="Things that happen by themselves, in plain code. They keep working when the AI is off."
      >
        {owner && (
          <Button icon={Plus} onClick={() => openDraft(blank())}>
            New automation
          </Button>
        )}
      </PageHead>
      <Tabs
        active={tab ? `#/automations/${tab}` : '#/automations'}
        tabs={[
          { href: '#/automations', label: 'In Homehub', count: setup.automations.length },
          { href: '#/automations/runs', label: 'What ran' },
          ...(sources.length && owner
            ? [{ href: '#/automations/elsewhere', label: sources[0]?.name ?? '', count: hub.foreign?.length }]
            : []),
        ]}
      />
      {tab === 'runs' ? (
        setup.runs.length ? (
          <section className="az-card panel">
            <RunList runs={setup.runs} hub={hub} named />
          </section>
        ) : (
          <EmptyState
            icon={Play}
            title="Nothing ran yet"
            text="Each run shows why it started and what it did."
          />
        )
      ) : tab === 'elsewhere' ? (
        <>
          <p className="lead">
            These still run in {sources.map((s) => s.name).join(' and ')}. Homehub only reads them. A copy
            starts turned off, so that nothing happens twice.
          </p>
          <div className="filters">
            <Input
              type="search"
              aria-label="Find an automation"
              placeholder="Find an automation"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <Button
              variant="secondary"
              disabled={load.busy}
              onClick={() => load.run(() => hub.ask({ type: 'load-foreign' }))}
            >
              {load.busy ? 'Reading…' : 'Read again'}
            </Button>
          </div>
          <Problem error={load.error} />
          <div className="stack">
            {foreign.map((a) => (
              <Foreign key={a.id} hub={hub} item={a} />
            ))}
          </div>
        </>
      ) : (
        <>
          {owner && (
            <section className="az-card panel block">
              <Wish
                label="Say what should happen"
                placeholder="When the front door stays open for five minutes, tell me"
                busy={draftTask.busy}
                off={!mind || mind.state === 'off'}
                onAsk={(wish) =>
                  draftTask.run(async () => {
                    const made = await hub.ask<{ automation: Automation; missing: string[] }>({
                      type: 'draft-automation',
                      wish,
                    });
                    openDraft(made.automation, made.missing);
                  })
                }
              />
              <Problem error={draftTask.error} />
            </section>
          )}
          {setup.automations.length ? (
            <div className="stack">
              {setup.automations.map((a) => {
                const last = setup.runs.find((r) => r.automationId === a.id);
                return (
                  <article className="az-card row" key={a.id}>
                    <div className="row__main">
                      <a href={`#/automation/${a.id}`}>{a.name}</a>
                      <small>{automationText(a, names)}</small>
                      <small>
                        {last
                          ? `${RESULT[last.result].label} ${ago(last.at, Date.now())}: ${last.because}`
                          : 'Has not run yet'}
                      </small>
                    </div>
                    {a.from === 'ai' && <Badge icon={Bot}>Drafted by the AI</Badge>}
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={Play}
                      onClick={() => hub.send({ type: 'run-automation', id: a.id })}
                    >
                      Run now
                    </Button>
                    <Switch
                      label={a.name}
                      checked={a.on}
                      disabled={!owner}
                      onChange={(e) => hub.send({ type: 'turn-automation', id: a.id, on: e.target.checked })}
                    />
                  </article>
                );
              })}
            </div>
          ) : (
            <EmptyState
              icon={Workflow}
              title="No automations yet"
              text="Make one yourself, say what you want above, or copy one you already have."
            />
          )}
        </>
      )}
    </>
  );
}

const TRIGGERS: [Trigger['type'], string][] = [
  ['state', 'Something changes'],
  ['button', 'A button is pressed'],
  ['time', 'At a time'],
  ['sun', 'Sunrise or sunset'],
  ['person', 'Someone comes or goes'],
  ['silent', 'A device goes silent'],
];
const CONDITIONS: [Condition['type'], string][] = [
  ['state', 'The state of something'],
  ['time', 'A time of day'],
  ['sun', 'Day or night'],
  ['people', 'Who is home'],
];
const ACTIONS: [Action['type'], string][] = [
  ['change', 'Change a device'],
  ['scene', 'Start a scene'],
  ['notify', 'Tell me something'],
  ['wait', 'Wait'],
  ['ai', 'Let the AI decide'],
  ['automation', 'Turn an automation on or off'],
];

function Steps<T>({
  items,
  onChange,
  render,
  ordered,
}: {
  items: T[];
  onChange: (items: T[]) => void;
  render: (item: T, put: (item: T) => void) => React.ReactNode;
  ordered?: boolean;
}) {
  const move = (from: number, to: number) => {
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  };
  return items.map((item, i) => (
    <div className="editor__item" key={i}>
      <div className="editor__fields">{render(item, (next) => onChange(items.with(i, next)))}</div>
      {ordered && (
        <>
          <IconButton icon={ArrowUp} label="Earlier" disabled={i === 0} onClick={() => move(i, i - 1)} />
          <IconButton
            icon={ArrowDown}
            label="Later"
            disabled={i === items.length - 1}
            onClick={() => move(i, i + 1)}
          />
        </>
      )}
      <IconButton icon={Minus} label="Remove" onClick={() => onChange(items.toSpliced(i, 1))} />
    </div>
  ));
}

const Adder = <T extends string>({
  label,
  options,
  onAdd,
}: {
  label: string;
  options: [T, string][];
  onAdd: (type: T) => void;
}) => (
  <span className="adder">
    <Select
      aria-label={label}
      value=""
      options={[['', label], ...options]}
      onChange={(e) => e.target.value && onAdd(e.target.value as T)}
    />
  </span>
);

export function AutomationPage({ hub, id }: { hub: Ready; id: string }) {
  const saved = hub.setup.automations.find((a) => a.id === id);
  const start = id === 'new' ? draft : saved ? { automation: saved, missing: [] } : null;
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
  const task = useTask();
  const { house, setup } = hub;
  const owner = setup.me.role === 'owner';
  const put = (part: Partial<Automation>) => setA((old) => ({ ...old, ...part }));
  const first = (fits: (point: Point) => boolean): Choice | undefined =>
    [...choices(house, fits).values()].flat()[0];
  const names = namesOf(hub);
  const runs = setup.runs.filter((r) => r.automationId === a.id);
  const changed = isNew || JSON.stringify(a) !== JSON.stringify(start);

  function addTrigger(type: Trigger['type']) {
    const thing = first(testable);
    const button = first((p) => p.kind === 'button');
    const made: Trigger | null =
      type === 'state'
        ? thing
          ? { type, target: thing.target, test: firstTest(thing.point), forMinutes: 0 }
          : null
        : type === 'button'
          ? button
            ? { type, target: button.target }
            : null
          : type === 'time'
            ? { type, at: '07:00' }
            : type === 'sun'
              ? { type, is: 'down' }
              : type === 'person'
                ? { type, who: 'first', does: 'arrives' }
                : { type, deviceId: null };
    if (made) put({ triggers: [...a.triggers, made] });
    else task.run(async () => Promise.reject(new Error('This home has nothing like that yet')));
  }
  function addCondition(type: Condition['type']) {
    const thing = first(testable);
    const made: Condition | null =
      type === 'state'
        ? thing
          ? { type, target: thing.target, test: firstTest(thing.point) }
          : null
        : type === 'time'
          ? { type, from: '22:00', to: '06:00' }
          : type === 'sun'
            ? { type, is: 'down' }
            : { type, are: 'home' };
    if (made) put({ conditions: [...a.conditions, made] });
  }
  function addAction(type: Action['type']) {
    const thing = first(settable);
    const [scene] = setup.scenes;
    const other = setup.automations.find((x) => x.id !== a.id);
    const made: Action | null =
      type === 'change'
        ? thing
          ? { type, target: thing.target, set: firstChange(thing.point) }
          : null
        : type === 'scene'
          ? scene
            ? { type, sceneId: scene.id }
            : null
          : type === 'wait'
            ? { type, minutes: 5 }
            : type === 'notify'
              ? { type, text: '' }
              : type === 'ai'
                ? { type, wish: '' }
                : other
                  ? { type, automationId: other.id, on: true }
                  : null;
    if (made) put({ actions: [...a.actions, made] });
    else
      task.run(async () =>
        Promise.reject(new Error(type === 'scene' ? 'Make a scene first' : 'There is nothing to choose yet')),
      );
  }

  const save = () =>
    task.run(async () => {
      await hub.ask({ type: 'save-automation', automation: a });
      draft = null;
      location.hash = '#/automations';
    });

  return (
    <>
      <PageHead
        title={isNew ? 'New automation' : start.name}
        text={a.actions.length ? automationText(a, names) : undefined}
      >
        {!isNew && owner && (
          <Button variant="ghost" icon={Trash2} onClick={() => setRemoving(true)}>
            Remove
          </Button>
        )}
        {!isNew && (
          <Button
            variant="secondary"
            icon={Play}
            onClick={() => hub.send({ type: 'run-automation', id: a.id })}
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
      <fieldset className="editor" disabled={!owner}>
        <section className="az-card panel editor__head">
          <Field label="Name">
            <Input
              value={a.name}
              maxLength={80}
              placeholder="Hall light at night"
              onChange={(e) => put({ name: e.target.value })}
            />
          </Field>
          <label className="tick">
            <input type="checkbox" checked={a.on} onChange={(e) => put({ on: e.target.checked })} />
            Turned on
          </label>
        </section>

        <section className="az-card panel">
          <h2 className="type-h2">When any of these happens</h2>
          <Steps
            items={a.triggers}
            onChange={(triggers) => put({ triggers })}
            render={(t, set) => <TriggerFields hub={hub} trigger={t} onChange={set} />}
          />
          <Adder label="Add a trigger" options={TRIGGERS} onAdd={addTrigger} />
        </section>

        <section className="az-card panel">
          <h2 className="type-h2">Only if</h2>
          {a.conditions.length > 1 && (
            <Select
              aria-label="How many must be true"
              value={a.match}
              options={[
                ['all', 'All of these are true'],
                ['any', 'At least one of these is true'],
              ]}
              onChange={(e) => put({ match: e.target.value as Automation['match'] })}
            />
          )}
          <Steps
            items={a.conditions}
            onChange={(conditions) => put({ conditions })}
            render={(c, set) => <ConditionFields hub={hub} condition={c} onChange={set} />}
          />
          <Adder label="Add a condition" options={CONDITIONS} onAdd={addCondition} />
        </section>

        <section className="az-card panel">
          <h2 className="type-h2">Do this, in order</h2>
          <Steps
            ordered
            items={a.actions}
            onChange={(actions) => put({ actions })}
            render={(x, set) => <ActionFields hub={hub} action={x} self={a.id} onChange={set} />}
          />
          <Adder label="Add something to do" options={ACTIONS} onAdd={addAction} />
          <Field label="If it starts again while it still runs">
            <Select
              value={a.again}
              options={[
                ['restart', 'Start over, so a wait begins again'],
                ['ignore', 'Let the first run finish'],
              ]}
              onChange={(e) => put({ again: e.target.value as Automation['again'] })}
            />
          </Field>
        </section>
      </fieldset>
      {runs.length > 0 && (
        <section className="az-card panel block">
          <h2 className="type-h2">What it did</h2>
          <RunList runs={runs.slice(0, 20)} hub={hub} />
        </section>
      )}
      {removing && (
        <Confirm
          title={`Remove ${start.name}?`}
          text="It stops at once. You cannot undo this, unless you have a backup."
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
          <span className="unit">
            for
            <NumberInput
              aria-label="For how many minutes"
              min={0}
              max={1440}
              value={t.forMinutes}
              onValue={(v) => onChange({ ...t, forMinutes: v ?? 0 })}
            />
            minutes
          </span>
        </div>
      );
    case 'button': {
      return (
        <div className="editor__line">
          <TargetSelect
            house={house}
            fits={(p) => p.kind === 'button'}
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
    }
    case 'time':
      return (
        <div className="editor__line">
          <Input
            type="time"
            aria-label="Time"
            value={t.at}
            onChange={(e) => onChange({ ...t, at: e.target.value })}
          />
          <DaysEditor
            days={t.days}
            onChange={(days) => onChange({ type: 'time', at: t.at, ...(days && { days }) })}
          />
        </div>
      );
    case 'sun':
      return (
        <Select
          aria-label="Sun"
          value={t.is}
          options={[
            ['down', 'The sun goes down'],
            ['up', 'The sun comes up'],
          ]}
          onChange={(e) => onChange({ type: 'sun', is: e.target.value as 'up' | 'down' })}
        />
      );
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
        <TestEditor
          house={hub.house}
          target={c.target}
          test={c.test}
          becomes={false}
          onChange={(target, test) => onChange({ type: 'state', target, test })}
        />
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
          <Square size={13} aria-hidden /> wait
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
    case 'notify':
      return (
        <Input
          aria-label="What to tell me"
          maxLength={300}
          placeholder="The front door is still open"
          value={x.text}
          onChange={(e) => onChange({ type: 'notify', text: e.target.value })}
        />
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
            options={setup.automations.filter((o) => o.id !== self).map((o) => [o.id, o.name])}
            onChange={(e) => onChange({ ...x, automationId: e.target.value })}
          />
        </div>
      );
  }
}
