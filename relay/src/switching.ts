import { randomUUID } from 'node:crypto';
import type { Switching, SwitchMode, SwitchState, SwitchWait } from '../../shared/protocol';
import { isCodex, isGemini } from './leadmodel';

export const mode = (v: unknown): v is SwitchMode => v === 'ask' || v === 'auto' || v === 'wait';

export type Route = { model: string; machine: string };
export type Decision = { run: Route; backup: boolean; temporary?: boolean } | { wait: SwitchWait };

/** The caller supplies only compatible, authorized candidates. No recursive fallback. */
export function decideSwitch(input: {
  preferred: string; state: SwitchState; policy: Switching; override?: SwitchMode;
  primary?: Route; alternate?: Route; reason: string;
}): Decision {
  const { preferred, primary, state, alternate, reason } = input;
  const selected = input.override ?? (isCodex(preferred) ? input.policy.codex : isGemini(preferred) ? (input.policy.gemini ?? 'ask') : input.policy.claude);
  const policy = state.fixedAccount || state.fixedModel ? 'wait' : selected;
  const backup = alternate?.model === preferred ? undefined : alternate;
  const previous = state.switchWait;
  if (policy === 'auto' && backup && state.takeoverModel === backup.model) return { run: backup, backup: true };
  if (primary) return { run: primary, backup: false };
  const waitHere = previous?.model === preferred && previous.mode === 'wait' && policy === 'ask';
  if (!waitHere && backup && policy !== 'wait' && (policy === 'auto' || state.switchOnce === backup.model))
    return { run: backup, backup: true, temporary: policy !== 'auto' };
  const ask = !waitHere && policy === 'ask' && backup?.model || undefined;
  const waitMode = waitHere ? 'wait' : policy;
  if (previous && previous.model === preferred && previous.reason === reason &&
      previous.mode === waitMode && previous.backup === ask) return { wait: previous };
  return { wait: { id: randomUUID(), since: Date.now(), model: preferred, reason, mode: waitMode, backup: ask } };
}

export function resolveSwitch(state: SwitchState, action: 'once' | 'wait', id?: string): SwitchState {
  const w = state.switchWait;
  if (!w?.backup || !id || w.id !== id || state.fixedAccount || state.fixedModel)
    throw new Error('切换条件已变化，请查看最新状态');
  return action === 'once' ? { switchOnce: w.backup, switchWait: undefined }
    : { switchOnce: undefined, switchWait: { ...w, mode: 'wait', backup: undefined, id: randomUUID() } };
}
export function recording(d: Decision, keep = true): SwitchState {
  if ('wait' in d) return { switchWait: d.wait, switchOnce: undefined };
  return { switchWait: undefined, switchOnce: undefined,
    takeoverModel: keep && d.backup && !d.temporary ? d.run.model : undefined };
}
export const resetSwitch: SwitchState = { takeoverModel: undefined, switchWait: undefined, switchOnce: undefined };
