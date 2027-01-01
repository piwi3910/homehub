import {
  Bot,
  CircleCheck,
  CircleX,
  Eye,
  EyeOff,
  Info,
  LayoutGrid,
  type LucideIcon,
  Radio,
  Router,
  Server,
  TriangleAlert,
  Workflow,
} from 'lucide-react';
import { useState } from 'react';
import type { Issue } from '../../hub/src/types.ts';
import { Button, EmptyState } from './azrty/ui.tsx';
import type { Ready } from './hub.ts';
import { IconButton, PageHead } from './parts.tsx';
import { Chip, type Hue } from './tiles.tsx';
import { ago, moment } from './words.ts';

const LEVEL: Record<Issue['level'], { icon: LucideIcon; hue: Hue; label: string }> = {
  bad: { icon: CircleX, hue: 'red', label: 'Problem' },
  warn: { icon: TriangleAlert, hue: 'orange', label: 'Needs a look' },
  info: { icon: Info, hue: 'sky', label: 'Good to know' },
};
const AREAS: [Issue['area'], string, LucideIcon, string][] = [
  ['connections', 'Services', Router, '#/settings/services'],
  ['devices', 'Devices', LayoutGrid, '#/devices'],
  ['zigbee', 'Zigbee', Radio, '#/settings/services'],
  ['automations', 'Automations', Workflow, '#/automations'],
  ['ai', 'The AI', Bot, '#/settings/ai'],
  ['system', 'Homehub itself', Server, '#/settings/system'],
];

/** Problems in one line each, for the overview. */
export const IssueList = ({ issues }: { issues: Issue[] }) => (
  <ul className="lines">
    {issues.map((i) => {
      const { icon: Icon, hue } = LEVEL[i.level];
      return (
        <li key={i.id}>
          <Icon size={14} className={`ink hue-${hue}`} aria-hidden />
          <a href={i.fix?.href ?? '#/health'}>{i.title}</a>
        </li>
      );
    })}
  </ul>
);

function IssueCard({ hub, issue }: { hub: Ready; issue: Issue }) {
  const [all, setAll] = useState(false);
  const { icon, hue, label } = LEVEL[issue.level];
  const items = issue.items ?? [];
  return (
    <li className={`az-card issue${issue.hidden ? ' issue--hidden' : ''}`}>
      <Chip icon={icon} hue={hue} />
      <div className="issue__body">
        <strong>
          <span className="only-read">{label}: </span>
          {issue.title}
        </strong>
        <p>{issue.text}</p>
        {items.length > 0 && (
          <ul className="issue__items">
            {(all ? items : items.slice(0, 5)).map((x) => (
              <li key={`${x.name}${x.href}`}>
                {x.href ? <a href={x.href}>{x.name}</a> : x.name}
                <small>{x.detail}</small>
              </li>
            ))}
          </ul>
        )}
        {items.length > 5 && (
          <button type="button" className="textbtn" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show ${items.length - 5} more`}
          </button>
        )}
      </div>
      <div className="issue__side">
        {issue.fix && (
          <a className="az-btn az-btn--secondary az-btn--sm" href={issue.fix.href}>
            {issue.fix.label}
          </a>
        )}
        {hub.setup.me.role === 'owner' && (
          <IconButton
            icon={issue.hidden ? Eye : EyeOff}
            label={issue.hidden ? 'Show this again' : 'Hide this'}
            onClick={() => hub.send({ type: 'hide-issue', id: issue.id, hidden: !issue.hidden })}
          />
        )}
      </div>
    </li>
  );
}

const size = (megabytes: number) =>
  megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${megabytes} MB`;

export function HealthPage({ hub, now }: { hub: Ready; now: number }) {
  const [hidden, setHidden] = useState(false);
  const { health } = hub;
  if (!health) return <EmptyState icon={Server} title="Looking at everything" text="This takes a moment." />;
  const open = health.issues.filter((i) => !i.hidden);
  const away = health.issues.filter((i) => i.hidden);
  const { system } = health;
  const bad = open.filter((i) => i.level !== 'info').length;
  return (
    <>
      <PageHead
        title={bad ? (bad === 1 ? 'One thing needs a look' : `${bad} things need a look`) : 'All is well'}
        text="Homehub checks services, devices, automations and itself all the time, and shows how to solve what it finds."
      />
      <nav className="summaries" aria-label="Health by area">
        {AREAS.map(([id, label, icon, href]) => {
          const own = open.filter((i) => i.area === id);
          const worst = own[0];
          return (
            <a key={id} className="summary" href={href}>
              <Chip icon={icon} hue={worst ? LEVEL[worst.level].hue : 'mint'} />
              <span>
                <strong>{label}</strong>
                <small>{worst ? `${own.length} to see` : 'Good'}</small>
              </span>
            </a>
          );
        })}
      </nav>
      {open.length ? (
        <ul className="stack">
          {open.map((i) => (
            <IssueCard key={i.id} hub={hub} issue={i} />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={CircleCheck}
          title="Nothing to solve"
          text="I tell you here when something breaks."
        />
      )}
      {away.length > 0 && (
        <div className="block">
          <Button size="sm" variant="ghost" icon={hidden ? EyeOff : Eye} onClick={() => setHidden(!hidden)}>
            {hidden ? 'Close' : `${away.length} hidden`}
          </Button>
          {hidden && (
            <ul className="stack">
              {away.map((i) => (
                <IssueCard key={i.id} hub={hub} issue={i} />
              ))}
            </ul>
          )}
        </div>
      )}
      <section className="az-card panel block">
        <h2 className="type-h3">Homehub itself</h2>
        <dl className="facts">
          <div>
            <dt>Running since</dt>
            <dd>{moment(system.since)}</dd>
          </div>
          <div>
            <dt>Messages a minute</dt>
            <dd>{system.messagesPerMinute}</dd>
          </div>
          <div>
            <dt>Memory</dt>
            <dd>{size(system.memory)}</dd>
          </div>
          <div>
            <dt>History</dt>
            <dd>{size(system.history)}</dd>
          </div>
          <div>
            <dt>Logs</dt>
            <dd>{size(system.journal)}</dd>
          </div>
          <div>
            <dt>Free disk space</dt>
            <dd>{system.free === null ? 'Unknown' : size(system.free)}</dd>
          </div>
          <div>
            <dt>Errors today</dt>
            <dd>
              <a href="#/logs">{system.errorsToday}</a>
            </dd>
          </div>
          <div>
            <dt>Last backup</dt>
            <dd>{system.lastBackup ? ago(system.lastBackup, now) : 'None yet'}</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
