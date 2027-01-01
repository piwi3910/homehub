import { useState } from 'react';
import type { ConnectionType, Mode } from '../../hub/src/config.ts';
import type { ConnectionView } from '../../hub/src/types.ts';
import { Button } from './azrty/ui.tsx';
import type { Ready } from './hub.ts';
import { Field, Input, Modal, Problem, Select, useTask } from './parts.tsx';

export const TYPES: Record<ConnectionType, string> = {
  'home-assistant': 'Home Assistant',
  zigbee2mqtt: 'Zigbee2MQTT',
  shelly: 'Shelly',
  virtual: 'Virtual switches',
  simulated: 'Made-up home',
};
export const MODES: [Mode, string][] = [
  ['watch', 'Only watch'],
  ['people', 'People may control'],
  ['all', 'People and the AI may control'],
];
export const MODE_HINT: Record<Mode, string> = {
  watch: 'Homehub reads and changes nothing. The AI and automations show what they would do.',
  people: 'You and your automations can change things. The AI only shows what it would do.',
  all: 'The AI acts by itself within its limits. It still asks about locks, garage doors and alarms.',
};

export function ConnectionForm({
  hub,
  start,
  onClose,
}: {
  hub: Ready;
  start: Partial<ConnectionView> & { type: ConnectionType; name: string };
  onClose: () => void;
}) {
  const [name, setName] = useState(start.name);
  const [address, setAddress] = useState(start.address ?? '');
  const [user, setUser] = useState('');
  const [secret, setSecret] = useState('');
  const [topic, setTopic] = useState('');
  const [mode, setMode] = useState<Mode>(start.mode ?? 'watch');
  const task = useTask();
  const { type } = start;
  const reaches = type !== 'virtual' && type !== 'simulated';
  const save = () =>
    hub.ask({
      type: 'save-connection',
      connection: {
        ...(start.id && { id: start.id }),
        type,
        name,
        mode,
        ...(reaches && { address: address.trim() }),
        ...(user && { user }),
        ...(secret && { secret }),
        ...(topic && { topic }),
      },
    });
  return (
    <Modal
      title={start.id ? `Change ${start.name}` : `Connect ${TYPES[type]}`}
      onClose={onClose}
      onSubmit={async () => (await task.run(save)) && onClose()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={task.busy}>
            {task.busy ? 'Connecting…' : start.id ? 'Save' : 'Connect'}
          </Button>
        </>
      }
    >
      <Problem error={task.error} />
      <Field label="Name">
        <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      </Field>
      {reaches && (
        <Field label="Address" hint="Homehub only connects to addresses on your home network.">
          <Input
            value={address}
            placeholder={
              type === 'zigbee2mqtt'
                ? 'mqtt://mqtt.local:1883'
                : type === 'shelly'
                  ? 'shelly.local'
                  : 'http://homeassistant.local:8123'
            }
            onChange={(e) => setAddress(e.target.value)}
          />
        </Field>
      )}
      {type === 'zigbee2mqtt' && (
        <Field
          label="MQTT user"
          hint={start.id ? 'Leave empty to use none.' : 'Empty if your server needs none.'}
        >
          <Input autoComplete="off" value={user} onChange={(e) => setUser(e.target.value)} />
        </Field>
      )}
      {(type === 'home-assistant' || type === 'zigbee2mqtt') && (
        <Field
          label={type === 'home-assistant' ? 'Access token' : 'MQTT password'}
          hint={
            start.hasSecret
              ? 'Leave empty to keep the one you have.'
              : type === 'home-assistant'
                ? 'In Home Assistant, open your profile, then Security, and create a long-lived access token.'
                : undefined
          }
        >
          <Input
            type="password"
            autoComplete="off"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
        </Field>
      )}
      {type === 'zigbee2mqtt' && (
        <Field label="Base topic">
          <Input value={topic} placeholder="zigbee2mqtt" onChange={(e) => setTopic(e.target.value)} />
        </Field>
      )}
      {type !== 'virtual' && (
        <Field label="What Homehub may do" hint={MODE_HINT[mode]}>
          <Select value={mode} options={MODES} onChange={(e) => setMode(e.target.value as Mode)} />
        </Field>
      )}
    </Modal>
  );
}
