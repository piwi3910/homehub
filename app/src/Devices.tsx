import { CircleCheck, CircleHelp, Search, X } from 'lucide-react';
import { useState } from 'react';
import { splitByRoom } from '../../hub/src/rooms.ts';
import type { Device } from '../../hub/src/types.ts';
import { Badge, Button, EmptyState } from './azrty/ui.tsx';
import { Controls } from './Controls.tsx';
import type { Hub } from './hub.ts';
import { ago, mainPoints, NO_ROOM, reading, whyUnknown } from './words.ts';

function Readings({ device, hub }: { device: Device; hub: Hub }) {
  const [all, setAll] = useState(false);
  const { shown, more } = mainPoints(device, all ? device.points.length : 3);
  return (
    <ul className="readings">
      {shown.map((point) => (
        <li key={point.ref}>
          <span className="readings__name">{point.name}</span>
          <span>{reading(point, device)}</span>
          <Controls device={device} point={point} send={hub.send} />
        </li>
      ))}
      {(more > 0 || all) && (
        <li>
          <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show ${more} more`}
          </Button>
        </li>
      )}
    </ul>
  );
}

export function DevicesPage({ hub, room, now }: { hub: Hub; room: string | null; now: number }) {
  const [text, setText] = useState('');
  const [onlyUnknown, setOnlyUnknown] = useState(false);
  const all = hub.house?.devices ?? [];
  const wanted = text.trim().toLowerCase();
  const devices = (room ? splitByRoom(all) : all).filter(
    (d) =>
      (!room || (d.room ?? NO_ROOM) === room) &&
      (!onlyUnknown || d.doubt) &&
      `${d.name} ${d.room ?? ''} ${d.points.map((p) => p.name).join(' ')}`.toLowerCase().includes(wanted),
  );
  return (
    <>
      <h1 className="type-h1">{room ?? 'Devices'}</h1>
      <p className="lead">
        {devices.length} of {all.length} devices. A device I have not heard from in too long is unknown, never
        normal.
      </p>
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
        <Button
          variant="secondary"
          icon={CircleHelp}
          aria-pressed={onlyUnknown}
          onClick={() => setOnlyUnknown(!onlyUnknown)}
        >
          {onlyUnknown ? 'Showing unknown only' : 'Show unknown only'}
        </Button>
        {room && (
          <a className="az-btn az-btn--ghost" href="#/devices">
            <X size={15} aria-hidden /> All rooms
          </a>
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
                <th>Can I trust it</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((device) => (
                <tr key={device.id}>
                  <td className="az-table__primary">
                    {device.name}
                    <small>{device.room ?? NO_ROOM}</small>
                  </td>
                  <td>
                    <Readings device={device} hub={hub} />
                  </td>
                  <td>{ago(device.heardAt, now)}</td>
                  <td>
                    {device.doubt ? (
                      <Badge tone="warn" icon={CircleHelp}>
                        {whyUnknown(device.doubt, device.heardAt, now)}
                      </Badge>
                    ) : (
                      <Badge tone="good" icon={CircleCheck}>
                        Known
                      </Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={Search} title="No devices match" text="Try another name, or show all rooms." />
      )}
    </>
  );
}
