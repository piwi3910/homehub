import { Lock, RotateCw } from 'lucide-react';
import { Switch } from './azrty/ui.tsx';
import { Input, NumberInput, Select } from './parts.tsx';

/** A form for settings that describe themselves, as Zigbee2MQTT's do. New settings show up by themselves. */

type Obj = Record<string, unknown>;
export interface Schema {
  type?: string | string[];
  title?: string;
  description?: string;
  properties?: Record<string, Schema>;
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  requiresRestart?: boolean;
  readOnly?: boolean;
  oneOf?: Schema[];
  anyOf?: Schema[];
  items?: Schema;
}
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const words = (key: string) => {
  const text = key.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** Of several allowed shapes, the one this form can show. */
function simple(schema: Schema): Schema {
  const options = schema.oneOf ?? schema.anyOf;
  if (!options) return schema;
  const best =
    options.find((o) => o.enum) ??
    options.find((o) => o.type === 'object') ??
    options.find((o) => o.type !== 'null' && o.type !== 'array') ??
    options[0];
  return {
    ...best,
    title: schema.title,
    description: schema.description,
    requiresRestart: schema.requiresRestart,
  };
}
const typeOf = ({ type }: Schema) => (Array.isArray(type) ? type.find((t) => t !== 'null') : type);

export function put(into: Obj, path: string[], value: unknown): Obj {
  const [key, ...rest] = path;
  if (key === undefined) return into;
  return { ...into, [key]: rest.length ? put(isObj(into[key]) ? into[key] : {}, rest, value) : value };
}
export const at = (from: Obj, path: string[]): unknown =>
  path.reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), from);

/** The settings that differ, in the same nesting, so nothing else is sent. */
export function changedOnly(before: Obj, after: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(after)) {
    const old = before[k];
    if (JSON.stringify(old) === JSON.stringify(v)) continue;
    if (isObj(v) && isObj(old)) out[k] = changedOnly(old, v);
    else out[k] = v;
  }
  return out;
}

export function SchemaFields({
  schema,
  value,
  onChange,
  locked,
  disabled,
  find = '',
  path = [],
}: {
  schema: Schema;
  value: Obj;
  onChange: (value: Obj) => void;
  locked: string[];
  disabled: boolean;
  find?: string;
  path?: string[];
}) {
  const wanted = find.trim().toLowerCase();
  const rows = Object.entries(schema.properties ?? {}).map(([key, raw]) => {
    const own = simple(raw);
    const here = [...path, key];
    const name = here.join('.');
    const title = own.title ?? words(key);
    const shut = locked.some((l) => name === l || name.startsWith(`${l}.`));
    if (own.properties) {
      const inner = (
        <SchemaFields
          schema={own}
          value={value}
          onChange={onChange}
          locked={locked}
          disabled={disabled}
          find={title.toLowerCase().includes(wanted) ? '' : find}
          path={here}
        />
      );
      return path.length ? (
        <fieldset className="az-set-row setgroup" key={key}>
          <legend>{title}</legend>
          {inner}
        </fieldset>
      ) : (
        <section className="az-card az-set-section setblock" key={key}>
          <div className="az-set-section__head">
            <h2 className="az-set-section__title">
              {title} {shut && <Lock size={12} aria-label="Only in Zigbee2MQTT itself" />}
            </h2>
            {own.description && <p className="az-set-section__desc">{own.description}</p>}
          </div>
          <div className="az-set-section__body">{inner}</div>
        </section>
      );
    }
    if (wanted && !`${title} ${own.description ?? ''} ${name}`.toLowerCase().includes(wanted)) return null;
    const now = at(value, here);
    const set = (v: unknown) => onChange(put(value, here, v));
    const off = disabled || shut || own.readOnly === true;
    const type = typeOf(own);
    return (
      <div className="az-set-row" key={key}>
        <span className="az-set-row__text">
          <span className="az-set-row__label">
            {title}
            {own.requiresRestart && !shut && (
              <RotateCw size={12} aria-label="Needs a restart" className="az-icon" />
            )}
          </span>
          {own.description && <span className="az-set-row__desc">{own.description}</span>}
        </span>
        <span className="az-set-row__control">
          {own.enum ? (
            <Select
              aria-label={title}
              disabled={off}
              value={String(now ?? own.default ?? '')}
              options={[
                ...(now === undefined && own.default === undefined
                  ? [['', 'Not set'] as [string, string]]
                  : []),
                ...own.enum.map((e): [string, string] => [String(e), words(String(e))]),
              ]}
              onChange={(e) => set(own.enum?.find((x) => String(x) === e.target.value))}
            />
          ) : type === 'boolean' ? (
            <Switch
              label={title}
              disabled={off}
              checked={(now ?? own.default) === true}
              onChange={(e) => set(e.target.checked)}
            />
          ) : type === 'number' || type === 'integer' ? (
            <NumberInput
              aria-label={title}
              disabled={off}
              min={own.minimum}
              max={own.maximum}
              placeholder={own.default === undefined ? 'Not set' : String(own.default)}
              value={typeof now === 'number' ? now : undefined}
              onValue={(v) => set(v ?? own.default ?? null)}
            />
          ) : type === 'string' ? (
            <Input
              aria-label={title}
              disabled={off}
              placeholder={own.default === undefined ? 'Not set' : String(own.default)}
              value={typeof now === 'string' ? now : ''}
              onChange={(e) => set(e.target.value)}
            />
          ) : (
            <code>{now === undefined ? 'Not set' : JSON.stringify(now)}</code>
          )}
        </span>
      </div>
    );
  });
  return rows;
}
