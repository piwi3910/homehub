import { CircleCheck, CircleX, LoaderCircle, Radio, Router, ToggleLeft, Wifi } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ConnectionType } from '../../hub/src/config.ts';
import type { Device, Found } from '../../hub/src/types.ts';
import { Alert, Badge, Button } from './azrty/ui.tsx';
import { ConnectionForm } from './Connections.tsx';
import { roomOptions } from './Device.tsx';
import type { Ready } from './hub.ts';
import { Field, Input, PageHead, Problem, Select, useTask } from './parts.tsx';

const PAIR_SECONDS = 180;

/** A device that just joined, with the two things people always want to set. */
function NewDevice({ hub, device }: { hub: Ready; device: Device }) {
  const [name, setName] = useState(device.name);
  const [room, setRoom] = useState(device.room ?? '');
  const [saved, setSaved] = useState(false);
  const task = useTask();
  return (
    <form
      className="newdevice"
      onSubmit={async (e) => {
        e.preventDefault();
        setSaved(
          await task.run(() => hub.ask({ type: 'save-device', id: device.id, name, ...(room && { room }) })),
        );
      }}
    >
      <Problem error={task.error} />
      <Field label="Name">
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Room">
        <Select value={room} options={roomOptions(hub)} onChange={(e) => setRoom(e.target.value)} />
      </Field>
      <Button type="submit" variant="secondary" disabled={task.busy}>
        {saved ? 'Saved' : 'Save'}
      </Button>
      <a className="more" href={`#/device/${device.id}`}>
        Open it
      </a>
    </form>
  );
}

function PairZigbee({ hub }: { hub: Ready }) {
  const ways = hub.setup.connections.filter((c) => c.canPair);
  const watched = hub.setup.connections.filter(
    (c) => !c.canPair && (c.type === 'home-assistant' || c.type === 'zigbee2mqtt'),
  );
  const [chosen, setChosen] = useState(ways[0]?.id ?? '');
  const [now, setNow] = useState(Date.now);
  const task = useTask();
  const way = ways.find((w) => w.id === chosen) ?? ways[0];
  const pairing = way && hub.pairing[way.id];
  const left = pairing?.until ? Math.ceil((Date.parse(pairing.until) - now) / 1000) : 0;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const pair = (seconds: number) =>
    task.run(async () => way && hub.ask({ type: 'pair', connection: way.id, seconds }));
  return (
    <section className="az-card panel">
      <h2 className="type-h2">
        <Radio size={17} aria-hidden /> Zigbee device
      </h2>
      {way ? (
        <>
          <p className="quiet">
            Start here, then put the device in pairing mode. Most need a long press on their button until a
            light blinks.
          </p>
          {ways.length > 1 && (
            <Field label="Through">
              <Select
                value={way.id}
                options={ways.map((w) => [w.id, w.name])}
                onChange={(e) => setChosen(e.target.value)}
              />
            </Field>
          )}
          <Problem error={task.error} />
          <div className="filters">
            {left > 0 ? (
              <>
                <span className="searching" role="status">
                  <LoaderCircle size={15} className="spin" aria-hidden /> Looking for {left} more seconds
                </span>
                <Button size="sm" variant="secondary" onClick={() => pair(0)}>
                  Stop
                </Button>
              </>
            ) : (
              <Button disabled={task.busy} onClick={() => pair(PAIR_SECONDS)}>
                Start looking
              </Button>
            )}
          </div>
          <ul className="found">
            {pairing?.found.map((f) => {
              const device = hub.house.devices.find(
                (d) =>
                  d.connection.adapter === way.id &&
                  (d.connection.ref === f.ref || d.connection.ref.includes(f.ref)),
              );
              return (
                <li key={f.ref}>
                  <span className="found__head">
                    {f.stage === 'failed' ? (
                      <CircleX size={15} aria-hidden />
                    ) : f.stage === 'ready' ? (
                      <CircleCheck size={15} aria-hidden />
                    ) : (
                      <LoaderCircle size={15} className="spin" aria-hidden />
                    )}
                    <strong>{f.name}</strong>
                    <small>
                      {f.stage === 'failed'
                        ? 'Did not finish. Keep it close to the coordinator and try again.'
                        : f.stage === 'ready'
                          ? 'Joined'
                          : 'Getting to know it'}
                    </small>
                  </span>
                  {f.stage === 'ready' && device && <NewDevice hub={hub} device={device} />}
                </li>
              );
            })}
          </ul>
        </>
      ) : watched.length ? (
        <Alert title={`Homehub only watches ${watched[0]?.name}`}>
          Pairing opens the Zigbee network, which changes something in your home. Let people control this
          connection first, in{' '}
          <a className="more" href="#/settings/connections">
            Settings
          </a>
          .
        </Alert>
      ) : (
        <p className="quiet">Connect Zigbee2MQTT or Home Assistant first. Then devices can join from here.</p>
      )}
    </section>
  );
}

function FindWifi({ hub, onConnect }: { hub: Ready; onConnect: (found: Found) => void }) {
  const [found, setFound] = useState<Found[] | null>(null);
  const task = useTask();
  return (
    <section className="az-card panel">
      <h2 className="type-h2">
        <Wifi size={17} aria-hidden /> On your network
      </h2>
      <p className="quiet">Homehub listens for devices that announce themselves. It sends them nothing.</p>
      <Problem error={task.error} />
      <Button
        disabled={task.busy}
        onClick={() => task.run(async () => setFound(await hub.ask<Found[]>({ type: 'look-around' })))}
      >
        {task.busy ? 'Listening…' : found ? 'Look again' : 'Look around'}
      </Button>
      {found && !found.length && (
        <p className="quiet">I heard nothing. You can still connect by address below.</p>
      )}
      <ul className="found">
        {found?.map((f) => (
          <li key={`${f.what} ${f.address}`}>
            <span className="found__head">
              <strong>{f.name}</strong>
              <small>
                {f.what} · {f.address}
              </small>
              {f.connected ? (
                <Badge tone="good">Connected</Badge>
              ) : f.type ? (
                <Button size="sm" variant="secondary" onClick={() => onConnect(f)}>
                  Connect
                </Button>
              ) : (
                <Badge>No support yet</Badge>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AddPage({ hub }: { hub: Ready }) {
  const [form, setForm] = useState<{ type: ConnectionType; address: string; name: string } | null>(null);
  const [virtual, setVirtual] = useState('');
  const task = useTask();
  if (hub.setup.me.role !== 'owner') return <Alert title="Only an owner of the home can add devices" />;
  return (
    <>
      <PageHead title="Add a device" text="Choose what kind it is. New devices show up here as they join." />
      <div className="adds">
        <PairZigbee hub={hub} />
        <FindWifi
          hub={hub}
          onConnect={(f) => f.type && setForm({ type: f.type, address: f.address, name: f.name })}
        />
        <section className="az-card panel">
          <h2 className="type-h2">
            <Router size={17} aria-hidden /> By address
          </h2>
          <p className="quiet">For a system or a device that did not show up by itself.</p>
          <div className="filters">
            <Button
              variant="secondary"
              onClick={() => setForm({ type: 'shelly', address: '', name: 'Shelly' })}
            >
              Shelly
            </Button>
            <Button
              variant="secondary"
              onClick={() => setForm({ type: 'zigbee2mqtt', address: 'mqtt://', name: 'Zigbee2MQTT' })}
            >
              Zigbee2MQTT
            </Button>
            <Button
              variant="secondary"
              onClick={() => setForm({ type: 'home-assistant', address: 'http://', name: 'Home Assistant' })}
            >
              Home Assistant
            </Button>
          </div>
        </section>
        <section className="az-card panel">
          <h2 className="type-h2">
            <ToggleLeft size={17} aria-hidden /> Virtual switch
          </h2>
          <p className="quiet">
            A switch without a device, such as “Guests are here”. Automations and the AI can use it.
          </p>
          <Problem error={task.error} />
          <form
            className="filters"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await task.run(() => hub.ask({ type: 'add-virtual', name: virtual }))) setVirtual('');
            }}
          >
            <Input
              aria-label="Name of the switch"
              placeholder="Guests are here"
              maxLength={80}
              value={virtual}
              onChange={(e) => setVirtual(e.target.value)}
            />
            <Button type="submit" disabled={task.busy || !virtual.trim()}>
              Add
            </Button>
          </form>
        </section>
      </div>
      {form && <ConnectionForm hub={hub} start={form} onClose={() => setForm(null)} />}
    </>
  );
}
