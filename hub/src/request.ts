import { z } from 'zod';
import {
  AiSettings,
  Automation,
  Change,
  Connection,
  Dashboard,
  Policy,
  Role,
  Scene,
  Settings,
  Target,
} from './config.ts';

const id = z.string().min(1).max(80);
const t = <K extends string, S extends z.ZodRawShape>(type: K, shape: S) =>
  z.strictObject({ type: z.literal(type), ...shape });
const password = z.string().min(1).max(200);

/** What everyone with an account may do. */
const MemberRequests = [
  t('change', { deviceId: id, point: z.string(), set: Change }),
  t('undo', { id }),
  t('answer', { id, yes: z.boolean() }),
  t('ask', { text: z.string().trim().min(1).max(500) }),
  t('pause', { on: z.boolean() }),
  t('scenario', { id }),
  t('run-scene', { id }),
  t('run-automation', { id }),
  t('history', { targets: z.array(Target).min(1).max(12), from: z.number(), to: z.number() }),
  t('read-notices', {}),
  t('my-password', { old: password, new: password }),
] as const;

/** Setting up the home is for its owners. */
const OwnerRequests = [
  t('save-settings', { settings: Settings }),
  t('save-room', {
    was: z.string().nullable(),
    room: z.strictObject({ name: z.string().trim().min(1).max(80), icon: z.string() }),
  }),
  t('remove-room', { name: z.string() }),
  t('save-device', {
    id,
    name: z.string().trim().max(80).optional(),
    room: z.string().nullable().optional(),
    hidden: z.boolean().optional(),
  }),
  t('save-point', {
    target: Target,
    name: z.string().trim().max(80).optional(),
    room: z.string().nullable().optional(),
    hidden: z.boolean().optional(),
    /** The light this switch powers, or null for anything else. */
    powers: z.string().trim().max(80).nullable().optional(),
    policy: Policy.nullable().optional(),
  }),
  t('forget-device', { id }),
  t('save-dashboard', { dashboard: Dashboard }),
  t('remove-dashboard', { id }),
  t('save-automation', { automation: Automation }),
  t('remove-automation', { id }),
  t('turn-automation', { id, on: z.boolean() }),
  t('draft-automation', { wish: z.string().trim().min(1).max(1000) }),
  t('draft-dashboard', { wish: z.string().trim().min(1).max(1000) }),
  t('save-scene', { scene: Scene }),
  t('remove-scene', { id }),
  t('save-connection', {
    /** Without an id it is a new connection. Without a secret the old one stays. */
    connection: Connection.partial({ id: true }),
  }),
  t('remove-connection', { id }),
  t('look-around', {}),
  t('pair', { connection: id, seconds: z.number().int().min(0).max(254) }),
  t('add-virtual', { name: z.string().trim().min(1).max(80) }),
  t('load-foreign', {}),
  t('import-dashboards', { connection: id }),
  t('save-ai', { ai: AiSettings.partial({ key: true }) }),
  t('add-account', { name: z.string().trim().min(1).max(80), password, role: Role }),
  t('remove-account', { id }),
  t('reset-password', { id, password }),
  t('backup', {}),
  t('restore', { backup: z.unknown() }),
] as const;

/** App to hub. */
export const ClientRequest = z.discriminatedUnion('type', [...MemberRequests, ...OwnerRequests]);
export type ClientRequest = z.infer<typeof ClientRequest>;
export const FOR_OWNERS: ReadonlySet<string> = new Set(
  OwnerRequests.map((r) => r.shape.type.value as string),
);
