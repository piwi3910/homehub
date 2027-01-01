import { Bonjour } from 'bonjour-service';
import { CONNECTION_TYPES, service } from './services.ts';
import type { Found } from './types.ts';

const LOOK_MS = 5_000;

/** What else people often have. Homehub cannot connect to these by itself yet. */
const OTHERS: Record<string, string> = {
  esphomelib: 'ESPHome device',
  hue: 'Philips Hue bridge',
  'slzb-06': 'Zigbee coordinator',
  matter: 'Matter device',
  googlecast: 'Google Cast',
  hap: 'HomeKit accessory',
};

const KINDS = [
  ...CONNECTION_TYPES.flatMap((type) => {
    const { title, announces } = service(type);
    return announces ? [{ kind: announces.type, what: title, type, address: announces.address }] : [];
  }),
  ...Object.entries(OTHERS).map(([kind, what]) => ({ kind, what, type: null, address: undefined })),
];

/** Listens for devices that announce themselves on the home network. It sends nothing to the devices. */
export async function lookAround(known: (address: string) => boolean): Promise<Found[]> {
  const bonjour = new Bonjour(undefined, () => {});
  const found = new Map<string, Found>();
  for (const { kind, what, type, address: addressOf } of KINDS)
    bonjour.find({ type: kind }, (heard) => {
      const host = heard.addresses?.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? heard.host;
      if (!host) return;
      const address = addressOf?.(host, heard.port) ?? host;
      found.set(`${kind} ${host}`, { name: heard.name, address, what, type, connected: known(address) });
    });
  await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
  await new Promise<void>((resolve) => bonjour.destroy(() => resolve()));
  return [...found.values()].sort(
    (a, b) => Number(b.type !== null) - Number(a.type !== null) || a.name.localeCompare(b.name),
  );
}
