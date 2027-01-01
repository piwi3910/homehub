import { ChartLine, Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { Target } from '../../hub/src/config.ts';
import { distinctNames } from '../../hub/src/sentences.ts';
import { Button, EmptyState } from './azrty/ui.tsx';
import { Graph } from './Chart.tsx';
import { HOURS } from './Device.tsx';
import type { Ready } from './hub.ts';
import { choices, PageHead, Seg, TargetSelect } from './parts.tsx';

/** Compares what several things did over the same time. */
export function HistoryPage({ hub }: { hub: Ready }) {
  const [targets, setTargets] = useState<Target[]>(() => {
    const found = [...choices(hub.house, (p) => p.kind === 'temperature' && !p.hidden).values()].flat();
    return found.slice(0, 3).map((c) => c.target);
  });
  const [hours, setHours] = useState('24');
  const names = distinctNames(hub.house, targets);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <PageHead
        title="History"
        text={`Homehub keeps ${hub.setup.system.historyDays} days on this computer. A gap means that the value was unknown.`}
      >
        <Seg label="How long" value={hours} options={HOURS} onChange={setHours} />
      </PageHead>
      <div className="filters">
        {targets.map((t, i) => {
          const name = names[i];
          return (
            <span className="az-tag" key={`${t.deviceId}|${t.point}`}>
              {name}
              <button
                type="button"
                className="az-tag__x"
                aria-label={`Remove ${name}`}
                onClick={() => setTargets(targets.toSpliced(i, 1))}
              >
                <X size={12} aria-hidden />
              </button>
            </span>
          );
        })}
        {adding ? (
          <span className="adder">
            <TargetSelect
              house={hub.house}
              fits={(p) => p.kind !== 'button' && !p.hidden}
              value={null}
              onChange={(c) => {
                const same = targets.some(
                  (t) => t.deviceId === c.target.deviceId && t.point === c.target.point,
                );
                if (!same) setTargets([...targets, c.target]);
                setAdding(false);
              }}
            />
          </span>
        ) : (
          targets.length < 12 && (
            <Button size="sm" variant="secondary" icon={Plus} onClick={() => setAdding(true)}>
              Add a device
            </Button>
          )
        )}
      </div>
      {targets.length ? (
        <section className="az-card panel">
          <Graph hub={hub} house={hub.house} targets={targets} hours={Number(hours)} label="History" />
        </section>
      ) : (
        <EmptyState icon={ChartLine} title="Choose what to look at" text="Add one or more devices above." />
      )}
    </>
  );
}
