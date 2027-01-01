import { MessageCircleQuestion, RefreshCw, ScrollText, Search } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { LogEntry, LogLevel } from '../../hub/src/types.ts';
import { askAbout } from './Assistant.tsx';
import { Badge, Button, EmptyState, type Tone } from './azrty/ui.tsx';
import type { Ready } from './hub.ts';
import { IconButton, PageHead, Problem, Select, useTask } from './parts.tsx';
import { moment } from './words.ts';

const LEVELS: Record<LogLevel, { label: string; tone: Tone }> = {
  debug: { label: 'Detail', tone: 'neutral' },
  info: { label: 'Info', tone: 'info' },
  warn: { label: 'Warning', tone: 'warn' },
  error: { label: 'Error', tone: 'bad' },
};
const PAGE = 100;

/** Waits until someone stops typing. */
export function useSettled<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** The log of Homehub and of every service. With `source`, only of that one. */
export function LogView({ hub, source: only }: { hub: Ready; source?: string }) {
  const [level, setLevel] = useState<LogLevel>('info');
  const [source, setSource] = useState('');
  const [text, setText] = useState('');
  const [lines, setLines] = useState<LogEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const wanted = useSettled(text.trim());
  const from = only ?? source;
  const task = useTask();
  const { ask } = hub;
  const load = useCallback(
    (before?: number) =>
      ask<LogEntry[]>({
        type: 'logs',
        level,
        limit: PAGE,
        ...(from && { source: from }),
        ...(wanted && { text: wanted }),
        ...(before && { before }),
      }),
    [ask, level, from, wanted],
  );
  const { run } = task;
  useEffect(() => {
    let current = true;
    const read = () =>
      run(async () => {
        const found = await load();
        if (!current) return;
        setLines(found);
        setMore(found.length === PAGE);
      });
    read();
    const timer = setInterval(read, 10_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [load, run]);
  const name = (id: string) =>
    id === 'homehub' ? 'Homehub' : (hub.setup.connections.find((c) => c.id === id)?.name ?? id);
  return (
    <>
      <div className="filters">
        <span className="az-input-wrap az-input-wrap--icon">
          <Search size={15} className="az-icon" aria-hidden />
          <input
            className="az-input"
            type="search"
            aria-label="Find in the log"
            placeholder="Find in the log"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </span>
        <Select
          aria-label="How important"
          value={level}
          options={[
            ['debug', 'Everything'],
            ['info', 'Info and worse'],
            ['warn', 'Warnings and errors'],
            ['error', 'Errors only'],
          ]}
          onChange={(e) => setLevel(e.target.value as LogLevel)}
        />
        {!only && (
          <Select
            aria-label="From what"
            value={source}
            options={[
              ['', 'All services'],
              ['homehub', 'Homehub'],
              ...hub.setup.connections.map((c): [string, string] => [c.id, c.name]),
            ]}
            onChange={(e) => setSource(e.target.value)}
          />
        )}
      </div>
      <Problem error={task.error} />
      {lines && lines.length > 0 ? (
        <>
          <ol className="az-card loglines">
            {lines.map((l) => (
              <li key={l.id}>
                <time dateTime={new Date(l.at).toISOString()}>{moment(new Date(l.at).toISOString())}</time>
                <Badge tone={LEVELS[l.level].tone}>{LEVELS[l.level].label}</Badge>
                <span className="loglines__text">
                  {!only && <small>{name(l.source)}</small>}
                  <code>{l.text}</code>
                  {l.times > 1 && (
                    <small>
                      {l.times} times since {moment(new Date(l.first).toISOString())}
                    </small>
                  )}
                </span>
                {(l.level === 'warn' || l.level === 'error') && (
                  <IconButton
                    icon={MessageCircleQuestion}
                    label="Ask the AI what this means"
                    onClick={() =>
                      askAbout(
                        { kind: 'log', text: l.text },
                        'What does this mean, and what can I do about it?',
                      )
                    }
                  />
                )}
              </li>
            ))}
          </ol>
          {more && (
            <Button
              variant="secondary"
              icon={RefreshCw}
              disabled={task.busy}
              onClick={() =>
                run(async () => {
                  const older = await load(lines.at(-1)?.at);
                  setLines([...lines, ...older]);
                  setMore(older.length === PAGE);
                })
              }
            >
              Older
            </Button>
          )}
        </>
      ) : (
        lines && (
          <EmptyState icon={ScrollText} title="Nothing in the log" text="Try another search or show more." />
        )
      )}
    </>
  );
}

export const LogsPage = ({ hub }: { hub: Ready }) => (
  <>
    <PageHead
      title="Logs"
      text="What Homehub and its services say about themselves. Lines that repeat are counted. Homehub keeps two weeks."
    />
    <LogView hub={hub} />
  </>
);
