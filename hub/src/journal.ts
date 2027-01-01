import { mkdirSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AuditEntry, AuditKind, LogEntry, LogLevel, Thought } from './types.ts';

const DAY = 86_400_000;
export const LOG_DAYS = 14;
export const AUDIT_DAYS = 365;
const THOUGHTS_KEPT = 500;
/** The same line again within this time only raises a count. */
const REPEAT_MS = 10 * 60_000;
const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error'];
const LONGEST = 2000;

/** Search words are plain text, so the signs SQL gives a meaning lose it. */
const like = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** What happened in Homehub and who did it, kept on this computer. */
export function openJournal(file: string) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, first INTEGER NOT NULL,
      level INTEGER NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL, times INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS log_at ON log (at);
    CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, at INTEGER NOT NULL, who TEXT NOT NULL,
      kind TEXT NOT NULL, what TEXT NOT NULL, why TEXT NOT NULL, status TEXT NOT NULL, item TEXT,
      before TEXT, after TEXT);
    CREATE INDEX IF NOT EXISTS audit_at ON audit (at);
    CREATE TABLE IF NOT EXISTS thoughts (id TEXT PRIMARY KEY, at INTEGER NOT NULL, why TEXT NOT NULL,
      knew TEXT NOT NULL, answer TEXT, problem TEXT, took INTEGER NOT NULL);
  `);
  const addLog = db.prepare('INSERT INTO log (at, first, level, source, text) VALUES (?, ?, ?, ?, ?)');
  const again = db.prepare(
    'UPDATE log SET at = ?, times = times + 1 WHERE id = (SELECT id FROM log WHERE text = ? AND source = ? AND at > ? ORDER BY at DESC LIMIT 1)',
  );
  const addAudit = db.prepare(
    `INSERT INTO audit (id, at, who, kind, what, why, status, item, before, after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET what = excluded.what, why = excluded.why, status = excluded.status`,
  );
  const addThought = db.prepare(
    'INSERT INTO thoughts (id, at, why, knew, answer, problem, took) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  let open = true;

  return {
    log(level: LogLevel, source: string, text: string, now = Date.now()) {
      if (!open) return;
      const line = text.slice(0, LONGEST);
      if (again.run(now, line, source, now - REPEAT_MS).changes) return;
      addLog.run(now, now, LEVELS.indexOf(level), source, line);
    },

    logs(q: {
      level?: LogLevel;
      source?: string;
      text?: string;
      before?: number;
      limit: number;
    }): LogEntry[] {
      const rows = db
        .prepare(
          `SELECT id, at, first, level, source, text, times FROM log
           WHERE level >= ? AND (? IS NULL OR source = ?) AND (? IS NULL OR text LIKE ? ESCAPE '\\') AND at < ?
           ORDER BY at DESC, id DESC LIMIT ?`,
        )
        .all(
          LEVELS.indexOf(q.level ?? 'debug'),
          q.source ?? null,
          q.source ?? null,
          q.text ? 1 : null,
          like(q.text ?? ''),
          q.before ?? Number.MAX_SAFE_INTEGER,
          q.limit,
        ) as unknown as (Omit<LogEntry, 'level'> & { level: number })[];
      return rows.map((r) => ({ ...r, level: LEVELS[r.level] ?? 'info' }));
    },

    /** Warnings and errors since a moment, for the health page. */
    troubles: (since: number): number =>
      Number(
        (db.prepare('SELECT COUNT(*) AS n FROM log WHERE level >= 3 AND at > ?').get(since) as { n: number })
          .n,
      ),

    audit(entry: AuditEntry) {
      if (!open) return;
      const text = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
      addAudit.run(
        entry.id,
        entry.at,
        entry.who,
        entry.kind,
        entry.what,
        entry.why,
        entry.status,
        entry.item,
        text(entry.before),
        text(entry.after),
      );
    },

    audits(q: {
      kinds?: AuditKind[];
      who?: string;
      item?: string;
      text?: string;
      from?: number;
      before?: number;
      limit: number;
    }): AuditEntry[] {
      const rows = db
        .prepare(
          `SELECT * FROM audit WHERE (? IS NULL OR kind IN (SELECT value FROM json_each(?)))
           AND (? IS NULL OR who = ?) AND (? IS NULL OR item = ?)
           AND (? IS NULL OR what LIKE ? ESCAPE '\\' OR why LIKE ? ESCAPE '\\' OR who LIKE ? ESCAPE '\\')
           AND at >= ? AND at < ? ORDER BY at DESC, rowid DESC LIMIT ?`,
        )
        .all(
          q.kinds?.length ? 1 : null,
          JSON.stringify(q.kinds ?? []),
          q.who ?? null,
          q.who ?? null,
          q.item ?? null,
          q.item ?? null,
          q.text ? 1 : null,
          like(q.text ?? ''),
          like(q.text ?? ''),
          like(q.text ?? ''),
          q.from ?? 0,
          q.before ?? Number.MAX_SAFE_INTEGER,
          q.limit,
        ) as unknown as (Omit<AuditEntry, 'before' | 'after'> & {
        before: string | null;
        after: string | null;
      })[];
      return rows.map((r) => ({
        ...r,
        before: r.before === null ? null : JSON.parse(r.before),
        after: r.after === null ? null : JSON.parse(r.after),
      }));
    },
    /** Everyone and everything that ever did something, for the filter. */
    actors: () =>
      (db.prepare('SELECT DISTINCT who FROM audit ORDER BY who').all() as { who: string }[]).map(
        (r) => r.who,
      ),

    think(t: Thought) {
      if (!open) return;
      addThought.run(
        t.id,
        t.at,
        JSON.stringify(t.why),
        t.knew,
        t.answer ? JSON.stringify(t.answer) : null,
        t.problem,
        t.took,
      );
    },
    thoughts: (before = Number.MAX_SAFE_INTEGER, limit = 30): Thought[] =>
      (
        db
          .prepare('SELECT * FROM thoughts WHERE at < ? ORDER BY at DESC LIMIT ?')
          .all(before, limit) as unknown as (Omit<Thought, 'why' | 'answer'> & {
          why: string;
          answer: string | null;
        })[]
      ).map((r) => ({ ...r, why: JSON.parse(r.why), answer: r.answer ? JSON.parse(r.answer) : null })),

    forgetOld(now = Date.now()) {
      db.prepare('DELETE FROM log WHERE at < ?').run(now - LOG_DAYS * DAY);
      db.prepare('DELETE FROM audit WHERE at < ?').run(now - AUDIT_DAYS * DAY);
      db.prepare(
        'DELETE FROM thoughts WHERE id NOT IN (SELECT id FROM thoughts ORDER BY at DESC LIMIT ?)',
      ).run(THOUGHTS_KEPT);
    },
    size: () => (file === ':memory:' ? 0 : statSync(file).size),
    close() {
      open = false;
      db.close();
    },
  };
}
export type Journal = ReturnType<typeof openJournal>;
