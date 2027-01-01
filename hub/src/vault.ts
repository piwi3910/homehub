import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import type { AiSettings, Connection, Role } from './config.ts';

const derive = promisify(scrypt) as (password: string, salt: string, length: number) => Promise<Buffer>;
const SESSION_MS = 90 * 86_400_000;
export const SHORTEST_PASSWORD = 8;

interface Account {
  id: string;
  name: string;
  role: Role;
  salt: string;
  hash: string;
}
interface Secrets {
  accounts: Account[];
  sessions: { token: string; accountId: string; until: number }[];
  connections: Connection[];
  ai: AiSettings | null;
}
export type Member = Pick<Account, 'id' | 'name' | 'role'>;

const plain = ({ id, name, role }: Account): Member => ({ id, name, role });

/**
 * Accounts, sessions and the secrets of connections. They live in one file that only this user of the
 * computer can read, apart from the rest, so that a backup or the message bus never holds them.
 */
export function openVault(file: string) {
  const empty: Secrets = { accounts: [], sessions: [], connections: [], ai: null };
  const data: Secrets = existsSync(file) ? { ...empty, ...JSON.parse(readFileSync(file, 'utf8')) } : empty;

  function save() {
    mkdirSync(dirname(file), { recursive: true });
    // Written next to it and moved, so a crash never leaves half a file.
    writeFileSync(`${file}.new`, JSON.stringify(data, null, 2), { mode: 0o600 });
    chmodSync(`${file}.new`, 0o600);
    renameSync(`${file}.new`, file);
  }

  const byName = (name: string) =>
    data.accounts.find((a) => a.name.toLowerCase() === name.trim().toLowerCase());

  async function locked(password: string) {
    if (password.length < SHORTEST_PASSWORD)
      throw new Error(`Use a password of at least ${SHORTEST_PASSWORD} characters`);
    const salt = randomBytes(16).toString('hex');
    return { salt, hash: (await derive(password, salt, 64)).toString('hex') };
  }

  return {
    accounts: () => data.accounts.map(plain),

    async addAccount(name: string, password: string, role: Role): Promise<Member> {
      const secret = await locked(password);
      if (!name.trim()) throw new Error('Give a name');
      if (byName(name)) throw new Error('Someone already uses that name');
      const account = { id: randomUUID(), name: name.trim(), role, ...secret };
      data.accounts.push(account);
      save();
      return plain(account);
    },

    async setPassword(id: string, password: string) {
      const secret = await locked(password);
      const account = data.accounts.find((a) => a.id === id);
      if (!account) throw new Error('That person has no account');
      Object.assign(account, secret);
      // Whoever knew the old password is logged out.
      data.sessions = data.sessions.filter((s) => s.accountId !== id);
      save();
    },

    removeAccount(id: string) {
      const left = data.accounts.filter((a) => a.id !== id);
      if (!left.some((a) => a.role === 'owner')) throw new Error('The home needs at least one owner');
      data.accounts = left;
      data.sessions = data.sessions.filter((s) => s.accountId !== id);
      save();
    },

    async check(name: string, password: string): Promise<Member | null> {
      const account = byName(name);
      // Takes as long for a name that does not exist, so names cannot be guessed by timing.
      const hash = await derive(password, account?.salt ?? 'nobody', 64);
      return account && timingSafeEqual(hash, Buffer.from(account.hash, 'hex')) ? plain(account) : null;
    },

    startSession(accountId: string) {
      const token = randomBytes(32).toString('base64url');
      const now = Date.now();
      data.sessions = [
        ...data.sessions.filter((s) => s.until > now),
        { token, accountId, until: now + SESSION_MS },
      ];
      save();
      return { token, seconds: SESSION_MS / 1000 };
    },
    endSession(token: string) {
      data.sessions = data.sessions.filter((s) => s.token !== token);
      save();
    },
    whoHas(token: string | undefined): Member | null {
      const session = data.sessions.find((s) => s.token === token && s.until > Date.now());
      const account = session && data.accounts.find((a) => a.id === session.accountId);
      return account ? plain(account) : null;
    },

    connections: () => data.connections,
    keepConnection(connection: Connection) {
      const i = data.connections.findIndex((c) => c.id === connection.id);
      if (i < 0) data.connections.push(connection);
      else data.connections[i] = connection;
      save();
    },
    dropConnection(id: string) {
      data.connections = data.connections.filter((c) => c.id !== id);
      save();
    },

    ai: () => data.ai,
    keepAi(ai: AiSettings) {
      data.ai = ai;
      save();
    },
  };
}
export type Vault = ReturnType<typeof openVault>;
