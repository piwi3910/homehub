import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { extname, join } from 'node:path';
import { WebSocketServer } from 'ws';
import { z } from 'zod';
import type { SimulatedHome } from './adapters/simulated-home.ts';
import type { Hub } from './hub.ts';
import { ClientRequest } from './request.ts';
import type { ServerMessage } from './types.ts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

const hostname = (value: string | undefined) => {
  try {
    return new URL(value?.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return '';
  }
};

export function serve(options: {
  hub: Hub;
  simulated: SimulatedHome | null;
  appDir: string;
  host: string;
  port: number;
  /** Names this hub may be opened under. Stops other websites from reaching it through a browser. */
  allowedHosts: string[];
}) {
  const { hub, simulated, appDir } = options;
  const allowed = new Set(['localhost', '127.0.0.1', '[::1]', ...options.allowedHosts]);
  const trusted = (req: IncomingMessage) =>
    allowed.has(hostname(req.headers.host)) &&
    (req.headers.origin === undefined || allowed.has(hostname(req.headers.origin)));

  const http = createServer((req, res) => {
    if (!trusted(req)) return void res.writeHead(403).end('This name is not allowed. See HOMEHUB_HOSTS.');
    if (req.method !== 'GET') return void res.writeHead(405).end();
    // URL resolves any "..", and encoded characters stay encoded, so this cannot leave the folder.
    const asked = join(appDir, new URL(req.url ?? '/', 'http://hub').pathname);
    const file =
      asked.startsWith(appDir) && existsSync(asked) && statSync(asked).isFile()
        ? asked
        : join(appDir, 'index.html');
    if (!existsSync(file)) return void res.writeHead(404).end('The app is not built yet. Run: npm run build');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16_384 });
  http.on('upgrade', (req, socket, head) => {
    if (!trusted(req) || req.url !== '/ws') return void socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => sockets.emit('connection', ws, req));
  });

  async function handle(request: ClientRequest) {
    switch (request.type) {
      case 'change':
        return hub.people.change(request.deviceId, request.point, request.set);
      case 'undo':
        return hub.people.undo(request.id);
      case 'answer':
        return hub.people.answer(request.id, request.yes);
      case 'ask':
        return hub.people.ask(request.text);
      case 'pause':
        return hub.people.pause(request.on);
      case 'scenario':
        return simulated?.play(request.id);
    }
  }

  sockets.on('connection', (ws) => {
    const send = (message: ServerMessage) => ws.send(JSON.stringify(message));
    const disconnect = hub.connect(send);
    send({ type: 'scenarios', scenarios: simulated?.scenarios ?? [] });
    ws.on('close', disconnect);
    ws.on('error', disconnect);
    ws.on('message', async (data) => {
      try {
        await handle(ClientRequest.parse(JSON.parse(String(data))));
      } catch (error) {
        const message = error instanceof Error && !(error instanceof z.ZodError) ? error.message : null;
        send({ type: 'error', message: message ?? 'That request did not make sense' });
      }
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
