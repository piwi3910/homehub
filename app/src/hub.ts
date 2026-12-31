import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientRequest } from '../../hub/src/request.ts';
import type { Activity, HouseState, MindStatus, ServerMessage } from '../../hub/src/types.ts';

export type { ClientRequest };

export interface HubView {
  /** False while the app has no connection, so what it shows may be old. */
  online: boolean;
  house: HouseState | null;
  activity: Activity[];
  mind: MindStatus | null;
  say: string | null;
  scenarios: { id: string; label: string }[];
  error: string | null;
}

const EMPTY: HubView = {
  online: false,
  house: null,
  activity: [],
  mind: null,
  say: null,
  scenarios: [],
  error: null,
};

function merge(view: HubView, message: ServerMessage): HubView {
  switch (message.type) {
    case 'house':
      return { ...view, house: message.house };
    case 'activity':
      return { ...view, activity: message.activity };
    case 'mind':
      return { ...view, mind: message.mind, say: message.say };
    case 'scenarios':
      return { ...view, scenarios: message.scenarios };
    case 'error':
      return { ...view, error: message.message };
  }
}

export function useHub() {
  const [view, setView] = useState(EMPTY);
  const socket = useRef<WebSocket>(null);

  useEffect(() => {
    let retry: ReturnType<typeof setTimeout>;
    let closed = false;
    const open = () => {
      const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      socket.current = ws;
      ws.onopen = () => setView((v) => ({ ...v, online: true, error: null }));
      ws.onmessage = (event) => setView((v) => merge(v, JSON.parse(event.data)));
      ws.onclose = () => {
        if (closed) return;
        setView((v) => ({ ...v, online: false }));
        retry = setTimeout(open, 2000);
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      socket.current?.close();
    };
  }, []);

  const send = useCallback((request: ClientRequest) => {
    if (socket.current?.readyState !== WebSocket.OPEN)
      return setView((v) => ({ ...v, error: 'There is no connection to Homehub, so nothing was changed.' }));
    setView((v) => ({ ...v, error: null }));
    socket.current.send(JSON.stringify(request));
  }, []);
  const dismiss = useCallback(() => setView((v) => ({ ...v, error: null })), []);
  return { ...view, send, dismiss };
}

export type Hub = ReturnType<typeof useHub>;
