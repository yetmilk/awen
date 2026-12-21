// 工人停下来要你决定（report_status 的 needs_decision）。
import type { SessionMeta } from '../../shared/protocol';

export function needsDecision(s: SessionMeta | undefined) {
  return !!s && !s.archivedAt && s.pending?.kind === 'decision' && !s.pending.sys && s.pending.resume == null;
}
