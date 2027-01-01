import { useState } from 'react';
import type { Target, Test } from '../../hub/src/config.ts';
import { SETTABLE } from '../../hub/src/kinds.ts';
import { DAYS, findTarget } from '../../hub/src/sentences.ts';
import type { Change, HouseState, Point } from '../../hub/src/types.ts';
import { type Choice, Field, Input, NumberInput, Select, TargetSelect } from './parts.tsx';

/** One part of a point's state that a test can look at, and the words for it. */
interface Part {
  key: string;
  label: string;
  /** Fixed answers, or a number to compare. */
  answers?: [value: string, label: string][];
  unit?: string;
}

const YES_NO: Partial<Record<Point['kind'], [string, string]>> = {
  contact: ['open', 'closed'],
  motion: ['seeing movement', 'seeing no movement'],
  leak: ['wet', 'dry'],
};

export function partsOf(point: Point): Part[] {
  const onOff: Part = {
    key: 'on',
    label: 'Power',
    answers: [
      ['true', 'on'],
      ['false', 'off'],
    ],
  };
  const level: Part = { key: 'level', label: 'Level', unit: '%' };
  switch (point.kind) {
    case 'light':
    case 'fan':
      return point.state.level === undefined && point.kind === 'fan' ? [onOff] : [onOff, level];
    case 'switch':
      return [onOff];
    case 'lock':
      return [
        {
          key: 'locked',
          label: 'Lock',
          answers: [
            ['true', 'locked'],
            ['false', 'unlocked'],
          ],
        },
      ];
    case 'cover':
    case 'garage':
      return [{ ...level, label: 'How far open' }];
    case 'media':
      return [
        {
          key: 'playing',
          label: 'Player',
          answers: [
            ['true', 'playing'],
            ['false', 'not playing'],
          ],
        },
        { key: 'volume', label: 'Volume', unit: '%' },
      ];
    case 'climate':
      return [
        { key: 'current', label: 'Temperature', unit: '°C' },
        { key: 'target', label: 'Wanted temperature', unit: '°C' },
        ...(point.can?.modes
          ? [
              {
                key: 'mode',
                label: 'Mode',
                answers: point.can.modes.map((m): [string, string] => [m, m.replaceAll('_', ' ')]),
              },
            ]
          : []),
      ];
  }
  const words = YES_NO[point.kind];
  if (words || typeof point.state.active === 'boolean') {
    const [yes, no] = words ?? ['active', 'not active'];
    return [
      {
        key: 'active',
        label: 'State',
        answers: [
          ['true', yes],
          ['false', no],
        ],
      },
    ];
  }
  return [{ key: 'value', label: 'Value', unit: point.unit }];
}

/** A sensible first test, so a new trigger says something at once. */
export function firstTest(point: Point): Test {
  const [part] = partsOf(point);
  if (!part) return { key: 'value', is: '' };
  if (part.answers)
    return { key: part.key, is: part.answers[0]?.[0] === 'true' ? true : (part.answers[0]?.[0] ?? '') };
  const now = point.state[part.key];
  return typeof now === 'number' ? { key: part.key, above: now } : { key: part.key, is: String(now ?? '') };
}

export const testable = (point: Point) => point.kind !== 'button' && !point.hidden;

/** What state to look for: a device, the part of it, and the value. */
export function TestEditor({
  house,
  target,
  test,
  becomes,
  onChange,
}: {
  house: HouseState;
  target: Target;
  test: Test;
  /** For a trigger. A condition looks at how it is. */
  becomes: boolean;
  onChange: (target: Target, test: Test) => void;
}) {
  const point = findTarget(house, target)?.point;
  const parts = point ? partsOf(point) : [];
  const part = parts.find((p) => p.key === test.key) ?? parts[0];
  const text = part && !part.answers && (test.is !== undefined || typeof point?.state[part.key] === 'string');
  const how = test.below !== undefined ? 'below' : test.above !== undefined ? 'above' : 'is';
  const number = test.below ?? test.above;
  return (
    <div className="editor__line">
      <TargetSelect
        house={house}
        fits={testable}
        value={target}
        onChange={(c) => onChange(c.target, firstTest(c.point))}
      />
      {parts.length > 1 && (
        <Select
          aria-label="What to look at"
          value={part?.key}
          options={parts.map((p) => [p.key, p.label])}
          onChange={(e) => {
            const next = parts.find((p) => p.key === e.target.value);
            if (next && point)
              onChange(
                target,
                next.answers
                  ? {
                      key: next.key,
                      is: next.answers[0]?.[0] === 'true' ? true : (next.answers[0]?.[0] ?? ''),
                    }
                  : { key: next.key, above: Number(point.state[next.key]) || 0 },
              );
          }}
        />
      )}
      {part?.answers ? (
        <Select
          aria-label={becomes ? 'Becomes' : 'Is'}
          value={String(test.is)}
          options={part.answers.map(([v, l]) => [v, `${becomes ? 'becomes' : 'is'} ${l}`])}
          onChange={(e) => {
            const v = e.target.value;
            onChange(target, { key: part.key, is: v === 'true' ? true : v === 'false' ? false : v });
          }}
        />
      ) : text ? (
        <Input
          aria-label="Value"
          value={String(test.is ?? '')}
          onChange={(e) => onChange(target, { key: test.key, is: e.target.value })}
        />
      ) : (
        part && (
          <>
            <Select
              aria-label="Compare"
              value={how === 'is' ? 'above' : how}
              options={[
                ['above', becomes ? 'goes above' : 'is above'],
                ['below', becomes ? 'goes below' : 'is below'],
              ]}
              onChange={(e) => onChange(target, { key: part.key, [e.target.value]: number ?? 0 })}
            />
            <span className="unit">
              <NumberInput
                aria-label="Limit"
                value={number}
                onValue={(v) =>
                  onChange(target, { key: part.key, [how === 'below' ? 'below' : 'above']: v ?? 0 })
                }
              />
              {part.unit}
            </span>
          </>
        )
      )}
    </div>
  );
}

export const settable = (point: Point) => SETTABLE[point.kind] !== undefined && !point.hidden;

/** What a new action does, before anyone changes it. */
export function firstChange(point: Point): Change {
  switch (point.kind) {
    case 'climate':
      return { target: typeof point.state.target === 'number' ? point.state.target : 20 };
    case 'cover':
    case 'garage':
      return { level: 0 };
    case 'lock':
      return { locked: true };
    case 'media':
      return { playing: true };
    default:
      return { on: true };
  }
}

/** The current state as a change, to save a scene from how things are now. */
export function asChange(point: Point): Change {
  const { on, level, target, mode, kelvin, color, locked, volume, playing } = point.state;
  const keep = <K extends keyof Change>(key: K, value: unknown, type: string) =>
    typeof value === type ? { [key]: value } : {};
  switch (point.kind) {
    case 'light':
    case 'fan':
      return on === true
        ? {
            on: true,
            ...keep('level', level, 'number'),
            ...(typeof color === 'string'
              ? { color }
              : point.can?.kelvin
                ? keep('kelvin', kelvin, 'number')
                : {}),
          }
        : { on: false };
    case 'switch':
      return { on: on === true };
    case 'climate':
      return {
        ...keep('target', target, 'number'),
        ...(point.can?.modes ? keep('mode', mode, 'string') : {}),
      };
    case 'cover':
    case 'garage':
      return keep('level', level, 'number');
    case 'lock':
      return keep('locked', locked, 'boolean');
    case 'media':
      return { ...keep('playing', playing, 'boolean'), ...keep('volume', volume, 'number') };
    default:
      return {};
  }
}

/** What to do with one thing. */
export function ChangeEditor({
  house,
  target,
  set,
  onChange,
}: {
  house: HouseState;
  target: Target;
  set: Change;
  onChange: (target: Target, set: Change) => void;
}) {
  const point = findTarget(house, target)?.point;
  const put = (next: Change) => onChange(target, next);
  return (
    <div className="editor__line">
      <TargetSelect
        house={house}
        fits={settable}
        value={target}
        onChange={(c: Choice) => onChange(c.target, firstChange(c.point))}
      />
      {point && <ChangeFields point={point} set={set} onChange={put} />}
    </div>
  );
}

function ChangeFields({
  point,
  set,
  onChange,
}: {
  point: Point;
  set: Change;
  onChange: (set: Change) => void;
}) {
  const number = (
    key: 'level' | 'target' | 'volume',
    unit: string,
    min: number,
    max: number,
    label: string,
  ) => (
    <span className="unit">
      <NumberInput
        aria-label={label}
        min={min}
        max={max}
        value={set[key]}
        placeholder="Same"
        onValue={(v) => {
          const { [key]: _, ...rest } = set;
          onChange(v === undefined ? rest : { ...rest, [key]: v });
        }}
      />
      {unit}
    </span>
  );
  const pick = (label: string, value: string, options: [string, string][], to: (v: string) => Change) => (
    <Select
      aria-label={label}
      value={value}
      options={options}
      onChange={(e) => onChange(to(e.target.value))}
    />
  );
  const onOff: [string, string][] = [
    ['true', 'Turn on'],
    ['false', 'Turn off'],
  ];
  switch (point.kind) {
    case 'light':
    case 'fan': {
      const on = set.on !== false;
      const look = set.color ? 'color' : set.kelvin ? 'kelvin' : 'same';
      const { color: _c, kelvin: _k, ...plain } = set;
      return (
        <>
          {pick('What to do', String(on), onOff, (v) => ({ on: v === 'true' }))}
          {on && number('level', '%', 1, 100, 'Brightness')}
          {on &&
            (point.can?.color || point.can?.kelvin) &&
            pick(
              'Colour',
              look,
              [
                ['same', 'Same colour'],
                ...(point.can.kelvin ? [['kelvin', 'White'] as [string, string]] : []),
                ...(point.can.color ? [['color', 'Colour'] as [string, string]] : []),
              ],
              (v) =>
                v === 'color'
                  ? { ...plain, color: '#ff9040' }
                  : v === 'kelvin'
                    ? { ...plain, kelvin: point.can?.kelvin?.[0] ?? 2700 }
                    : plain,
            )}
          {on && set.color && (
            <input
              type="color"
              className="well"
              aria-label="Which colour"
              value={set.color}
              onChange={(e) => onChange({ ...set, color: e.target.value })}
            />
          )}
          {on && set.kelvin !== undefined && (
            <input
              type="range"
              className="slider slider--warmth"
              aria-label="From warm to cool"
              min={point.can?.kelvin?.[0]}
              max={point.can?.kelvin?.[1]}
              value={set.kelvin}
              onChange={(e) => onChange({ ...set, kelvin: Number(e.target.value) })}
            />
          )}
        </>
      );
    }
    case 'switch':
      return pick('What to do', String(set.on !== false), onOff, (v) => ({ on: v === 'true' }));
    case 'lock':
      return pick(
        'What to do',
        String(set.locked !== false),
        [
          ['true', 'Lock'],
          ['false', 'Unlock'],
        ],
        (v) => ({ locked: v === 'true' }),
      );
    case 'cover':
    case 'garage':
      return number('level', '% open', 0, 100, 'How far open');
    case 'climate':
      return (
        <>
          {number('target', '°C', 5, 30, 'Temperature')}
          {point.can?.modes &&
            pick(
              'Mode',
              set.mode ?? '',
              [
                ['', 'Same mode'],
                ...point.can.modes.map((m): [string, string] => [m, m.replaceAll('_', ' ')]),
              ],
              (v) => {
                const { mode: _, ...rest } = set;
                return v ? { ...rest, mode: v } : rest;
              },
            )}
        </>
      );
    case 'media':
      return (
        <>
          {pick(
            'What to do',
            set.playing === undefined ? '' : String(set.playing),
            [
              ['true', 'Play'],
              ['false', 'Pause'],
              ['', 'Only the volume'],
            ],
            (v) => {
              const { playing: _, ...rest } = set;
              return v === '' ? { volume: 30, ...rest } : { ...rest, playing: v === 'true' };
            },
          )}
          {number('volume', '% volume', 0, 100, 'Volume')}
        </>
      );
    default:
      return null;
  }
}

/** Every day, unless some are chosen. */
export function DaysEditor({
  days,
  onChange,
}: {
  days: number[] | undefined;
  onChange: (days: number[] | undefined) => void;
}) {
  const chosen = days?.length ? days : [0, 1, 2, 3, 4, 5, 6];
  return (
    <fieldset className="az-seg" aria-label="Days">
      {[1, 2, 3, 4, 5, 6, 0].map((day) => {
        const on = chosen.includes(day);
        return (
          <button
            key={day}
            type="button"
            className={`az-seg__item${on ? ' az-seg__item--active' : ''}`}
            aria-pressed={on}
            aria-label={DAYS[day]}
            onClick={() => {
              const next = on ? chosen.filter((d) => d !== day) : [...chosen, day];
              onChange(next.length === 0 || next.length === 7 ? undefined : next.sort());
            }}
          >
            {DAYS[day]?.slice(0, 2)}
          </button>
        );
      })}
    </fieldset>
  );
}

/** One line that asks the AI for a draft. */
export function Wish({
  label,
  placeholder,
  busy,
  off,
  onAsk,
}: {
  label: string;
  placeholder: string;
  busy: boolean;
  off: boolean;
  onAsk: (wish: string) => void;
}) {
  const [text, setText] = useState('');
  return (
    <div className="wish">
      <Field label={label} hint={off ? 'Connect a local model in Settings to use this.' : undefined}>
        <textarea
          className="az-input az-textarea"
          rows={2}
          maxLength={1000}
          placeholder={placeholder}
          value={text}
          disabled={off || busy}
          onChange={(e) => setText(e.target.value)}
        />
      </Field>
      <button
        type="button"
        className="az-btn az-btn--secondary"
        disabled={off || busy || !text.trim()}
        onClick={() => onAsk(text.trim())}
      >
        {busy ? 'Thinking…' : 'Draft it'}
      </button>
    </div>
  );
}
