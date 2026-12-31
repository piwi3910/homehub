import { Activity as ActivityIcon, House, LayoutGrid, Moon, Pause, Play, Sun, Unplug } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ActivityPage } from './Activity.tsx';
import { Alert, Button, EmptyState, Sidebar, Topbar } from './azrty/ui.tsx';
import { DevicesPage } from './Devices.tsx';
import { HomePage } from './Home.tsx';
import { type Hub, useHub } from './hub.ts';

const read = () => location.hash.replace(/^#\/?/, '').split('/');

function useRoute() {
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const update = () => {
      setParts(read());
      scrollTo(0, 0);
    };
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return { page: parts[0] ?? '', room: parts[1] ? decodeURIComponent(parts[1]) : null };
}

/** Ages such as "3 min ago" must move on even when nothing happens. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function useTheme() {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') ?? 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);
  return { theme, flip: () => setTheme(theme === 'dark' ? 'light' : 'dark') };
}

function Notices({ hub }: { hub: Hub }) {
  const links = Object.values(hub.house?.links ?? {});
  const down = links.find((l) => !l.up);
  return (
    <div className="notices">
      {!hub.online && hub.house && (
        <Alert tone="bad" title="No connection to Homehub">
          What you see here may be old. I keep trying.
        </Alert>
      )}
      {down && (
        <Alert tone="bad" title="I lost the connection to your devices">
          {down.detail ?? 'Their state is unknown until it is back.'}
        </Alert>
      )}
      {hub.mind?.state === 'error' && (
        <Alert tone="warn" title="I can't think right now">
          {hub.mind.detail}. You can still control everything yourself.
        </Alert>
      )}
      {hub.error && (
        <Alert
          tone="bad"
          title="That did not work"
          action={
            <Button size="sm" variant="ghost" onClick={hub.dismiss}>
              Dismiss
            </Button>
          }
        >
          {hub.error}
        </Alert>
      )}
    </div>
  );
}

const MIND = {
  off: 'AI is off',
  watching: 'Watching',
  thinking: 'Thinking',
  paused: 'Paused',
  error: 'AI has a problem',
};

export function App() {
  const hub = useHub();
  const now = useNow();
  const { page, room } = useRoute();
  const { theme, flip } = useTheme();
  const { house, mind } = hub;
  const questions = hub.activity.filter((a) => a.status === 'asked').length;
  const readOnly = house && Object.values(house.links).every((l) => !l.canAct);
  const crumbs =
    page === 'devices' ? ['Devices', ...(room ? [room] : [])] : page === 'activity' ? ['Activity'] : ['Home'];
  const live = hub.online && house && Object.values(house.links).every((l) => l.up);

  return (
    <div className="shell">
      <Sidebar
        brand={
          <a className="brand" href="#/">
            <House size={20} aria-hidden /> Homehub
          </a>
        }
        active={page === 'devices' ? '#/devices' : page === 'activity' ? '#/activity' : '#/'}
        items={[
          { href: '#/', label: 'Home', icon: House, badge: questions },
          { href: '#/devices', label: 'Devices', icon: LayoutGrid },
          { href: '#/activity', label: 'Activity', icon: ActivityIcon },
        ]}
        foot={
          <p className="foot">
            {hub.scenarios.length > 0
              ? 'This is a made-up home.'
              : readOnly
                ? 'Reading only. I change nothing.'
                : null}
          </p>
        }
      />
      <div className="shell__main">
        <Topbar crumbs={crumbs}>
          {live && (
            <span className="az-live">
              <span className="az-dot az-dot--pulse" />
              LIVE
            </span>
          )}
          {mind && <span className="mind">{MIND[mind.state]}</span>}
          {mind && mind.state !== 'off' && (
            <Button
              size="sm"
              variant="secondary"
              icon={mind.state === 'paused' ? Play : Pause}
              onClick={() => hub.send({ type: 'pause', on: mind.state !== 'paused' })}
            >
              {mind.state === 'paused' ? 'Resume' : 'Pause'}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={theme === 'dark' ? Sun : Moon}
            aria-label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'}
            onClick={flip}
          />
        </Topbar>
        <main>
          <Notices hub={hub} />
          {!house ? (
            <EmptyState
              icon={Unplug}
              title={hub.online ? 'Looking at the house' : 'Connecting to Homehub'}
              text="This takes a moment. If it stays like this, check that the hub is running."
            />
          ) : page === 'devices' ? (
            <DevicesPage hub={hub} room={room} now={now} />
          ) : page === 'activity' ? (
            <ActivityPage hub={hub} />
          ) : (
            <HomePage hub={hub} house={house} now={now} />
          )}
        </main>
      </div>
    </div>
  );
}
