import type { AdapterMessage, Command, Sample } from '../types.ts';
import type { ZigbeeBridge } from './zigbee-bridge.ts';
import type { HaAutomation } from './home-assistant-import.ts';

/** Every connection to devices has this shape, including Home Assistant and, later, ones the AI writes. */
export interface Adapter {
  id: string;
  /** Finds devices and keeps reporting them until stopped. */
  start(report: (message: AdapterMessage) => void): Promise<void>;
  /** Carries out a command. An adapter without this can only read. */
  execute?(command: Command): Promise<void>;
  stop(): Promise<void>;
  /** Opens the home for new devices, or closes it again when seconds is 0. */
  pair?(seconds: number): Promise<void>;
  /** Automations of the system behind this connection. */
  automations?(): Promise<HaAutomation[]>;
  /** Dashboards of the system behind this connection. */
  dashboards?(): Promise<{ title: string; config: unknown }[]>;
  /** What the system behind this connection remembers about a point. */
  history?(point: string, from: number, to: number): Promise<Sample[]>;
  /** Other services that this one brings along. */
  carries?(): Promise<{ domain: string; title: string; devices: number }[]>;
  /** The Zigbee network behind this connection. */
  zigbee?: ZigbeeBridge;
}
