import {
  Battery,
  Cable,
  CircleArrowUp,
  Download,
  Link2,
  Link2Off,
  LoaderCircle,
  Map as MapIcon,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Signal,
  Stethoscope,
  Trash2,
  Waypoints,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import type { ZigbeeAction } from '../../hub/src/adapters/zigbee-bridge.ts';
import type { ZigbeeDeviceView, ZigbeeView } from '../../hub/src/types.ts';
import { Alert, Badge, Button, EmptyState, Switch } from './azrty/ui.tsx';
import type { Ready } from './hub.ts';
import {
  Confirm,
  Field,
  IconButton,
  Input,
  Modal,
  NumberInput,
  PageHead,
  Problem,
  Select,
  useTask,
} from './parts.tsx';
import { changedOnly, type Schema, SchemaFields, words } from './SchemaForm.tsx';
import { ago } from './words.ts';
import { ZigbeeMapView } from './ZigbeeMap.tsx';

export interface Zigbee {
  view: ZigbeeView | null;
  error: string | null;
  act: <T = unknown>(action: ZigbeeAction) => Promise<T>;
  refresh: () => void;
}

/** What Zigbee2MQTT says about itself, kept fresh while the page is open. */
export function useZigbee(hub: Ready, connection: string | null): Zigbee {
  const [view, setView] = useState<ZigbeeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ask } = hub;
  const refresh = useCallback(() => {
    if (!connection) return;
    ask<ZigbeeView>({ type: 'zigbee', connection }).then(
      (v) => {
        setView(v);
        setError(null);
      },
      (e: Error) => setError(e.message),
    );
  }, [ask, connection]);
  useEffect(() => {
    setView(null);
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [refresh]);
  const act = useCallback(
    async <T,>(action: ZigbeeAction): Promise<T> => {
      if (!connection) throw new Error('There is no Zigbee here');
      try {
        return await ask<T>({ type: 'zigbee-do', connection, action });
      } finally {
        refresh();
      }
    },
    [ask, connection, refresh],
  );
  return { view, error, act, refresh };
}

export const WatchOnly = ({ view, id }: { view: ZigbeeView; id: string }) =>
  view.canChange ? null : (
    <Alert title="Homehub only watches this service">
      You can read everything here. To change it, let people control this service on its{' '}
      <a className="more" href={`#/service/${id}`}>
        Overview
      </a>
      .
    </Alert>
  );

const TYPE = { router: 'Passes messages on', end: 'Ends here', coordinator: 'The radio' };
const strength = (n: number | null) =>
  n === null ? 'neutral' : n < 40 ? 'bad' : n < 90 ? 'warn' : ('good' as const);

// --- Devices -----------------------------------------------------------------------------------------

export function ZigbeeDevices({
  z,
  view,
  id,
  now,
}: {
  z: Zigbee;
  view: ZigbeeView;
  id: string;
  now: number;
}) {
  const [text, setText] = useState('');
  const [sort, setSort] = useState('name');
  const wanted = text.trim().toLowerCase();
  const key = (d: ZigbeeDeviceView): string | number =>
    sort === 'signal'
      ? (d.signal ?? 999)
      : sort === 'battery'
        ? (d.battery ?? 999)
        : sort === 'heard'
          ? (d.heardAt ?? '')
          : d.name.toLowerCase();
  const devices = view.devices
    .filter((d) => `${d.name} ${d.vendor} ${d.model} ${d.ref}`.toLowerCase().includes(wanted))
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return (
    <>
      <div className="filters">
        <span className="az-input-wrap az-input-wrap--icon">
          <Search size={15} className="az-icon" aria-hidden />
          <input
            className="az-input"
            type="search"
            aria-label="Find a Zigbee device"
            placeholder="Find by name, maker, model or address"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </span>
        <Select
          aria-label="Order"
          value={sort}
          options={[
            ['name', 'By name'],
            ['signal', 'Weakest signal first'],
            ['battery', 'Lowest battery first'],
            ['heard', 'Longest silent first'],
          ]}
          onChange={(e) => setSort(e.target.value)}
        />
        {view.canChange && (
          <a className="az-btn az-btn--primary" href="#/add">
            <Plus size={15} aria-hidden /> Add a device
          </a>
        )}
      </div>
      <Problem error={z.error} />
      {devices.length ? (
        <div className="az-table-wrap">
          <table className="az-table dense">
            <thead>
              <tr>
                <th>Device</th>
                <th>Model</th>
                <th>Signal</th>
                <th>Battery</th>
                <th>Firmware</th>
                <th>Last heard</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.ref}>
                  <td className="az-table__primary">
                    <a href={`#/service/${id}/devices/${d.ref}`}>{d.name}</a>
                    <small>{TYPE[d.type]}</small>
                  </td>
                  <td>
                    {d.vendor} {d.model}
                    {!d.supported && <Badge tone="warn">Not supported</Badge>}
                  </td>
                  <td>
                    <Badge tone={strength(d.signal)} icon={Signal}>
                      {d.signal ?? 'Unknown'}
                    </Badge>
                  </td>
                  <td>
                    {d.battery === null ? (
                      <small>{/battery/i.test(d.power ?? '') ? 'Unknown' : 'Mains'}</small>
                    ) : (
                      <Badge
                        tone={d.battery <= 15 ? 'bad' : d.battery <= 30 ? 'warn' : 'good'}
                        icon={Battery}
                      >
                        {d.battery}%
                      </Badge>
                    )}
                  </td>
                  <td>{d.update ? <UpdateState device={d} /> : <small>{d.firmware ?? 'Fixed'}</small>}</td>
                  <td>{d.heardAt ? ago(d.heardAt, now) : <small>Not since the start</small>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={Waypoints} title="No Zigbee devices match" text="Try another search." />
      )}
    </>
  );
}

function UpdateState({ device }: { device: ZigbeeDeviceView }) {
  const { update } = device;
  if (!update) return null;
  switch (update.state) {
    case 'available':
      return (
        <Badge tone="info" icon={CircleArrowUp}>
          Update ready
        </Badge>
      );
    case 'updating':
      return (
        <Badge tone="info" icon={LoaderCircle}>
          {update.progress ?? 0}%{update.remaining ? `, ${Math.ceil(update.remaining / 60)} min left` : ''}
        </Badge>
      );
    case 'scheduled':
      return <Badge tone="info">Planned</Badge>;
    case 'idle':
      return <small>Up to date</small>;
    default:
      return <small>Not checked</small>;
  }
}

/** One button for one piece of work, with its own result. */
function Work({
  label,
  text,
  icon,
  danger,
  disabled,
  run,
}: {
  label: string;
  text: string;
  icon: typeof Wrench;
  danger?: boolean;
  disabled?: boolean;
  run: () => Promise<ReactNode>;
}) {
  const task = useTask();
  const [done, setDone] = useState<ReactNode>(null);
  return (
    <div className="az-set-row">
      <span className="az-set-row__text">
        <span className="az-set-row__label">{label}</span>
        <span className="az-set-row__desc">{done ?? text}</span>
        <Problem error={task.error} />
      </span>
      <span className="az-set-row__control">
        <Button
          size="sm"
          variant={danger ? 'danger' : 'secondary'}
          icon={task.busy ? LoaderCircle : icon}
          disabled={disabled || task.busy}
          onClick={() =>
            task.run(async () => {
              setDone(null);
              setDone(await run());
            })
          }
        >
          {task.busy ? 'Working…' : label}
        </Button>
      </span>
    </div>
  );
}

export function ZigbeeDevicePage({
  hub,
  z,
  view,
  id,
  at,
  now,
}: {
  hub: Ready;
  z: Zigbee;
  view: ZigbeeView;
  id: string;
  at: string;
  now: number;
}) {
  const [edit, setEdit] = useState<'name' | 'remove' | 'link' | null>(null);
  const [options, setOptions] = useState<Record<string, unknown>>({});
  const saving = useTask();
  const device = view.devices.find((d) => d.ref === at);
  if (!device)
    return (
      <EmptyState
        icon={Waypoints}
        title="This device left the network"
        text="Pair it again to get it back."
      />
    );
  const own = hub.house.devices.find(
    (d) => d.connection.adapter === id && d.connection.ref === device.source,
  );
  const off = !view.canChange;
  const value = (key: string) => (key in options ? options[key] : device.options[key]);
  const groups = view.groups.filter((g) => g.members.includes(device.ref));
  return (
    <>
      <PageHead
        title={device.name}
        text={[device.vendor, device.model, device.about].filter(Boolean).join(' · ')}
      >
        {own && (
          <a className="az-btn az-btn--secondary" href={`#/device/${own.id}`}>
            Open in Homehub
          </a>
        )}
        <Button variant="secondary" icon={Pencil} disabled={off} onClick={() => setEdit('name')}>
          Rename
        </Button>
      </PageHead>
      <section className="az-card panel">
        <dl className="facts">
          <div>
            <dt>Signal</dt>
            <dd>{device.signal === null ? 'Unknown' : `${device.signal} of 255`}</dd>
          </div>
          <div>
            <dt>Battery</dt>
            <dd>{device.battery === null ? 'None known' : `${device.battery}%`}</dd>
          </div>
          <div>
            <dt>Role</dt>
            <dd>{TYPE[device.type]}</dd>
          </div>
          <div>
            <dt>Last heard</dt>
            <dd>{device.heardAt ? ago(device.heardAt, now) : 'Not since the start'}</dd>
          </div>
          <div>
            <dt>Messages a minute</dt>
            <dd>{device.messagesPerMinute === null ? 'Unknown' : device.messagesPerMinute.toFixed(1)}</dd>
          </div>
          <div>
            <dt>Left the network</dt>
            <dd>{device.left === null ? 'Unknown' : `${device.left} times`}</dd>
          </div>
          <div>
            <dt>Firmware</dt>
            <dd>{device.firmware ?? 'Unknown'}</dd>
          </div>
          <div>
            <dt>Address</dt>
            <dd>
              <code>{device.ref}</code>
            </dd>
          </div>
        </dl>
      </section>
      {device.canLink && (
        <section className="az-card az-set-section block">
          <div className="az-set-section__head">
            <h2 className="az-set-section__title">Direct links</h2>
            <p className="az-set-section__desc">
              This device can control others directly. A link keeps working when Homehub and Zigbee2MQTT are
              off.
            </p>
          </div>
          <div className="az-set-section__body">
            {device.links.map((l) => (
              <div className="az-set-row" key={JSON.stringify(l.to)}>
                <span className="az-set-row__text">
                  <span className="az-set-row__label">
                    <Link2 size={14} aria-hidden /> {l.name}
                  </span>
                  <span className="az-set-row__desc">{l.clusters.map((c) => words(c)).join(', ')}</span>
                </span>
                <span className="az-set-row__control">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={Link2Off}
                    disabled={off || saving.busy}
                    onClick={() =>
                      saving.run(() => z.act({ do: 'link', from: device.ref, to: l.to, on: false }))
                    }
                  >
                    Unlink
                  </Button>
                </span>
              </div>
            ))}
            {!device.links.length && <p className="quiet">It controls nothing directly yet.</p>}
          </div>
          <div className="az-set-section__foot">
            <Button size="sm" variant="secondary" icon={Plus} disabled={off} onClick={() => setEdit('link')}>
              Link to a device or group
            </Button>
          </div>
        </section>
      )}
      <Problem error={saving.error} />
      {device.choices.length > 0 && (
        <section className="az-card az-set-section block">
          <div className="az-set-section__head">
            <h2 className="az-set-section__title">Its settings</h2>
          </div>
          <div className="az-set-section__body">
            {device.choices.map((c) => {
              const now_ = value(c.key);
              const set = (v: unknown) => setOptions({ ...options, [c.key]: v });
              return (
                <div className="az-set-row" key={c.key}>
                  <span className="az-set-row__text">
                    <span className="az-set-row__label">{c.label}</span>
                    {c.about && <span className="az-set-row__desc">{c.about}</span>}
                  </span>
                  <span className="az-set-row__control">
                    {c.type === 'binary' ? (
                      <Switch
                        label={c.label}
                        disabled={off}
                        checked={now_ === true}
                        onChange={(e) => set(e.target.checked)}
                      />
                    ) : c.values ? (
                      <Select
                        aria-label={c.label}
                        disabled={off}
                        value={String(now_ ?? '')}
                        options={[
                          ['', 'As it comes'],
                          ...c.values.map((v): [string, string] => [v, words(v)]),
                        ]}
                        onChange={(e) => set(e.target.value || null)}
                      />
                    ) : c.type === 'numeric' ? (
                      <span className="unit">
                        <NumberInput
                          aria-label={c.label}
                          disabled={off}
                          min={c.min}
                          max={c.max}
                          placeholder="As it comes"
                          value={typeof now_ === 'number' ? now_ : undefined}
                          onValue={(v) => set(v ?? null)}
                        />
                        {c.unit}
                      </span>
                    ) : (
                      <code>{now_ === undefined ? 'Not set' : JSON.stringify(now_)}</code>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="az-set-section__foot">
            <Button
              size="sm"
              disabled={off || saving.busy || !Object.keys(options).length}
              onClick={() =>
                saving.run(async () => {
                  await z.act({ do: 'options', ref: device.ref, options });
                  setOptions({});
                })
              }
            >
              Save
            </Button>
          </div>
        </section>
      )}
      <section className="az-card az-set-section block">
        <div className="az-set-section__head">
          <h2 className="az-set-section__title">Maintenance</h2>
          {groups.length > 0 && (
            <p className="az-set-section__desc">In the groups {groups.map((g) => g.name).join(', ')}.</p>
          )}
        </div>
        <div className="az-set-section__body">
          {device.update && <UpdateWork z={z} device={device} off={off} />}
          <Work
            label="Set up again"
            text="Tells the device once more what to report. Helps when values stop coming."
            icon={Wrench}
            disabled={off}
            run={async () => {
              await z.act({ do: 'configure', ref: device.ref });
              return 'Done. It reports again from now on.';
            }}
          />
          <Work
            label="Learn it again"
            text="Asks the device what it can do. Press a button on it first when it runs on a battery."
            icon={RefreshCw}
            disabled={off}
            run={async () => {
              await z.act({ do: 'interview', ref: device.ref });
              return 'Done. Everything it can do is known.';
            }}
          />
          <div className="az-set-row">
            <span className="az-set-row__text">
              <span className="az-set-row__label">Remove from the network</span>
              <span className="az-set-row__desc">You must pair it again to get it back.</span>
            </span>
            <span className="az-set-row__control">
              <Button
                size="sm"
                variant="danger"
                icon={Trash2}
                disabled={off}
                onClick={() => setEdit('remove')}
              >
                Remove
              </Button>
            </span>
          </div>
        </div>
      </section>
      {edit === 'name' && (
        <NameForm
          title={`Rename ${device.name}`}
          text="This name is used by Zigbee2MQTT and everything that listens to it. To only change it in Homehub, open the device there."
          start={device.name}
          onClose={() => setEdit(null)}
          save={(name) => z.act({ do: 'rename', ref: device.ref, name })}
        />
      )}
      {edit === 'link' && <LinkForm z={z} view={view} device={device} onClose={() => setEdit(null)} />}
      {edit === 'remove' && (
        <RemoveForm z={z} device={device} onClose={() => setEdit(null)} back={`#/service/${id}/devices`} />
      )}
    </>
  );
}

function UpdateWork({ z, device, off }: { z: Zigbee; device: ZigbeeDeviceView; off: boolean }) {
  const { update } = device;
  if (!update) return null;
  if (update.state === 'updating')
    return (
      <div className="az-set-row">
        <span className="az-set-row__text">
          <span className="az-set-row__label">New firmware</span>
          <UpdateState device={device} />
        </span>
        <progress max={100} value={update.progress ?? 0} />
      </div>
    );
  if (update.state === 'available')
    return (
      <Work
        label="Update"
        text={`From ${update.installed ?? '?'} to ${update.latest ?? '?'}. This takes 10 minutes to two hours and keeps the network busy. A lamp can switch on when it is done.`}
        icon={CircleArrowUp}
        disabled={off}
        run={async () => {
          await z.act({ do: 'update', ref: device.ref });
          return 'Started. Keep the device powered.';
        }}
      />
    );
  return (
    <Work
      label="Look for new firmware"
      text={update.state === 'idle' ? 'It was up to date at the last check.' : 'Not checked yet.'}
      icon={CircleArrowUp}
      disabled={off}
      run={async () => {
        const r = await z.act<{ update_available?: boolean }>({ do: 'update-check', ref: device.ref });
        return r.update_available ? 'There is new firmware.' : 'It is up to date.';
      }}
    />
  );
}

function NameForm({
  title,
  text,
  start,
  save,
  onClose,
}: {
  title: string;
  text?: string;
  start: string;
  save: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(start);
  const task = useTask();
  return (
    <Modal
      title={title}
      text={text}
      onClose={onClose}
      onSubmit={async () => (await task.run(() => save(name.trim()))) && onClose()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy || !name.trim() || name.trim() === start}>
            Save
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <Field label="Name">
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Modal>
  );
}

function LinkForm({
  z,
  view,
  device,
  onClose,
}: {
  z: Zigbee;
  view: ZigbeeView;
  device: ZigbeeDeviceView;
  onClose: () => void;
}) {
  const others = view.devices.filter((d) => d.ref !== device.ref && d.type === 'router');
  const [to, setTo] = useState('');
  const task = useTask();
  const save = () => {
    const [kind, value = ''] = to.split('|');
    return z.act({
      do: 'link',
      from: device.ref,
      to: kind === 'group' ? { group: Number(value) } : { ref: value },
      on: true,
    });
  };
  return (
    <Modal
      title={`Link ${device.name}`}
      text="Wake the device first, by pressing one of its buttons, when it runs on a battery."
      onClose={onClose}
      onSubmit={async () => (await task.run(save)) && onClose()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy || !to}>
            {task.busy ? 'Linking…' : 'Link'}
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <Field label="Let it control">
        <Select
          value={to}
          options={[
            ['', 'Choose'],
            ...view.groups.map((g): [string, string] => [`group|${g.id}`, `Group: ${g.name}`]),
            ...others.map((d): [string, string] => [`ref|${d.ref}`, d.name]),
          ]}
          onChange={(e) => setTo(e.target.value)}
        />
      </Field>
    </Modal>
  );
}

function RemoveForm({
  z,
  device,
  back,
  onClose,
}: {
  z: Zigbee;
  device: ZigbeeDeviceView;
  back: string;
  onClose: () => void;
}) {
  const [force, setForce] = useState(false);
  const [block, setBlock] = useState(false);
  const task = useTask();
  return (
    <Modal
      title={`Remove ${device.name}?`}
      text="It leaves the Zigbee network. Automations and links with it stop working."
      onClose={onClose}
      onSubmit={async () => {
        if (await task.run(() => z.act({ do: 'remove', ref: device.ref, force, block }))) {
          onClose();
          location.hash = back;
        }
      }}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={task.busy}>
            Remove
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <label className="tick">
        <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
        Also when it does not answer, for a broken or lost device
      </label>
      <label className="tick">
        <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} />
        Do not let it join again
      </label>
    </Modal>
  );
}

// --- Groups ------------------------------------------------------------------------------------------

export function ZigbeeGroups({ z, view }: { z: Zigbee; view: ZigbeeView }) {
  const [edit, setEdit] = useState<{ id: number; name: string } | 'new' | null>(null);
  const [remove, setRemove] = useState<{ id: number; name: string } | null>(null);
  const task = useTask();
  const off = !view.canChange;
  const name = (ref: string) => view.devices.find((d) => d.ref === ref)?.name ?? ref;
  return (
    <>
      <div className="pagehead">
        <p className="lead">
          Lamps in a group switch at the same moment with one message, and a remote can control a whole group.
        </p>
        <Button icon={Plus} disabled={off} onClick={() => setEdit('new')}>
          New group
        </Button>
      </div>
      <Problem error={task.error} />
      {view.groups.length ? (
        <div className="roomgrid">
          {view.groups.map((g) => (
            <section key={g.id} className="az-card roomcard">
              <header className="roomcard__head">
                <strong>
                  {g.name} <small>number {g.id}</small>
                </strong>
                <span className="signs">
                  <IconButton
                    icon={Pencil}
                    label={`Rename ${g.name}`}
                    disabled={off}
                    onClick={() => setEdit(g)}
                  />
                  <IconButton
                    icon={Trash2}
                    label={`Remove ${g.name}`}
                    disabled={off}
                    onClick={() => setRemove(g)}
                  />
                </span>
              </header>
              <ul className="lines">
                {g.members.map((m) => (
                  <li key={m}>
                    <span>{name(m)}</span>
                    <IconButton
                      icon={Minus}
                      label={`Take ${name(m)} out of ${g.name}`}
                      disabled={off || task.busy}
                      onClick={() =>
                        task.run(() => z.act({ do: 'group-member', group: g.id, ref: m, on: false }))
                      }
                    />
                  </li>
                ))}
                {!g.members.length && <li className="quiet">Nothing in it yet.</li>}
              </ul>
              <Select
                aria-label={`Add to ${g.name}`}
                value=""
                disabled={off || task.busy}
                options={[
                  ['', 'Add a device'],
                  ...view.devices
                    .filter((d) => d.type === 'router' && !g.members.includes(d.ref))
                    .map((d): [string, string] => [d.ref, d.name]),
                ]}
                onChange={(e) => {
                  const ref = e.target.value;
                  if (ref) task.run(() => z.act({ do: 'group-member', group: g.id, ref, on: true }));
                }}
              />
            </section>
          ))}
        </div>
      ) : (
        <EmptyState icon={Cable} title="No groups yet" text="Make one for lamps that always go together." />
      )}
      {edit && (
        <NameForm
          title={edit === 'new' ? 'New group' : `Rename ${edit.name}`}
          start={edit === 'new' ? '' : edit.name}
          onClose={() => setEdit(null)}
          save={(n) =>
            z.act(
              edit === 'new' ? { do: 'group-add', name: n } : { do: 'group-rename', group: edit.id, name: n },
            )
          }
        />
      )}
      {remove && (
        <Confirm
          title={`Remove the group ${remove.name}?`}
          text="Its devices stay. Remotes linked to this group no longer control it."
          yes="Remove"
          run={() => z.act({ do: 'group-remove', group: remove.id })}
          onClose={() => setRemove(null)}
        />
      )}
    </>
  );
}

// --- Map ---------------------------------------------------------------------------------------------

export function ZigbeeMapTab({ z, view, id, now }: { z: Zigbee; view: ZigbeeView; id: string; now: number }) {
  const task = useTask();
  const make = () => task.run(() => z.act({ do: 'map' }));
  return (
    <>
      <div className="pagehead">
        <p className="lead">
          {view.map
            ? `Made ${ago(view.map.at, now)}. A full line is the way messages take, a dotted one is a neighbour in reach. Point at a device to see its links.`
            : 'The map shows which way messages travel, and where the network is weak.'}
        </p>
        <Button
          icon={task.busy ? LoaderCircle : MapIcon}
          disabled={!view.canChange || task.busy}
          onClick={make}
        >
          {task.busy ? 'Asking every device…' : view.map ? 'Make a new map' : 'Make the map'}
        </Button>
      </div>
      <Problem error={task.error} />
      {view.map ? (
        <div className="az-card zmapcard">
          <ZigbeeMapView
            map={view.map}
            onOpen={(ref) => (location.hash = `#/service/${id}/devices/${ref}`)}
          />
          <p className="legend">
            <span className="ink hue-mint">Strong</span>
            <span className="ink hue-amber">Fair, under 90</span>
            <span className="ink hue-red">Weak, under 40</span>
          </p>
        </div>
      ) : (
        <EmptyState
          icon={MapIcon}
          title="No map yet"
          text="Making one asks every device for its neighbours. That takes up to three minutes, and the network answers slower meanwhile."
        />
      )}
    </>
  );
}

// --- Updates -----------------------------------------------------------------------------------------

export function ZigbeeUpdates({ z, view, id }: { z: Zigbee; view: ZigbeeView; id: string }) {
  const all = view.devices.filter((d) => d.update);
  const task = useTask();
  const [progress, setProgress] = useState<string | null>(null);
  const rank = (d: ZigbeeDeviceView) =>
    ['updating', 'scheduled', 'available'].indexOf(d.update?.state ?? '') + 1 || 9;
  /** One after the other. All at once would fill the network with questions. */
  const checkAll = () =>
    task.run(async () => {
      const silent: string[] = [];
      for (const [i, d] of all.entries()) {
        setProgress(`Checking ${i + 1} of ${all.length}: ${d.name}`);
        await z.act({ do: 'update-check', ref: d.ref }).catch(() => silent.push(d.name));
      }
      setProgress(silent.length ? `No answer from ${silent.join(', ')}.` : 'All checked.');
    });
  return (
    <>
      <div className="pagehead">
        <p className="lead">
          {progress ?? 'New firmware fixes problems and can add abilities. Update one device at a time.'}
        </p>
        <Button
          variant="secondary"
          icon={RefreshCw}
          disabled={!view.canChange || task.busy || !all.length}
          onClick={checkAll}
        >
          Check all
        </Button>
      </div>
      <section className="az-card az-set-section">
        <div className="az-set-section__body">
          {all
            .toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
            .map((d) => (
              <div key={d.ref} className="updaterow">
                <a href={`#/service/${id}/devices/${d.ref}`}>{d.name}</a>
                <UpdateWork z={z} device={d} off={!view.canChange} />
              </div>
            ))}
          {!all.length && <p className="quiet">None of these devices can be updated this way.</p>}
        </div>
      </section>
    </>
  );
}

// --- Settings ----------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;

export function ZigbeeSettings({
  hub,
  z,
  view,
  id,
}: {
  hub: Ready;
  z: Zigbee;
  view: ZigbeeView;
  id: string;
}) {
  const [loaded, setLoaded] = useState<{ config: Obj; schema: Schema; locked: string[] } | null>(null);
  const [work, setWork] = useState<Obj | null>(null);
  const [find, setFind] = useState('');
  const [restarting, setRestarting] = useState(false);
  const task = useTask();
  const { run } = task;
  const { ask } = hub;
  const load = useCallback(
    () =>
      run(async () => {
        setLoaded(await ask({ type: 'zigbee-settings', connection: id }));
        setWork(null);
      }),
    [run, ask, id],
  );
  useEffect(() => {
    load();
  }, [load]);
  if (!loaded) return <Problem error={task.error} />;
  const value = work ?? loaded.config;
  const changes = changedOnly(loaded.config, value);
  const many = Object.keys(changes).length > 0;
  return (
    <>
      {view.restartRequired && (
        <Alert
          tone="warn"
          title="Some settings only count after a restart"
          action={
            <Button size="sm" disabled={!view.canChange} icon={RotateCw} onClick={() => setRestarting(true)}>
              Restart Zigbee2MQTT
            </Button>
          }
        />
      )}
      <div className="filters stickybar">
        <span className="az-input-wrap az-input-wrap--icon">
          <Search size={15} className="az-icon" aria-hidden />
          <input
            className="az-input"
            type="search"
            aria-label="Find a setting"
            placeholder="Find a setting"
            value={find}
            onChange={(e) => setFind(e.target.value)}
          />
        </span>
        <Button variant="secondary" disabled={!many} onClick={() => setWork(null)}>
          Undo changes
        </Button>
        <Button
          disabled={!many || task.busy || !view.canChange}
          onClick={async () => {
            if (await run(() => z.act({ do: 'settings', options: changes }))) setTimeout(load, 500);
          }}
        >
          Save
        </Button>
      </div>
      <Problem error={task.error} />
      <p className="quiet block">
        These are all settings of Zigbee2MQTT. Those with a lock could cut Homehub off or make you pair every
        device again, so change them in Zigbee2MQTT itself. Secrets never show here.
      </p>
      <div className="stack">
        <SchemaFields
          schema={loaded.schema}
          value={value}
          onChange={setWork}
          locked={loaded.locked}
          disabled={!view.canChange}
          find={find}
        />
      </div>
      {restarting && <Restart z={z} onClose={() => setRestarting(false)} />}
    </>
  );
}

const Restart = ({ z, onClose }: { z: Zigbee; onClose: () => void }) => (
  <Confirm
    title="Restart Zigbee2MQTT?"
    text="Zigbee devices do not answer for about a minute. Direct links between devices keep working."
    yes="Restart"
    run={() => z.act({ do: 'restart' })}
    onClose={onClose}
  />
);

/** What someone does with the whole network, on the service's first page. */
export function ZigbeeCare({ z, view }: { z: Zigbee; view: ZigbeeView }) {
  const [restarting, setRestarting] = useState(false);
  const off = !view.canChange;
  return (
    <section className="az-card az-set-section block">
      <div className="az-set-section__head">
        <h2 className="az-set-section__title">Look after it</h2>
      </div>
      <div className="az-set-section__body">
        <Work
          label="Check it"
          text="Asks Zigbee2MQTT and its radio whether all is well."
          icon={Stethoscope}
          disabled={off}
          run={async () => {
            const r = await z.act<{ healthy: boolean; missing: string[]; problem: string | null }>({
              do: 'check',
            });
            return [
              r.healthy ? 'It is healthy.' : 'It says something is wrong. See the log.',
              r.missing.length ? `The radio lost ${r.missing.join(', ')}.` : '',
              r.problem ? 'This radio cannot tell which devices it lost.' : '',
            ].join(' ');
          }}
        />
        <Work
          label="Download a backup"
          text="Everything needed to start over on another computer or radio. It holds the key of your network, so keep it safe."
          icon={Download}
          disabled={off}
          run={async () => {
            const { zip } = await z.act<{ zip: string }>({ do: 'backup' });
            const bytes = Uint8Array.from(atob(zip), (c) => c.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
            Object.assign(document.createElement('a'), {
              href: url,
              download: `zigbee2mqtt-${new Date().toISOString().slice(0, 10)}.zip`,
            }).click();
            URL.revokeObjectURL(url);
            return 'Downloaded.';
          }}
        />
        <div className="az-set-row">
          <span className="az-set-row__text">
            <span className="az-set-row__label">Restart</span>
            <span className="az-set-row__desc">Zigbee devices do not answer for about a minute.</span>
          </span>
          <span className="az-set-row__control">
            <Button
              size="sm"
              variant="secondary"
              icon={RotateCw}
              disabled={off}
              onClick={() => setRestarting(true)}
            >
              Restart
            </Button>
          </span>
        </div>
      </div>
      {restarting && <Restart z={z} onClose={() => setRestarting(false)} />}
    </section>
  );
}
