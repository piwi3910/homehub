import { Camera, Clapperboard, Minus, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Scene } from '../../hub/src/config.ts';
import { changeText, findTarget, pointName } from '../../hub/src/sentences.ts';
import { Button, EmptyState } from './azrty/ui.tsx';
import { asChange, ChangeEditor, firstChange, settable } from './editors.tsx';
import type { Ready } from './hub.ts';
import {
  choices,
  Confirm,
  Field,
  IconButton,
  IconPicker,
  Input,
  iconOf,
  Modal,
  newId,
  PageHead,
  Problem,
  useTask,
} from './parts.tsx';

export const sceneText = (hub: Ready, scene: Scene) =>
  scene.states
    .map((s) => {
      const found = findTarget(hub.house, s.target);
      return changeText(found ? pointName(found.device, found.point) : 'a device that is gone', s.set);
    })
    .join(', ');

function EditScene({ hub, start, onClose }: { hub: Ready; start: Scene; onClose: () => void }) {
  const [scene, setScene] = useState(start);
  const [room, setRoom] = useState('');
  const task = useTask();
  const all = choices(hub.house, settable);
  const put = (part: Partial<Scene>) => setScene((old) => ({ ...old, ...part }));
  /** Takes the lights and the rest of a room as they are now. */
  function capture(name: string) {
    setRoom(name);
    const now = (all.get(name) ?? []).filter(
      (c) =>
        !c.device.doubt &&
        c.point.known &&
        !['lock', 'garage'].includes(c.point.kind) &&
        // A plain switch could power anything, so it joins only when someone adds it.
        (c.point.kind !== 'switch' || c.point.powers),
    );
    const other = scene.states.filter(
      (s) => !now.some((c) => c.target.deviceId === s.target.deviceId && c.target.point === s.target.point),
    );
    put({
      states: [
        ...other,
        ...now
          .map((c) => ({ target: c.target, set: asChange(c.point) }))
          .filter((s) => Object.keys(s.set).length),
      ],
    });
  }
  return (
    <Modal
      wide
      title={start.name ? 'Change this scene' : 'New scene'}
      text="A scene sets several things at once."
      onClose={onClose}
      onSubmit={async () => (await task.run(() => hub.ask({ type: 'save-scene', scene }))) && onClose()}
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
          value={scene.name}
          maxLength={80}
          placeholder="Film night"
          onChange={(e) => put({ name: e.target.value })}
        />
      </Field>
      <IconPicker value={scene.icon} onChange={(icon) => put({ icon })} />
      <div className="editor__states">
        {scene.states.map((s, i) => (
          <div className="editor__item" key={`${s.target.deviceId}|${s.target.point}`}>
            <div className="editor__fields">
              <ChangeEditor
                house={hub.house}
                target={s.target}
                set={s.set}
                onChange={(target, set) => put({ states: scene.states.with(i, { target, set }) })}
              />
            </div>
            <IconButton
              icon={Minus}
              label="Remove"
              onClick={() => put({ states: scene.states.toSpliced(i, 1) })}
            />
          </div>
        ))}
      </div>
      <div className="filters">
        <Button
          size="sm"
          variant="secondary"
          icon={Plus}
          onClick={() => {
            const free = [...all.values()]
              .flat()
              .find(
                (c) =>
                  !scene.states.some(
                    (s) => s.target.deviceId === c.target.deviceId && s.target.point === c.target.point,
                  ),
              );
            if (free)
              put({ states: [...scene.states, { target: free.target, set: firstChange(free.point) }] });
          }}
        >
          Add a device
        </Button>
        {[...all.keys()].map((name) => (
          <Button
            key={name}
            size="sm"
            variant="ghost"
            icon={Camera}
            aria-pressed={room === name}
            onClick={() => capture(name)}
          >
            {name} as it is now
          </Button>
        ))}
      </div>
    </Modal>
  );
}

export function ScenesPage({ hub }: { hub: Ready }) {
  const [edit, setEdit] = useState<Scene | null>(null);
  const [remove, setRemove] = useState<Scene | null>(null);
  const owner = hub.setup.me.role === 'owner';
  const { scenes } = hub.setup;
  return (
    <>
      <PageHead title="Scenes" text="Several things at once, such as the lights for a film.">
        {owner && (
          <Button
            icon={Plus}
            onClick={() => setEdit({ id: newId(), name: '', icon: 'sparkles', states: [] })}
          >
            New scene
          </Button>
        )}
      </PageHead>
      {scenes.length ? (
        <div className="stack">
          {scenes.map((scene) => {
            const Icon = iconOf(scene.icon);
            return (
              <article className="az-card row" key={scene.id}>
                <Icon size={18} aria-hidden />
                <div className="row__main">
                  <strong>{scene.name}</strong>
                  <small>{sceneText(hub, scene)}</small>
                </div>
                {owner && (
                  <>
                    <IconButton
                      icon={Trash2}
                      label={`Remove ${scene.name}`}
                      onClick={() => setRemove(scene)}
                    />
                    <IconButton icon={Pencil} label={`Change ${scene.name}`} onClick={() => setEdit(scene)} />
                  </>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  icon={Play}
                  onClick={() => hub.send({ type: 'run-scene', id: scene.id })}
                >
                  Start
                </Button>
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState
          icon={Clapperboard}
          title="No scenes yet"
          text="Set a room the way you like it, then save it here as it is now."
        />
      )}
      {edit && <EditScene hub={hub} start={edit} onClose={() => setEdit(null)} />}
      {remove && (
        <Confirm
          title={`Remove ${remove.name}?`}
          text="Automations and dashboards that start it will show a gap."
          yes="Remove"
          run={() => hub.ask({ type: 'remove-scene', id: remove.id })}
          onClose={() => setRemove(null)}
        />
      )}
    </>
  );
}
