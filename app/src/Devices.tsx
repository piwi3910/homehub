import { CircleHelp, EyeOff, Plus, Search, X } from 'lucide-react';
import { useState } from 'react';
import { splitByRoom } from '../../hub/src/rooms.ts';
import type { Device } from '../../hub/src/types.ts';
import { Badge, EmptyState } from './azrty/ui.tsx';
import { Controls } from './Controls.tsx';
import type { Ready } from './hub.ts';
import { PageHead, Select } from './parts.tsx';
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

type Show = 'all' | 'unknown' | 'hidden' | 'virtual' | 'no-room';

export function DevicesPage({ hub, room, now }: { hub: Ready; room: string | null; now: number }) {
  const [text, setText] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [connection, setConnection] = useState('');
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
      {devices.length ? (
        <div className="az-table-wrap">
          <table className="az-table devices">
            <thead>
              <tr>
                <th>Device</th>
                <th>Now</th>
                <th>Last heard</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  <td className="az-table__primary">
                    <a href={`#/device/${device.id}`}>{device.name}</a>
                    <small>{device.room ?? NO_ROOM}</small>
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
