import { useMemo, useState } from 'react';
import type { ZigbeeMap as MapData } from '../../hub/src/types.ts';

const SIZE = 900;
const MID = SIZE / 2;
const RINGS = [0, 190, 330];

interface Place {
  x: number;
  y: number;
  angle: number;
}

/** Puts the radio in the middle, devices that pass messages on around it, and each other device by its parent. */
export function layout(map: MapData): Map<string, Place> {
  const places = new Map<string, Place>();
  const radio = map.nodes.find((n) => n.type === 'coordinator');
  const routers = map.nodes.filter((n) => n.type === 'router');
  const best = new Map<string, { to: string; quality: number }>();
  for (const l of map.links) {
    const child = map.nodes.find((n) => n.ref === l.from)?.type === 'end' ? l.from : l.to;
    const parent = child === l.from ? l.to : l.from;
    const old = best.get(child);
    if (!old || l.quality > old.quality) best.set(child, { to: parent, quality: l.quality });
  }
  const hubs = [...routers.map((r) => r.ref), radio?.ref ?? ''];
  const children = new Map<string, string[]>(hubs.map((h) => [h, []]));
  for (const n of map.nodes)
    if (n.type === 'end')
      (children.get(best.get(n.ref)?.to ?? '') ?? children.get(radio?.ref ?? ''))?.push(n.ref);
  const at = (ring: number, angle: number): Place => ({
    x: MID + Math.cos(angle) * (RINGS[ring] ?? 0),
    y: MID + Math.sin(angle) * (RINGS[ring] ?? 0),
    angle,
  });
  if (radio) places.set(radio.ref, at(0, 0));
  // Each one gets as much of the circle as it has devices behind it.
  const share = (h: string) => Math.max(1, children.get(h)?.length ?? 0);
  const order = hubs.filter((h) => h !== radio?.ref || children.get(h)?.length);
  const total = order.reduce((n, h) => n + share(h), 0) || 1;
  let from = -Math.PI / 2;
  for (const h of order) {
    const width = (share(h) / total) * Math.PI * 2;
    if (h !== radio?.ref) places.set(h, at(1, from + width / 2));
    const own = children.get(h) ?? [];
    own.forEach((ref, i) => places.set(ref, at(2, from + (width * (i + 0.5)) / own.length)));
    from += width;
  }
  return places;
}

const hue = (quality: number) => (quality < 40 ? 'bad' : quality < 90 ? 'warn' : 'good');

export function ZigbeeMapView({ map, onOpen }: { map: MapData; onOpen: (ref: string) => void }) {
  const [over, setOver] = useState<string | null>(null);
  const places = useMemo(() => layout(map), [map]);
  const near = new Set(
    over
      ? [over, ...map.links.flatMap((l) => (l.from === over ? [l.to] : l.to === over ? [l.from] : []))]
      : [],
  );
  return (
    <svg
      className="zmap"
      viewBox={`-130 -10 ${SIZE + 260} ${SIZE + 20}`}
      role="img"
      aria-label="Map of the Zigbee network"
    >
      {map.links.map((l, i) => {
        const [a, b] = [places.get(l.from), places.get(l.to)];
        if (!a || !b) return null;
        const mine = over === l.from || over === l.to;
        return (
          <g key={i} className={over && !mine ? 'zmap__dim' : ''}>
            <line
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              className={`zmap__link zmap__link--${hue(l.quality)}`}
              strokeDasharray={l.parent ? undefined : '3 5'}
            />
            {mine && (
              <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2} className="zmap__quality">
                {l.quality}
              </text>
            )}
          </g>
        );
      })}
      {map.nodes.map((n) => {
        const p = places.get(n.ref);
        if (!p) return null;
        const right = Math.cos(p.angle) >= 0;
        const center = n.type === 'coordinator';
        return (
          // biome-ignore lint/a11y/useSemanticElements: a button cannot live inside a drawing
          <g
            key={n.ref}
            role="button"
            tabIndex={0}
            aria-label={n.name}
            className={`zmap__node zmap__node--${n.type}${n.failed ? ' zmap__node--failed' : ''}${over && !near.has(n.ref) ? ' zmap__dim' : ''}`}
            onPointerEnter={() => setOver(n.ref)}
            onPointerLeave={() => setOver(null)}
            onFocus={() => setOver(n.ref)}
            onBlur={() => setOver(null)}
            onClick={() => !center && onOpen(n.ref)}
            onKeyDown={(e) => e.key === 'Enter' && !center && onOpen(n.ref)}
          >
            <circle cx={p.x} cy={p.y} r={center ? 20 : n.type === 'router' ? 11 : 7} />
            <text
              x={p.x + (center ? 0 : right ? 17 : -17)}
              y={p.y + (center ? 38 : 5)}
              textAnchor={center ? 'middle' : right ? 'start' : 'end'}
            >
              {n.name.length > 24 ? `${n.name.slice(0, 23)}…` : n.name}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
