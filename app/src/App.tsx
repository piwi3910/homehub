import {
  Activity as ActivityIcon,
  Bell,
  ChartLine,
  Clapperboard,
  HeartPulse,
  House,
  LayoutDashboard,
  LayoutGrid,
  Moon,
  Pause,
  Play,
  ScrollText,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
  Unplug,
  Workflow,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ActivityPage } from './Activity.tsx';
import { AddPage } from './Add.tsx';
import { AddServicePage } from './AddService.tsx';
import { Assistant } from './Assistant.tsx';
import { AutomationPage } from './AutomationEditor.tsx';
import { AutomationsPage, RunPage } from './Automations.tsx';
import { Alert, Button, EmptyState, Sidebar, Topbar } from './azrty/ui.tsx';
import { DashboardPage, DashboardsPage } from './Dashboards.tsx';
import { DevicePage } from './Device.tsx';
import { DevicesPage } from './Devices.tsx';
import { HealthPage } from './Health.tsx';
import { HistoryPage } from './History.tsx';
import { GROUPS, GroupPage, HomePage } from './Home.tsx';
import { type Hub, type Me, type Ready, useHub, whoAmI } from './hub.ts';
import { Login } from './Login.tsx';
import { LogsPage } from './Logs.tsx';
import { iconOf } from './parts.tsx';
import { ScenesPage } from './Scenes.tsx';
import { ServicePage } from './Service.tsx';
import { SettingsPage } from './Settings.tsx';
import type { About } from '../../hub/src/types.ts';
import { moment } from './words.ts';

const read = () => location.hash.replace(/^#\/?/, '').split('/');
type Route = ReturnType<typeof useRoute>;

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
  const [page = '', part, tab, at] = parts.map(decodeURIComponent);
  return { page, part: part || null, tab: tab ?? '', at: at || null };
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

function Warnings({ hub }: { hub: Hub }) {
  const down = Object.entries(hub.house?.links ?? {}).filter(([, l]) => !l.up && !l.off);
  return (
    <div className="notices">
      {!hub.online && hub.house && (
        <Alert tone="bad" title="No connection to Homehub">
          What you see here may be old. I keep trying.
        </Alert>
      )}
      {down.map(([id, link]) => (
        <Alert
          key={id}
          tone="bad"
          title={`I lost the connection to ${hub.setup?.connections.find((c) => c.id === id)?.name ?? 'your devices'}`}
        >
          {link.detail ?? 'The state of its devices is unknown until it is back.'}
        </Alert>
      ))}
      {hub.mind?.state === 'error' && (
        <Alert tone="warn" title="I can't think right now">
          {hub.mind.detail}. Your automations keep running, and you can control everything yourself.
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

function Notices({ hub }: { hub: Ready }) {
  const { notices } = hub.setup;
  const unread = notices.filter((n) => !n.read).length;
  return (
    <div className="bell">
      <button
        type="button"
        className="az-btn az-btn--ghost az-btn--sm"
        popoverTarget="notices"
        aria-label={unread ? `${unread} new messages` : 'Messages'}
      >
        <Bell size={14} aria-hidden />
        {unread > 0 && <span className="az-nav__badge">{unread}</span>}
      </button>
      <div
        id="notices"
        popover="auto"
        className="bell__list"
        onToggle={(e) => e.newState === 'closed' && unread > 0 && hub.send({ type: 'read-notices' })}
      >
        <h2 className="type-h2">Messages</h2>
        {notices.length ? (
          <ul className="unseen">
            {notices.slice(0, 20).map((n) => (
              <li key={n.id}>
                {n.read ? n.text : <strong>{n.text}</strong>}
                <small>
                  {moment(n.at)} · {n.from}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p className="quiet">Your automations can tell you things here.</p>
        )}
      </div>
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

const TITLES: Record<string, string> = {
  '': 'Overview',
  dashboards: 'Dashboards',
  devices: 'Devices',
  device: 'Devices',
  add: 'Add a device',
  'add-service': 'Add a service',
  automations: 'Automations',
  automation: 'Automations',
  scenes: 'Scenes',
  run: 'Automations',
  service: 'Settings',
  health: 'Health',
  logs: 'Logs',
  history: 'History',
  activity: 'Activity',
  settings: 'Settings',
};
/** The menu item a page belongs to. */
const UNDER: Record<string, string> = {
  device: 'devices',
  add: 'devices',
  'add-service': 'settings',
  automation: 'automations',
  run: 'automations',
  service: 'settings',
  group: '',
};

function Page({ hub, route: { page, part, tab, at }, now }: { hub: Ready; route: Route; now: number }) {
  const owner = hub.setup.me.role === 'owner';
  switch (page) {
    case 'dashboards':
      return <DashboardsPage hub={hub} />;
    case 'dashboard':
      return <DashboardPage key={part} hub={hub} id={part ?? ''} />;
    case 'devices':
      return <DevicesPage key={part} hub={hub} room={part} now={now} />;
    case 'device':
      return <DevicePage key={part} hub={hub} id={part ?? ''} now={now} />;
    case 'add':
      return <AddPage hub={hub} />;
    case 'add-service':
      return <AddServicePage hub={hub} />;
    case 'automations':
      return <AutomationsPage hub={hub} part={part} />;
    case 'automation':
      return <AutomationPage hub={hub} id={part ?? ''} />;
    case 'scenes':
      return <ScenesPage hub={hub} />;
    case 'history':
      return <HistoryPage hub={hub} />;
    case 'activity':
      return <ActivityPage hub={hub} part={part} />;
    case 'group':
      return <GroupPage hub={hub} id={part ?? ''} />;
    case 'run':
      return <RunPage hub={hub} id={part ?? ''} />;
    case 'health':
      return <HealthPage hub={hub} now={now} />;
    case 'logs':
      return owner ? <LogsPage hub={hub} /> : <HomePage hub={hub} now={now} />;
    case 'service':
      return <ServicePage key={part} hub={hub} id={part ?? ''} tab={tab} at={at} now={now} />;
    case 'settings':
      return <SettingsPage hub={hub} part={part} />;
    default:
      return <HomePage hub={hub} now={now} />;
  }
}

function Shell({ onLoggedOut }: { onLoggedOut: () => void }) {
  const hub = useHub(onLoggedOut);
  const now = useNow();
  const route = useRoute();
  const { page, part } = route;
  const [asking, setAsking] = useState<{ start: { about: About; text: string } | null } | null>(null);
  useEffect(() => {
    const open = (e: Event) => setAsking({ start: (e as CustomEvent).detail });
    addEventListener('homehub-ask', open);
    return () => removeEventListener('homehub-ask', open);
  }, []);
  const { theme, flip } = useTheme();
  const { house, mind, setup } = hub;
  const questions = hub.activity.filter((a) => a.status === 'asked').length;
  const links = Object.values(house?.links ?? {}).filter((l) => !l.off);
  const live = hub.online && links.length > 0 && links.every((l) => l.up);
  const board = page === 'dashboard' ? setup?.dashboards.find((d) => d.id === part) : undefined;
  const crumbs =
    page === 'dashboard'
      ? ['Dashboards', board?.title ?? '']
      : page === 'devices' && part
        ? ['Devices', part]
        : page === 'device'
          ? ['Devices', house?.devices.find((d) => d.id === part)?.name ?? '']
          : page === 'service'
            ? ['Settings', setup?.connections.find((c) => c.id === part)?.name ?? '']
            : page === 'group'
              ? ['Overview', GROUPS.find((g) => g.id === part)?.label ?? '']
              : [TITLES[page] ?? 'Overview'];
  const owner = setup?.me.role === 'owner';
  const ready: Ready | null = house && setup ? { ...hub, house, setup } : null;
  const problems = hub.health?.issues.filter((i) => !i.hidden && i.level === 'bad').length;
  const active =
    page === 'dashboard' ? `#/dashboard/${part}` : `#/${UNDER[page] ?? (page in TITLES ? page : '')}`;

  return (
    <div className="shell">
      <Sidebar
        brand={
          <a className="brand" href="#/">
            <House size={20} aria-hidden /> {setup?.settings.home.name ?? 'Homehub'}
          </a>
        }
        active={active}
        items={[
          { href: '#/', label: 'Overview', icon: House, badge: questions },
          ...(setup?.dashboards ?? []).map((d) => ({
            href: `#/dashboard/${d.id}`,
            label: d.title,
            icon: iconOf(d.icon, LayoutDashboard),
          })),
          { href: '#/dashboards', label: 'Dashboards', icon: LayoutDashboard },
          { href: '#/devices', label: 'Devices', icon: LayoutGrid },
          { href: '#/automations', label: 'Automations', icon: Workflow },
          { href: '#/scenes', label: 'Scenes', icon: Clapperboard },
          { href: '#/history', label: 'History', icon: ChartLine },
          { href: '#/activity', label: 'Activity', icon: ActivityIcon },
          { href: '#/health', label: 'Health', icon: HeartPulse, badge: problems },
          ...(owner ? [{ href: '#/logs', label: 'Logs', icon: ScrollText }] : []),
          { href: '#/settings', label: 'Settings', icon: SettingsIcon },
        ]}
        foot={
          <p className="foot">
            {setup?.system.madeUp
              ? 'This is a made-up home.'
              : links.length > 0 && links.every((l) => !l.canAct)
                ? 'Only watching. I change nothing.'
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
          {ready && (
            <Button
              size="sm"
              variant="secondary"
              icon={Sparkles}
              onClick={() => setAsking(asking ? null : { start: null })}
            >
              Ask
            </Button>
          )}
          {ready && <Notices hub={ready} />}
          <Button
            size="sm"
            variant="ghost"
            icon={theme === 'dark' ? Sun : Moon}
            aria-label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'}
            onClick={flip}
          />
        </Topbar>
        <main>
          <Warnings hub={hub} />
          {ready ? (
            <Page hub={ready} route={route} now={now} />
          ) : (
            <EmptyState
              icon={Unplug}
              title={hub.online ? 'Looking at the house' : 'Connecting to Homehub'}
              text="This takes a moment. If it stays like this, check that the hub is running."
            />
          )}
        </main>
      </div>
      {asking && ready && (
        <Assistant hub={ready} page={page} part={part} start={asking.start} onClose={() => setAsking(null)} />
      )}
    </div>
  );
}

export function App() {
  const [who, setWho] = useState<{ me: Me | null; firstTime: boolean } | null>(null);
  const check = useCallback(() => {
    whoAmI().then(setWho, () => setTimeout(check, 2000));
  }, []);
  useEffect(check, [check]);
  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem('theme') ?? 'dark';
  }, []);
  if (!who)
    return (
      <main className="login">
        <EmptyState
          icon={Unplug}
          title="Connecting to Homehub"
          text="If it stays like this, check that the hub is running."
        />
      </main>
    );
  if (!who.me) return <Login firstTime={who.firstTime} onIn={(me) => setWho({ me, firstTime: false })} />;
  return <Shell onLoggedOut={check} />;
}
