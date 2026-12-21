// 迁移数据目录的进度里列着在等 / 已打断的工人（agent/src/migratewait.ts）：电脑端不一定知道会话标题，relay 转给网页前补上
import type { DataDirProgress, DataDirWorker } from '../../shared/datadir';

export function withWorkerTitles(p: DataDirProgress, titleOf: (sessionId: string) => string | undefined): DataDirProgress {
  if (!p || typeof p !== 'object') return p;
  const fill = (ws: DataDirWorker[] | undefined) => (Array.isArray(ws) ? ws.map((w) => (w.title ? w : { ...w, title: titleOf(w.sessionId) || undefined })) : ws);
  const out: DataDirProgress = { ...p };
  if (p.workers) out.workers = fill(p.workers);
  if (p.result?.interrupted) out.result = { ...p.result, interrupted: fill(p.result.interrupted) };
  return out;
}
