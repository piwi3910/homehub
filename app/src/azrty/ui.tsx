// The Azrty Design System components Homehub uses, in TypeScript, with Lucide's own React icons.
import { ChevronRight, CircleCheck, CircleX, Info, type LucideIcon, TriangleAlert } from 'lucide-react';
import { type ButtonHTMLAttributes, Fragment, type InputHTMLAttributes, type ReactNode } from 'react';

export type Tone = 'neutral' | 'good' | 'warn' | 'bad' | 'info';

export function Button({
  variant = 'primary',
  size = 'md',
  icon: Icon,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  icon?: LucideIcon;
}) {
  const names = [
    'az-btn',
    `az-btn--${variant}`,
    size === 'sm' && 'az-btn--sm',
    !children && 'az-btn--icon-only',
  ];
  return (
    <button type="button" className={names.filter(Boolean).join(' ')} {...rest}>
      {Icon && <Icon size={size === 'sm' ? 13 : 15} aria-hidden />}
      {children}
    </button>
  );
}

export function Switch({
  label,
  checked,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; checked: boolean }) {
  return (
    <label className="az-check az-check--switch">
      <input
        type="checkbox"
        role="switch"
        className="az-check__input"
        aria-label={label}
        checked={checked}
        aria-checked={checked}
        {...rest}
      />
      <span className="az-switch__track" />
    </label>
  );
}

export function Badge({
  tone = 'neutral',
  icon: Icon,
  children,
}: {
  tone?: Tone;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span className={`az-badge az-badge--${tone}`}>
      {Icon && <Icon size={11} aria-hidden />}
      {children}
    </span>
  );
}

const ALERT_ICONS = { neutral: Info, info: Info, good: CircleCheck, warn: TriangleAlert, bad: CircleX };

export function Alert({
  tone = 'info',
  title,
  children,
  action,
}: {
  tone?: Exclude<Tone, 'neutral'>;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const Icon = ALERT_ICONS[tone];
  return (
    <div className={`az-alert az-alert--${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
      <Icon size={16} aria-hidden />
      <div className="az-alert__body">
        <span className="az-alert__title">{title}</span>
        {children && <span>{children}</span>}
      </div>
      {action && <div className="az-alert__action">{action}</div>}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, text }: { icon: LucideIcon; title: string; text: string }) {
  return (
    <div className="az-empty">
      <Icon size={28} aria-hidden />
      <h3 className="az-empty__title">{title}</h3>
      <p className="az-empty__text">{text}</p>
    </div>
  );
}

export function Sidebar({
  brand,
  items,
  active,
  foot,
}: {
  brand: ReactNode;
  items: { href: string; label: string; icon: LucideIcon; badge?: number }[];
  active: string;
  foot: ReactNode;
}) {
  return (
    <aside className="az-sidebar">
      <div className="az-sidebar__brand">{brand}</div>
      <nav className="az-nav" aria-label="Main">
        {items.map(({ href, label, icon: Icon, badge }) => (
          <a
            key={href}
            href={href}
            className={`az-nav__item${href === active ? ' az-nav__item--active' : ''}`}
            aria-current={href === active ? 'page' : undefined}
          >
            <Icon size={17} aria-hidden />
            <span>{label}</span>
            {badge ? <span className="az-nav__badge">{badge}</span> : null}
          </a>
        ))}
      </nav>
      <div className="az-sidebar__foot">{foot}</div>
    </aside>
  );
}

export function Topbar({ crumbs, children }: { crumbs: string[]; children: ReactNode }) {
  return (
    <header className="az-topbar">
      <nav className="az-crumbs" aria-label="Breadcrumb">
        {crumbs.map((crumb, i) => (
          <Fragment key={crumb}>
            {i > 0 && <ChevronRight size={12} aria-hidden />}
            {i === crumbs.length - 1 ? <b>{crumb}</b> : <span>{crumb}</span>}
          </Fragment>
        ))}
      </nav>
      <div className="az-topbar__right">{children}</div>
    </header>
  );
}
