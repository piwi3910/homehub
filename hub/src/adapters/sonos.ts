import { assertAtHome } from '../local-model.ts';
import type { Command, DeviceReport } from '../types.ts';
import type { Adapter } from './adapter.ts';
import { bare, every, pointMaker, why } from './points.ts';

const POLL_MS = 5_000;
const ANSWER_MS = 4_000;
const PORT = 1400;
const PLACE = {
  ZoneGroupTopology: '/ZoneGroupTopology/Control',
  AVTransport: '/MediaRenderer/AVTransport/Control',
  RenderingControl: '/MediaRenderer/RenderingControl/Control',
};

const plainText = (xml: string) =>
  xml
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
const inside = (xml: string, tag: string) =>
  new RegExp(`<${tag}(?: [^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml)?.[1];
const attribute = (tag: string, name: string) => {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return found === undefined ? undefined : plainText(found);
};

export interface Speaker {
  id: string;
  name: string;
  /** Host and port. */
  at: string;
  /** The speaker that decides what this one plays. */
  leader: string;
}

/** Reads who plays with whom. Second halves of stereo pairs, subs and surrounds are invisible. */
export function speakersIn(answer: string): Speaker[] {
  const state = plainText(inside(answer, 'ZoneGroupState') ?? '');
  return [...state.matchAll(/<ZoneGroup\s([^>]*)>([\s\S]*?)<\/ZoneGroup>/g)].flatMap(
    ([, group = '', all = '']) =>
      [...all.matchAll(/<ZoneGroupMember(\s[^>]*?)\/?>/g)].flatMap(([, tag = '']) => {
        const [id, name, location] = ['UUID', 'ZoneName', 'Location'].map((a) => attribute(tag, a));
        if (!id || !name || !location || attribute(tag, 'Invisible') === '1') return [];
        return [{ id, name, at: bare(location), leader: attribute(` ${group}`, 'Coordinator') ?? id }];
      }),
  );
}

/** All Sonos speakers of a home, over their own local interface. */
export function sonos(options: { id: string; address: string; control?: boolean }): Adapter {
  const typed = bare(options.address);
  const first = typed.includes(':') ? typed : `${typed}:${PORT}`;
  const devices = new Map<string, DeviceReport>();
  let speakers: Speaker[] = [];
  const atHome = new Set<string>();
  let loop: ReturnType<typeof every> | undefined;
  let look = async () => {};

  async function ask(at: string, service: keyof typeof PLACE, action: string, values: object = {}) {
    // A speaker says where the others are, so those addresses are checked too.
    if (!atHome.has(at)) await assertAtHome(new URL(`http://${at}`).hostname);
    atHome.add(at);
    const type = `urn:schemas-upnp-org:service:${service}:1`;
    const body = Object.entries(values)
      .map(([k, v]) => `<${k}>${v}</${k}>`)
      .join('');
    const response = await fetch(`http://${at}${PLACE[service]}`, {
      method: 'POST',
      signal: AbortSignal.timeout(ANSWER_MS),
      redirect: 'error',
      headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${type}#${action}"` },
      body: `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${type}">${body}</u:${action}></s:Body></s:Envelope>`,
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(
        inside(text, 'errorCode') === '701'
          ? 'There is nothing to play or pause on this speaker'
          : `The speaker said ${response.status}`,
      );
    return text;
  }

  async function read(speaker: Speaker, leader: Speaker, now: string): Promise<DeviceReport> {
    const before = devices.get(speaker.id);
    const points = pointMaker(before?.points, now);
    let heardAt = now;
    try {
      const [transport, volume] = await Promise.all([
        ask(leader.at, 'AVTransport', 'GetTransportInfo', { InstanceID: 0 }),
        ask(speaker.at, 'RenderingControl', 'GetVolume', { InstanceID: 0, Channel: 'Master' }),
      ]);
      const playing = /PLAYING|TRANSITIONING/.test(inside(transport, 'CurrentTransportState') ?? '');
      points.add('player', 'media', 'Player', {
        playing,
        value: playing ? 'playing' : 'paused',
        volume: Number(inside(volume, 'CurrentVolume') ?? 0),
      });
    } catch {
      // One speaker without power says nothing about the others.
      points.add('player', 'media', 'Player', {});
      heardAt = before?.heardAt ?? now;
    }
    return {
      ref: speaker.id,
      name: speaker.name,
      room: null,
      heardAt,
      noticesLoss: true,
      points: points.made,
    };
  }

  return {
    id: options.id,

    async start(report) {
      look = async () => {
        try {
          // Any speaker can answer, so the one people gave may be off later.
          let answer: string | null = null;
          let problem: unknown;
          for (const at of new Set([first, ...speakers.map((s) => s.at)])) {
            answer = await ask(at, 'ZoneGroupTopology', 'GetZoneGroupState').catch((e) => {
              problem ??= e;
              return null;
            });
            if (answer) break;
          }
          if (!answer) throw problem;
          speakers = speakersIn(answer);
          if (!speakers.length) throw new Error('This is not a Sonos speaker');
          const now = new Date().toISOString();
          const reports = await Promise.all(
            speakers.map((s) => read(s, speakers.find((l) => l.id === s.leader) ?? s, now)),
          );
          for (const r of reports) devices.set(r.ref, r);
          report({ type: 'devices', devices: reports });
          report({ type: 'present', refs: reports.map((r) => r.ref) });
          report({
            type: 'link',
            up: true,
            facts: {
              Speakers: String(speakers.length),
              'Groups playing together': String(new Set(speakers.map((s) => s.leader)).size),
            },
          });
        } catch (error) {
          report({ type: 'link', up: false, detail: why(error) });
        }
      };
      loop = every(POLL_MS, () => look());
      await loop.start();
    },

    ...(options.control === true && {
      async execute({ ref, set }: Command) {
        const speaker = speakers.find((s) => s.id === ref);
        if (!speaker) throw new Error('This speaker is not there now');
        const leader = speakers.find((s) => s.id === speaker.leader) ?? speaker;
        if (set.volume !== undefined)
          await ask(speaker.at, 'RenderingControl', 'SetVolume', {
            InstanceID: 0,
            Channel: 'Master',
            DesiredVolume: Math.round(Math.min(100, Math.max(0, set.volume))),
          });
        if (set.playing === true) await ask(leader.at, 'AVTransport', 'Play', { InstanceID: 0, Speed: 1 });
        if (set.playing === false) await ask(leader.at, 'AVTransport', 'Pause', { InstanceID: 0 });
        await look();
      },
    }),

    async stop() {
      loop?.stop();
    },
  };
}
