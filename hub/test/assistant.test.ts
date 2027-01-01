import { describe, expect, it } from 'vitest';
import { help } from '../src/assistant.ts';
import type { Answer } from '../src/local-model.ts';
import type { Device } from '../src/types.ts';

const plug = {
  id: 'plug-id',
  connection: { adapter: 'a', ref: 'r' },
  name: 'Plug',
  room: null,
  heardAt: null,
  points: [],
  doubt: null,
} as unknown as Device;
const know = {
  house: { devices: [plug], links: {} },
  rooms: ['Kitchen'],
  automations: [],
  scenes: [],
  runs: [],
  issues: [],
  logs: [],
  zigbee: new Map(),
  services: [],
} as unknown as Parameters<typeof help>[2];
const asked = (made: object) =>
  help(
    (async (_task, _text, shape) => shape.parse(made)) as Answer,
    { text: 'the question', about: { kind: 'page', page: 'devices' }, before: [] },
    know,
  );

describe('the AI beside a page', () => {
  it('only prepares a new name, and does not also send it to the house', async () => {
    const made = await asked({
      say: 'Ready.',
      do: 'house',
      wish: 'Rename it',
      changes: [{ device: 'd1', name: 'Kettle', room: 'Kitchen' }],
    });
    expect(made).toEqual({
      say: 'Ready.',
      wish: null,
      changes: [{ deviceId: 'plug-id', device: 'Plug', name: 'Kettle', room: 'Kitchen' }],
    });
  });
  it('drops devices and rooms that do not exist', async () => {
    const made = await asked({
      say: '',
      do: 'nothing',
      wish: null,
      changes: [
        { device: 'd9', name: 'X', room: null },
        { device: 'd1', name: null, room: 'Attic' },
      ],
    });
    expect(made.changes).toEqual([]);
  });
  it('uses the question when the wish got lost', async () => {
    expect((await asked({ say: '', do: 'house', wish: ' ', changes: [] })).wish).toEqual({
      kind: 'house',
      text: 'the question',
    });
  });
});
