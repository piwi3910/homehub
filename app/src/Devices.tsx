import { CircleHelp, EyeOff, Plus, Search, Signal, X } from 'lucide-react';
import { useState } from 'react';
import { splitByRoom } from '../../hub/src/rooms.ts';
import type { Device } from '../../hub/src/types.ts';
import { Badge, Button, EmptyState } from './azrty/ui.tsx';
import { Controls } from './Controls.tsx';
import { roomOptions } from './Device.tsx';
import type { Ready } from './hub.ts';
import { PageHead, Problem, Select, useTask } from './parts.tsx';
import { Chip, hueOf, iconFor } from './tiles.tsx';
import { ago, mainPoints, NO_ROOM, reading, whyUnknown } from './words.ts';

export function Readings({ device, hub }: { device: Device; hub: Ready }) {
  const { shown, more } = mainPoints(device);
  return (
    <ul className="readings">
      {shown.map((point) => (
        <li key={point.ref}>
          <span className="readings__name">{point.name}</span>
          <span>{reading(point, device)}</span>
          <Controls device={device} point={point} send={hub.send} />
        </li>
      ))}
      {more > 0 && (
        <li>
          <a className="more" href={`#/device/${device.id}`}>
            {more} more
          </a>
        </li>
      )}
    </ul>
  );
}

export function MainIcon({ device }: { device: Device }) {
  const [point] = mainPoints(device, 1).shown;
  return point && !device.doubt ? (
    <Chip icon={iconFor(point)} hue={hueOf(point, device)} />
  ) : (
    <Chip icon={device.doubt ? CircleHelp : Signal} hue="grey" />
  );
}

type Show = 'all' | 'unknown' | 'hidden' | 'virtual' | 'no-room';

export function DevicesPage({ hub, room, now }: { hub: Ready; room: string | null; now: number }) {
  const [text, setText] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [connection, setConnection] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const task = useTask();
  const { house, setup } = hub;
  const wanted = text.trim().toLowerCase();
  const inside = (room ? splitByRoom(house.devices) : house.devices).filter(
    (d) => !room || (d.room ?? NO_ROOM) === room,
  );
  const devices = inside.filter(
    (d) =>
      (show === 'hidden' ? d.hidden : !d.hidden) &&
      (show === 'virtual' ? d.virtual : !d.virtual) &&
      (show !== 'unknown' || d.doubt) &&
      (show !== 'no-room' || !d.room) &&
      (!connection || d.connection.adapter === connection) &&
      `${d.name} ${d.room ?? ''} ${d.points.map((p) => p.name).join(' ')}`.toLowerCase().includes(wanted),
  );
  const owner = setup.me.role === 'owner';
  const ids = devices.filter((d) => chosen.has(d.id)).map((d) => d.id);
  const all = devices.length > 0 && ids.length === devices.length;
  const pick = (id: string) => {
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };
  const change = (part: { room?: string | null; hidden?: boolean }) =>
    task.run(async () => {
      await hub.ask({ type: 'save-devices', devices: ids.map((id) => ({ id, ...part })) });
      setChosen(new Set());
    });
  return (
    <>
      <PageHead
        title={room ?? 'Devices'}
        text={`${devices.length} ${devices.length === 1 ? 'device' : 'devices'}. One I have not heard from in too long is unknown, never normal.`}
      >
        {room && (
          <a className="az-btn az-btn--ghost" href="#/devices">
            <X size={15} aria-hidden /> All rooms
          </a>
        )}
        {owner && (
          <a className="az-btn az-btn--primary" href="#/add">
            <Plus size={15} aria-hidden /> Add a device
          </a>
        )}
      </PageHead>
      <div className="filters">
        <span className="az-input-wrap az-input-wrap--icon">
          <Search size={15} className="az-icon" aria-hidden />
          <input
            className="az-input"
            type="search"
            aria-label="Find a device"
            placeholder="Find a device"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </span>
        <Select
          aria-label="Which devices"
          value={show}
          onChange={(e) => setShow(e.target.value as Show)}
          options={[
            ['all', 'All devices'],
            ['unknown', 'Unknown only'],
            ['no-room', 'Without a room'],
            ['virtual', 'Groups and helpers'],
            ['hidden', 'Hidden'],
          ]}
        />
        {setup.connections.length > 1 && (
          <Select
            aria-label="Which connection"
            value={connection}
            onChange={(e) => setConnection(e.target.value)}
            options={[
              ['', 'All connections'],
              ...setup.connections.map((c): [string, string] => [c.id, c.name]),
            ]}
          />
        )}
      </div>
      {ids.length > 0 && (
        <div className="az-card bulkbar" role="toolbar" aria-label="Change the chosen devices">
          <strong>{ids.length} chosen</strong>
          <Select
            aria-label="Move them to"
            value="?"
            disabled={task.busy}
            options={[['?', 'Move to a room'], ...roomOptions(hub)]}
            onChange={(e) => change({ room: e.target.value || null })}
          />
          <Button
            size="sm"
            variant="secondary"
            icon={EyeOff}
            disabled={task.busy}
            onClick={() => change({ hidden: show !== 'hidden' })}
          >
            {show === 'hidden' ? 'Show again' : 'Hide'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setChosen(new Set())}>
            Clear
          </Button>
        </div>
      )}
      <Problem error={task.error} />
      {devices.length ? (
        <div className="az-table-wrap">
          <table className="az-table devices">
            <thead>
              <tr>
                {owner && (
                  <th className="pickcell">
                    <input
                      type="checkbox"
                      aria-label="Choose all devices here"
                      checked={all}
                      onChange={() => setChosen(all ? new Set() : new Set(devices.map((d) => d.id)))}
                    />
                  </th>
                )}
                <th>Device</th>
                <th>Now</th>
                <th>Last heard</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  {owner && (
                    <td className="pickcell">
                      <input
                        type="checkbox"
                        aria-label={`Choose ${device.name}`}
                        checked={chosen.has(device.id)}
                        onChange={() => pick(device.id)}
                      />
                    </td>
                  )}
                  <td className="az-table__primary">
                    <span className="devicename">
                      <MainIcon device={device} />
                      <span>
                        <a href={`#/device/${device.id}`}>{device.name}</a>
                        <small>{device.room ?? NO_ROOM}</small>
                      </span>
                    </span>
                  </td>
                  <td>
                    <Readings device={device} hub={hub} />
                  </td>
                  <td>
                    {ago(device.heardAt, now)}
                    {device.doubt && (
                      <div>
                        <Badge tone="warn" icon={CircleHelp}>
                          {whyUnknown(device.doubt, device.heardAt, now)}
                        </Badge>
                      </div>
                    )}
                    {device.hidden && (
                      <div>
                        <Badge icon={EyeOff}>Hidden</Badge>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={Search} title="No devices match" text="Try another name, or show all devices." />
      )}
      {room && owner && setup.settings.rooms.some((r) => r.name === room) && (
        <p className="after">
          <a className="more" href="#/settings/rooms">
            Rename this room, or change its icon
          </a>
        </p>
      )}
    </>
  );
}
