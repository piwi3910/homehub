import type { Automation } from '../../hub/src/config.ts';
import { newId } from './parts.tsx';

/** What the editor opens with, when it does not come from the hub. It is lost on a reload, as unsaved work is. */
let draft: { automation: Automation; missing: string[] } | null = null;
export const currentDraft = () => draft;
export const dropDraft = () => {
  draft = null;
};
export function openDraft(automation: Automation, missing: string[] = []) {
  draft = { automation, missing };
  location.hash = '#/automation/new';
}
export const blank = (): Automation => ({
  id: newId(),
  name: '',
  note: '',
  group: '',
  on: true,
  triggers: [],
  match: 'all',
  conditions: [],
  actions: [],
  again: 'restart',
  from: 'you',
});
