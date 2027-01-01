import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

const bodyOf = async (request: IncomingMessage) => {
  let text = '';
  for await (const part of request) text += part;
  return text;
};
async function serve(answer: (path: string, body: string, headers: IncomingMessage['headers']) => string) {
  const server = createServer(async (request, response) => {
    response.end(answer(request.url ?? '', await bodyOf(request), request.headers));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { address: `127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

/** A lamp that answers like WLED. */
export async function fakeWled() {
  const state = {
    on: true,
    bri: 127,
    seg: [
      { id: 0, col: [[255, 0, 0]] },
      { id: 1, col: [[0, 0, 255]] },
    ],
  };
  const asked: string[] = [];
  const info = {
    name: 'Shelf strip',
    ver: '0.15.0',
    mac: 'aabbccddeeff',
    leds: { count: 60, lc: 1 },
    wifi: { signal: 80 },
  };
  const server = await serve((path, body) => {
    asked.push(path);
    if (path === '/json/state') {
      const { seg = [], ...rest } = JSON.parse(body) as Partial<typeof state>;
      Object.assign(state, rest);
      for (const s of seg) Object.assign(state.seg[s.id] ?? {}, s);
      return '{"success":true}';
    }
    return JSON.stringify({ state, info });
  });
  return { ...server, state, asked };
}

/** Two speakers that play together, and the second half of a stereo pair, which nobody should see. */
export async function fakeSonos() {
  const now = { playing: false, volume: 20 };
  const asked: string[] = [];
  const server = await serve((_path, body, headers) => {
    const action = /#(\w+)/.exec(String(headers.soapaction))?.[1] ?? '';
    asked.push(action);
    if (action === 'Play' || action === 'Pause') now.playing = action === 'Play';
    if (action === 'SetVolume') now.volume = Number(/<DesiredVolume>(\d+)/.exec(body)?.[1]);
    const member = (id: string, name: string, more = '') =>
      `<ZoneGroupMember UUID="${id}" Location="http://${server.address}/xml/device_description.xml" ZoneName="${name}"${more}/>`;
    const groups = `<ZoneGroupState><ZoneGroups><ZoneGroup Coordinator="S1" ID="S1:1">${member('S1', 'Kitchen &amp; bar')}${member('S2', 'Study')}${member('S3', 'Study', ' Invisible="1"')}</ZoneGroup></ZoneGroups></ZoneGroupState>`;
    const escaped = groups
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
    return (
      {
        GetZoneGroupState: `<ZoneGroupState>${escaped}</ZoneGroupState>`,
        GetTransportInfo: `<CurrentTransportState>${now.playing ? 'PLAYING' : 'PAUSED_PLAYBACK'}</CurrentTransportState>`,
        GetVolume: `<CurrentVolume>${now.volume}</CurrentVolume>`,
      }[action] ?? '<ok/>'
    );
  });
  return { ...server, now, asked };
}
