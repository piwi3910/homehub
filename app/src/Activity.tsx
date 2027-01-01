import {
  Ban,
  Check,
  CircleCheck,
  CircleHelp,
  CircleX,
  Clock,
  Eye,
  Hand,
  type LucideIcon,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import type { Activity, ActivityStatus } from '../../hub/src/types.ts';
import { Badge, Button, EmptyState } from './azrty/ui.tsx';
import type { ClientRequest, Ready } from './hub.ts';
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
  detail,
}: {
  items: Activity[];
  send: (request: ClientRequest) => void;
  detail?: boolean;
}) {
  return (
    <ol className="activity">
      {items.map((item) => {
        const status = STATUS[item.status];
        return (
          <li key={item.id}>
            <time dateTime={item.at}>{moment(item.at)}</time>
            <div className="activity__body">
              <strong>{item.did}</strong>
              <p>{item.why}</p>
              {detail && <small>What I saw: {item.saw}</small>}
              {item.until && item.status === 'done' && <small>Until {clock(item.until)}</small>}
            </div>
            <div className="activity__side">
              <Badge tone={status.tone} icon={ICONS[item.status]}>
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

export function ActivityPage({ hub }: { hub: Ready }) {
  return (
    <>
      <h1 className="type-h1">Activity</h1>
      <p className="lead">Everything I noticed, did or held back, and why.</p>
      {hub.activity.length ? (
        <section className="az-card panel">
          <ActivityList items={hub.activity} send={hub.send} detail />
        </section>
      ) : (
        <EmptyState icon={Sparkles} title="Nothing yet" text="What I do in the house will be listed here." />
      )}
    </>
  );
}
