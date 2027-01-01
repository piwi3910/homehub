# Homehub

A home that runs itself. One AI sees the whole house, acts on what the sensors say, and asks before anything that matters. It works next to Home Assistant first, so devices can move over one at a time.

Version 0.3.0. What it does today:

- **Devices and rooms.** Every device with its controls, history and freshness. A sensor that has gone silent is shown as unknown, never as normal.
- **Adding devices.** Zigbee devices pair from the app, through Zigbee2MQTT or through Home Assistant. Homehub also finds what announces itself on the network, and connects Shelly devices directly.
- **Automations and scenes.** An editor with If, Otherwise, Repeat and Wait until, every step of every run, and drafts from one sentence. They are plain code and run without the AI.
- **Services.** A catalog with Home Assistant, Zigbee2MQTT, MQTT devices, Shelly, WLED and Sonos. Homehub finds them on the network, tries them before you keep them, and shows what still comes through Home Assistant. Every connection has its own page, and can be turned off without losing its devices. Zigbee2MQTT gets all its settings, its devices with their links and options, groups, firmware updates, a network map, backup and its log.
- **Health, logs and audit.** What needs someone and how to solve it, a searchable log, and a year of who or what changed something, with the old and the new value.
- **Dashboards.** Drag and resize cards, pick them from live previews, let the AI draft one, or copy the ones you have in Home Assistant.
- **The AI on every page.** It explains what you see, looks for causes, and prepares automations, dashboards, names and rooms for you to check.
- **The AI.** It watches the house and acts inside limits that are plain code and not part of the prompt. You decide per device whether it may act, must ask, or never touches it.
- **Settings.** Rooms, connections, accounts, house rules and a backup, all in the app.

Every connection starts by only watching. An owner decides in the app when people may control it, and when the AI may.

Not there yet: notifications on your phone, energy, voice, cameras, Zigbee without Zigbee2MQTT, and asking the AI to write a new integration. Automations copied from Home Assistant list the parts that Homehub cannot do yet, such as templates.

## Try it

You need Node 22.18 or newer and [nats-server](https://docs.nats.io/running-a-nats-service/introduction/installation).

```bash
npm install
npm run build
npm run nats      # in its own terminal
npm run hub       # in another one
```

Open http://localhost:4280 and make your account. You get a made-up home, with buttons that make something happen in it.

To work on the app itself, also run `npm run app` and open the address it prints.

## Adding a kind of service

1. Describe it in `hub/src/services.ts`: its name, what it is for, the fields it asks for and how it announces itself. The catalog, the form, the search on the network and the checks follow from that.
2. Write an adapter in `hub/src/adapters/` that reports devices, and add it to `hub/src/adapters/open.ts`. Leave out `execute` when control is off, so that watching cannot change anything.

## Settings

You set up almost everything in the app. What the hub needs before it starts goes in `.env.local`, which git ignores. Copy `.env.example` to begin. The connection, the AI and `data/home.json` from there are only the first values: after the first start, the app is where you change them.

**Lights in your rooms.** Homehub cannot know which wall switches power a light, or which sensor belongs to which lights. Say so in the app, on the device's page and under Settings, Walk-in lighting. Or start from a `data/home.json`, which stays out of the repository:

```json
{
  "names": { "switch.wall_left": { "name": "Wall lights", "room": "Living room" } },
  "lightSwitches": { "switch.wall_left": "Wall lights", "switch.hall_right": "Wall lights" },
  "areas": [
    {
      "name": "living room",
      "presence": ["binary_sensor.room_presence"],
      "illuminance": "sensor.room_illuminance",
      "darkBelow": 50,
      "lights": ["light.reading_lamp", "switch.wall_left", "switch.hall_right"],
      "suggestOnly": ["switch.kitchen"],
      "fallback": { "light": "light.reading_lamp", "level": 40 },
      "stayDark": { "from": "23:30", "to": "sunrise" }
    }
  ]
}
```

Switches with the same light name are buttons of one light: it is on when any of them is, and Homehub switches them together. `names` replaces what the source calls a point.

Two rules there do not wait for the AI. A light someone used by hand is left alone for two hours, or as long as you set. Walking into a dark area turns on the lighting the AI chose ahead of time, or the `fallback`. The AI may turn an area's lights off only after it has been empty for 15 minutes. Switches that are not listed always ask first.

**Your own home.** Set `HOMEHUB_HOME=home`. Add Home Assistant, Zigbee2MQTT or Shelly in the app, or set `HA_URL` and `HA_TOKEN` to start with Home Assistant. While a connection only watches, its adapter knows no request that changes anything, and a test checks that. Zigbee2MQTT devices are followed through Home Assistant's MQTT connection, because Home Assistant itself does not know when they last spoke.

**The AI.** Set `HOMEHUB_AI_URL` and `HOMEHUB_AI_MODEL` to any OpenAI-compatible endpoint on your own network, such as vLLM, llama.cpp, Ollama or LM Studio. The server has to support JSON schema output. Homehub refuses addresses outside the home network, so the state of the house stays in the house. It cannot see whether a gateway on your network passes requests on.

**Other devices in the house.** The hub listens on your own computer until you set `HOST` to its address on your network. Make your account first, because the first person to open a new Homehub becomes its owner. The connection is not encrypted, so use it at home only, or put a proxy with HTTPS in front and name its host in `HOMEHUB_HOSTS`.

**What is where.** Accounts, tokens and keys are in `data/*.private.json`, readable by you only. Measurements are in a SQLite file next to it, for 90 days. The rest is in NATS. A backup from the app holds no secrets.

## How it works

```mermaid
flowchart LR
  HA[Home Assistant] <--> A[Adapters]
  Z[Zigbee2MQTT] <--> A
  S[Shelly] <--> A
  Sim[Made-up home] <--> A
  A <--> N((NATS))
  N <--> Hub[Hub: whole house, freshness]
  Hub <--> AI[Local model]
  Hub <--> Auto[Automations and scenes]
  Hub --> H[(History)]
  Hub --> G{Guard}
  G -->|allowed| N
  G -->|needs a person| App
  Hub <--> App[React app]
```

- **Adapters** ([adapter.ts](hub/src/adapters/adapter.ts)) are small. An adapter without an `execute` function is read only, and there the AI and the automations only write down what they would do. A device keeps its Homehub identity when the adapter behind it changes, which is what makes moving it from Home Assistant to native possible.
- **The house** ([house.ts](hub/src/house.ts), [freshness.ts](hub/src/freshness.ts)) learns how often each device normally speaks and doubts it when it stops.
- **Setup** ([setup.ts](hub/src/setup.ts), [server.ts](hub/src/server.ts)) keeps what people made and checks who may change it.
- **The AI** ([mind.ts](hub/src/mind.ts), [local-model.ts](hub/src/local-model.ts)) gets the whole house as text and answers with a decision. It gets no names of people.
- **The guard** ([guard.ts](hub/src/guard.ts)) judges every decision:
  - Lights, blinds, media and heating between 17 and 23 °C are free to use.
  - Locks, garage doors and plain switches always need a yes.
  - What a person changed by hand is left alone for two hours.
  - What an owner set on a device's page wins: act, ask, or never. Locks, garage doors and alarms cannot be set to act.
  - Two undos in a week turn an action into a question.
- **Automations** ([automations.ts](hub/src/automations.ts)) are checked data, not scripts. The AI drafts the same data that the editor makes, and a draft starts turned off.
- **When the AI is off or fails**, the app, the automations and manual control keep working.

## Checks

```bash
npm run check     # lint and types
npm test          # starts its own nats-server, or uses NATS_URL
```

The tests and examples use made-up homes only. Please keep it that way in issues and pull requests.

## Third-party parts

The app bundles [Geist and Geist Mono](https://github.com/vercel/geist-font) (SIL Open Font License) and [Lucide](https://lucide.dev) icons (ISC). The files in `app/src/azrty` come from the Azrty Design System.
