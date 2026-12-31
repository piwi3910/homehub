import type { AdapterMessage, Command } from '../types.ts';

/** Every connection to devices has this shape, including Home Assistant and, later, ones the AI writes. */
export interface Adapter {
  id: string;
  /** Finds devices and keeps reporting them until stopped. */
  start(report: (message: AdapterMessage) => void): Promise<void>;
  /** Carries out a command. An adapter without this can only read. */
  execute?(command: Command): Promise<void>;
  stop(): Promise<void>;
}
