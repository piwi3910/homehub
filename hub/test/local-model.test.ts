import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { localModel } from '../src/local-model.ts';

const look = { text: 'HOUSE made up', handles: new Map() };
const decision = {
  saw: 'All is well',
  actions: [],
  walk_in: [],
  say: null,
  later: null,
  look_again_minutes: null,
};
const reply = (content: string | null, finish_reason = 'stop') =>
  JSON.stringify({ choices: [{ message: { content }, finish_reason }] });

const open: (() => void)[] = [];
afterEach(() => {
  for (const close of open.splice(0)) close();
});

async function modelServer(answer: (res: ServerResponse) => void) {
  const requests: { url: string | undefined; auth: string | undefined; body: Record<string, unknown> }[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    answer(res);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  open.push(() => server.close());
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/v1`;
  return { requests, ...localModel({ url, model: 'some-model', key: 'k', timeoutMs: 300 }) };
}

describe('a local model', () => {
  it('gets the house and a schema, and gives a decision', async () => {
    const { requests, think } = await modelServer((res) => res.end(reply(JSON.stringify(decision))));
    expect(await think(look)).toEqual(decision);
    expect(requests).toMatchObject([
      {
        url: '/v1/chat/completions',
        auth: 'Bearer k',
        body: {
          model: 'some-model',
          messages: [{ role: 'system' }, { role: 'user', content: look.text }],
          response_format: { type: 'json_schema', json_schema: { schema: { type: 'object' } } },
        },
      },
    ]);
  });

  it('may think out loud before it answers', async () => {
    const thought = `<think>\nHm, {"saw": 1}?\n</think>\n\n${JSON.stringify(decision)}`;
    const { think } = await modelServer((res) => res.end(reply(thought)));
    expect(await think(look)).toEqual(decision);
  });

  it.each([
    ['an answer that does not fit', reply('{"saw":"hm"}')],
    ['an answer that was cut off', reply(JSON.stringify(decision), 'length')],
    ['no answer', reply(null)],
  ])('does not act on %s', async (_, body) => {
    const { requests, think } = await modelServer((res) => res.end(body));
    await expect(think(look)).rejects.toThrow();
    expect(requests).toHaveLength(2);
  });

  it.each(['http://1.1.1.1/v1', 'http://[2606:4700:4700::1111]/v1', 'http://172.32.0.1/v1'])(
    'never sends the house to %s, outside the home',
    async (url) => {
      await expect(localModel({ url, model: 'm' }).think(look)).rejects.toThrow('outside the home network');
    },
  );

  it('does not follow a redirect', async () => {
    const { requests, think } = await modelServer((res) =>
      res.writeHead(307, { location: '/v1/elsewhere' }).end(),
    );
    await expect(think(look)).rejects.toThrow();
    expect(requests.every((r) => r.url === '/v1/chat/completions')).toBe(true);
  });

  it('gets a second try', async () => {
    let tries = 0;
    const { think } = await modelServer((res) => res.end(reply(tries++ ? JSON.stringify(decision) : 'oops')));
    expect(await think(look)).toEqual(decision);
  });

  it('is not waited for when it is slow', async () => {
    const { requests, think } = await modelServer(() => {});
    await expect(think(look)).rejects.toThrow('took too long');
    expect(requests).toHaveLength(1);
  });

  it('is checked without sending anything about the house', async () => {
    const { requests, check } = await modelServer((res) => res.end(reply(JSON.stringify(decision))));
    await check();
    expect(JSON.stringify(requests[0]?.body.messages)).toContain('connection test');
  });
});
