import { Bot, Check, Send, Sparkles, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { About, Advice } from '../../hub/src/types.ts';
import { Button } from './azrty/ui.tsx';
import { openDraft } from './draft.ts';
import type { Ready } from './hub.ts';
import { IconButton, Problem, useTask } from './parts.tsx';

interface Line {
  from: 'you' | 'ai';
  text: string;
  advice?: Advice;
  /** What happened with the suggestion. */
  done?: string;
}

/** Opens the panel from anywhere, with something to ask at once. */
export const askAbout = (about: About, text: string) =>
  dispatchEvent(new CustomEvent('homehub-ask', { detail: { about, text } }));

/** What someone is looking at, for the AI to start from. */
export function aboutPage(page: string, part: string | null): { about: About; ideas: string[] } {
  switch (page) {
    case 'device':
      return {
        about: { kind: 'device', id: part ?? '' },
        ideas: ['Is this device working well?', 'What uses this device?', 'Suggest an automation with it'],
      };
    case 'automation':
      return part === 'new'
        ? {
            about: { kind: 'page', page: 'the automation editor' },
            ideas: ['Turn off the lights when everyone leaves'],
          }
        : {
            about: { kind: 'automation', id: part ?? '' },
            ideas: ['Explain what this does', 'Why did it not run?', 'How can I make it better?'],
          };
    case 'run':
      return {
        about: { kind: 'run', id: part ?? '' },
        ideas: ['Why did this happen?', 'What went wrong here?'],
      };
    case 'service':
      return {
        about: { kind: 'service', id: part ?? '' },
        ideas: ['Which devices have a weak signal, and why?', 'Does this need anything from me?'],
      };
    case 'health':
      return { about: { kind: 'health' }, ideas: ['What should I solve first?', 'Explain these problems'] };
    case 'devices':
      return {
        about: { kind: 'page', page: 'the list of devices' },
        ideas: ['Suggest better names for my devices', 'Which devices need a room?'],
      };
    case 'dashboards':
    case 'dashboard':
      return { about: { kind: 'page', page: 'dashboards' }, ideas: ['Make a dashboard for the hallway'] };
    case 'automations':
      return {
        about: { kind: 'page', page: 'the list of automations' },
        ideas: ['What should I automate?', 'Do any of my automations get in each other’s way?'],
      };
    default:
      return {
        about: { kind: 'page', page: page || 'the overview' },
        ideas: ['How is the house doing?', 'What should I automate?', 'What needs my attention?'],
      };
  }
}

function Suggestion({ hub, line, onDone }: { hub: Ready; line: Line; onDone: (text: string) => void }) {
  const task = useTask();
  const { advice } = line;
  if (!advice) return null;
  const { changes, automation, dashboard } = advice;
  if (line.done) return <small>{line.done}</small>;
  return (
    <>
      {changes.length > 0 && (
        <div className="advice">
          <ul>
            {changes.map((c) => (
              <li key={c.deviceId}>
                {c.device}:{' '}
                {[c.name && `call it ${c.name}`, c.room && `move it to ${c.room}`].filter(Boolean).join(', ')}
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            icon={Check}
            disabled={task.busy}
            onClick={async () => {
              const ok = await task.run(() =>
                hub.ask({
                  type: 'save-devices',
                  devices: changes.map(({ deviceId, name, room }) => ({
                    id: deviceId,
                    ...(name && { name }),
                    ...(room && { room }),
                  })),
                }),
              );
              if (ok) onDone('Changed, as you said.');
            }}
          >
            Yes, change {changes.length === 1 ? 'it' : `all ${changes.length}`}
          </Button>
        </div>
      )}
      {automation && (
        <div className="advice">
          <strong>{automation.automation.name}</strong>
          {automation.missing.length > 0 && <small>Not included: {automation.missing.join(', ')}</small>}
          <Button
            size="sm"
            onClick={() => {
              openDraft(automation.automation, automation.missing);
              onDone('Opened in the editor. It does nothing until you save it.');
            }}
          >
            Look at the draft
          </Button>
        </div>
      )}
      {dashboard && (
        <div className="advice">
          <strong>{dashboard.title}</strong>
          <Button
            size="sm"
            icon={Check}
            disabled={task.busy}
            onClick={async () => {
              const ok = await task.run(() => hub.ask({ type: 'save-dashboard', dashboard }));
              if (!ok) return;
              onDone('Saved.');
              location.hash = `#/dashboard/${dashboard.id}`;
            }}
          >
            Save this dashboard
          </Button>
        </div>
      )}
      {advice.asked && <small>I passed this on to the house. What I do shows in Activity.</small>}
      <Problem error={task.error} />
    </>
  );
}

/** The AI beside every page. It knows what someone is looking at, and only prepares changes. */
export function Assistant({
  hub,
  page,
  part,
  start,
  onClose,
}: {
  hub: Ready;
  page: string;
  part: string | null;
  start: { about: About; text: string } | null;
  onClose: () => void;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState('');
  const task = useTask();
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const { about, ideas } = aboutPage(page, part);
  const off = !hub.mind || hub.mind.state === 'off';
  const ask = (question: string, of: About = about) => {
    const before = lines.map(({ from, text: t }) => ({ from, text: t })).slice(-8);
    setLines((l) => [...l, { from: 'you', text: question }]);
    setText('');
    task.run(async () => {
      const advice = await hub.ask<Advice>({ type: 'consult', text: question, about: of, before });
      setLines((l) => [...l, { from: 'ai', text: advice.say, advice }]);
    });
  };
  useEffect(() => {
    if (start && !off) ask(start.text, start.about);
  }, [start]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [lines, task.busy]);
  useEffect(() => {
    box.current?.focus();
  }, []);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) ask(text.trim());
  };
  return (
    <aside className="assistant" aria-label="Ask the AI">
      <header>
        <Sparkles size={16} aria-hidden />
        <strong>Ask about this page</strong>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </header>
      <div className="assistant__lines" aria-live="polite">
        {!lines.length && (
          <div className="assistant__empty">
            <Bot size={26} aria-hidden />
            <p>
              {off
                ? 'Connect a local model in Settings, and I can help you on every page.'
                : 'I see what you see here. I can explain it, find what is wrong, and prepare names, rooms, automations and dashboards. Nothing changes before you say yes.'}
            </p>
            {!off &&
              ideas.map((i) => (
                <button key={i} type="button" className="idea" onClick={() => ask(i)}>
                  {i}
                </button>
              ))}
          </div>
        )}
        {lines.map((l, i) => (
          <div key={i} className={`bubble bubble--${l.from}`}>
            <p>{l.text}</p>
            <Suggestion
              hub={hub}
              line={l}
              onDone={(done) => setLines((all) => all.map((x, n) => (n === i ? { ...x, done } : x)))}
            />
          </div>
        ))}
        {task.busy && <p className="quiet">Thinking…</p>}
        <Problem error={task.error} />
        <div ref={end} />
      </div>
      <form onSubmit={submit}>
        <input
          ref={box}
          className="az-input"
          aria-label="Your question"
          placeholder="Ask anything"
          maxLength={1000}
          value={text}
          disabled={off || task.busy}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" icon={Send} aria-label="Ask" disabled={off || task.busy || !text.trim()} />
      </form>
    </aside>
  );
}
