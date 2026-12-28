import type { SessionEvent, SessionMeta, TaskInfo } from '../../shared/protocol';

// 只看最后一次实际占用，绝不用整轮累计 input。大窗口在下一轮发出前做兜底，
// 原生压缩已经降下来的、仍有后台进程的、正在人工交接的都不接管。
export function needsSlim(s: SessionMeta) {
  return s.state === 'idle' && !s.parked && !s.quick && !s.peer && !s.peerLeft &&
    !!s.claudeSessionId && (!s.stageTransfer || s.stageTransfer.consumed) &&
    !!s.context && s.context.max >= 500_000 && s.context.tokens >= 135_000;
}

// 从整条事项记录重建，不让一轮密集工具调用挤掉早期决定。宁可保留原线程也不截断交接。
export function slimSummary(task: Pick<TaskInfo, 'goal' | 'handoff' | 'workLog'>, s: SessionMeta, events: SessionEvent[]) {
  const current = [...events].reverse().find(e => e.kind === 'user');
  if (!current || current.kind !== 'user' || current.now || current.retryAfterError) return;
  const records: Record<string, unknown>[] = [];
  const paths = new Set<string>();
  const recent: string[] = [];
  let completed = false;
  for (const e of events) {
    if (e.seq >= current.seq) break;
    switch (e.kind) {
      case 'init': completed = false; break;
      case 'user':
        if (!e.retryAfterError && e.source !== 'auto-resume') records.push({
          from: e.coordination ? 'coordination' : e.source ?? 'user', question: e.answer?.q, text: e.text,
        });
        break;
      case 'report':
        records.push({ status: e.status, text: e.text, options: e.options, tests: e.tests, commit: e.commit, waitingFor: e.waitingFor, goal: e.goal });
        break;
      case 'result':
        completed = e.ok;
        if (e.summary && e.summary !== records.at(-1)?.text) records.push({ result: e.summary });
        break;
      case 'git': records.push({ git: e.text, url: e.url }); break;
      case 'deliver': for (const i of e.items) paths.add(i.name); break;
      case 'tool': if (e.stats?.path) paths.add(e.stats.path); break;
      case 'text': recent.push(e.text); break;
    }
  }
  if (!completed || !records.length) return;
  const summary = JSON.stringify({
    goal: task.goal, endpoint: task.handoff?.endpoint, previous: s.stageTransfer?.summary,
    records, paths: [...paths], ledger: task.workLog?.ledger?.filter(e => e.seq !== current.seq || e.sid !== s.id)
      .map(({ by, text }) => ({ by, text })),
    delivery: task.workLog?.delivery?.phase, commit: task.workLog?.delivery?.commit,
    evidence: task.workLog?.actions.filter(a => a.evidence).map(a => a.evidence),
    recent: recent.slice(-6).join('\n').slice(-4000),
  });
  return summary.length <= 32_000 ? summary : undefined;
}
