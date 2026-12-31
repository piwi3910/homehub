import { randomUUID } from 'node:crypto';
import { isNamed, type Settings } from './areas.ts';
import { doubtAbout, learnGap, type Rhythm } from './freshness.ts';
import type {
  AdapterMessage,
  Device,
  DeviceReport,
  Doubt,
  HouseState,
  Person,
  Point,
  Surroundings,
} from './types.ts';

/** What is remembered about a device between restarts. */
export interface DeviceRecord {
  id: string;
  connection: { adapter: string; ref: string };
  report: DeviceReport;
  rhythm: Rhythm;
  gone: boolean;
}

export type HouseEvent =
  | { type: 'point'; device: Device; point: Point; before: Point | null }
  | { type: 'doubt'; device: Device; before: Doubt | null }
  | { type: 'person'; person: Person; before: boolean | null }
  | { type: 'sun'; sun: 'up' | 'down' };

const sameState = (a: Point, b: Point) =>
  a.known === b.known &&
  Object.keys({ ...a.state, ...b.state }).every((key) => a.state[key] === b.state[key]);

/** The one live picture of the whole house. */
export class House {
  private settings: Settings | undefined;
  private records = new Map<string, DeviceRecord>();
  private byConnection = new Map<string, string>();
  private doubts = new Map<string, Doubt | null>();
  private links: HouseState['links'] = {};
  private surroundings: Surroundings = { people: [], sun: null, weather: null };

  constructor(saved: DeviceRecord[] = [], settings?: Settings) {
    this.settings = settings;
    for (const record of saved) this.keep(record);
  }

  addLink(adapter: string, canAct: boolean) {
    this.links[adapter] = { up: false, canAct };
  }

  /** Takes in a message. Returns what changed in the house and which records to save. */
  apply(adapter: string, message: AdapterMessage, now = Date.now()) {
    const events: HouseEvent[] = [];
    const touched: DeviceRecord[] = [];
    switch (message.type) {
      case 'link': {
        const link = this.links[adapter];
        if (link) this.links[adapter] = { canAct: link.canAct, up: message.up, detail: message.detail };
        break;
      }
      case 'devices':
        for (const report of message.devices) {
          const id = this.byConnection.get(`${adapter} ${report.ref}`);
          const before = id ? this.device(id, now) : null;
          const record = this.take(adapter, report);
          touched.push(record);
          if (!before) continue;
          // Compares what the house shows, so a second button on a light that is already on changes nothing.
          const device = this.view(record, now);
          for (const point of device.points) {
            const old = before.points.find((p) => p.ref === point.ref) ?? null;
            if (!old || !sameState(old, point)) events.push({ type: 'point', device, point, before: old });
          }
        }
        break;
      case 'present': {
        const refs = new Set(message.refs);
        for (const record of this.records.values()) {
          if (record.connection.adapter !== adapter) continue;
          const gone = !refs.has(record.connection.ref);
          if (gone !== record.gone) {
            record.gone = gone;
            touched.push(record);
          }
        }
        break;
      }
      case 'surroundings': {
        const old = this.surroundings;
        this.surroundings = message.surroundings;
        for (const person of message.surroundings.people) {
          const before = old.people.find((p) => p.ref === person.ref);
          if (before && before.home !== person.home)
            events.push({ type: 'person', person, before: before.home });
        }
        const { sun } = message.surroundings;
        if (sun && old.sun && sun !== old.sun) events.push({ type: 'sun', sun });
      }
    }
    return { events: [...events, ...this.checkDoubts(now)], touched };
  }

  /** Finds devices that became unknown, or known again. Silence sends no message, so call this on a timer. */
  checkDoubts(now = Date.now()): HouseEvent[] {
    const events: HouseEvent[] = [];
    for (const record of this.records.values()) {
      const device = this.view(record, now);
      const before = this.doubts.get(record.id);
      if (before !== undefined && before !== device.doubt) events.push({ type: 'doubt', device, before });
      this.doubts.set(record.id, device.doubt);
    }
    return events;
  }

  device(id: string, now = Date.now()): Device | null {
    const record = this.records.get(id);
    return record ? this.view(record, now) : null;
  }

  snapshot(now = Date.now()): HouseState {
    return {
      at: new Date(now).toISOString(),
      links: this.links,
      ...this.surroundings,
      devices: [...this.records.values()]
        .map((record) => this.view(record, now))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  private take(adapter: string, incoming: DeviceReport) {
    const known = this.byConnection.get(`${adapter} ${incoming.ref}`);
    const old = known ? this.records.get(known) : undefined;
    const before = old?.report ?? null;
    // Evidence of life is never lost, for example when an adapter restarts and has heard nothing yet.
    const heardAt =
      [before?.heardAt, incoming.heardAt]
        .filter((t) => t != null)
        .sort()
        .at(-1) ?? null;
    const gap = before?.heardAt && heardAt ? Date.parse(heardAt) - Date.parse(before.heardAt) : 0;
    const record: DeviceRecord = {
      id: old?.id ?? randomUUID(),
      connection: { adapter, ref: incoming.ref },
      report: { ...incoming, heardAt },
      rhythm: learnGap(old?.rhythm ?? { gaps: [] }, gap),
      gone: false,
    };
    this.keep(record);
    return record;
  }

  private keep(record: DeviceRecord) {
    this.records.set(record.id, record);
    this.byConnection.set(`${record.connection.adapter} ${record.connection.ref}`, record.id);
  }

  private powers(connection: Device['connection'], point: Point): string | undefined {
    if (point.kind !== 'switch') return undefined;
    return Object.entries(this.settings?.lightSwitches ?? {}).find(([name]) =>
      isNamed(name, { connection }, point),
    )?.[1];
  }

  /** Adds what the settings say about a point. */
  private mark(connection: Device['connection'], point: Point): Point {
    const named = (name: string) => isNamed(name, { connection }, point);
    const given = Object.entries(this.settings?.names ?? {}).find(([name]) => named(name))?.[1];
    const powers = this.powers(connection, point);
    const suggestOnly = this.settings?.areas.some((a) => a.suggestOnly.some(named));
    const marked = {
      ...point,
      ...(given && { name: given.name }),
      ...(given?.room && { room: given.room }),
      ...(powers && { powers }),
      ...(suggestOnly && { suggestOnly }),
    };
    if (!powers || !point.known) return marked;
    // A light with several buttons is on when any of them is.
    const buttons = [...this.records.values()].flatMap((r) =>
      r.report.points.filter((p) => p.known && this.powers(r.connection, p) === powers),
    );
    const changedAt =
      buttons
        .map((p) => p.changedAt)
        .sort()
        .at(-1) ?? point.changedAt;
    return { ...marked, state: { ...point.state, on: buttons.some((p) => p.state.on === true) }, changedAt };
  }

  private view({ id, connection, report, rhythm, gone }: DeviceRecord, now: number): Device {
    const link = this.links[connection.adapter];
    const points = this.settings ? report.points.map((p) => this.mark(connection, p)) : report.points;
    const [only, ...others] = points.filter((p) => p.kind === 'light' || p.kind === 'switch');
    const given = this.settings && report.points.find((p) => p.ref === only?.ref)?.name !== only?.name;
    return {
      id,
      connection,
      name: only && given && others.length === 0 ? only.name : report.name,
      room: report.room,
      heardAt: report.heardAt,
      points,
      canAct: link?.canAct ?? false,
      doubt: doubtAbout({ ...report, linkUp: link?.up ?? false, gone, rhythm, now }),
    };
  }
}
