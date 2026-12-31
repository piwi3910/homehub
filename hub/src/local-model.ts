import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';
import { z } from 'zod';
import { Decision, SYSTEM, type Think } from './mind.ts';

const MAX_TOKENS = 4000;

const HOME = new BlockList();
for (const [net, bits] of [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['169.254.0.0', 16],
  // Shared address space, which home VPNs such as Tailscale use.
  ['100.64.0.0', 10],
] as const)
  HOME.addSubnet(net, bits, 'ipv4');
HOME.addAddress('::1', 'ipv6');
HOME.addSubnet('fc00::', 7, 'ipv6');
HOME.addSubnet('fe80::', 10, 'ipv6');

/** The state of the house must not leave the home, so any other address is refused. */
async function assertAtHome(url: URL) {
  const addresses = await lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true });
  if (!addresses.every((a) => HOME.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4')))
    throw new Error(`${url.hostname} is outside the home network, so nothing was sent to it`);
}

const Reply = z.object({
  choices: z
    .array(z.object({ message: z.object({ content: z.string().nullable() }), finish_reason: z.string() }))
    .min(1),
});

/**
 * A model on the home network, behind the chat completions API that llama.cpp, vLLM, Ollama and LM Studio
 * all offer, in the form OpenAI made common. The URL includes the version, such as http://127.0.0.1:8080/v1.
 */
export function localModel(options: {
  url: string;
  model: string;
  key?: string;
  /** A decision that takes longer is dropped, because the house has moved on. */
  timeoutMs?: number;
  /** Less effort is faster, on models that know this setting. */
  effort?: string;
}): { think: Think; check: () => Promise<void> } {
  const url = new URL(`${options.url.replace(/\/$/, '')}/chat/completions`);
  const { $schema: _, ...schema } = z.toJSONSchema(Decision);
  // Servers enforce the schema, but many do not show it to the model, so the prompt has it too.
  const system = `${SYSTEM}\n\nAnswer with one JSON object that matches this schema, and nothing else:\n${JSON.stringify(schema)}`;
  async function decide(text: string, signal: AbortSignal) {
    const response = await fetch(url, {
      method: 'POST',
      // A redirect could lead out of the home.
      redirect: 'error',
      signal,
      headers: {
        'content-type': 'application/json',
        ...(options.key ? { authorization: `Bearer ${options.key}` } : {}),
      },
      body: JSON.stringify({
        model: options.model,
        max_tokens: MAX_TOKENS,
        reasoning_effort: options.effort,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: text },
        ],
        response_format: { type: 'json_schema', json_schema: { name: 'decision', strict: true, schema } },
      }),
    });
    if (!response.ok) throw new Error(`the model server said ${response.status}`);
    const [choice] = Reply.parse(await response.json()).choices;
    if (choice?.finish_reason !== 'stop' || !choice.message.content)
      throw new Error(`the model gave no usable answer (${choice?.finish_reason})`);
    // Some servers leave a model's thinking, as Qwen writes it, in front of the answer.
    const answer = choice.message.content.split('</think>').at(-1) ?? '';
    return Decision.parse(JSON.parse(answer));
  }

  const think: Think = async ({ text }) => {
    await assertAtHome(url);
    const signal = AbortSignal.timeout(options.timeoutMs ?? 45_000);
    try {
      return await decide(text, signal);
    } catch (error) {
      if (signal.aborted) throw new Error('the model took too long');
      console.warn('The model gave no usable answer, trying once more:', error);
      return decide(text, signal);
    }
  };
  return {
    think,
    /** Servers differ in what they support, so this tries a decision about an empty, made-up house. */
    check: async () => {
      await think({ text: 'HOUSE\nEmpty. This is a connection test. Do nothing.', handles: new Map() });
    },
  };
}
