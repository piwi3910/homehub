import {
  Ban,
  Bot,
  Check,
  CircleCheck,
  CircleHelp,
  CircleX,
  Clock,
  Eye,
  Hand,
  House,
  KeyRound,
  type LucideIcon,
  Search,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  User,
  Wrench,
  Workflow,
  X,
  Zap,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Activity, ActivityStatus, AuditEntry, AuditKind, Thought } from '../../hub/src/types.ts';
import { Badge, Button, EmptyState } from './azrty/ui.tsx';
import type { ClientRequest, Ready } from './hub.ts';
import { useSettled } from './Logs.tsx';
import { PageHead, Problem, Select, Tabs, useTask } from './parts.tsx';
import { Chip, type Hue } from './tiles.tsx';
import { clock, moment, STATUS } from './words.ts';

const ICONS: Record<ActivityStatus, LucideIcon> = {
  seen: Hand,
  would: Eye,
  done: CircleCheck,
  asked: CircleHelp,
  declined: X,
  blocked: Ban,
  failed: CircleX,
  undone: Undo2,
  ended: Clock,
};

export function Question({ item, send }: { item: Activity; send: (request: ClientRequest) => void }) {
  return (
    <li className="az-card question">
      <div>
        <strong>{item.did}</strong>
        <p>{item.why}</p>
        <small>{item.saw}</small>
      </div>
      <div className="question__answer">
        <Button icon={Check} onClick={() => send({ type: 'answer', id: item.id, yes: true })}>
          Yes, do it
        </Button>
        <Button variant="secondary" onClick={() => send({ type: 'answer', id: item.id, yes: false })}>
          No
        </Button>
      </div>
    </li>
  );
}

export function ActivityList({
  items,
  send,
  brief,
}: {
  items: Activity[];
  send: (request: ClientRequest) => void;
  /** One line each. */
  brief?: boolean;
}) {
  return (
    <ol className={brief ? 'lines' : 'activity'}>
      {items.map((item) => {
        const status = STATUS[item.status];
        const Icon = ICONS[item.status];
        if (brief)
          return (
            <li key={item.id} title={item.why}>
              <time dateTime={item.at}>{clock(item.at)}</time>
              <span>
                {item.did}{' '}
                <small>{item.by === 'automation' ? 'by an automation' : status.label.toLowerCase()}</small>
              </span>
            </li>
          );
        return (
          <li key={item.id}>
            <time dateTime={item.at}>{moment(item.at)}</time>
            <div className="activity__body">
              <strong>{item.did}</strong>
              <p>{item.why}</p>
              {item.until && item.status === 'done' && <small>Until {clock(item.until)}</small>}
            </div>
            <div className="activity__side">
              <Badge tone={status.tone} icon={Icon}>
                {item.by === 'automation' ? 'Automation' : status.label}
              </Badge>
              {item.status === 'done' && item.action && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={Undo2}
                  aria-label={`Undo: ${item.did}`}
                  onClick={() => send({ type: 'undo', id: item.id })}
                >
                  Undo
                </Button>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

// --- The audit: who did what -------------------------------------------------------------------------

const KINDS: Record<AuditKind, { label: string; icon: LucideIcon; hue: Hue; owner?: boolean }> = {
  person: { label: 'People', icon: User, hue: 'mint' },
  ai: { label: 'The AI', icon: Bot, hue: 'purple' },
  rule: { label: 'Instant rules', icon: Zap, hue: 'amber' },
  automation: { label: 'Automations', icon: Workflow, hue: 'sky' },
  event: { label: 'The house', icon: House, hue: 'grey' },
  setup: { label: 'Setup', icon: SlidersHorizontal, hue: 'orange', owner: true },
  service: { label: 'Services', icon: Wrench, hue: 'orange', owner: true },
  access: { label: 'Logins', icon: KeyRound, hue: 'grey', owner: true },
};
const PAGE = 60;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What differs between two versions, one line for each part. */
export function differences(
  before: unknown,
  after: unknown,
  path = '',
): { path: string; was: string; now: string }[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (isObj(before) && isObj(after))
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((k) =>
      differences(before[k], after[k], path ? `${path}, ${k}` : k),
    );
  const text = (v: unknown) =>
    v === undefined || v === null || v === '' ? 'nothing' : typeof v === 'string' ? v : JSON.stringify(v);
  return [{ path, was: text(before), now: text(after) }];
}

function Entry({ hub, entry: e }: { hub: Ready; entry: AuditEntry }) {
  const kind = KINDS[e.kind];
  const status = STATUS[e.status];
  const changes =
    e.before !== null && e.after !== null && e.kind !== 'ai' ? differences(e.before, e.after) : [];
  const recent = hub.activity.find((a) => a.id === e.id);
  const automation = e.item && hub.setup.automations.some((a) => a.id === e.item);
  const device = e.item && hub.house.devices.some((d) => d.id === e.item);
  const href = automation ? `#/automation/${e.item}` : device ? `#/device/${e.item}` : null;
  /** An older version of something people made can be saved again as it was. */
  const back: ClientRequest | null =
    e.kind !== 'setup' || !isObj(e.before) || hub.setup.me.role !== 'owner'
      ? null
      : 'triggers' in e.before
        ? { type: 'save-automation', automation: e.before as never }
        : 'sections' in e.before
          ? { type: 'save-dashboard', dashboard: e.before as never }
          : 'states' in e.before
            ? { type: 'save-scene', scene: e.before as never }
            : null;
  return (
    <li>
      <time dateTime={new Date(e.at).toISOString()}>{moment(new Date(e.at).toISOString())}</time>
      <Chip icon={kind.icon} hue={kind.hue} />
      <div className="audit__body">
        <span>
          <strong>{e.who}</strong> {href ? <a href={href}>{e.what}</a> : e.what}
        </span>
        {e.why && <small>{e.why}</small>}
        {changes.length > 0 && (
          <details>
            <summary>
              {changes.length} {changes.length === 1 ? 'change' : 'changes'}
            </summary>
            <ul className="diff">
              {changes.slice(0, 30).map((c) => (
                <li key={c.path}>
                  <b>{c.path || 'value'}</b> <del>{c.was}</del> <ins>{c.now}</ins>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="audit__side">
        {!(e.status === 'done' || e.status === 'seen') && <Badge tone={status.tone}>{status.label}</Badge>}
        {recent?.status === 'done' && recent.action && (
          <Button size="sm" variant="ghost" icon={Undo2} onClick={() => hub.send({ type: 'undo', id: e.id })}>
            Undo
          </Button>
        )}
        {back && (
          <Button size="sm" variant="ghost" icon={Undo2} onClick={() => hub.send(back)}>
            Put back
          </Button>
        )}
      </div>
    </li>
  );
}

/** Who and what did something. With `item`, only to one device or automation. */
export function Audit({ hub, item }: { hub: Ready; item?: string }) {
  const [kind, setKind] = useState<AuditKind | ''>('');
  const [who, setWho] = useState('');
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [actors, setActors] = useState<string[]>([]);
  const [more, setMore] = useState(false);
  const wanted = useSettled(text.trim());
  const { run, error, busy } = useTask();
  const { ask } = hub;
  const load = useCallback(
    (before?: number) =>
      ask<{ entries: AuditEntry[]; actors: string[] }>({
        type: 'audit',
        limit: PAGE,
        ...(kind && { kinds: [kind] }),
        ...(who && { who }),
        ...(item && { item }),
        ...(wanted && { text: wanted }),
        ...(before && { before }),
      }),
    [ask, kind, who, wanted, item],
  );
  // Something new in the house is a reason to look again.
  const newest = hub.activity[0]?.id;
  useEffect(() => {
    let current = true;
    const read = () =>
      run(async () => {
        const found = await load();
        if (!current) return;
        setEntries(found.entries);
        setActors(found.actors);
        setMore(found.entries.length === PAGE);
      });
    read();
    const timer = setInterval(read, 15_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [load, run, newest]);
  const owner = hub.setup.me.role === 'owner';
  return (
    <>
      {!item && (
        <div className="filters">
          <span className="az-input-wrap az-input-wrap--icon">
            <Search size={15} className="az-icon" aria-hidden />
            <input
              className="az-input"
              type="search"
              aria-label="Find what happened"
              placeholder="Find what happened"
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </span>
          <Select
            aria-label="What kind"
            value={kind}
            options={[
              ['', 'Everything'],
              ...Object.entries(KINDS)
                .filter(([, k]) => owner || !k.owner)
                .map(([id, k]): [string, string] => [id, k.label]),
            ]}
            onChange={(e) => setKind(e.target.value as AuditKind | '')}
          />
          {actors.length > 0 && (
            <Select
              aria-label="By whom"
              value={who}
              options={[['', 'Anyone'], ...actors.map((a): [string, string] => [a, a])]}
              onChange={(e) => setWho(e.target.value)}
            />
          )}
        </div>
      )}
      <Problem error={error} />
      {entries && entries.length > 0 ? (
        <>
          <ol className={item ? 'audit' : 'az-card audit'}>
            {entries.map((e) => (
              <Entry key={e.id} hub={hub} entry={e} />
            ))}
          </ol>
          {more && (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const older = await load(entries.at(-1)?.at);
                  setEntries([...entries, ...older.entries]);
                  setMore(older.entries.length === PAGE);
                })
              }
            >
              Older
            </Button>
          )}
        </>
      ) : (
        entries &&
        (item ? (
          <p className="quiet">Nothing yet.</p>
        ) : (
          <EmptyState icon={Sparkles} title="Nothing found" text="Try another search, or show everything." />
        ))
      )}
    </>
  );
}

// --- What the AI knew --------------------------------------------------------------------------------

/** Every decision of the AI with the exact text it got, so nothing about it is a guess. */
function Thoughts({ hub }: { hub: Ready }) {
  const [thoughts, setThoughts] = useState<Thought[] | null>(null);
  const { run, error } = useTask();
  const { ask } = hub;
  const calls = hub.mind?.callsToday;
  useEffect(() => {
    run(async () => setThoughts(await ask<Thought[]>({ type: 'thoughts', limit: 50 })));
  }, [ask, run, calls]);
  return (
    <>
      <Problem error={error} />
      {thoughts && !thoughts.length && (
        <EmptyState
          icon={Bot}
          title="No decisions yet"
          text="Each one shows here with everything the AI knew."
        />
      )}
      <ul className="stack">
        {thoughts?.map((t) => {
          const answer = isObj(t.answer) ? t.answer : {};
          const actions = Array.isArray(answer.actions) ? answer.actions.length : 0;
          return (
            <li key={t.id}>
              <details className="az-card thought">
                <summary>
                  <time>{moment(new Date(t.at).toISOString())}</time>
                  <span>
                    <strong>{t.why.join('. ') || 'A look around'}</strong>
                    <small>{t.problem ?? String(answer.say || answer.saw || 'Nothing to say')}</small>
                  </span>
                  <Badge tone={t.problem ? 'bad' : actions ? 'good' : 'neutral'}>
                    {t.problem ? 'No answer' : actions ? `${actions} to do` : 'Did nothing'}
                  </Badge>
                  <small>{(t.took / 1000).toFixed(1)} s</small>
                </summary>
                <div className="halves">
                  <div>
                    <h3 className="type-h3">What it knew</h3>
                    <pre>{t.knew}</pre>
                  </div>
                  <div>
                    <h3 className="type-h3">What it answered</h3>
                    <pre>{t.problem ?? JSON.stringify(t.answer, null, 2)}</pre>
                  </div>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function ActivityPage({ hub, part }: { hub: Ready; part: string | null }) {
  const owner = hub.setup.me.role === 'owner';
  const thoughts = part === 'ai' && owner;
  return (
    <>
      <PageHead
        title="Activity"
        text={
          owner
            ? 'Everything that happened, who or what did it, and why. Homehub keeps a year.'
            : 'Everything that happened in the house, who or what did it, and why.'
        }
      />
      {owner && (
        <Tabs
          active={thoughts ? '#/activity/ai' : '#/activity'}
          tabs={[
            { href: '#/activity', label: 'What happened' },
            { href: '#/activity/ai', label: 'Decisions of the AI' },
          ]}
        />
      )}
      {thoughts ? <Thoughts hub={hub} /> : <Audit hub={hub} />}
    </>
  );
}
