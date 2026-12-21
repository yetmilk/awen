// 迁移数据目录前等工人：先等一小会儿（默认 2 分钟，DATADIR_WAIT_MIN），还没停的照电脑端更新重启的做法安全打断
// （报成“……任务已中断”，relay 按这句自动让它接着做；迁移期间新开始的会话先排队，迁移完 / 回滚后在新 / 原位置开工）。
// 以前一直干等（最多 60 分钟）：12-15 在 MacBook Pro 上被一个前台长轮询的工人挡住，迁移一直做不了。
// 停靠中（交了结果、进程还留着）的会话进程也在旧目录里：工人停下后一起停掉；挂着后台任务 / 定时唤醒的（如每 5 分钟轮询一次的工人）
// 迁移完由电脑端发提示（Runner.notifyMigrationBgStopped），relay 给它排“请重新启动”并叫醒它。
import type { DataDirProgress, DataDirWorker } from '../../shared/datadir';

export interface MigrateWaitDeps {
  /** 要等的：在干活的、停靠中还有后台任务的（排队等迁移的不算）——Runner.busyForMigration */
  busy: () => string[];
  /** 进程还在、不在排队的全部会话（含停靠中只剩后台任务的）——Runner.liveForMigration */
  live: () => string[];
  /** 打断这些会话（Runner.interruptForMigration）：在干活的报“任务已中断”、停靠的只提示；返回打断了几个在干活的 */
  interrupt: (ids: string[], why: string) => number;
  /** 会话的项目 / 标题 */
  describe: (sessionId: string) => Omit<DataDirWorker, 'state'>;
  /** 在干活（不是停靠中只剩后台任务的）——Runner.isWorking；不给就都算在干活 */
  isWorking?: (sessionId: string) => boolean;
  /** 停靠会话挂着的后台任务 / 定时唤醒——Runner.bgOf */
  bgOf?: (sessionId: string) => string[];
  report: (msg: string, extra?: Pick<DataDirProgress, 'workers' | 'interruptIn'>) => void;
  /** 等多久再打断（毫秒） */
  waitMs: number;
  /** 打断后等进程退出最多多久（毫秒，默认 90 秒） */
  settleMs?: number;
  pollMs?: number;
  /** 多久报一次在等谁（毫秒，默认 5 秒：网页上的倒数要跟得上） */
  reportMs?: number;
  log?: (line: string) => void;
}

const fmtWorker = (w: Omit<DataDirWorker, 'state'>) => `「${w.title || '（无标题）'}」（${w.project || w.projectId}，${w.sessionId}）`;
const stamp = () => new Date().toISOString();

/** 等工人停下，超时就打断；返回打断了哪些在干活的工人（迁移完自动接着做）和停掉了后台任务的工人（迁移完提醒重启）。打断后还停不下来就抛错（带 interrupted）。 */
export async function waitOrInterrupt(d: MigrateWaitDeps): Promise<DataDirWorker[]> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const poll = d.pollMs ?? 1000;
  const reportMs = d.reportMs ?? 5000;
  const log = d.log ?? ((l: string) => console.log(l));
  const deadline = Date.now() + Math.max(0, d.waitMs);
  /** 打断的在干活的（state interrupted）+ 停掉后台任务的停靠会话（state bg_stopped） */
  const out: DataDirWorker[] = [];
  /** 停掉的空闲停靠会话（没有后台任务，不用提醒） */
  const idle: string[] = [];
  /** 停掉这些会话；分开记：打断了几个在干活的、停掉了几个工人的后台任务、几个空闲进程 */
  const cutOff = (ids: string[], ws: DataDirWorker[], afterIdle = false) => {
    const working = ids.filter((id) => (d.isWorking ? d.isWorking(id) : !afterIdle));
    const bgs = new Map(ids.filter((id) => !working.includes(id)).map((id) => [id, d.bgOf?.(id) ?? []] as const));
    d.interrupt(ids, '迁移数据目录');
    const cut: DataDirWorker[] = [];
    const bgStopped: DataDirWorker[] = [];
    for (const w of ws) {
      if (working.includes(w.sessionId)) cut.push({ ...w, state: 'interrupted' });
      else if (bgs.get(w.sessionId)?.length) bgStopped.push({ ...w, state: 'bg_stopped', bg: bgs.get(w.sessionId) });
      else idle.push(w.sessionId);
    }
    out.push(...cut, ...bgStopped);
    const parts: string[] = [];
    if (cut.length) parts.push(`打断了 ${cut.length} 个在干活的工人（迁移完自动接着做）：${cut.map(fmtWorker).join('、')}`);
    if (bgStopped.length) parts.push(`停掉了 ${bgStopped.length} 个工人的后台任务（迁移完提醒它们重新启动）：${bgStopped.map((w) => `${fmtWorker(w)}的${w.bg!.map((b) => `「${b}」`).join('、')}`).join('；')}`);
    const idleHere = ws.filter((w) => idle.includes(w.sessionId));
    if (idleHere.length) parts.push(`停掉了 ${idleHere.length} 个空闲的会话进程：${idleHere.map(fmtWorker).join('、')}`);
    if (!parts.length) return;
    log(`[datadir] ${stamp()} ${afterIdle ? '工人都停了，' : '等够了，'}${parts.join('；')}`);
    if (cut.length || bgStopped.length) d.report(parts.filter((p) => !p.includes('空闲')).join('；'), { workers: [...out] });
  };
  let lastSaid = 0;
  let first = true;
  for (;;) {
    const busy = d.busy();
    if (!busy.length) break;
    const left = deadline - Date.now();
    const ws = busy.map((id) => ({ ...d.describe(id), state: 'waiting' as const }));
    if (first) {
      first = false;
      log(`[datadir] ${stamp()} 迁移要等 ${busy.length} 个工人：${ws.map(fmtWorker).join('、')}；${Math.ceil(Math.max(0, left) / 1000)} 秒后还没停就打断`);
    }
    if (left <= 0) {
      cutOff(busy, ws);
      break;
    }
    if (Date.now() - lastSaid >= reportMs) {
      lastSaid = Date.now();
      const sec = Math.ceil(left / 1000);
      d.report(`等 ${busy.length} 个工人停下，${sec} 秒后还没停就暂停它们（迁移完自动接着做 / 提醒重启后台任务）：${ws.map(fmtWorker).join('、')}`, { workers: ws, interruptIn: sec });
    }
    await sleep(Math.min(poll, Math.max(50, left)));
  }
  // 停靠中的其余会话（后台任务挂太久不再等的、只有定时唤醒的、空闲留着的）：进程也在旧目录里，一起停掉
  const rest = d.live().filter((id) => !out.some((w) => w.sessionId === id) && !idle.includes(id));
  if (rest.length) cutOff(rest, rest.map((id) => ({ ...d.describe(id), state: 'waiting' as const })), true);
  const stopped = out.length + idle.length;
  if (!stopped) return out;
  // 等被打断的进程真的退出（Claude Code 还在写会话记录、占着工作目录）再动文件
  const until = Date.now() + (d.settleMs ?? 90_000);
  for (;;) {
    const left = d.live();
    if (!left.length) return out;
    if (Date.now() >= until) {
      const names = left.map((id) => fmtWorker(d.describe(id))).join('、');
      log(`[datadir] ${stamp()} 打断后 ${Math.round((d.settleMs ?? 90_000) / 1000)} 秒还有 ${left.length} 个工人没退出：${names}`);
      const err = new Error(`打断后还有 ${left.length} 个工人没退出：${names}；没有迁移，等一会儿再试`) as Error & { interrupted?: DataDirWorker[] };
      err.interrupted = out;
      throw err;
    }
    await sleep(poll);
  }
}
