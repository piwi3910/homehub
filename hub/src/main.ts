import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SIMULATED_SETTINGS } from './adapters/simulated-home.ts';
import { openBus } from './bus.ts';
import { type Connection, Settings } from './config.ts';
import { openHistory } from './history.ts';
import { startHub } from './hub.ts';
import { openJournal } from './journal.ts';
import { serve } from './server.ts';
import { openSetup } from './setup.ts';
import { openVault } from './vault.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const envFile = `${root}.env.local`;
if (existsSync(envFile)) process.loadEnvFile(envFile);
const { env } = process;

/** `ha` is the older name for a real home. Anything else is the made-up one. */
const real = env.HOMEHUB_HOME === 'home' || env.HOMEHUB_HOME === 'ha';
// The two homes never share saved state.
const space = real ? 'homehub' : 'homehub-sim';

const settingsFile = env.HOMEHUB_SETTINGS || `${root}data/home.json`;
const connections: Connection[] = real
  ? env.HA_URL && env.HA_TOKEN
    ? [
        {
          id: 'home-assistant',
          type: 'home-assistant',
          name: 'Home Assistant',
          address: env.HA_URL,
          secret: env.HA_TOKEN,
          topic: env.HA_ZIGBEE_TOPIC,
          // It starts by only watching. An owner decides in the app when that changes.
          mode: 'watch',
        },
      ]
    : []
  : [{ id: 'simulated-home', type: 'simulated', name: 'Made-up home', mode: 'all' }];

const bus = await openBus(env.NATS_URL ?? 'nats://127.0.0.1:4222', space);
const vault = openVault(`${root}data/${space}.private.json`);
const history = openHistory(`${root}data/${space}-history.db`);
const journal = openJournal(`${root}data/${space}-journal.db`);
// Everything Homehub warns about can be read in the app as well.
for (const [level, say] of [
  ['warn', console.warn],
  ['error', console.error],
] as const)
  console[level] = (...parts: unknown[]) => {
    say(...parts);
    journal.log(level, 'homehub', parts.map((p) => (p instanceof Error ? p.message : String(p))).join(' '));
  };
const hub = await startHub({ bus, think: null, mindDetail: 'Starting', callLimit: 0 });
const setup = await openSetup({
  bus,
  hub,
  vault,
  history,
  journal,
  backupDir: `${root}data/${space}-backups`,
  madeUp: !real,
  version: JSON.parse(readFileSync(`${root}package.json`, 'utf8')).version,
  aiTimeoutMs: Number(env.HOMEHUB_AI_TIMEOUT_SECONDS ?? 45) * 1000,
  first: {
    connections,
    settings: real
      ? Settings.parse(existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {})
      : SIMULATED_SETTINGS,
    ai: {
      url: env.HOMEHUB_AI_URL ?? '',
      model: env.HOMEHUB_AI_MODEL ?? '',
      key: env.HOMEHUB_AI_KEY ?? '',
      effort: env.HOMEHUB_AI_EFFORT ?? '',
      callsPerDay: Number(env.HOMEHUB_AI_CALLS_PER_DAY ?? 5000),
    },
  },
});
const host = env.HOST ?? '127.0.0.1';
const server = await serve({
  setup,
  vault,
  appDir: `${root}app/dist`,
  host,
  port: Number(env.PORT ?? 4280),
  allowedHosts: (env.HOMEHUB_HOSTS ?? '').split(',').filter(Boolean),
});
const shownHost = host === '127.0.0.1' || host === '0.0.0.0' ? 'localhost' : host;
console.log(`Homehub is at http://${shownHost}:${server.port} with ${real ? 'your' : 'a made-up'} home`);

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, async () => {
    server.close();
    await setup.stop();
    await hub.stop();
    await bus.close();
    process.exit(0);
  });
