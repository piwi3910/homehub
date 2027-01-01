import type { Connection } from '../config.ts';
import type { ConnectionType } from '../services.ts';
import type { Adapter } from './adapter.ts';
import { homeAssistant } from './home-assistant.ts';
import { mqttDevices } from './mqtt-devices.ts';
import { shelly } from './shelly.ts';
import { sonos } from './sonos.ts';
import { wled } from './wled.ts';
import { zigbee2mqtt } from './zigbee2mqtt.ts';

/** Services with an address. The others live inside Homehub, and the setup makes them. */
type Outside = Exclude<ConnectionType, 'virtual' | 'simulated'>;
type Open = (c: Connection & { address: string }, control: boolean) => Omit<Adapter, 'id'>;

/** How to talk to each service. What it is called and asks for is in services.ts. */
const OPEN: Record<Outside, Open> = {
  'home-assistant': (c, control) =>
    homeAssistant({ url: c.address, token: c.secret ?? '', zigbeeTopic: c.topic, control }),
  zigbee2mqtt: (c, control) =>
    zigbee2mqtt({ id: c.id, url: c.address, user: c.user, password: c.secret, topic: c.topic, control }),
  mqtt: (c, control) =>
    mqttDevices({
      id: c.id,
      url: c.address,
      user: c.user,
      password: c.secret,
      prefix: c.options?.prefix,
      control,
    }),
  shelly: (c, control) => shelly({ id: c.id, address: c.address, control }),
  wled: (c, control) => wled({ id: c.id, address: c.address, control }),
  sonos: (c, control) => sonos({ id: c.id, address: c.address, control }),
};

/** An adapter for a connection. While Homehub only watches, it has no way to send a command. */
export const openService = (
  c: Connection & { type: Outside; address: string },
  control: boolean,
): Adapter => ({
  ...OPEN[c.type](c, control),
  id: c.id,
});
