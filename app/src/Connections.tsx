import { useState } from 'react';
import type { Mode } from '../../hub/src/config.ts';
import { type ConnectionType, fill, service } from '../../hub/src/services.ts';
import type { ConnectionView, Tried } from '../../hub/src/types.ts';
import { Alert, Button } from './azrty/ui.tsx';
import type { Ready } from './hub.ts';
import { many } from './words.ts';
import { Field, Input, Modal, Problem, Select, useTask } from './parts.tsx';

export const MODES: [Mode, string][] = [
  ['watch', 'Only watch'],
  ['people', 'People may control'],
  ['all', 'People and the AI may control'],
];
export const MODE_HINT: Record<Mode, string> = {
  watch: 'Homehub reads and changes nothing. The AI and automations show what they would do.',
  people: 'You and your automations can change things. The AI only shows what it would do.',
  all: 'The AI acts by itself within its limits. It still asks about locks, garage doors and alarms.',
};

export type Start = Partial<ConnectionView> & { type: ConnectionType; name: string };

/** Asks what this kind of service needs, as services.ts describes it, and can try it before it is kept. */
export function ConnectionForm({
  hub,
  start,
  onClose,
  twice,
}: {
  hub: Ready;
  start: Start;
  onClose: () => void;
  /** The system that already brings in these devices. */
  twice?: string;
}) {
  const { type } = start;
  const info = service(type);
  const [name, setName] = useState(start.name);
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      info.fields.map((f) => {
        const old =
          f.key === 'address'
            ? start.address
            : f.key === 'user' || f.key === 'topic'
              ? start[f.key]
              : start.options?.[f.key];
        return [f.key, old ?? f.start ?? ''];
      }),
    ),
  );
  const [mode, setMode] = useState<Mode>(start.mode ?? 'watch');
  const [tried, setTried] = useState<Tried | null>(null);
  const [trying, setTrying] = useState(false);
  const task = useTask();
  const connection = { ...(start.id && { id: start.id }), type, name, mode, ...fill(type, values) };
  const gaps = info.fields.some(
    (f) => f.needed && !values[f.key]?.trim() && !(f.key === 'secret' && start.hasSecret),
  );
  const attempt = async () => {
    setTrying(true);
    setTried(null);
    await task.run(async () => setTried(await hub.ask<Tried>({ type: 'test-connection', connection })));
    setTrying(false);
  };
  const save = async () => {
    const { id } = await hub.ask<{ id: string }>({ type: 'save-connection', connection });
    onClose();
    if (!start.id) location.hash = `#/service/${id}`;
  };
  return (
    <Modal
      title={start.id ? `Change ${start.name}` : `Connect ${info.title}`}
      text={start.id ? undefined : info.before}
      onClose={onClose}
      onSubmit={() => task.run(save)}
      actions={
        <>
          {info.fields.length > 0 && (
            <Button variant="ghost" disabled={task.busy || gaps} onClick={attempt}>
              {trying ? 'Trying…' : 'Try it'}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy || gaps}>
            {task.busy && !trying ? 'Connecting…' : start.id ? 'Save' : 'Connect'}
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      {tried && (
        <Alert
          tone="good"
          title={
            tried.count ? `It works. I found ${many(tried.count, 'device')}` : 'It works, without devices yet'
          }
        >
          {[
            tried.devices.join(', ') + (tried.count > tried.devices.length ? ' and more' : ''),
            ...Object.entries(tried.facts).map(([k, v]) => `${k}: ${v}`),
          ]
            .filter(Boolean)
            .join('. ')}
        </Alert>
      )}
      {twice && (
        <Alert title={`${twice} already brings these in`}>
          You would see them twice. Connect it here, check that it works, then hide the ones from {twice}.
        </Alert>
      )}
      <Field label="Name">
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      {info.fields.map((f) => (
        <Field
          key={f.key}
          label={f.label}
          hint={
            f.key === 'secret' && start.hasSecret
              ? 'Leave empty to keep the one you have. A new address needs it again.'
              : f.hint
          }
        >
          <Input
            type={f.key === 'secret' ? 'password' : 'text'}
            autoComplete="off"
            placeholder={f.placeholder}
            value={values[f.key] ?? ''}
            onChange={(e) => {
              setValues({ ...values, [f.key]: e.target.value });
              setTried(null);
            }}
          />
        </Field>
      ))}
      {type !== 'virtual' && (
        <Field label="What Homehub may do" hint={MODE_HINT[mode]}>
          <Select value={mode} options={MODES} onChange={(e) => setMode(e.target.value as Mode)} />
        </Field>
      )}
    </Modal>
  );
}
