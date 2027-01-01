import { Check, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CONNECTION_TYPES, type ConnectionType, service, type ServiceInfo } from '../../hub/src/services.ts';
import type { CarriedService, Found } from '../../hub/src/types.ts';
import { Alert, Badge, Button } from './azrty/ui.tsx';
import { ConnectionForm, type Start } from './Connections.tsx';
import type { Ready } from './hub.ts';
import { Input, PageHead, Problem, useTask } from './parts.tsx';
import { serviceIcon } from './Service.tsx';
import { Chip } from './tiles.tsx';
import { many } from './words.ts';

const GROUPS: [ServiceInfo['group'], string][] = [
  ['systems', 'Systems and hubs'],
  ['lights', 'Lights and switches'],
  ['music', 'Music'],
  ['own', 'Made in Homehub'],
];

function useCarried(hub: Ready) {
  const [carried, setCarried] = useState<CarriedService[]>([]);
  const { ask } = hub;
  useEffect(() => {
    ask<CarriedService[]>({ type: 'carried-services' }).then(setCarried, () => {});
  }, [ask]);
  return carried;
}

/** Services that reach Homehub through Home Assistant, and which of them it can talk to directly. */
export function Carried({ hub, only, text = '' }: { hub: Ready; only?: string; text?: string }) {
  const carried = useCarried(hub).filter(
    (c) => (!only || c.connection === only) && c.title.toLowerCase().includes(text),
  );
  const [form, setForm] = useState<Start | null>(null);
  if (!carried.length) return null;
  const through = (id: string) => hub.setup.connections.find((c) => c.id === id)?.name ?? 'Home Assistant';
  return (
    <section className="az-card panel block">
      <h2 className="type-h3">Services that come through {through(carried[0]?.connection ?? '')}</h2>
      <p className="quiet">
        Their devices already work in Homehub. The ones it can talk to directly you can move over, one at a
        time.
      </p>
      <ul className="lines carried">
        {[...carried]
          .sort((a, b) => Number(!!b.type) - Number(!!a.type))
          .map((c) => (
            <li key={`${c.connection} ${c.domain}`}>
              <strong>{c.title}</strong>
              <small>{many(c.devices, 'device')}</small>
              {c.type && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => c.type && setForm({ type: c.type, name: service(c.type).title })}
                >
                  Connect directly
                </Button>
              )}
            </li>
          ))}
      </ul>
      {form && (
        <ConnectionForm
          hub={hub}
          start={form}
          twice={through(carried.find((c) => c.type === form.type)?.connection ?? '')}
          onClose={() => setForm(null)}
        />
      )}
    </section>
  );
}

function OnNetwork({ hub, connect }: { hub: Ready; connect: (start: Start) => void }) {
  const [found, setFound] = useState<Found[] | null>(null);
  const task = useTask();
  const ready = found?.filter((f) => f.type) ?? [];
  const others = [...new Set(found?.filter((f) => !f.type).map((f) => f.what))];
  return (
    <section className="az-card panel block">
      <div className="panel__head">
        <h2 className="type-h3">On your network</h2>
        <Button
          size="sm"
          variant="secondary"
          disabled={task.busy}
          onClick={() => task.run(async () => setFound(await hub.ask<Found[]>({ type: 'look-around' })))}
        >
          {task.busy ? 'Listening…' : found ? 'Look again' : 'Look around'}
        </Button>
      </div>
      <Problem error={task.error} />
      {!found && (
        <p className="quiet">Homehub listens for services that announce themselves. It sends them nothing.</p>
      )}
      {found && !ready.length && (
        <p className="quiet">I heard nothing Homehub can connect to. Choose it below and give its address.</p>
      )}
      {ready.length > 0 && (
        <ul className="lines carried">
          {ready.map((f) => (
            <li key={`${f.what} ${f.address}`}>
              <strong>{f.name}</strong>
              <small>
                {f.what} · {f.address}
              </small>
              {f.connected ? (
                <Badge tone="good">Connected</Badge>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    f.type && connect({ type: f.type, name: service(f.type).title, address: f.address })
                  }
                >
                  Connect
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <p className="quiet">I also heard these, which Homehub cannot connect to yet: {others.join(', ')}.</p>
      )}
    </section>
  );
}

export function AddServicePage({ hub }: { hub: Ready }) {
  const [text, setText] = useState('');
  const [form, setForm] = useState<Start | null>(null);
  const carried = useCarried(hub);
  if (hub.setup.me.role !== 'owner') return <Alert title="Only an owner of the home can add services" />;
  const wanted = text.trim().toLowerCase();
  const have = (type: ConnectionType) => hub.setup.connections.filter((c) => c.type === type).length;
  const shown = CONNECTION_TYPES.map((type) => ({ type, info: service(type) })).filter(
    ({ info }) => !info.unlisted && `${info.title} ${info.about}`.toLowerCase().includes(wanted),
  );
  const twice = form && carried.find((c) => c.type === form.type);
  return (
    <>
      <PageHead
        title="Add a service"
        text="A new service only watches until you decide otherwise. You can try each one before you keep it."
      />
      <div className="filters">
        <Input
          type="search"
          aria-label="Search services"
          placeholder="Search services"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {!wanted && <OnNetwork hub={hub} connect={setForm} />}
      {GROUPS.map(([group, title]) => {
        const own = shown.filter((s) => s.info.group === group);
        if (!own.length) return null;
        return (
          <section key={group} className="block">
            <h2 className="type-h3">{title}</h2>
            <div className="catalog">
              {own.map(({ type, info }) => (
                <button
                  key={type}
                  type="button"
                  className="az-card catalog__item"
                  onClick={() => setForm({ type, name: info.title })}
                >
                  <Chip icon={serviceIcon(type)} hue="mint" />
                  <span>
                    <strong>{info.title}</strong>
                    <small>{info.about}</small>
                  </span>
                  {have(type) > 0 && (
                    <Badge tone="good" icon={Check}>
                      {have(type) > 1 ? `${have(type)} connected` : 'Connected'}
                    </Badge>
                  )}
                </button>
              ))}
            </div>
          </section>
        );
      })}
      {!shown.length && (
        <p className="quiet">
          <Search size={15} aria-hidden /> Homehub has no service called “{text}” of its own yet. If it works
          in Home Assistant, its devices also work here through that connection.
        </p>
      )}
      <Carried hub={hub} text={wanted} />
      {form && (
        <ConnectionForm
          key={`${form.type} ${form.address}`}
          hub={hub}
          start={form}
          twice={twice ? hub.setup.connections.find((c) => c.id === twice.connection)?.name : undefined}
          onClose={() => setForm(null)}
        />
      )}
    </>
  );
}
