import type { AdapterMessage, Command, DeviceReport, Point, Value } from '../types.ts';
import type { Adapter } from './adapter.ts';

const POLL_MS = 5_000;
const ANSWER_MS = 4_000;
type Parts = Record<string, Record<string, unknown>>;

const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

/** A Shelly device of the second generation or later, over its own local interface. No cloud. */
export function shelly(options: { id: string; address: string; control?: boolean }): Adapter {
  const origin = `http://${options.address.replace(/^https?:\/\//, '').replace(/\/.*$/, '')}`;
  let timer: NodeJS.Timeout | undefined;
  let info: { id: string; name: string | null; model?: string } | null = null;
  let last: DeviceReport | null = null;
  let look: () => Promise<void> = async () => {};

  async function ask<T>(method: string, params: Record<string, string | number | boolean> = {}): Promise<T> {
    const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    const response = await fetch(`${origin}/rpc/${method}?${query}`, {
      signal: AbortSignal.timeout(ANSWER_MS),
      redirect: 'error',
    });
    if (response.status === 401)
      throw new Error('This Shelly asks for a password, which Homehub cannot give yet');
    if (!response.ok) throw new Error(`The Shelly said ${response.status}`);
    return (await response.json()) as T;
  }

  function points(parts: Parts, names: Record<string, string>, now: string): Point[] {
    const made: Point[] = [];
    const add = (
      ref: string,
      kind: Point['kind'],
      name: string,
      state: Record<string, Value | undefined>,
      unit?: string,
    ) => {
      const known = Object.fromEntries(
        Object.entries(state).filter((e): e is [string, Value] => e[1] !== undefined),
      );
      const old = last?.points.find((p) => p.ref === ref);
      const same = old && JSON.stringify(old.state) === JSON.stringify(known);
      made.push({
        ref,
        kind,
        name,
        unit,
        state: known,
        known: Object.keys(known).length > 0,
        changedAt: same ? old.changedAt : now,
      });
    };
    for (const [key, part] of Object.entries(parts)) {
      const [type = '', index = ''] = key.split(':');
      const name =
        names[key] ??
        `${type.charAt(0).toUpperCase()}${type.slice(1)}${index ? ` ${Number(index) + 1}` : ''}`;
      const on = typeof part.output === 'boolean' ? part.output : undefined;
      if (type === 'switch') add(key, 'switch', name, { on });
      else if (type === 'light') add(key, 'light', name, { on, level: num(part.brightness) });
      else if (type === 'cover')
        add(key, 'cover', name, {
          level:
            num(part.current_pos) ?? ({ open: 100, closed: 0 } as Record<string, number>)[String(part.state)],
        });
      else if (type === 'temperature') add(key, 'temperature', name, { value: num(part.tC) }, '°C');
      else if (type === 'humidity') add(key, 'humidity', name, { value: num(part.rh) }, '%');
      if (num(part.apower) !== undefined)
        add(`${key}/power`, 'power', `${name} power`, { value: num(part.apower) }, 'W');
    }
    return made;
  }

  return {
    id: options.id,

    async start(report: (message: AdapterMessage) => void) {
      let names: Record<string, string> = {};
      look = async () => {
        try {
          if (!info) {
            info = await ask<NonNullable<typeof info>>('Shelly.GetDeviceInfo');
            const config = await ask<Parts>('Shelly.GetConfig');
            names = Object.fromEntries(
              Object.entries(config).flatMap(([key, c]) =>
                typeof c?.name === 'string' ? [[key, c.name]] : [],
              ),
            );
          }
          const now = new Date().toISOString();
          last = {
            ref: info.id,
            name: info.name ?? info.model ?? info.id,
            room: null,
            heardAt: now,
            noticesLoss: true,
            points: points(await ask<Parts>('Shelly.GetStatus'), names, now),
          };
          report({ type: 'devices', devices: [last] });
          report({ type: 'present', refs: [last.ref] });
          report({ type: 'link', up: true });
        } catch (error) {
          report({ type: 'link', up: false, detail: error instanceof Error ? error.message : String(error) });
        }
      };
      await look();
      timer = setInterval(look, POLL_MS);
    },

    ...(options.control === true && {
      async execute({ point, set }: Command) {
        const [type, id = '0'] = point.split(':');
        const wanted = { id: Number(id) };
        if (type === 'switch') await ask('Switch.Set', { ...wanted, on: set.on === true });
        else if (type === 'light')
          await ask('Light.Set', {
            ...wanted,
            on: set.level === undefined ? set.on === true : set.level > 0,
            ...(set.level ? { brightness: set.level } : {}),
          });
        else if (type === 'cover' && set.level !== undefined)
          await (set.level === 0 || set.level === 100
            ? ask(set.level ? 'Cover.Open' : 'Cover.Close', wanted)
            : ask('Cover.GoToPosition', { ...wanted, pos: set.level }));
        else throw new Error('This Shelly cannot do that');
        await look();
      },
    }),

    async stop() {
      clearInterval(timer);
    },
  };
}
