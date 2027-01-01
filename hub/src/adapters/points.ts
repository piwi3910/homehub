import type { Kind, Point, Value } from '../types.ts';

/** Builds points that keep their time until their state changes. For adapters that read everything each time. */
export function pointMaker(before: Point[] | undefined, now: string) {
  const made: Point[] = [];
  return {
    made,
    add(
      ref: string,
      kind: Kind,
      name: string,
      state: Record<string, Value | undefined>,
      more: Pick<Point, 'unit' | 'can'> = {},
    ) {
      const known = Object.fromEntries(
        Object.entries(state).filter((e): e is [string, Value] => e[1] !== undefined),
      );
      const old = before?.find((p) => p.ref === ref);
      made.push({
        ref,
        kind,
        name,
        ...more,
        state: known,
        known: Object.keys(known).length > 0,
        changedAt: old && JSON.stringify(old.state) === JSON.stringify(known) ? old.changedAt : now,
      });
    },
  };
}

/** The host and port in what people typed as an address. */
export const bare = (address: string) => address.replace(/^https?:\/\//, '').replace(/\/.*$/, '');

/** Looks at something every few seconds until stopped, and never twice at once. */
export function every(ms: number, look: () => Promise<void>) {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const turn = async () => {
    await look();
    if (!stopped) timer = setTimeout(turn, ms);
  };
  return {
    start: turn,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
export const why = (error: unknown) =>
  error instanceof Error
    ? error.name === 'TimeoutError'
      ? 'It did not answer in time'
      : error.message === 'fetch failed'
        ? 'It does not answer at this address'
        : error.message
    : String(error);
