import { Lock, LockOpen, Minus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Change, Device, Point } from '../../hub/src/types.ts';
import { Button, Switch } from './azrty/ui.tsx';
import type { ClientRequest } from './hub.ts';

function Slider({ label, level, onSet }: { label: string; level: number; onSet: (level: number) => void }) {
  const [value, setValue] = useState(level);
  useEffect(() => setValue(level), [level]);
  const commit = () => value !== level && onSet(value);
  return (
    <input
      type="range"
      className="slider"
      aria-label={label}
      min={0}
      max={100}
      value={value}
      onChange={(e) => setValue(Number(e.target.value))}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
    />
  );
}

/** What a person can do with a point. Nothing is offered for a device that is unknown or read only. */
export function Controls({
  device,
  point,
  send,
}: {
  device: Device;
  point: Point;
  send: (request: ClientRequest) => void;
}) {
  if (!device.canAct || device.doubt || !point.known) return null;
  const change = (set: Change) => send({ type: 'change', deviceId: device.id, point: point.ref, set });
  const { on, level, target, locked } = point.state;
  const name = device.name;
  switch (point.kind) {
    case 'light':
    case 'switch':
    case 'media':
      return (
        <span className="controls">
          {point.kind === 'light' && on && typeof level === 'number' && (
            <Slider label={`${name} brightness`} level={level} onSet={(l) => change({ level: l })} />
          )}
          {typeof on === 'boolean' && (
            <Switch label={name} checked={on} onChange={(e) => change({ on: e.target.checked })} />
          )}
        </span>
      );
    case 'cover':
      return typeof level === 'number' ? (
        <Slider label={`${name} position`} level={level} onSet={(l) => change({ level: l })} />
      ) : null;
    case 'garage':
      return (
        <Button size="sm" variant="secondary" onClick={() => change({ level: level === 0 ? 100 : 0 })}>
          {level === 0 ? 'Open' : 'Close'}
        </Button>
      );
    case 'climate':
      return typeof target === 'number' ? (
        <span className="controls">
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
        </span>
      ) : null;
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
