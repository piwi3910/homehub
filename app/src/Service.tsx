import {
  Cable,
  CircleHelp,
  House,
  Pencil,
  Plus,
  Radio,
  Router,
  ToggleLeft,
  Trash2,
  Wifi,
} from 'lucide-react';
import { useState } from 'react';
import type { ConnectionType, Mode } from '../../hub/src/config.ts';
import type { ConnectionView } from '../../hub/src/types.ts';
import { Alert, Badge, Button, EmptyState } from './azrty/ui.tsx';
import { ConnectionForm, MODE_HINT, MODES, TYPES } from './Connections.tsx';
import type { Ready } from './hub.ts';
import { LogView } from './Logs.tsx';
import { Confirm, PageHead, Problem, Tabs, useTask } from './parts.tsx';
import { Chip } from './tiles.tsx';
import { ago, NO_ROOM, whyUnknown } from './words.ts';
import {
  useZigbee,
  WatchOnly,
  ZigbeeCare,
  ZigbeeDevicePage,
  ZigbeeDevices,
  ZigbeeGroups,
  ZigbeeMapTab,
  ZigbeeSettings,
  ZigbeeUpdates,
} from './Zigbee.tsx';

export const SERVICE_ICON: Record<ConnectionType, typeof House> = {
  'home-assistant': House,
  zigbee2mqtt: Radio,
  shelly: Wifi,
  virtual: ToggleLeft,
  simulated: Cable,
};

/** All services, for the settings. */
export function Services({ hub }: { hub: Ready }) {
  const { connections } = hub.setup;
  return (
    <section>
      <div className="pagehead">
        <p className="lead">
          Everything Homehub talks to. Open one for its devices, settings and log. A new service only watches
          until you decide otherwise.
        </p>
        <a className="az-btn az-btn--primary" href="#/add">
          <Plus size={15} aria-hidden /> Add a service
        </a>
      </div>
      <div className="stack">
        {connections.map((c) => {
          const link = hub.house.links[c.id];
          const issues = hub.health?.issues.filter((i) => !i.hidden && i.id.endsWith(`/${c.id}`)).length;
          return (
            <a key={c.id} className="az-card row service" href={`#/service/${c.id}`}>
              <Chip icon={SERVICE_ICON[c.type]} hue={link?.up ? 'mint' : 'red'} />
              <span className="row__main">
                <strong>{c.name}</strong>
                <small>
                  {[TYPES[c.type], c.address, `${c.devices} devices`, c.zigbee && 'Zigbee']
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              {!!issues && <Badge tone="warn">{issues} to see</Badge>}
              <Badge tone={c.mode === 'watch' ? 'neutral' : 'info'}>
                {MODES.find(([m]) => m === c.mode)?.[1]}
              </Badge>
              <Badge tone={link?.up ? 'good' : 'bad'}>{link?.up ? 'Connected' : 'Not connected'}</Badge>
            </a>
          );
        })}
      </div>
    </section>
  );
}

function ModeChoice({ hub, service }: { hub: Ready; service: ConnectionView }) {
  const task = useTask();
  const [next, setNext] = useState<Mode | null>(null);
  const save = (mode: Mode) =>
    hub.ask({
      type: 'save-connection',
      connection: {
        id: service.id,
        type: service.type,
        name: service.name,
        mode,
        ...(service.address && { address: service.address }),
      },
    });
  return (
    <section className="az-card panel">
      <h2 className="type-h3">What Homehub may do here</h2>
      <Problem error={task.error} />
      <div className="modes" role="radiogroup" aria-label="What Homehub may do here">
        {MODES.map(([mode, label]) => (
          <label key={mode} className={`mode${service.mode === mode ? ' mode--on' : ''}`}>
            <input
              type="radio"
              name="mode"
              checked={service.mode === mode}
              disabled={task.busy}
              onChange={() => (mode === 'watch' ? task.run(() => save(mode)) : setNext(mode))}
            />
            <span>
              <strong>{label}</strong>
              <small>{MODE_HINT[mode]}</small>
            </span>
          </label>
        ))}
      </div>
      {next && (
        <Confirm
          title={`${MODES.find(([m]) => m === next)?.[1]}?`}
          text={`${MODE_HINT[next]} Automations that are turned on here start to act for real.`}
          yes="Allow it"
          run={() => save(next)}
          onClose={() => setNext(null)}
        />
      )}
    </section>
  );
}

export function ServicePage({
  hub,
  id,
  tab,
  at,
  now,
}: {
  hub: Ready;
  id: string;
  tab: string;
  at: string | null;
  now: number;
}) {
  const [edit, setEdit] = useState<'change' | 'remove' | null>(null);
  const service = hub.setup.connections.find((c) => c.id === id);
  const z = useZigbee(hub, service?.zigbee ? id : null);
  if (!service || hub.setup.me.role !== 'owner')
    return <EmptyState icon={CircleHelp} title="This service is not here" text="It may have been removed." />;
  const { view } = z;
  const link = hub.house.links[id];
  const base = `#/service/${id}`;
  const own = hub.house.devices.filter((d) => d.connection.adapter === id);
  const silent = own.filter((d) => d.doubt && !d.hidden);
  const ready = view?.devices.filter((d) => d.update?.state === 'available').length;
  const tabs = [
    { href: base, label: 'Overview' },
    ...(service.zigbee
      ? [
          { href: `${base}/devices`, label: 'Zigbee devices', count: view?.devices.length },
          { href: `${base}/groups`, label: 'Groups', count: view?.groups.length },
          { href: `${base}/map`, label: 'Map' },
          { href: `${base}/updates`, label: 'Updates', count: ready || undefined },
          { href: `${base}/settings`, label: 'Zigbee settings' },
        ]
      : []),
    { href: `${base}/log`, label: 'Log' },
  ];
  if (tab === 'devices' && at && view)
    return (
      <>
        <a className="more backlink" href={`${base}/devices`}>
          All Zigbee devices
        </a>
        <WatchOnly view={view} id={id} />
        <ZigbeeDevicePage key={at} hub={hub} z={z} view={view} id={id} at={at} now={now} />
      </>
    );
  return (
    <>
      <PageHead
        title={service.name}
        text={[TYPES[service.type], service.address, link?.up ? 'connected' : link?.detail]
          .filter(Boolean)
          .join(' · ')}
      >
        <Button variant="ghost" icon={Trash2} onClick={() => setEdit('remove')}>
          Remove
        </Button>
        <Button variant="secondary" icon={Pencil} onClick={() => setEdit('change')}>
          Connection
        </Button>
      </PageHead>
      <Tabs active={tab ? `${base}/${tab}` : base} tabs={tabs} />
      {tab && tab !== 'log' && view && <WatchOnly view={view} id={id} />}
      {tab && tab !== 'log' && !view && <p className="quiet">{z.error ?? 'Asking Zigbee2MQTT.'}</p>}
      {tab === 'log' && <LogView hub={hub} source={id} />}
      {tab === 'devices' && view && <ZigbeeDevices z={z} view={view} id={id} now={now} />}
      {tab === 'groups' && view && <ZigbeeGroups z={z} view={view} />}
      {tab === 'map' && view && <ZigbeeMapTab z={z} view={view} id={id} now={now} />}
      {tab === 'updates' && view && <ZigbeeUpdates z={z} view={view} id={id} />}
      {tab === 'settings' && view && <ZigbeeSettings hub={hub} z={z} view={view} id={id} />}
      {!tab && (
        <>
          {!link?.up && (
            <Alert tone="bad" title="Not connected">
              {link?.detail ?? 'It does not answer.'} Homehub keeps trying.
            </Alert>
          )}
          <section className="az-card panel block">
            <dl className="facts">
              <div>
                <dt>Devices</dt>
                <dd>{own.filter((d) => !d.virtual).length}</dd>
              </div>
              <div>
                <dt>Unknown now</dt>
                <dd>{silent.length}</dd>
              </div>
              {view && (
                <>
                  <div>
                    <dt>Zigbee2MQTT</dt>
                    <dd>{view.online === false ? 'Not running' : (view.version ?? 'Unknown')}</dd>
                  </div>
                  <div>
                    <dt>Radio</dt>
                    <dd>{view.coordinator ?? 'Unknown'}</dd>
                  </div>
                  <div>
                    <dt>Channel</dt>
                    <dd>{view.channel ?? 'Unknown'}</dd>
                  </div>
                  <div>
                    <dt>Running for</dt>
                    <dd>
                      {view.health?.uptime == null
                        ? 'Unknown'
                        : view.health.uptime > 172_800
                          ? `${Math.floor(view.health.uptime / 86_400)} days`
                          : `${Math.floor(view.health.uptime / 3600)} hours`}
                    </dd>
                  </div>
                  <div>
                    <dt>New devices can join</dt>
                    <dd>{view.permitJoin ? 'Yes, now' : 'No'}</dd>
                  </div>
                </>
              )}
            </dl>
          </section>
          {service.type !== 'virtual' && <ModeChoice hub={hub} service={service} />}
          {view && <ZigbeeCare z={z} view={view} />}
          {silent.length > 0 && (
            <section className="az-card panel block">
              <h2 className="type-h3">
                <Router size={15} aria-hidden /> Unknown devices
              </h2>
              <ul className="lines">
                {silent.slice(0, 20).map((d) => (
                  <li key={d.id}>
                    <a href={`#/device/${d.id}`}>{d.name}</a>
                    <small>
                      {d.room ?? NO_ROOM} · {d.doubt && whyUnknown(d.doubt, d.heardAt, now)}
                      {d.heardAt && d.doubt !== 'silent' && `, ${ago(d.heardAt, now)}`}
                    </small>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {edit === 'change' && <ConnectionForm hub={hub} start={service} onClose={() => setEdit(null)} />}
      {edit === 'remove' && (
        <Confirm
          title={`Remove ${service.name}?`}
          text={`Homehub forgets its ${service.devices} devices, with their names and rooms here. The devices themselves are not touched.`}
          yes="Remove"
          onClose={() => setEdit(null)}
          run={async () => {
            await hub.ask({ type: 'remove-connection', id });
            location.hash = '#/settings/services';
          }}
        />
      )}
    </>
  );
}
