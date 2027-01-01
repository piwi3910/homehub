import { useEffect, useMemo, useState } from 'react';
import type { Target } from '../../hub/src/config.ts';
import { distinctNames, findTarget } from '../../hub/src/sentences.ts';
import type { HouseState, Point, Sample } from '../../hub/src/types.ts';
import type { Hub } from './hub.ts';
import { isStep } from './words.ts';

const HOUR = 3_600_000;
const REFRESH_MS = 60_000;
const [WIDTH, HEIGHT] = [600, 180];

export interface Series {
  name: string;
  unit: string;
  /** On or off, open or closed. Drawn as a band, because a line between them means nothing. */
  step: boolean;
  words: [off: string, on: string];
  samples: Sample[];
}

/** Round numbers around the values, and never a flat line on the edge. */
export function scale(values: number[]): { low: number; high: number; ticks: number[] } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const rough = (max - min || Math.abs(max) * 0.1 || 1) / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? power * 10;
  const low = Math.floor(min / step) * step;
  const high = Math.max(Math.ceil(max / step) * step, low + step);
  const ticks = [];
  for (let t = low; t <= high + step / 2; t += step) ticks.push(Number(t.toPrecision(10)));
  return { low, high, ticks };
}

/** The value that held at a moment. */
export function at(samples: Sample[], time: number): number | null {
  let found: number | null = null;
  for (const s of samples) {
    if (s.at > time) break;
    found = s.value;
  }
  return found;
}

/** Lines with gaps where the value was unknown. */
function path(samples: Sample[], x: (t: number) => number, y: (v: number) => number, end: number): string {
  let d = '';
  let open = false;
  let last: Sample | null = null;
  for (const s of samples) {
    if (s.value === null) {
      if (last && open) d += `H${x(s.at).toFixed(1)}`;
      open = false;
    } else {
      // A reading holds until the next one, so the line steps and does not invent values in between.
      d += open
        ? `H${x(s.at).toFixed(1)}V${y(s.value).toFixed(1)}`
        : `M${x(s.at).toFixed(1)} ${y(s.value).toFixed(1)}`;
      open = true;
    }
    last = s;
  }
  return open ? `${d}H${x(end).toFixed(1)}` : d;
}

/** The second brand colour is too dark for a thin line on a dark card, so it comes last. */
const COLORS = [1, 3, 5, 4, 6, 2];
const color = (i: number) => `var(--az-chart-${COLORS[i % COLORS.length]})`;

export function Chart({
  series,
  from,
  to,
  label,
}: {
  series: Series[];
  from: number;
  to: number;
  label: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const x = (t: number) => ((Math.max(from, Math.min(to, t)) - from) / (to - from)) * WIDTH;
  const lines = series.filter((s) => !s.step);
  const bands = series.filter((s) => s.step);
  const values = lines.flatMap((s) => s.samples.flatMap((p) => (p.value === null ? [] : [p.value])));
  const { low, high, ticks } = scale(values.length ? values : [0, 1]);
  const y = (v: number) => HEIGHT - ((v - low) / (high - low)) * HEIGHT;
  const long = to - from > 36 * HOUR;
  const when = (t: number) =>
    new Date(t).toLocaleString([], {
      ...(long ? { weekday: 'short', day: 'numeric' } : {}),
      hour: '2-digit',
      minute: '2-digit',
    });
  const time = hover ?? to;
  const say = (s: Series) => {
    const v = at(s.samples, time);
    if (v === null) return '—';
    if (s.step) return s.words[v > 0 ? 1 : 0];
    return `${Number(v.toFixed(2))}${s.unit ? ` ${s.unit}` : ''}`;
  };
  const empty = !series.some((s) => s.samples.some((p) => p.value !== null));
  return (
    <div className="chart">
      <div className="az-legend">
        {series.map((s, i) => (
          <span className="az-legend__item" key={s.name}>
            <span className="az-legend__swatch" style={{ background: color(i) }} />
            {s.name} <span className="az-legend__value">{say(s)}</span>
          </span>
        ))}
        <span className="chart__when">{hover ? when(hover) : 'Now'}</span>
      </div>
      {empty ? (
        <p className="quiet">Nothing was measured in this time. Homehub remembers from now on.</p>
      ) : (
        <div
          className={lines.length ? 'az-chart' : ''}
          role="img"
          aria-label={`${label}. ${series.map((s) => `${s.name}: ${say(s)}`).join('. ')}`}
        >
          {lines.length > 0 && (
            <div className="az-chart__scale" style={{ height: '100%' }}>
              {ticks.map((t) => (
                <span key={t} style={{ top: `${(y(t) / HEIGHT) * 180}px` }}>
                  {t}
                </span>
              ))}
            </div>
          )}
          <div
            className="chart__area"
            onPointerMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setHover(from + Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * (to - from));
            }}
            onPointerLeave={() => setHover(null)}
          >
            {lines.length > 0 && (
              <svg
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                height={HEIGHT}
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                {ticks.map((t) => (
                  <line key={t} x1={0} x2={WIDTH} y1={y(t)} y2={y(t)} className="chart__grid" />
                ))}
                {lines.map((s) => (
                  <path
                    key={s.name}
                    d={path(s.samples, x, y, to)}
                    fill="none"
                    stroke={color(series.indexOf(s))}
                    strokeWidth={2}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>
            )}
            {bands.map((s) => (
              <div className="chart__band" key={s.name}>
                {s.samples.map((p, i) => {
                  const start = x(p.at);
                  const stop = x(s.samples[i + 1]?.at ?? to);
                  return p.value !== null && p.value > 0 && stop > start ? (
                    <i
                      key={p.at}
                      style={{
                        left: `${(start / WIDTH) * 100}%`,
                        width: `max(2px, ${((stop - start) / WIDTH) * 100}%)`,
                        background: color(series.indexOf(s)),
                      }}
                    />
                  ) : null;
                })}
              </div>
            ))}
            {hover && <i className="chart__line" style={{ left: `${(x(hover) / WIDTH) * 100}%` }} />}
          </div>
          <div className="az-chart__x">
            <span>{when(from)}</span>
            <span>{when((from + to) / 2)}</span>
            <span>{when(to)}</span>
          </div>
        </div>
      )}
    </div>
  );
}

const WORDS: Partial<Record<Point['kind'], [string, string]>> = {
  contact: ['Closed', 'Open'],
  motion: ['No motion', 'Motion'],
  leak: ['Dry', 'Leak'],
  lock: ['Unlocked', 'Locked'],
  media: ['Not playing', 'Playing'],
};

/** Loads what the points measured and keeps it fresh. Different units get a chart each, never two scales in one. */
export function Graph({
  hub,
  house,
  targets,
  hours,
  label,
}: {
  hub: Pick<Hub, 'ask' | 'online'>;
  house: HouseState;
  targets: Target[];
  hours: number;
  label: string;
}) {
  const [loaded, setLoaded] = useState<{ samples: Sample[][]; from: number; to: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ask, online } = hub;
  const key = JSON.stringify(targets);
  useEffect(() => {
    if (!online) return;
    let stopped = false;
    const load = () => {
      const to = Date.now();
      const from = to - hours * HOUR;
      ask<Sample[][]>({ type: 'history', targets: JSON.parse(key), from, to }).then(
        (samples) => {
          if (stopped) return;
          setLoaded({ samples, from, to });
          setError(null);
        },
        (e: Error) => !stopped && setError(e.message),
      );
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ask, online, key, hours]);

  const groups = useMemo(() => {
    const names = distinctNames(house, targets);
    const series = targets.flatMap((target, i): Series[] => {
      const found = findTarget(house, target);
      const samples = loaded?.samples[i];
      if (!found || !samples) return [];
      const step = isStep(found.point);
      return [
        {
          name: names[i] ?? '',
          unit: step ? '' : (found.point.unit ?? (found.point.kind === 'climate' ? '°C' : '')),
          step,
          words: WORDS[found.point.kind] ?? ['Off', 'On'],
          samples,
        },
      ];
    });
    return [...Map.groupBy(series, (s) => (s.step ? 'step' : s.unit)).values()];
  }, [targets, house, loaded]);

  if (error) return <p className="quiet">I could not load this: {error}</p>;
  if (!loaded) return <p className="quiet">Loading…</p>;
  if (!groups.length) return <p className="quiet">These devices are gone.</p>;
  return groups.map((series) => (
    <Chart
      key={series.map((s) => s.name).join()}
      series={series}
      from={loaded.from}
      to={loaded.to}
      label={label}
    />
  ));
}
