import { expect, it } from 'vitest';
import { copyAutomation, copyDashboard } from '../src/adapters/home-assistant-import.ts';
import { Automation, Dashboard } from '../src/config.ts';
import type { Device, HouseState, Kind, Value } from '../src/types.ts';

const thing = (ref: string, kind: Kind, state: Record<string, Value>): Device => ({
  id: `id-${ref}`,
  connection: { adapter: 'ha', ref },
  name: ref,
  sourceName: ref,
  room: null,
  heardAt: null,
  points: [{ ref, kind, name: ref, state, known: true, changedAt: '' }],
  virtual: false,
  hidden: false,
  doubt: null,
  canAct: false,
  aiMayAct: false,
});
const house: HouseState = {
  at: '',
  links: {},
  people: [],
  sun: null,
  weather: null,
  devices: [
    thing('light.porch', 'light', { on: false }),
    thing('binary_sensor.gate', 'contact', { active: false }),
    thing('sensor.den', 'temperature', { value: 20 }),
  ],
};
const source = (config: Record<string, unknown>) =>
  copyAutomation({ entityId: 'automation.x', name: 'X', on: true, lastRun: null, config }, 'ha', house);

it('copies what means the same in both, turned off', () => {
  const { copy, lost } = source({
    triggers: [{ trigger: 'state', entity_id: ['binary_sensor.gate'], to: 'on', for: { minutes: 2 } }],
    conditions: [{ condition: 'time', after: '22:00:00', before: '06:00:00', weekday: ['mon'] }],
    actions: [
      { action: 'light.turn_on', target: { entity_id: 'light.porch' }, data: { brightness_pct: 30 } },
      { delay: '00:05:00' },
      { service: 'light.turn_off', entity_id: 'light.porch' },
    ],
  });
  const porch = { deviceId: 'id-light.porch', point: 'light.porch' };
  expect(lost).toEqual([]);
  expect(Automation.parse({ id: 'n', ...copy })).toMatchObject({
    on: false,
    triggers: [{ type: 'state', test: { key: 'active', is: true }, forMinutes: 2 }],
    conditions: [{ type: 'time', from: '22:00', to: '06:00', days: [1] }],
    actions: [
      { type: 'change', target: porch, set: { on: true, level: 30 } },
      { type: 'wait', minutes: 5 },
      { type: 'change', target: porch, set: { on: false } },
    ],
  });
});

it('names everything it cannot copy, and never half a condition', () => {
  const { copy, lost } = source({
    trigger: [{ platform: 'template', value_template: '{{ x }}' }],
    condition: [
      {
        condition: 'and',
        conditions: [{ condition: 'state', entity_id: 'light.porch', state: 'on' }, '{{ y }}'],
      },
    ],
    action: [{ choose: [] }, { action: 'light.turn_on', target: { entity_id: 'light.unheard_of' } }],
  });
  expect(copy).toMatchObject({ triggers: [], conditions: [], actions: [] });
  expect(lost).toHaveLength(4);
});

it('makes a dashboard with the sections and names people chose', () => {
  const { dashboard, lost } = copyDashboard(
    'House',
    {
      views: [
        {
          title: 'Main',
          sections: [
            {
              type: 'grid',
              cards: [
                { type: 'heading', heading: 'Outside' },
                { type: 'custom:mushroom-light-card', entity: 'light.porch', name: 'Porch' },
                { type: 'entities', entities: ['binary_sensor.gate', { entity: 'sensor.gone' }] },
                { type: 'history-graph', entities: [{ entity: 'sensor.den' }], hours_to_show: 48 },
              ],
            },
          ],
        },
      ],
    },
    house,
  );
  expect(Dashboard.parse(dashboard).sections).toMatchObject([
    {
      title: 'Outside',
      cards: [{ type: 'point', title: 'Porch' }, { type: 'point' }, { type: 'graph', hours: 48 }],
    },
  ]);
  expect(lost).toBe(1);
});

it('copies choices, repeats and waiting', () => {
  const on = (entity_id: string) => ({ condition: 'state', entity_id, state: 'on' });
  const { copy, lost } = source({
    triggers: [
      { trigger: 'time_pattern', minutes: '/15' },
      { trigger: 'sun', event: 'sunset', offset: '-00:30:00' },
    ],
    conditions: [{ condition: 'not', conditions: [on('light.porch')] }],
    actions: [
      {
        choose: [{ conditions: [on('binary_sensor.gate')], sequence: [{ delay: 60 }] }],
        default: [{ action: 'light.toggle', target: { entity_id: 'light.porch' } }],
      },
      {
        repeat: { count: 2, sequence: [{ action: 'light.turn_off', target: { entity_id: 'light.porch' } }] },
      },
    ],
    mode: 'queued',
  });
  expect(lost).toEqual([]);
  expect(Automation.parse({ id: 'n', ...copy })).toMatchObject({
    again: 'queue',
    triggers: [
      { type: 'every', minutes: 15 },
      { type: 'sun', is: 'down', offset: -30 },
    ],
    conditions: [{ type: 'group', match: 'none' }],
    actions: [
      { type: 'if', then: [{ type: 'wait', minutes: 1 }], else: [{ type: 'toggle' }] },
      { type: 'repeat', times: 2, actions: [{ type: 'change', set: { on: false } }] },
    ],
  });
});
