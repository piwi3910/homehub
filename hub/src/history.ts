import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Point, Sample } from './types.ts';

export const HISTORY_DAYS = 90;
const DAY = 86_400_000;

/** The one number that says how a point is doing, or null when it has none. */
export function numberOf({ kind, known, state }: Point): number | null {
  if (!known) return null;
  const { value, current, on, active, locked, level } = state;
  const main =
    kind === 'climate'
      ? current
      : kind === 'cover' || kind === 'garage'
        ? level
        : (on ?? active ?? locked ?? value);
  return typeof main === 'boolean' ? Number(main) : typeof main === 'number' ? main : null;
}

/** Points that are only on or off. Their history is steps, never an average. */
export const isStep = (samples: Sample[]) =>
  samples.every((s) => s.value === 0 || s.value === 1 || s.value === null);

/** Makes a long history small enough to draw, without hiding peaks. */
export function thin(samples: Sample[], most = 400): Sample[] {
  if (samples.length <= most) return samples;
  const size = Math.ceil(samples.length / (most / 2));
  const kept: Sample[] = [];
  for (let i = 0; i < samples.length; i += size) {
    const part = samples.slice(i, i + size);
    const unknown = part.find((s) => s.value === null);
    const low = part.reduce((a, b) => ((b.value ?? Infinity) < (a.value ?? Infinity) ? b : a));
    const high = part.reduce((a, b) => ((b.value ?? -Infinity) > (a.value ?? -Infinity) ? b : a));
    kept.push(...[...new Set([low, high, ...(unknown ? [unknown] : [])])].sort((a, b) => a.at - b.at));
  }
  return kept;
}

/** Remembers what every point measured, on this computer. */
export function openHistory(file: string) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS points (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS samples (point INTEGER NOT NULL, at INTEGER NOT NULL, value REAL,
      PRIMARY KEY (point, at)) WITHOUT ROWID;
  `);
  const addPoint = db.prepare('INSERT OR IGNORE INTO points (name) VALUES (?)');
  const add = db.prepare(
    'INSERT OR REPLACE INTO samples (point, at, value) SELECT id, ?, ? FROM points WHERE name = ?',
  );
  const range = db.prepare(
    'SELECT at, value FROM samples WHERE point = (SELECT id FROM points WHERE name = ?) AND at BETWEEN ? AND ? ORDER BY at',
  );
  const before = db.prepare(
    'SELECT at, value FROM samples WHERE point = (SELECT id FROM points WHERE name = ?) AND at < ? ORDER BY at DESC LIMIT 1',
  );
  const last = new Map<string, number | null>();
  let open = true;

  return {
    /** A null value marks a time when the state was unknown, so a graph shows a gap and not a guess. */
    keep(key: string, point: Point, at = Date.now()) {
      if (!open) return;
      const value = numberOf(point);
      if (last.get(key) === value || (value === null && !last.has(key))) return;
      if (!last.has(key)) addPoint.run(key);
      last.set(key, value);
      add.run(at, value, key);
    },
    /** Starts with the value that already held at the beginning. */
    read(key: string, from: number, to: number): Sample[] {
      const first = before.get(key, from) as Sample | undefined;
      const rest = range.all(key, from, to) as unknown as Sample[];
      return [...(first ? [{ at: from, value: first.value }] : []), ...rest.map((r) => ({ ...r }))];
    },
    forgetOld(now = Date.now()) {
      db.prepare('DELETE FROM samples WHERE at < ?').run(now - HISTORY_DAYS * DAY);
    },
    size: () => (file === ':memory:' ? 0 : statSync(file).size),
    close() {
      open = false;
      db.close();
    },
  };
}
export type History = ReturnType<typeof openHistory>;
