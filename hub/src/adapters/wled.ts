import type { Command, DeviceReport } from '../types.ts';
import type { Adapter } from './adapter.ts';
import { bare, every, pointMaker, why } from './points.ts';

const POLL_MS = 5_000;
const ANSWER_MS = 4_000;

interface Wled {
  state: { on: boolean; bri: number; seg?: { id: number; col?: number[][] }[] };
  info: {
    name: string;
    ver: string;
    mac: string;
    brand?: string;
    leds?: { count: number; lc?: number };
    wifi?: { signal: number };
  };
}
const toHex = (rgb: number[]) =>
  `#${rgb
    .slice(0, 3)
    .map((n) => n.toString(16).padStart(2, '0'))
    .join('')}`;

/** A light that runs WLED, over its own JSON interface. */
export function wled(options: { id: string; address: string; control?: boolean }): Adapter {
  const origin = `http://${bare(options.address)}`;
  let last: Wled | null = null;
  let device: DeviceReport | null = null;
  let loop: ReturnType<typeof every> | undefined;
  let look = async () => {};

  async function ask<T>(path: string, body?: object): Promise<T> {
    const response = await fetch(`${origin}${path}`, {
      signal: AbortSignal.timeout(ANSWER_MS),
      redirect: 'error',
      ...(body && {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
    if (!response.ok) throw new Error(`WLED said ${response.status}`);
    return (await response.json()) as T;
  }

  return {
    id: options.id,

    async start(report) {
      look = async () => {
        try {
          const now = new Date().toISOString();
          last = await ask<Wled>('/json/si');
          const { state, info } = last;
          if (!info?.mac || typeof state?.on !== 'boolean') throw new Error('This is not a WLED light');
          const points = pointMaker(device?.points, now);
          const color = state.seg?.[0]?.col?.[0];
          points.add(
            'light',
            'light',
            'Light',
            {
              on: state.on,
              level: Math.round((state.bri / 255) * 100),
              color: color && color.length >= 3 ? toHex(color) : undefined,
            },
            // The first bit says that the lamp can show colours.
            (info.leds?.lc ?? 1) & 1 ? { can: { color: true } } : {},
          );
          device = {
            ref: info.mac,
            name: info.name,
            room: null,
            heardAt: now,
            noticesLoss: true,
            points: points.made,
          };
          report({ type: 'devices', devices: [device] });
          report({ type: 'present', refs: [info.mac] });
          report({
            type: 'link',
            up: true,
            facts: {
              Version: info.ver,
              ...(info.leds && { LEDs: String(info.leds.count) }),
              ...(info.wifi && { 'Wi-Fi signal': `${info.wifi.signal}%` }),
            },
          });
        } catch (error) {
          report({ type: 'link', up: false, detail: why(error) });
        }
      };
      loop = every(POLL_MS, () => look());
      await loop.start();
    },

    ...(options.control === true && {
      async execute({ set }: Command) {
        const color =
          set.color && [1, 3, 5].map((i) => Number.parseInt(set.color?.slice(i, i + 2) ?? '0', 16));
        const off = set.on === false || set.level === 0;
        await ask('/json/state', {
          on: !off,
          ...(set.level && { bri: Math.max(1, Math.round(set.level * 2.55)) }),
          ...(color && { seg: (last?.state.seg ?? [{ id: 0 }]).map(({ id }) => ({ id, col: [color] })) }),
        });
        await look();
      },
    }),

    async stop() {
      loop?.stop();
    },
  };
}
