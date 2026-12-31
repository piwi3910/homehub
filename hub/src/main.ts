import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Adapter } from './adapters/adapter.ts';
import { homeAssistant } from './adapters/home-assistant.ts';
import { SIMULATED_SETTINGS, simulatedHome } from './adapters/simulated-home.ts';
import { Settings } from './areas.ts';
import { openBus } from './bus.ts';
import { startHub } from './hub.ts';
import { localModel } from './local-model.ts';
import { serve } from './server.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const envFile = `${root}.env.local`;
if (existsSync(envFile)) process.loadEnvFile(envFile);
const { env } = process;

const real = env.HOMEHUB_HOME === 'ha';
const simulated = real ? null : simulatedHome();
let adapter: Adapter;
if (simulated) adapter = simulated;
else {
  if (!env.HA_URL || !env.HA_TOKEN)
    throw new Error('Set HA_URL and HA_TOKEN in .env.local, see .env.example');
  adapter = homeAssistant({ url: env.HA_URL, token: env.HA_TOKEN, zigbeeTopic: env.HA_ZIGBEE_TOPIC });
}

const { HOMEHUB_AI_URL: aiUrl, HOMEHUB_AI_MODEL: model } = env;
if (aiUrl && !model) throw new Error('Set HOMEHUB_AI_MODEL to the name your model server uses');
const ai =
  aiUrl && model
    ? localModel({
        url: aiUrl,
        model,
        key: env.HOMEHUB_AI_KEY,
        timeoutMs: Number(env.HOMEHUB_AI_TIMEOUT_SECONDS ?? 45) * 1000,
        effort: env.HOMEHUB_AI_EFFORT || undefined,
      })
    : null;

const settingsFile = env.HOMEHUB_SETTINGS || `${root}data/home.json`;
const settings = simulated
  ? SIMULATED_SETTINGS
  : Settings.parse(existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {});

// The two homes never share saved state.
const bus = await openBus(env.NATS_URL ?? 'nats://127.0.0.1:4222', real ? 'homehub' : 'homehub-sim');
const hub = await startHub({
  bus,
  adapters: [adapter],
  think: ai?.think ?? null,
  checkMind: ai?.check,
  mindDetail: ai ? 'Watching the house' : 'No AI is connected yet. Set HOMEHUB_AI_URL to your local model.',
  settings,
  callLimit: Number(env.HOMEHUB_AI_CALLS_PER_DAY ?? 5000),
});
const server = await serve({
  hub,
  simulated,
  appDir: `${root}app/dist`,
  host: env.HOST ?? '127.0.0.1',
  port: Number(env.PORT ?? 4280),
  allowedHosts: (env.HOMEHUB_HOSTS ?? '').split(',').filter(Boolean),
});
console.log(`Homehub is at http://localhost:${server.port} with ${real ? 'your' : 'a made-up'} home`);

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, async () => {
    server.close();
    await hub.stop();
    await bus.close();
    process.exit(0);
  });
