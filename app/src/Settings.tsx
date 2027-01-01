import { Download, LogOut, Minus, Pencil, Plus, Trash2, Upload, UserPlus } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type { Area, Role } from '../../hub/src/config.ts';
import { isLight } from '../../hub/src/kinds.ts';
import type { Point } from '../../hub/src/types.ts';
import { Badge, Button } from './azrty/ui.tsx';
import { type Me, post, type Ready } from './hub.ts';
import {
  type Choice,
  choices,
  Confirm,
  Field,
  IconButton,
  IconPicker,
  Input,
  iconOf,
  Modal,
  NumberInput,
  PageHead,
  Problem,
  Select,
  useTask,
} from './parts.tsx';
import { Services } from './Service.tsx';
import { moment } from './words.ts';

function Section({
  title,
  text,
  children,
  foot,
  form,
}: {
  title: string;
  text?: string;
  children: ReactNode;
  foot?: ReactNode;
  form?: boolean;
}) {
  return (
    <section className="az-card az-set-section">
      <div className="az-set-section__head">
        <h2 className="az-set-section__title">{title}</h2>
        {text && <p className="az-set-section__desc">{text}</p>}
      </div>
      <div className={`az-set-section__body${form ? ' az-set-section__body--form' : ''}`}>{children}</div>
      {foot && <div className="az-set-section__foot">{foot}</div>}
    </section>
  );
}

const Row = ({ label, text, children }: { label: ReactNode; text?: ReactNode; children?: ReactNode }) => (
  <div className="az-set-row">
    <span className="az-set-row__text">
      <span className="az-set-row__label">{label}</span>
      {text && <span className="az-set-row__desc">{text}</span>}
    </span>
    <span className="az-set-row__control">{children}</span>
  </div>
);

// --- Home and rooms ----------------------------------------------------------------------------------

function RoomForm({
  hub,
  start,
  onClose,
}: {
  hub: Ready;
  start: { was: string | null; name: string; icon: string };
  onClose: () => void;
}) {
  const [name, setName] = useState(start.name);
  const [icon, setIcon] = useState(start.icon);
  const task = useTask();
  return (
    <Modal
      title={start.was ? `Change ${start.was}` : 'New room'}
      onClose={onClose}
      onSubmit={async () =>
        (await task.run(() => hub.ask({ type: 'save-room', was: start.was, room: { name, icon } }))) &&
        onClose()
      }
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy || !name.trim()}>
            Save
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <Field label="Name">
        <Input value={name} maxLength={80} placeholder="Study" onChange={(e) => setName(e.target.value)} />
      </Field>
      <IconPicker value={icon} onChange={setIcon} />
    </Modal>
  );
}

function Rooms({ hub }: { hub: Ready }) {
  const { settings } = hub.setup;
  const [home, setHome] = useState(settings.home.name);
  const [edit, setEdit] = useState<{ was: string | null; name: string; icon: string } | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const task = useTask();
  const known = new Map(settings.rooms.map((r) => [r.name, r.icon]));
  for (const d of hub.house.devices) if (d.room && !known.has(d.room)) known.set(d.room, 'house');
  const count = (room: string) => hub.house.devices.filter((d) => d.room === room && !d.virtual).length;
  return (
    <>
      <Section
        title="Home"
        form
        foot={
          <Button
            size="sm"
            disabled={task.busy || home === settings.home.name || !home.trim()}
            onClick={() =>
              task.run(() =>
                hub.ask({ type: 'save-settings', settings: { ...settings, home: { name: home } } }),
              )
            }
          >
            Save
          </Button>
        }
      >
        <Problem error={task.error} />
        <Field label="What you call it">
          <Input value={home} maxLength={80} onChange={(e) => setHome(e.target.value)} />
        </Field>
      </Section>
      <Section
        title="Rooms"
        text="A new name holds everywhere: for its devices, on dashboards and for the AI."
        foot={
          <Button
            size="sm"
            variant="secondary"
            icon={Plus}
            onClick={() => setEdit({ was: null, name: '', icon: 'sofa' })}
          >
            Add a room
          </Button>
        }
      >
        {[...known].map(([name, icon]) => {
          const Icon = iconOf(icon);
          const own = settings.rooms.some((r) => r.name === name);
          return (
            <Row
              key={name}
              label={
                <>
                  <Icon size={15} aria-hidden /> {name}
                </>
              }
              text={`${count(name)} devices`}
            >
              {own && count(name) === 0 && (
                <IconButton icon={Trash2} label={`Remove ${name}`} onClick={() => setRemove(name)} />
              )}
              <Button
                size="sm"
                variant="secondary"
                icon={Pencil}
                onClick={() => setEdit({ was: name, name, icon })}
              >
                Change
              </Button>
            </Row>
          );
        })}
      </Section>
      {edit && <RoomForm hub={hub} start={edit} onClose={() => setEdit(null)} />}
      {remove && (
        <Confirm
          title={`Remove ${remove}?`}
          text="It has no devices."
          yes="Remove"
          run={() => hub.ask({ type: 'remove-room', name: remove })}
          onClose={() => setRemove(null)}
        />
      )}
    </>
  );
}

// --- The AI ------------------------------------------------------------------------------------------

function Ai({ hub }: { hub: Ready }) {
  const { ai, settings } = hub.setup;
  const [model, setModel] = useState({
    url: ai.url,
    model: ai.model,
    effort: ai.effort,
    callsPerDay: ai.callsPerDay,
  });
  const [key, setKey] = useState('');
  const [limits, setLimits] = useState(settings.ai);
  const [wish, setWish] = useState('');
  const save = useTask();
  const rules = useTask();
  const put = (part: Partial<typeof model>) => setModel({ ...model, ...part });
  return (
    <>
      <Section
        title="Your model"
        text="Homehub thinks with a model in your own home. It refuses any address outside your network, so nothing about the house leaves it."
        form
        foot={
          <>
            <span className="az-set-section__foot-note">{hub.mind?.detail}</span>
            <Button
              size="sm"
              disabled={save.busy}
              onClick={() =>
                save.run(async () => {
                  await hub.ask({ type: 'save-ai', ai: { ...model, ...(key && { key }) } });
                  setKey('');
                })
              }
            >
              Save
            </Button>
          </>
        }
      >
        <Problem error={save.error} />
        <Field label="Address" hint="Any server with an OpenAI-compatible interface.">
          <Input
            value={model.url}
            placeholder="http://model-server.local:8000/v1"
            onChange={(e) => put({ url: e.target.value })}
          />
        </Field>
        <div className="halves">
          <Field label="Model">
            <Input value={model.model} placeholder="qwen" onChange={(e) => put({ model: e.target.value })} />
          </Field>
          <Field
            label="Key"
            hint={ai.hasKey ? 'Leave empty to keep the one you have.' : 'Empty if it needs none.'}
          >
            <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
          <Field label="Thinking effort" hint="Only for models that know it.">
            <Select
              value={model.effort}
              options={[
                ['', 'The model decides'],
                ['low', 'Low, answers fastest'],
                ['medium', 'Medium'],
                ['high', 'High'],
              ]}
              onChange={(e) => put({ effort: e.target.value })}
            />
          </Field>
          <Field label="Decisions a day, at most" hint={`${hub.mind?.callsToday ?? 0} so far today`}>
            <NumberInput
              min={0}
              value={model.callsPerDay}
              onValue={(v) => put({ callsPerDay: Math.round(v ?? 0) })}
            />
          </Field>
        </div>
      </Section>
      <Section
        title="House rules"
        text="What the AI must keep to, in your own words. You set what it may do with a single device on that device's page."
        form
        foot={
          <Button
            size="sm"
            disabled={rules.busy}
            onClick={() =>
              rules.run(async () => {
                const wishes = wish.trim() ? [...limits.wishes, wish.trim()] : limits.wishes;
                // Policies can change on a device page while this one is open.
                const next = { ...limits, wishes, policies: hub.setup.settings.ai.policies };
                await hub.ask({ type: 'save-settings', settings: { ...hub.setup.settings, ai: next } });
                setLimits(next);
                setWish('');
              })
            }
          >
            Save
          </Button>
        }
      >
        <Problem error={rules.error} />
        {limits.wishes.map((w, i) => (
          <div className="editor__item" key={i}>
            <div className="editor__fields">
              <Input
                aria-label={`Rule ${i + 1}`}
                value={w}
                maxLength={300}
                onChange={(e) => setLimits({ ...limits, wishes: limits.wishes.with(i, e.target.value) })}
              />
            </div>
            <IconButton
              icon={Minus}
              label="Remove this rule"
              onClick={() => setLimits({ ...limits, wishes: limits.wishes.toSpliced(i, 1) })}
            />
          </div>
        ))}
        <Input
          aria-label="New rule"
          placeholder="Keep the bedroom dark after nine"
          value={wish}
          maxLength={300}
          onChange={(e) => setWish(e.target.value)}
        />
        <div className="halves">
          <Field label="Heating from, °C">
            <NumberInput
              min={5}
              max={30}
              value={limits.heatingFrom}
              onValue={(v) => setLimits({ ...limits, heatingFrom: v ?? 17 })}
            />
          </Field>
          <Field label="Heating to, °C">
            <NumberInput
              min={5}
              max={30}
              value={limits.heatingTo}
              onValue={(v) => setLimits({ ...limits, heatingTo: v ?? 23 })}
            />
          </Field>
          <Field label="Hands off after you change something, in minutes">
            <NumberInput
              min={0}
              max={1440}
              value={limits.handsOffMinutes}
              onValue={(v) => setLimits({ ...limits, handsOffMinutes: v ?? 120 })}
            />
          </Field>
        </div>
      </Section>
    </>
  );
}

// --- Walk-in lighting --------------------------------------------------------------------------------

const refOf = (c: Choice) => `${c.device.connection.ref}/${c.point.ref}`;
/** Settings may name a point by its own reference alone. Both forms mean the same. */
const isRef = (c: Choice, name: string) => name === refOf(c) || name === c.point.ref;

function Picker({
  label,
  hint,
  all,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  all: Choice[];
  value: string[];
  onChange: (names: string[]) => void;
}) {
  return (
    <fieldset className="picker">
      <legend className="az-field__label">{label}</legend>
      {hint && <small>{hint}</small>}
      {all.map((c) => {
        const on = value.some((v) => isRef(c, v));
        return (
          <label className="tick" key={refOf(c)}>
            <input
              type="checkbox"
              checked={on}
              onChange={() => onChange(on ? value.filter((v) => !isRef(c, v)) : [...value, refOf(c)])}
            />
            {c.name} <small>{c.device.room}</small>
          </label>
        );
      })}
      {!all.length && <small>This home has none.</small>}
    </fieldset>
  );
}

function AreaForm({ hub, index, onClose }: { hub: Ready; index: number; onClose: () => void }) {
  const { settings } = hub.setup;
  const pick = (fits: (p: Point) => boolean) =>
    [...choices(hub.house, (p) => fits(p) && !p.hidden).values()].flat();
  const motion = pick((p) => p.kind === 'motion');
  const light = pick((p) => p.kind === 'illuminance');
  const lights = pick(isLight);
  const [area, setArea] = useState<Area>(
    settings.areas[index] ?? {
      name: '',
      presence: [],
      illuminance: light[0] ? refOf(light[0]) : '',
      darkBelow: 50,
      lights: [],
      suggestOnly: [],
      fallback: { light: '' },
      stayDark: { from: '23:30', to: 'sunrise' },
    },
  );
  const task = useTask();
  const put = (part: Partial<Area>) => setArea({ ...area, ...part });
  const chosen = lights.filter((c) => area.lights.some((l) => isRef(c, l)));
  const fallback = lights.find((c) => isRef(c, area.fallback.light));
  const save = () => {
    const first = chosen[0];
    const ok = area.lights.includes(area.fallback.light) || (fallback && chosen.includes(fallback));
    const next = ok || !first ? area : { ...area, fallback: { ...area.fallback, light: refOf(first) } };
    const areas =
      index < settings.areas.length ? settings.areas.with(index, next) : [...settings.areas, next];
    return hub.ask({ type: 'save-settings', settings: { ...settings, areas } });
  };
  return (
    <Modal
      wide
      title={settings.areas[index] ? area.name : 'New walk-in lighting'}
      text="When someone walks into a dark room and every light is off, a light comes on at once. The AI chooses which one and how bright."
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
          value={area.name}
          maxLength={80}
          placeholder="Living room"
          onChange={(e) => put({ name: e.target.value })}
        />
      </Field>
      <Picker
        label="Someone is there when one of these sees them"
        all={motion}
        value={area.presence}
        onChange={(presence) => put({ presence })}
      />
      <div className="halves">
        <Field label="Light sensor">
          <Select
            value={
              light.find((c) => isRef(c, area.illuminance))
                ? refOf(light.find((c) => isRef(c, area.illuminance)) as Choice)
                : ''
            }
            options={[
              ['', 'Choose'],
              ...light.map((c): [string, string] => [refOf(c), `${c.name}, ${c.device.room ?? ''}`]),
            ]}
            onChange={(e) => put({ illuminance: e.target.value })}
          />
        </Field>
        <Field label="Dark below, in lux">
          <NumberInput min={0} value={area.darkBelow} onValue={(v) => put({ darkBelow: v ?? 50 })} />
        </Field>
      </div>
      <Picker
        label="Lights"
        hint="All of them must be off before anything comes on."
        all={lights}
        value={area.lights}
        onChange={(next) =>
          put({ lights: next, suggestOnly: area.suggestOnly.filter((s) => next.includes(s)) })
        }
      />
      <Picker
        label="Of these, only suggest"
        hint="The AI never switches them by itself."
        all={chosen}
        value={area.suggestOnly}
        onChange={(suggestOnly) => put({ suggestOnly })}
      />
      <div className="halves">
        <Field label="When the AI has made no choice, turn on">
          <Select
            value={fallback ? refOf(fallback) : ''}
            options={[['', 'The first light'], ...chosen.map((c): [string, string] => [refOf(c), c.name])]}
            onChange={(e) => put({ fallback: { ...area.fallback, light: e.target.value } })}
          />
        </Field>
        <Field label="At, in percent">
          <NumberInput
            min={1}
            max={100}
            placeholder="As it was"
            value={area.fallback.level}
            onValue={(v) => put({ fallback: { light: area.fallback.light, ...(v && { level: v }) } })}
          />
        </Field>
      </div>
      <label className="tick">
        <input
          type="checkbox"
          checked={!!area.stayDark}
          onChange={(e) => put({ stayDark: e.target.checked ? { from: '23:30', to: 'sunrise' } : undefined })}
        />
        Stay dark at night
      </label>
      {area.stayDark && (
        <div className="halves">
          <Field label="From">
            <Input
              type="time"
              value={area.stayDark.from}
              onChange={(e) => area.stayDark && put({ stayDark: { ...area.stayDark, from: e.target.value } })}
            />
          </Field>
          <Field label="Until">
            <Select
              value={area.stayDark.to}
              options={[
                ['sunrise', 'Sunrise'],
                ...['05:00', '06:00', '07:00', '08:00', area.stayDark.to]
                  .filter((t, i, list) => t !== 'sunrise' && list.indexOf(t) === i)
                  .map((t): [string, string] => [t, t]),
              ]}
              onChange={(e) => area.stayDark && put({ stayDark: { ...area.stayDark, to: e.target.value } })}
            />
          </Field>
        </div>
      )}
    </Modal>
  );
}

function Lighting({ hub }: { hub: Ready }) {
  const { settings } = hub.setup;
  const [edit, setEdit] = useState<number | null>(null);
  const [remove, setRemove] = useState<number | null>(null);
  return (
    <Section
      title="Walk-in lighting"
      text="A light that comes on at once when you walk into the dark. It works without the AI, which only chooses the light."
      foot={
        <Button size="sm" variant="secondary" icon={Plus} onClick={() => setEdit(settings.areas.length)}>
          Add a room
        </Button>
      }
    >
      {settings.areas.length ? (
        settings.areas.map((a, i) => (
          <Row
            key={a.name}
            label={a.name}
            text={`${a.lights.length} lights, below ${a.darkBelow} lux${a.stayDark ? `, dark from ${a.stayDark.from} to ${a.stayDark.to}` : ''}`}
          >
            <IconButton icon={Trash2} label={`Remove ${a.name}`} onClick={() => setRemove(i)} />
            <Button size="sm" variant="secondary" icon={Pencil} onClick={() => setEdit(i)}>
              Change
            </Button>
          </Row>
        ))
      ) : (
        <Row label="None yet" text="You need a presence sensor and a light sensor in the room." />
      )}
      {edit !== null && <AreaForm hub={hub} index={edit} onClose={() => setEdit(null)} />}
      {remove !== null && (
        <Confirm
          title="Remove this walk-in lighting?"
          text="Lights there no longer come on when someone walks in."
          yes="Remove"
          onClose={() => setRemove(null)}
          run={() =>
            hub.ask({
              type: 'save-settings',
              settings: { ...settings, areas: settings.areas.toSpliced(remove, 1) },
            })
          }
        />
      )}
    </Section>
  );
}

// --- People ------------------------------------------------------------------------------------------

function PasswordForm({ hub, who, onClose }: { hub: Ready; who: Me; onClose: () => void }) {
  const mine = who.id === hub.setup.me.id;
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const task = useTask();
  return (
    <Modal
      title={mine ? 'Change your password' : `New password for ${who.name}`}
      text={mine ? undefined : 'They are logged out everywhere.'}
      onClose={onClose}
      onSubmit={async () =>
        (await task.run(() =>
          hub.ask(
            mine
              ? { type: 'my-password', old, new: next }
              : { type: 'reset-password', id: who.id, password: next },
          ),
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
      {mine && (
        <Field label="Password now">
          <Input
            type="password"
            autoComplete="current-password"
            required
            value={old}
            onChange={(e) => setOld(e.target.value)}
          />
        </Field>
      )}
      <Field label="New password" hint="At least 8 characters.">
        <Input
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
      </Field>
    </Modal>
  );
}

function AccountForm({ hub, onClose }: { hub: Ready; onClose: () => void }) {
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('member');
  const task = useTask();
  return (
    <Modal
      title="Add someone"
      onClose={onClose}
      onSubmit={async () =>
        (await task.run(() => hub.ask({ type: 'add-account', name, password, role }))) && onClose()
      }
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy}>
            Add
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <Field label="Name">
        <Input
          required
          autoComplete="off"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="First password" hint="At least 8 characters. They can change it.">
        <Input
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </Field>
      <Field label="They can">
        <Select
          value={role}
          options={[
            ['member', 'Use the home'],
            ['owner', 'Use it and set it up'],
          ]}
          onChange={(e) => setRole(e.target.value as Role)}
        />
      </Field>
    </Modal>
  );
}

function People({ hub }: { hub: Ready }) {
  const { me, accounts } = hub.setup;
  const [adding, setAdding] = useState(false);
  const [password, setPassword] = useState<Me | null>(null);
  const [remove, setRemove] = useState<Me | null>(null);
  return (
    <Section
      title="Accounts"
      text="Everyone who can open Homehub."
      foot={
        me.role === 'owner' && (
          <Button size="sm" variant="secondary" icon={UserPlus} onClick={() => setAdding(true)}>
            Add someone
          </Button>
        )
      }
    >
      {accounts.map((a) => (
        <Row
          key={a.id}
          label={
            <>
              {a.name} {a.id === me.id && <Badge>You</Badge>}
            </>
          }
          text={a.role === 'owner' ? 'Uses the home and sets it up' : 'Uses the home'}
        >
          {a.id !== me.id && (
            <IconButton icon={Trash2} label={`Remove ${a.name}`} onClick={() => setRemove(a)} />
          )}
          <Button size="sm" variant="secondary" onClick={() => setPassword(a)}>
            New password
          </Button>
          {a.id === me.id && (
            <Button
              size="sm"
              variant="ghost"
              icon={LogOut}
              onClick={() => post('/api/logout').finally(() => location.reload())}
            >
              Log out
            </Button>
          )}
        </Row>
      ))}
      {adding && <AccountForm hub={hub} onClose={() => setAdding(false)} />}
      {password && <PasswordForm hub={hub} who={password} onClose={() => setPassword(null)} />}
      {remove && (
        <Confirm
          title={`Remove ${remove.name}?`}
          text="They can no longer open Homehub, also where they are logged in now."
          yes="Remove"
          run={() => hub.ask({ type: 'remove-account', id: remove.id })}
          onClose={() => setRemove(null)}
        />
      )}
    </Section>
  );
}

// --- Backup and system -------------------------------------------------------------------------------

function System({ hub }: { hub: Ready }) {
  const { system } = hub.setup;
  const [restore, setRestore] = useState<unknown>(null);
  const task = useTask();
  const save = () =>
    task.run(async () => {
      const backup = await hub.ask({ type: 'backup' });
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }),
      );
      const link = Object.assign(document.createElement('a'), {
        href: url,
        download: `homehub-${new Date().toISOString().slice(0, 10)}.json`,
      });
      link.click();
      URL.revokeObjectURL(url);
    });
  return (
    <>
      <Section
        title="Backup"
        text="Your rooms, names, dashboards, automations, scenes and rules in one file. It holds no passwords, tokens or history."
      >
        <Problem error={task.error} />
        <Row label="Save a backup" text="Keep it somewhere other than this computer.">
          <Button size="sm" variant="secondary" icon={Download} disabled={task.busy} onClick={save}>
            Download
          </Button>
        </Row>
        <Row label="Go back to a backup" text="Replaces everything listed above with what is in the file.">
          <label className="az-btn az-btn--secondary az-btn--sm filebutton">
            <Upload size={13} aria-hidden /> Choose a file
            <input
              type="file"
              accept="application/json,.json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file)
                  task.run(async () => {
                    const text = await file.text();
                    try {
                      setRestore(JSON.parse(text));
                    } catch {
                      throw new Error('This file is not a Homehub backup');
                    }
                  });
              }}
            />
          </label>
        </Row>
      </Section>
      <Backups hub={hub} onRestore={setRestore} />
      <Section title="This Homehub">
        <Row label="Version">{system.version}</Row>
        <Row label="Running since">{moment(system.since)}</Row>
        <Row label="History">{system.historyDays} days</Row>
      </Section>
      {restore !== null && (
        <Confirm
          title="Go back to this backup?"
          text="What you set up since then is lost. Save a backup first if you are not sure."
          yes="Go back"
          run={() => hub.ask({ type: 'restore', backup: restore })}
          onClose={() => setRestore(null)}
        />
      )}
    </>
  );
}

/** The backups Homehub makes by itself, one a day. */
function Backups({ hub, onRestore }: { hub: Ready; onRestore: (backup: unknown) => void }) {
  const [files, setFiles] = useState<{ file: string; at: string | number; size: number }[] | null>(null);
  const task = useTask();
  const { run } = task;
  const { ask } = hub;
  const last = hub.health?.system.lastBackup;
  useEffect(() => {
    run(async () => setFiles(await ask({ type: 'backups' })));
  }, [ask, run, last]);
  return (
    <Section
      title="Daily backups"
      text="Homehub makes one every day and keeps two weeks of them on this computer."
      foot={
        <Button
          size="sm"
          variant="secondary"
          disabled={task.busy}
          onClick={() =>
            run(async () => {
              await ask({ type: 'make-backup' });
              setFiles(await ask({ type: 'backups' }));
            })
          }
        >
          Make one now
        </Button>
      }
    >
      <Problem error={task.error} />
      {files?.map((f) => (
        <Row
          key={f.file}
          label={moment(new Date(f.at).toISOString())}
          text={`${Math.max(1, Math.round(f.size / 1024))} KB`}
        >
          <Button
            size="sm"
            variant="secondary"
            disabled={task.busy}
            onClick={() => run(async () => onRestore(await ask({ type: 'read-backup', file: f.file })))}
          >
            Go back to this
          </Button>
        </Row>
      ))}
      {files?.length === 0 && <p className="quiet">None yet. The first one comes within a day.</p>}
    </Section>
  );
}

const PARTS: [id: string, label: string, Part: (p: { hub: Ready }) => ReactNode][] = [
  ['rooms', 'Home and rooms', Rooms],
  ['services', 'Services', Services],
  ['ai', 'The AI', Ai],
  ['lighting', 'Walk-in lighting', Lighting],
  ['people', 'Accounts', People],
  ['system', 'Backup and system', System],
];

export function SettingsPage({ hub, part }: { hub: Ready; part: string | null }) {
  const parts = hub.setup.me.role === 'owner' ? PARTS : PARTS.filter(([id]) => id === 'people');
  // The old name of this page is in people's bookmarks.
  const found = parts.find(([id]) => id === (part === 'connections' ? 'services' : part)) ?? parts[0];
  if (!found) return null;
  const [active, , Part] = found;
  return (
    <>
      <PageHead title="Settings" />
      <div className="az-settings">
        <nav className="az-settings__nav" aria-label="Settings">
          {parts.map(([id, label]) => (
            <a
              key={id}
              href={`#/settings/${id}`}
              className={`az-settings__item${id === active ? ' az-settings__item--active' : ''}`}
              aria-current={id === active ? 'page' : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="az-settings__body">
          <Part hub={hub} />
        </div>
      </div>
    </>
  );
}
