import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import { ClientRequest } from './request.ts';
import type { OpenSetup } from './setup.ts';
import type { ServerMessage } from './types.ts';
import type { Vault } from './vault.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const COOKIE = 'homehub';
/** Backups come back in through the socket, so it takes more than a click needs. */
const LARGEST_MESSAGE = 4_000_000;
const TRIES = { most: 8, within: 5 * 60_000 };

/** The app numbers its requests, so it knows which answer belongs to which. */
const Envelope = z.object({ id: z.number(), request: z.unknown() });
const Login = z.strictObject({ name: z.string().max(80), password: z.string().max(200) });

const hostname = (value: string | undefined) => {
  try {
    return new URL(value?.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return '';
  }
};

const tokenOf = (req: IncomingMessage) =>
  req.headers.cookie
    ?.split(/; */)
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

async function bodyOf(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const part of req) {
    text += part;
    if (text.length > 10_000) throw new Error('Too large');
  }
  return JSON.parse(text);
}

export function serve(options: {
  setup: OpenSetup;
  vault: Vault;
  appDir: string;
  host: string;
  port: number;
  /** Names this hub may be opened under. Stops other websites from reaching it through a browser. */
  allowedHosts: string[];
}) {
  const { setup, vault, appDir } = options;
  const allowed = new Set(['localhost', '127.0.0.1', '[::1]', ...options.allowedHosts]);
  const trusted = (req: IncomingMessage) =>
    allowed.has(hostname(req.headers.host)) &&
    (req.headers.origin === undefined || allowed.has(hostname(req.headers.origin)));

  const failures = new Map<string, number[]>();
  const failed = (who: string) => (failures.get(who) ?? []).filter((at) => Date.now() - at < TRIES.within);

  const reply = (res: ServerResponse, status: number, body: object, cookie?: string) => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...(cookie !== undefined && { 'set-cookie': cookie }),
    });
    res.end(JSON.stringify(body));
  };
  const cookie = (value: string, seconds: number) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}`;

  async function api(path: string, req: IncomingMessage, res: ServerResponse) {
    if (path === '/api/me' && req.method === 'GET')
      return reply(res, 200, { me: vault.whoHas(tokenOf(req)), firstTime: vault.accounts().length === 0 });
    // Only a page can send JSON like this, and only from an address that is allowed.
    if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json'))
      return reply(res, 405, { error: 'Not possible' });
    if (path === '/api/logout') {
      const gone = vault.whoHas(tokenOf(req));
      if (gone) setup.access(gone.name, 'Logged out', true);
      vault.endSession(tokenOf(req) ?? '');
      return reply(res, 200, {}, cookie('', 0));
    }
    if (path !== '/api/login' && path !== '/api/first-owner') return reply(res, 404, { error: 'Not here' });
    const who = req.socket.remoteAddress ?? '';
    if (failed(who).length >= TRIES.most)
      return reply(res, 429, { error: 'Too many tries. Wait five minutes.' });
    const { name, password } = Login.parse(await bodyOf(req));
    if (path === '/api/first-owner' && vault.accounts().length)
      return reply(res, 403, { error: 'This home already has an owner. Log in instead.' });
    const member =
      path === '/api/first-owner'
        ? await vault.addAccount(name, password, 'owner')
        : await vault.check(name, password);
    if (!member) {
      failures.set(who, [...failed(who), Date.now()]);
      setup.access(name.trim() || 'Someone', `Could not log in from ${who}`, false);
      return reply(res, 401, { error: 'That name and password do not match' });
    }
    setup.access(member.name, `Logged in from ${who}`, true);
    const { token, seconds } = vault.startSession(member.id);
    return reply(res, 200, { me: member }, cookie(token, seconds));
  }

  const http = createServer((req, res) => {
    if (!trusted(req)) return void res.writeHead(403).end('This name is not allowed. See HOMEHUB_HOSTS.');
    // URL resolves any "..", and encoded characters stay encoded, so this cannot leave the folder.
    const path = new URL(req.url ?? '/', 'http://hub').pathname;
    if (path.startsWith('/api/'))
      return void api(path, req, res).catch((error) =>
        reply(res, 400, {
          error:
            error instanceof z.ZodError || error instanceof SyntaxError
              ? 'That did not make sense'
              : error.message,
        }),
      );
    if (req.method !== 'GET') return void res.writeHead(405).end();
    const asked = join(appDir, path);
    const file =
      asked.startsWith(appDir) && existsSync(asked) && statSync(asked).isFile()
        ? asked
        : join(appDir, 'index.html');
    if (!existsSync(file)) return void res.writeHead(404).end('The app is not built yet. Run: npm run build');
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      // Files with a hash in their name never change. The page itself does, with every update.
      'cache-control': path.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    createReadStream(file).pipe(res);
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: LARGEST_MESSAGE });
  http.on('upgrade', (req, socket, head) => {
    const token = tokenOf(req);
    const me = vault.whoHas(token);
    if (!trusted(req) || req.url !== '/ws' || !me) return void socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const send = (message: ServerMessage) => ws.send(JSON.stringify(message));
      const disconnect = setup.connect(send, me);
      ws.on('close', disconnect);
      ws.on('error', disconnect);
      ws.on('message', async (data) => {
        let id: number | null = null;
        try {
          // Someone who was removed or got a new password must not go on in an open page.
          const now = vault.whoHas(token);
          if (!now) return ws.close(4001, 'Log in again');
          const message = Envelope.parse(JSON.parse(String(data)));
          id = message.id;
          const result = await setup.handle(ClientRequest.parse(message.request), now);
          send({ type: 'reply', id, result });
        } catch (error) {
          const message =
            error instanceof z.ZodError
              ? `That is not complete: ${error.issues[0]?.message ?? 'something is missing'}`
              : error instanceof Error
                ? error.message
                : 'That did not work';
          send(id === null ? { type: 'error', message } : { type: 'reply', id, error: message });
        }
      });
    });
  });

  return new Promise<{ port: number; close: () => void }>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port, options.host, () => {
      const address = http.address();
      resolve({
        port: typeof address === 'object' && address ? address.port : options.port,
        close: () => {
          for (const ws of sockets.clients) ws.terminate();
          http.close();
        },
      });
    });
  });
}
