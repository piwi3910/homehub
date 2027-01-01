import { Lock, LockOpen, Minus, Pause, Play, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Change, Device, Point } from '../../hub/src/types.ts';
import { Button, Switch } from './azrty/ui.tsx';
import type { ClientRequest } from './hub.ts';
import { Select } from './parts.tsx';

export function Slider({
  label,
  value: now,
  min = 0,
  max = 100,
  onSet,
  className = '',
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onSet: (value: number) => void;
  className?: string;
}) {
  const [value, setValue] = useState(now);
  useEffect(() => setValue(now), [now]);
  const commit = () => value !== now && onSet(value);
  return (
    <input
      type="range"
      className={`slider ${className}`}
      aria-label={label}
      min={min}
      max={max}
      value={value}
      onChange={(e) => setValue(Number(e.target.value))}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  );
}

/** A colour well commits once, when it closes, and not for every shade on the way. */
function ColorWell({ label, value, onSet }: { label: string; value: string; onSet: (v: string) => void }) {
  const [now, setNow] = useState(value);
  useEffect(() => setNow(value), [value]);
  return (
    <input
      type="color"
      className="well"
      aria-label={label}
      title={label}
      value={now}
      onChange={(e) => setNow(e.target.value)}
      onBlur={() => now !== value && onSet(now)}
    />
  );
}

/** What a person can do with a point. Nothing is offered for a device that is unknown or read only. */
export function Controls({
  device,
  point,
  send,
  full,
  slide,
}: {
  device: Device;
  point: Point;
  send: (request: ClientRequest) => void;
  /** Also the finer things, such as colour. */
  full?: boolean;
  /** Only the slider, for a tile whose icon already switches it. */
  slide?: boolean;
}) {
  if (!device.canAct || device.doubt || !point.known) return null;
  const change = (set: Change) => send({ type: 'change', deviceId: device.id, point: point.ref, set });
  const { on, level, target, locked, mode, kelvin, color, volume, playing } = point.state;
  const name = point.powers ?? device.name;
  const toggle = typeof on === 'boolean' && (
    <Switch label={name} checked={on} onChange={(e) => change({ on: e.target.checked })} />
  );
  switch (point.kind) {
    case 'light':
    case 'switch':
    case 'fan':
      return (
        <span className="controls">
          {full && on && point.can?.color && (
            <ColorWell
              label={`${name} colour`}
              value={typeof color === 'string' ? color : '#ffffff'}
              onSet={(c) => change({ color: c })}
            />
          )}
          {full && on && point.can?.kelvin && (
            <Slider
              className="slider--warmth"
              label={`${name} from warm to cool`}
              value={typeof kelvin === 'number' ? kelvin : point.can.kelvin[0]}
              min={point.can.kelvin[0]}
              max={point.can.kelvin[1]}
              onSet={(k) => change({ kelvin: k })}
            />
          )}
          {point.kind !== 'switch' && on && typeof level === 'number' && (
            <Slider
              label={`${name} ${point.kind === 'fan' ? 'speed' : 'brightness'}`}
              value={level}
              onSet={(l) => change({ level: l })}
            />
          )}
          {!slide && toggle}
        </span>
      );
    case 'media':
      return (
        <span className="controls">
          {typeof volume === 'number' && (
            <Slider label={`${name} volume`} value={volume} onSet={(v) => change({ volume: v })} />
          )}
          {typeof playing === 'boolean' && (
            <Button
              size="sm"
              variant="secondary"
              icon={playing ? Pause : Play}
              aria-label={`${playing ? 'Pause' : 'Play'} ${name}`}
              onClick={() => change({ playing: !playing })}
            />
          )}
        </span>
      );
    case 'cover':
      return typeof level === 'number' ? (
        <Slider label={`${name} position`} value={level} onSet={(l) => change({ level: l })} />
      ) : null;
    case 'garage':
      return (
        <Button size="sm" variant="secondary" onClick={() => change({ level: level === 0 ? 100 : 0 })}>
          {level === 0 ? 'Open' : 'Close'}
        </Button>
      );
    case 'climate':
      return (
        <span className="controls">
          {full && point.can?.modes && typeof mode === 'string' && (
            <Select
              aria-label={`${name} mode`}
              value={mode}
              options={point.can.modes.map((m) => [m, m.replaceAll('_', ' ')])}
              onChange={(e) => change({ mode: e.target.value })}
            />
          )}
          {typeof target === 'number' && (
            <>
              <Button
                size="sm"
                variant="secondary"
                icon={Minus}
                aria-label={`${name} half a degree cooler`}
                onClick={() => change({ target: target - 0.5 })}
              />
              <Button
                size="sm"
                variant="secondary"
                icon={Plus}
                aria-label={`${name} half a degree warmer`}
                onClick={() => change({ target: target + 0.5 })}
              />
            </>
          )}
        </span>
      );
    case 'lock':
      return typeof locked === 'boolean' ? (
        <Button
          size="sm"
          variant="secondary"
          icon={locked ? LockOpen : Lock}
          onClick={() => change({ locked: !locked })}
        >
          {locked ? 'Unlock' : 'Lock'}
        </Button>
      ) : null;
    default:
      return null;
  }
}
