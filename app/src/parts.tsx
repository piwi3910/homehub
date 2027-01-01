import {
  Armchair,
  Baby,
  Bath,
  BedDouble,
  Car,
  ChevronDown,
  CookingPot,
  DoorOpen,
  Dumbbell,
  Film,
  Flame,
  Flower2,
  House,
  LayoutDashboard,
  Lightbulb,
  type LucideIcon,
  MonitorSmartphone,
  Moon,
  PartyPopper,
  Plug,
  Shield,
  Shirt,
  Sofa,
  Sparkles,
  Sun,
  Sunrise,
  Thermometer,
  Trees,
  Tv,
  Utensils,
  Warehouse,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { splitByRoom } from '../../hub/src/rooms.ts';
import { pointName } from '../../hub/src/sentences.ts';
import type { Target } from '../../hub/src/config.ts';
import type { Device, HouseState, Point } from '../../hub/src/types.ts';
import { Alert, Button } from './azrty/ui.tsx';
import { NO_ROOM } from './words.ts';

/** Icons people can choose for rooms, scenes and dashboards. */
export const ICONS: Record<string, LucideIcon> = {
  house: House,
  'layout-dashboard': LayoutDashboard,
  sofa: Sofa,
  armchair: Armchair,
  'cooking-pot': CookingPot,
  utensils: Utensils,
  bed: BedDouble,
  baby: Baby,
  bath: Bath,
  'door-open': DoorOpen,
  car: Car,
  warehouse: Warehouse,
  trees: Trees,
  flower: Flower2,
  shirt: Shirt,
  dumbbell: Dumbbell,
  monitor: MonitorSmartphone,
  tv: Tv,
  film: Film,
  lightbulb: Lightbulb,
  thermometer: Thermometer,
  flame: Flame,
  plug: Plug,
  shield: Shield,
  sunrise: Sunrise,
  sun: Sun,
  moon: Moon,
  party: PartyPopper,
  sparkles: Sparkles,
};
export const iconOf = (name: string | undefined, fallback: LucideIcon = House): LucideIcon =>
  ICONS[name ?? ''] ?? fallback;

export const newId = () =>
  // Only secure pages have randomUUID, and a home network address is not one.
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

/** Runs one thing at a time, and holds its error for the form that started it. */
export function useTask() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: () => setError(null) };
}
export type Task = ReturnType<typeof useTask>;

export const Problem = ({ error }: { error: string | null }) =>
  error ? (
    <Alert tone="bad" title="That did not work">
      {error}
    </Alert>
  ) : null;

/** A dialog the browser handles itself: focus stays inside, and Escape closes it. */
export function Modal({
  title,
  text,
  onClose,
  onSubmit,
  actions,
  wide,
  children,
}: {
  title: string;
  text?: string;
  onClose: () => void;
  onSubmit?: () => void;
  actions?: ReactNode;
  wide?: boolean;
  children?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onSubmit?.();
  };
  return (
    <dialog
      ref={dialog}
      className={`az-modal${wide ? ' modal--wide' : ''}`}
      aria-labelledby={label}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <form onSubmit={submit}>
        <div className="az-modal__head">
          <div>
            <h2 className="az-modal__title" id={label}>
              {title}
            </h2>
            {text && <p className="az-modal__desc">{text}</p>}
          </div>
          <IconButton icon={X} label="Close" onClick={onClose} />
        </div>
        {children && <div className="az-modal__body">{children}</div>}
        {actions && <div className="az-modal__actions">{actions}</div>}
      </form>
    </dialog>
  );
}

export function Confirm({
  title,
  text,
  yes,
  run,
  onClose,
}: {
  title: string;
  text: string;
  yes: string;
  run: () => Promise<unknown>;
  onClose: () => void;
}) {
  const task = useTask();
  return (
    <Modal
      title={title}
      text={text}
      onClose={onClose}
      onSubmit={async () => (await task.run(run)) && onClose()}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={task.busy}>
            {yes}
          </Button>
        </>
      }
    >
      {task.error && <Problem error={task.error} />}
    </Modal>
  );
}

export function IconButton({
  icon: Icon,
  label,
  ...rest
}: { icon: LucideIcon; label: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="az-iconbtn" aria-label={label} title={label} {...rest}>
      <Icon size={15} aria-hidden />
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is the child
    <label className="az-field">
      <span className="az-field__label">{label}</span>
      {children}
      {hint && <span className="az-field__hint">{hint}</span>}
    </label>
  );
}

export const Input = ({ className = '', ...rest }: InputHTMLAttributes<HTMLInputElement>) => (
  <input className={`az-input ${className}`} {...rest} />
);

/** A number field that can be empty while someone types. */
export function NumberInput({
  value,
  onValue,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: number | undefined;
  onValue: (value: number | undefined) => void;
}) {
  const [text, setText] = useState(value === undefined ? '' : String(value));
  useEffect(() => {
    setText((old) => (Number(old) === value && old !== '' ? old : value === undefined ? '' : String(value)));
  }, [value]);
  return (
    <Input
      type="number"
      step="any"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onValue(e.target.value === '' ? undefined : Number(e.target.value));
      }}
      {...rest}
    />
  );
}

export function Select({
  options,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { options: [value: string, label: string][] }) {
  return (
    <span className="az-input-wrap az-select-wrap">
      <select className="az-input az-select" {...rest}>
        {options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <ChevronDown size={15} className="az-icon az-select__chev" aria-hidden />
    </span>
  );
}

export function Seg<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: [value: T, label: string][];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="az-seg" aria-label={label}>
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          className={`az-seg__item${option === value ? ' az-seg__item--active' : ''}`}
          aria-pressed={option === value}
          disabled={disabled}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}

export function Tabs({
  tabs,
  active,
}: {
  tabs: { href: string; label: string; count?: number }[];
  active: string;
}) {
  return (
    <nav className="az-tabs tabs" aria-label="Parts of this page">
      {tabs.map(({ href, label, count }) => (
        <a
          key={href}
          href={href}
          className={`az-tab${href === active ? ' az-tab--active' : ''}`}
          aria-current={href === active ? 'page' : undefined}
        >
          {label}
          {count !== undefined && <span className="az-tab__count">{count}</span>}
        </a>
      ))}
    </nav>
  );
}

export function PageHead({
  title,
  text,
  children,
}: {
  title: string;
  text?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="pagehead">
      <div>
        <h1 className="type-h1">{title}</h1>
        {text && <p className="lead">{text}</p>}
      </div>
      {children && <div className="pagehead__actions">{children}</div>}
    </div>
  );
}

export function IconPicker({ value, onChange }: { value: string; onChange: (icon: string) => void }) {
  return (
    <fieldset className="icons">
      <legend className="az-field__label">Icon</legend>
      {Object.entries(ICONS).map(([name, Icon]) => (
        <button
          key={name}
          type="button"
          className={`az-iconbtn${name === value ? ' icons__on' : ''}`}
          aria-label={name.replaceAll('-', ' ')}
          aria-pressed={name === value}
          onClick={() => onChange(name)}
        >
          <Icon size={17} aria-hidden />
        </button>
      ))}
    </fieldset>
  );
}

export interface Choice {
  target: Target;
  device: Device;
  point: Point;
  name: string;
}
const keyOf = (t: Target | null) => (t ? `${t.deviceId}|${t.point}` : '');

/** Every point that fits, by room. Buttons that power the same light are one choice. */
export function choices(
  house: HouseState,
  fits: (point: Point, device: Device) => boolean,
): Map<string, Choice[]> {
  const lights = new Set<string>();
  const all: [string, Choice][] = [];
  for (const device of splitByRoom(house.devices.filter((d) => !d.hidden)))
    for (const point of device.points) {
      if (!fits(point, device) || (point.powers && lights.has(point.powers))) continue;
      if (point.powers) lights.add(point.powers);
      all.push([
        device.room ?? (device.virtual ? 'Groups and helpers' : NO_ROOM),
        {
          target: { deviceId: device.id, point: point.ref },
          device,
          point,
          name: pointName(house.devices.find((d) => d.id === device.id) ?? device, point),
        },
      ]);
    }
  all.sort(([a, x], [b, y]) => a.localeCompare(b) || x.name.localeCompare(y.name));
  return new Map([...Map.groupBy(all, ([room]) => room)].map(([room, c]) => [room, c.map(([, x]) => x)]));
}

/** Chooses one thing in the house. */
export function TargetSelect({
  house,
  fits,
  value,
  onChange,
  label = 'Device',
  empty = 'Choose a device',
}: {
  house: HouseState;
  fits: (point: Point, device: Device) => boolean;
  value: Target | null;
  onChange: (choice: Choice) => void;
  label?: string;
  /** What it says while nothing is chosen. */
  empty?: string;
}) {
  const byRoom = choices(house, fits);
  const all = [...byRoom.values()].flat();
  const known = all.some((c) => keyOf(c.target) === keyOf(value));
  return (
    <span className="az-input-wrap az-select-wrap">
      <select
        className="az-input az-select"
        aria-label={label}
        value={keyOf(value)}
        onChange={(e) => {
          const found = all.find((c) => keyOf(c.target) === e.target.value);
          if (found) onChange(found);
        }}
      >
        {!known && <option value={keyOf(value)}>{value ? 'A device that is gone' : empty}</option>}
        {[...byRoom].map(([room, inside]) => (
          <optgroup key={room} label={room}>
            {inside.map((c) => (
              <option key={keyOf(c.target)} value={keyOf(c.target)}>
                {c.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <ChevronDown size={15} className="az-icon az-select__chev" aria-hidden />
    </span>
  );
}

/** Small text link that looks like the other links. */
export const More = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className="more" href={href}>
    {children}
  </a>
);
