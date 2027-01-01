import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientRequest } from '../../hub/src/request.ts';
import type {
  Activity,
  ForeignAutomation,
  Health,
  HouseState,
  MindStatus,
  Pairing,
  ServerMessage,
  Setup,
} from '../../hub/src/types.ts';

export type { ClientRequest };
export type Me = Setup['me'];

export interface HubView {
  /** False while the app has no connection, so what it shows may be old. */
  online: boolean;
  house: HouseState | null;
  setup: Setup | null;
  activity: Activity[];
  mind: MindStatus | null;
  say: string | null;
  scenarios: { id: string; label: string }[];
  foreign: ForeignAutomation[] | null;
  pairing: Record<string, Pairing>;
  health: Health | null;
  error: string | null;
}

const EMPTY: HubView = {
  online: false,
  house: null,
  setup: null,
  activity: [],
  mind: null,
  say: null,
  scenarios: [],
  foreign: null,
  pairing: {},
  health: null,
  error: null,
};

function merge(view: HubView, message: Exclude<ServerMessage, { type: 'reply' }>): HubView {
  switch (message.type) {
    case 'house':
      return { ...view, house: message.house };
    case 'setup':
      return { ...view, setup: message.setup };
    case 'activity':
      return { ...view, activity: message.activity };
    case 'mind':
      return { ...view, mind: message.mind, say: message.say };
    case 'scenarios':
      return { ...view, scenarios: message.scenarios };
    case 'foreign':
      return { ...view, foreign: message.automations };
    case 'pairing':
      return { ...view, pairing: { ...view.pairing, [message.adapter]: message.pairing } };
    case 'health':
      return { ...view, health: message.health };
    case 'error':
      return { ...view, error: message.message };
  }
}

interface Waiting {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}
const LOST = 'There is no connection to Homehub, so nothing was changed.';

/** The live connection. `onLoggedOut` runs when the hub no longer accepts this browser. */
export function useHub(onLoggedOut: () => void) {
  const [view, setView] = useState(EMPTY);
  const socket = useRef<WebSocket>(null);
  const waiting = useRef(new Map<number, Waiting>());
  const nextId = useRef(1);

  useEffect(() => {
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;
    const open = () => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      socket.current = ws;
      ws.onopen = () => setView((v) => ({ ...v, online: true, error: null }));
      ws.onmessage = (event) => {
        const message: ServerMessage = JSON.parse(event.data);
        if (message.type !== 'reply') return setView((v) => merge(v, message));
        const w = waiting.current.get(message.id);
        waiting.current.delete(message.id);
        if (message.error === undefined) w?.resolve(message.result);
        else w?.reject(new Error(message.error));
      };
      ws.onclose = async () => {
        for (const w of waiting.current.values())
          w.reject(new Error('The connection was lost. Check whether it worked.'));
        waiting.current.clear();
        if (closed) return;
        setView((v) => ({ ...v, online: false }));
        // A refused socket looks the same as a hub that is down, so ask.
        const who = await whoAmI().catch(() => null);
        if (closed) return;
        if (who && !who.me) return onLoggedOut();
        retry = setTimeout(open, 2000);
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, [onLoggedOut]);

  /** Sends a request and gives its answer. Use it where the screen shows errors itself. */
  const ask = useCallback(<T = unknown>(request: ClientRequest): Promise<T> => {
    if (socket.current?.readyState !== WebSocket.OPEN) return Promise.reject(new Error(LOST));
    const id = nextId.current++;
    socket.current.send(JSON.stringify({ id, request }));
    return new Promise<T>((resolve, reject) =>
      waiting.current.set(id, { resolve: resolve as Waiting['resolve'], reject }),
    );
  }, []);

  /** Sends a request and shows a problem at the top of the screen. */
  const send = useCallback(
    (request: ClientRequest) => {
      setView((v) => ({ ...v, error: null }));
      ask(request).catch((error: Error) => setView((v) => ({ ...v, error: error.message })));
    },
    [ask],
  );
  const dismiss = useCallback(() => setView((v) => ({ ...v, error: null })), []);
  return { ...view, ask, send, dismiss };
}

export type Hub = ReturnType<typeof useHub>;

/** What screens get once the house and its setup are there. */
export type Ready = Hub & { house: HouseState; setup: Setup };

export async function whoAmI(): Promise<{ me: Me | null; firstTime: boolean }> {
  const response = await fetch('/api/me');
  if (!response.ok) throw new Error('Homehub does not answer');
  return response.json();
}

export async function post(path: string, body: object = {}): Promise<{ me?: Me }> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error ?? 'That did not work');
  return answer;
}
