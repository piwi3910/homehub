import { Bonjour } from 'bonjour-service';
import type { ConnectionType } from './config.ts';
import type { Found } from './types.ts';

const LOOK_MS = 5_000;

/** What devices call themselves on the network, and whether Homehub can connect to them. */
const KINDS: Record<string, { what: string; type: ConnectionType | null }> = {
  'home-assistant': { what: 'Home Assistant', type: 'home-assistant' },
  shelly: { what: 'Shelly', type: 'shelly' },
  mqtt: { what: 'MQTT server, for Zigbee2MQTT', type: 'zigbee2mqtt' },
  esphomelib: { what: 'ESPHome device', type: null },
  hue: { what: 'Philips Hue bridge', type: null },
  wled: { what: 'WLED light', type: null },
  'slzb-06': { what: 'Zigbee coordinator', type: null },
  matter: { what: 'Matter device', type: null },
  googlecast: { what: 'Google Cast', type: null },
  sonos: { what: 'Sonos speaker', type: null },
  hap: { what: 'HomeKit accessory', type: null },
};

/** Listens for devices that announce themselves on the home network. It sends nothing to the devices. */
export async function lookAround(known: (address: string) => boolean): Promise<Found[]> {
  const bonjour = new Bonjour(undefined, () => {});
  const found = new Map<string, Found>();
  for (const [kind, { what, type }] of Object.entries(KINDS))
    bonjour.find({ type: kind }, (service) => {
      const host = service.addresses?.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? service.host;
      if (!host) return;
      const address =
        type === 'home-assistant'
          ? `http://${host}:${service.port}`
          : type === 'zigbee2mqtt'
            ? `mqtt://${host}:${service.port}`
            : host;
      found.set(`${kind} ${host}`, { name: service.name, address, what, type, connected: known(address) });
    });
  await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  await new Promise<void>((resolve) => bonjour.destroy(() => resolve()));
  return [...found.values()].sort(
    (a, b) => Number(b.type !== null) - Number(a.type !== null) || a.name.localeCompare(b.name),
  );
}
