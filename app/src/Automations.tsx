import {
  AlarmClock,
  Bot,
  CircleCheck,
  CircleX,
  Copy,
  Eye,
  Hand,
  type LucideIcon,
  Hourglass,
  Play,
  Plus,
  Power,
  Radio,
  Repeat,
  Search,
  SlidersHorizontal,
  Sun,
  Unplug,
  User,
  Workflow,
  Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Automation, Run, Trigger } from '../../hub/src/config.ts';
import { upcoming } from '../../hub/src/logic.ts';
import { automationText } from '../../hub/src/sentences.ts';
import type { ForeignAutomation } from '../../hub/src/types.ts';
import { Badge, Button, EmptyState, Switch, type Tone } from './azrty/ui.tsx';
import { blank, openDraft } from './draft.ts';
import { Wish } from './editors.tsx';
import type { Ready } from './hub.ts';
import { IconButton, Input, newId, PageHead, Problem, Select, Tabs, useTask } from './parts.tsx';
import { Chip } from './tiles.tsx';
import { ago, moment } from './words.ts';

const TRIGGER_ICON: Record<Trigger['type'] | 'hand', LucideIcon> = {
  state: Zap,
  changed: SlidersHorizontal,
  button: Radio,
  time: AlarmClock,
  sun: Sun,
  every: Repeat,
  start: Power,
  person: User,
  silent: Unplug,
  hand: Hand,
};
const namesOf = (hub: Ready) => ({
  house: hub.house,
  scenes: hub.setup.scenes,
  automations: hub.setup.automations,
});

const RESULT: Record<Run['result'], { label: string; tone: Tone }> = {
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'good' },
  would: { label: 'Would do', tone: 'info' },
  'not-met': { label: 'Conditions not met', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'bad' },
  stopped: { label: 'Stopped', tone: 'neutral' },
};

const secondsText = (ms: number) =>
  ms < 1000
    ? `${Math.round(ms)} ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.round(ms / 60_000)} min`;

/** Runs in one line each. Every line opens its steps. */
export function RunList({ runs, hub, named }: { runs: Run[]; hub: Ready; named?: boolean }) {
  return (
    <ol className="runs">
      {runs.map((run) => {
        const result = RESULT[run.result];
        const name =
          hub.setup.automations.find((a) => a.id === run.automationId)?.name ?? 'Removed automation';
        return (
          <li key={run.id}>
            <a href={`#/run/${run.id}`}>
              <time dateTime={run.at}>{moment(run.at)}</time>
              <span className="runs__text">
                <strong>{named ? name : run.because}</strong>
                <small>{named ? run.because : run.steps.map((s) => s.text).join(', ') || 'No steps'}</small>
              </span>
              <small>{run.took === undefined ? '' : secondsText(run.took)}</small>
              <Badge tone={result.tone}>{result.label}</Badge>
            </a>
          </li>
        );
      })}
    </ol>
  );
}

/** One run from its start to its end: why, what was true, and every step with its time. */
export function RunPage({ hub, id }: { hub: Ready; id: string }) {
  const run = hub.setup.runs.find((r) => r.id === id);
  if (!run)
    return <EmptyState icon={Play} title="This run is not here" text="Homehub keeps the latest runs only." />;
  const automation = hub.setup.automations.find((a) => a.id === run.automationId);
  const result = RESULT[run.result];
  return (
    <>
      {automation && (
        <a className="more backlink" href={`#/automation/${automation.id}`}>
          Open {automation.name}
        </a>
      )}
      <PageHead
        title={automation?.name ?? 'Removed automation'}
        text={`${moment(run.at)}${run.took === undefined ? '' : ` · took ${secondsText(run.took)}`}`}
      >
        <Badge tone={result.tone}>{result.label}</Badge>
        {automation && (
          <Button
            variant="secondary"
            icon={Play}
            onClick={async () => {
              await hub.ask({ type: 'run-automation', id: automation.id }).catch(() => null);
              location.hash = '#/automations/runs';
            }}
          >
            Run again
          </Button>
        )}
      </PageHead>
      <section className="az-card panel">
        <ol className="trace">
          <li>
            <Zap size={15} className="ink hue-amber" aria-hidden />
            <span>
              <strong>{run.because}</strong>
              <small>This started it</small>
            </span>
          </li>
          {run.checks?.map((c, i) => (
            <li key={`c${i}`}>
              {c.ok ? (
                <CircleCheck size={15} className="ink hue-mint" aria-label="True" />
              ) : (
                <CircleX size={15} className="ink hue-red" aria-label="Not true" />
              )}
              <span>
                <strong>{c.text}</strong>
                <small>{c.ok ? 'Was true' : 'Was not true'}</small>
              </span>
            </li>
          ))}
          {run.steps.map((s, i) => (
            <li key={i} style={{ marginLeft: (s.depth ?? 0) * 24 }}>
              {!s.ok ? (
                <CircleX size={15} className="ink hue-red" aria-label="Did not work" />
              ) : run.result === 'running' && i === run.steps.length - 1 ? (
                <Hourglass size={15} className="ink hue-sky" aria-label="Busy" />
              ) : run.result === 'would' ? (
                <Eye size={15} className="ink hue-sky" aria-label="Would do" />
              ) : (
                <CircleCheck size={15} className="ink hue-mint" aria-label="Worked" />
              )}
              <span>
                <strong>{s.text}</strong>
                {s.detail && <small>{s.detail}</small>}
              </span>
              {s.at && (
                <time>
                  {new Date(s.at).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })}
                  {s.took !== undefined && s.took >= 100 && ` · ${secondsText(s.took)}`}
                </time>
              )}
            </li>
          ))}
        </ol>
      </section>
    </>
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
          <section className="az-card">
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
            <OwnList hub={hub} />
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

/** The automations of this home, by group, with what comes next and what happened last. */
function OwnList({ hub }: { hub: Ready }) {
  const [text, setText] = useState('');
  const [show, setShow] = useState('all');
  const { setup, house } = hub;
  const owner = setup.me.role === 'owner';
  const names = namesOf(hub);
  const next = new Map(upcoming(setup.automations, house, Date.now()).map((u) => [u.automation.id, u.at]));
  const last = (id: string) => setup.runs.find((r) => r.automationId === id);
  const wanted = text.trim().toLowerCase();
  const found = setup.automations.filter(
    (a) =>
      `${a.name} ${a.group} ${a.note} ${automationText(a, names)}`.toLowerCase().includes(wanted) &&
      (show === 'all' ||
        (show === 'on' && a.on) ||
        (show === 'off' && !a.on) ||
        (show === 'failed' && last(a.id)?.result === 'failed')),
  );
  const groups = [...Map.groupBy(found, (a) => a.group)].sort(
    ([a], [b]) => Number(!a) - Number(!b) || a.localeCompare(b),
  );
  return (
    <>
      <div className="filters">
        <span className="az-input-wrap az-input-wrap--icon">
          <Search size={15} className="az-icon" aria-hidden />
          <input
            className="az-input"
            type="search"
            aria-label="Find an automation"
            placeholder="Find by name, device or what it does"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </span>
        <Select
          aria-label="Which automations"
          value={show}
          options={[
            ['all', 'All'],
            ['on', 'Turned on'],
            ['off', 'Turned off'],
            ['failed', 'Failed last time'],
          ]}
          onChange={(e) => setShow(e.target.value)}
        />
      </div>
      {groups.map(([group, inside]) => (
        <section key={group} className="block">
          {groups.length > 1 && <h2 className="type-h3 grouphead">{group || 'No group'}</h2>}
          <ul className="az-card autolist">
            {inside.map((a) => {
              const run = last(a.id);
              const at = next.get(a.id);
              const first = a.triggers[0];
              return (
                <li key={a.id} className={a.on ? '' : 'autolist__off'}>
                  <Chip icon={TRIGGER_ICON[first?.type ?? 'hand']} hue={a.on ? 'mint' : 'grey'} />
                  <div className="row__main">
                    <span>
                      <a href={`#/automation/${a.id}`}>{a.name}</a>{' '}
                      {a.from === 'ai' && <Badge icon={Bot}>Drafted by the AI</Badge>}
                    </span>
                    <small>{automationText(a, names)}</small>
                  </div>
                  <div className="autolist__when">
                    {at && <small>Next {moment(new Date(at).toISOString())}</small>}
                    {run ? (
                      <a href={`#/run/${run.id}`}>
                        <Badge tone={RESULT[run.result].tone}>
                          {RESULT[run.result].label} {ago(run.at, Date.now())}
                        </Badge>
                      </a>
                    ) : (
                      <small>Has not run yet</small>
                    )}
                  </div>
                  <IconButton
                    icon={Play}
                    label={`Run ${a.name} now`}
                    onClick={() => hub.send({ type: 'run-automation', id: a.id })}
                  />
                  <Switch
                    label={a.name}
                    checked={a.on}
                    disabled={!owner}
                    onChange={(e) => hub.send({ type: 'turn-automation', id: a.id, on: e.target.checked })}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {!found.length && <EmptyState icon={Search} title="No automations match" text="Try another search." />}
    </>
  );
}
