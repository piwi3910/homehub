import { expect, it } from 'vitest';
import { fromRequest } from '../src/audit.ts';
import { openJournal } from '../src/journal.ts';
import type { AuditEntry, HouseState, Setup } from '../src/types.ts';

const entry = (id: string, at: number, extra: Partial<AuditEntry> = {}): AuditEntry => ({
  id,
  at,
  who: 'Robin',
  kind: 'setup',
  what: 'Changed the room Kitchen',
  why: '',
  status: 'done',
  item: null,
  before: null,
  after: null,
  ...extra,
});

it('counts a line that keeps coming back, and finds it by level, source and words', () => {
  const journal = openJournal(':memory:');
  for (let i = 0; i < 5; i++) journal.log('warn', 'z', 'No answer from 100% lamp', 1000 + i);
  journal.log('info', 'homehub', 'Started', 2000);
  const [first, ...rest] = journal.logs({ level: 'warn', limit: 10 });
  expect(first).toMatchObject({ times: 5, first: 1000, at: 1004, level: 'warn', source: 'z' });
  expect(rest).toEqual([]);
  expect(journal.logs({ text: '100%', limit: 10 })).toHaveLength(1);
  // A sign that means "anything" to a database is only a sign here.
  expect(journal.logs({ text: '%started%', limit: 10 })).toHaveLength(0);
  expect(journal.logs({ source: 'homehub', limit: 10 })).toHaveLength(1);
});

it('keeps who changed what, with what it was before, and updates one that got an outcome', () => {
  const journal = openJournal(':memory:');
  journal.audit(entry('a', 1, { before: { on: true }, after: { on: false } }));
  journal.audit(entry('b', 2, { who: 'AI', kind: 'ai', status: 'asked', what: 'Lock the door' }));
  journal.audit(entry('b', 2, { who: 'AI', kind: 'ai', status: 'done', what: 'Lock the door' }));
  expect(journal.audits({ kinds: ['setup'], limit: 5 })).toMatchObject([{ before: { on: true } }]);
  expect(journal.audits({ text: 'lock', limit: 5 })).toMatchObject([{ status: 'done' }]);
  expect(journal.audits({ before: 2, limit: 5 }).map((e) => e.id)).toEqual(['a']);
  expect(journal.actors()).toEqual(['AI', 'Robin']);
});

it('forgets what is old', () => {
  const journal = openJournal(':memory:');
  journal.log('info', 'homehub', 'Long ago', 1);
  journal.audit(entry('a', 1));
  journal.forgetOld();
  expect(journal.logs({ limit: 5 })).toEqual([]);
  expect(journal.audits({ limit: 5 })).toEqual([]);
});

it('never writes down a password, a token or a key', () => {
  const setup = { connections: [], accounts: [], ai: {}, automations: [] } as unknown as Setup;
  const house = { devices: [] } as unknown as HouseState;
  const SECRET = 'do-not-write-this';
  const connection = {
    type: 'home-assistant' as const,
    name: 'Other',
    address: 'http://ha.test',
    mode: 'watch' as const,
    secret: SECRET,
  };
  const requests = [
    { type: 'save-connection' as const, connection },
    {
      type: 'save-ai' as const,
      ai: { url: '', model: '', effort: '' as const, callsPerDay: 1, key: SECRET },
    },
    { type: 'add-account' as const, name: 'Kim', password: SECRET, role: 'member' as const },
    { type: 'reset-password' as const, id: 'x', password: SECRET },
    { type: 'my-password' as const, old: SECRET, password: SECRET },
  ];
  for (const r of requests) {
    const told = fromRequest(r as Parameters<typeof fromRequest>[0], setup, house, () => undefined);
    expect(told).not.toBeNull();
    expect(JSON.stringify(told)).not.toContain(SECRET);
  }
});
