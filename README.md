# Homehub

A home that runs itself. One AI sees the whole house, acts on what the sensors say, and asks before anything that matters. It works next to Home Assistant first, so devices can move over one at a time.

This is an early version. What it does today:

- Reads every device from Home Assistant, without being able to change anything there.
- Knows how fresh each reading is. A sensor that has gone silent is shown as unknown, never as normal.
- Lets the AI act in a made-up home, inside limits that are plain code and not part of the prompt.
- Shows it all in a React app, built with the Azrty Design System.

Not there yet: controlling a real home, accounts and sign-in, native Zigbee, and asking the AI to write a new integration.

## Try it

You need Node 22.18 or newer and [nats-server](https://docs.nats.io/running-a-nats-service/introduction/installation).

```bash
npm install
npm run build
npm run nats      # in its own terminal
npm run hub       # in another one
```

Open http://localhost:4280. You get a made-up home, with buttons that make something happen in it.

To work on the app itself, also run `npm run app` and open the address it prints.

## Settings

Copy `.env.example` to `.env.local`, which git ignores.

**Lights in your rooms.** Homehub cannot know which wall switches power a light, or which sensor belongs to which lights. Say so in `data/home.json`, which stays out of the repository, or in the file named by `HOMEHUB_SETTINGS`:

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

Two rules there do not wait for the AI. A light someone used by hand is left alone for two hours. Walking into a dark area turns on the lighting the AI chose ahead of time, or the `fallback`. The AI may turn an area's lights off only after it has been empty for 15 minutes. Switches that are not listed always ask first.

**Your own Home Assistant.** Set `HOMEHUB_HOME=ha`, `HA_URL` and `HA_TOKEN`. The connection only knows how to send requests that read, and a test checks that. Zigbee2MQTT devices are followed through Home Assistant's MQTT connection, because Home Assistant itself does not know when they last spoke.

**The AI.** Set `HOMEHUB_AI_URL` and `HOMEHUB_AI_MODEL` to any OpenAI-compatible endpoint on your own network, such as vLLM, llama.cpp, Ollama or LM Studio. The server has to support JSON schema output. Homehub refuses addresses outside the home network, so the state of the house stays in the house. It cannot see whether a gateway on your network passes requests on.

There are no accounts yet, so the hub only listens on your own computer. Do not open it to your network.

## How it works

```mermaid
flowchart LR
  HA[Home Assistant] --> A1[Adapter]
  Sim[Made-up home] <--> A2[Adapter]
  A1 --> N((NATS))
  A2 <--> N
  N <--> Hub[Hub: whole house, freshness]
  Hub <--> AI[Local model]
  Hub --> G{Guard}
  G -->|allowed| N
  G -->|needs a person| App
  Hub <--> App[React app]
```

- **Adapters** ([adapter.ts](hub/src/adapters/adapter.ts)) are small. An adapter without an `execute` function is read only, and there the AI only writes down what it would do. A device keeps its Homehub identity when the adapter behind it changes, which is what makes moving it from Home Assistant to native possible.
- **The house** ([house.ts](hub/src/house.ts), [freshness.ts](hub/src/freshness.ts)) learns how often each device normally speaks and doubts it when it stops.
- **The AI** ([mind.ts](hub/src/mind.ts), [local-model.ts](hub/src/local-model.ts)) gets the whole house as text and answers with a decision. It gets no names of people.
- **The guard** ([guard.ts](hub/src/guard.ts)) judges every decision:
  - Lights, blinds, media and heating between 17 and 23 °C are free to use.
  - Locks, garage doors and plain switches always need a yes.
  - What a person changed by hand is left alone for two hours.
  - Two undos in a week turn an action into a question.
- **When the AI is off or fails**, the app and manual control keep working.

## Checks

```bash
npm run check     # lint and types
npm test          # starts its own nats-server, or uses NATS_URL
```

The tests and examples use made-up homes only. Please keep it that way in issues and pull requests.

## Third-party parts

The app bundles [Geist and Geist Mono](https://github.com/vercel/geist-font) (SIL Open Font License) and [Lucide](https://lucide.dev) icons (ISC). The files in `app/src/azrty` come from the Azrty Design System.
