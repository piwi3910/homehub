import { CircleCheck, CircleHelp, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ALWAYS_ASK, policyOf, SETTABLE } from '../../hub/src/kinds.ts';
import { automationText } from '../../hub/src/sentences.ts';
import type { Device, Point, Policy } from '../../hub/src/types.ts';
import { Alert, Badge, Button, EmptyState } from './azrty/ui.tsx';
import { Graph } from './Chart.tsx';
import { Controls } from './Controls.tsx';
import type { Ready } from './hub.ts';
import { Confirm, Field, Input, Modal, PageHead, Problem, Seg, Select, useTask } from './parts.tsx';
import { ago, moment, NO_ROOM, reading, whyUnknown } from './words.ts';

export const HOURS: [string, string][] = [
  ['6', '6 hours'],
  ['24', 'Day'],
  ['168', 'Week'],
  ['720', '30 days'],
];
const POLICIES: [Policy, string][] = [
  ['alone', 'May by itself'],
  ['ask', 'Must ask'],
  ['never', 'Never'],
];

export function roomOptions(hub: Ready): [string, string][] {
  const names = new Set([
    ...hub.setup.settings.rooms.map((r) => r.name),
    ...hub.house.devices.flatMap((d) => d.room ?? []),
  ]);
  return [['', NO_ROOM], ...[...names].sort().map((n): [string, string] => [n, n])];
}

function EditDevice({ hub, device, onClose }: { hub: Ready; device: Device; onClose: () => void }) {
  const [name, setName] = useState(device.name);
  const [room, setRoom] = useState(device.room ?? '');
  const [hidden, setHidden] = useState(device.hidden);
  const task = useTask();
  return (
    <Modal
      title="Change this device"
      text="This only changes Homehub. The device keeps its own name elsewhere."
      onClose={onClose}
      onSubmit={async () =>
        (await task.run(() =>
          hub.ask({
            type: 'save-device',
            id: device.id,
            name,
            // Leaving the room alone keeps following the source.
            ...(room !== (device.room ?? '') && { room: room || null }),
            hidden,
          }),
        )) && onClose()
      }
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy}>
            Save
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <Field
        label="Name"
        hint={device.sourceName !== name ? `Its own name is ${device.sourceName}` : undefined}
      >
        <Input
          value={name}
          maxLength={80}
          placeholder={device.sourceName}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Room">
        <Select value={room} options={roomOptions(hub)} onChange={(e) => setRoom(e.target.value)} />
      </Field>
      <label className="tick">
        <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
        Hide it from rooms, dashboards and the AI
      </label>
    </Modal>
  );
}

function EditPoint({
  hub,
  device,
  point,
  onClose,
}: {
  hub: Ready;
  device: Device;
  point: Point;
  onClose: () => void;
}) {
  const [name, setName] = useState(point.name);
  const [room, setRoom] = useState(point.room ?? '');
  const [hidden, setHidden] = useState(point.hidden ?? false);
  const [powers, setPowers] = useState(point.powers ?? '');
  const task = useTask();
  const save = () =>
    hub.ask({
      type: 'save-point',
      target: { deviceId: device.id, point: point.ref },
      ...(name !== point.name && { name }),
      ...(room !== (point.room ?? '') && { room: room || null }),
      ...(hidden !== (point.hidden ?? false) && { hidden }),
      ...(powers !== (point.powers ?? '') && { powers: powers || null }),
    });
  return (
    <Modal
      title={point.name}
      onClose={onClose}
      onSubmit={async () => (await task.run(save)) && onClose()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy}>
            Save
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <Field label="Name">
        <Input
          value={name}
          maxLength={80}
          placeholder={point.sourceName}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Room" hint="For a wall switch with buttons for several rooms.">
        <Select
          value={room}
          options={[['', `Same as the device (${device.room ?? NO_ROOM})`], ...roomOptions(hub).slice(1)]}
          onChange={(e) => setRoom(e.target.value)}
        />
      </Field>
      {point.kind === 'switch' && (
        <Field
          label="Light it switches"
          hint="Leave this empty for anything that is not a light. Two switches with the same light name count as one light."
        >
          <Input
            value={powers}
            maxLength={80}
            placeholder="Not a light"
            onChange={(e) => setPowers(e.target.value)}
          />
        </Field>
      )}
      <label className="tick">
        <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
        Hide it from rooms, dashboards and the AI
      </label>
    </Modal>
  );
}

const graphable = (point: Point) =>
  point.kind === 'climate' ||
  point.kind === 'cover' ||
  point.kind === 'garage' ||
  typeof point.state.value === 'number' ||
  [point.state.on, point.state.active, point.state.locked].some((v) => typeof v === 'boolean');

export function DevicePage({ hub, id, now }: { hub: Ready; id: string; now: number }) {
  const [edit, setEdit] = useState<'device' | 'forget' | Point | null>(null);
  const [hours, setHours] = useState('24');
  const [graph, setGraph] = useState<string | null>(null);
  const device = hub.house.devices.find((d) => d.id === id);
  if (!device)
    return <EmptyState icon={CircleHelp} title="This device is not here" text="It may have been removed." />;
  const { setup, house } = hub;
  const owner = setup.me.role === 'owner';
  const connection = setup.connections.find((c) => c.id === device.connection.adapter);
  const withGraph = device.points.filter(graphable);
  const shown = withGraph.find((p) => p.ref === graph) ?? withGraph[0];
  const own = connection?.type === 'virtual';
  const names = { house, scenes: setup.scenes, automations: setup.automations };
  const used = setup.automations.filter((a) => JSON.stringify(a).includes(device.id));
  const log = hub.activity.filter((a) => a.action?.deviceId === device.id).slice(0, 8);
  return (
    <>
      <PageHead
        title={device.name}
        text={`${device.room ?? NO_ROOM} · ${connection?.name ?? 'No connection'} · heard ${ago(device.heardAt, now)}`}
      >
        {owner && (device.doubt === 'gone' || own) && (
          <Button variant="ghost" icon={Trash2} onClick={() => setEdit('forget')}>
            Remove
          </Button>
        )}
        {owner && (
          <Button variant="secondary" icon={Pencil} onClick={() => setEdit('device')}>
            Change
          </Button>
        )}
      </PageHead>
      {device.doubt ? (
        <Alert tone="warn" title={whyUnknown(device.doubt, device.heardAt, now)}>
          I show no state for this device, because the last one I know may no longer be true.
        </Alert>
      ) : (
        !device.canAct && (
          <Alert title="Homehub only watches this device">
            {owner ? (
              <>
                You decide that for each connection, in{' '}
                <a className="more" href="#/settings/connections">
                  Settings
                </a>
                .
              </>
            ) : (
              'An owner of the home can change that.'
            )}
          </Alert>
        )
      )}
      <section className="az-card az-set-section block">
        <div className="az-set-section__head">
          <h2 className="az-set-section__title">What it has</h2>
        </div>
        <div className="az-set-section__body">
          {device.points.map((point) => (
            <div className="az-set-row pointrow" key={point.ref}>
              <span className="az-set-row__text">
                <span className="az-set-row__label">
                  {point.name} {point.hidden && <Badge>Hidden</Badge>}
                </span>
                <span className="az-set-row__desc">
                  {reading(point, device)}
                  {point.room && ` · ${point.room}`}
                  {point.powers && ` · switches ${point.powers}`}
                </span>
              </span>
              <span className="az-set-row__control">
                <Controls device={device} point={point} send={hub.send} full />
                {owner && SETTABLE[point.kind] && !ALWAYS_ASK.has(point.kind) && (
                  <span className="policy">
                    <small>The AI</small>
                    <Seg
                      label={`What the AI may do with ${point.name}`}
                      value={policyOf(point)}
                      options={POLICIES}
                      onChange={(policy) =>
                        hub.send({
                          type: 'save-point',
                          target: { deviceId: device.id, point: point.ref },
                          policy,
                        })
                      }
                    />
                  </span>
                )}
                {ALWAYS_ASK.has(point.kind) && <small>The AI always asks first</small>}
                {owner && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={Pencil}
                    aria-label={`Change ${point.name}`}
                    onClick={() => setEdit(point)}
                  />
                )}
              </span>
            </div>
          ))}
        </div>
      </section>
      {shown && (
        <section className="az-card panel block">
          <div className="panel__head">
            <h2 className="type-h2">History</h2>
            {withGraph.length > 1 && (
              <Select
                aria-label="What to show"
                value={shown.ref}
                options={withGraph.map((p) => [p.ref, p.name])}
                onChange={(e) => setGraph(e.target.value)}
              />
            )}
            <Seg label="How long" value={hours} options={HOURS} onChange={setHours} />
          </div>
          <Graph
            hub={hub}
            house={house}
            targets={[{ deviceId: device.id, point: shown.ref }]}
            hours={Number(hours)}
            label={`History of ${shown.name}`}
          />
        </section>
      )}
      <div className="halves block">
        <section className="az-card panel">
          <h2 className="type-h2">Automations with it</h2>
          {used.length ? (
            <ul className="unseen">
              {used.map((a) => (
                <li key={a.id}>
                  <a href={`#/automation/${a.id}`}>{a.name}</a>
                  <small>{automationText(a, names)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="quiet">None yet.</p>
          )}
        </section>
        <section className="az-card panel">
          <h2 className="type-h2">What happened to it</h2>
          {log.length ? (
            <ul className="unseen">
              {log.map((a) => (
                <li key={a.id}>
                  {a.did}
                  <small>
                    {moment(a.at)} · {a.why}
                  </small>
                </li>
              ))}
            </ul>
          ) : (
            <p className="quiet">
              <CircleCheck size={13} aria-hidden /> Nothing lately.
            </p>
          )}
        </section>
      </div>
      {edit === 'device' && <EditDevice hub={hub} device={device} onClose={() => setEdit(null)} />}
      {edit === 'forget' && (
        <Confirm
          title={`Remove ${device.name}?`}
          text="Homehub forgets it. Automations, scenes and dashboards that use it will show a gap."
          yes="Remove"
          onClose={() => setEdit(null)}
          run={async () => {
            await hub.ask({ type: 'forget-device', id: device.id });
            location.hash = '#/devices';
          }}
        />
      )}
      {typeof edit === 'object' && edit && (
        <EditPoint hub={hub} device={device} point={edit} onClose={() => setEdit(null)} />
      )}
    </>
  );
}
