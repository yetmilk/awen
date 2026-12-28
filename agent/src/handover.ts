// 桌面 App 接管接活：git 方式单独跑的电脑端（Windows 的 start.ps1 循环、Mac 的 launchd）要交给桌面 App 管时，
// App 在 agent/.local 里放一个 handover-request，这里看到后：
//   1. 写 handed-over（新版 start.ps1 看到它就不再重启，退出循环）；
//   2. 按正常退出收尾（shutdown.ts：在跑的工人报成被打断，App 起的新进程连上后 relay 自动接着做；结束子进程树；告诉服务器）。
// Mac 上 App 用 launchctl bootout（SIGTERM）停 launchd 管的进程，用不到这里；Windows 没有 SIGTERM，靠这个文件。
// 只用 node 自带模块，main.ts 里只接一行。
import fs from 'node:fs';
import path from 'node:path';

export const HANDOVER_REQUEST = 'handover-request';
export const HANDED_OVER = 'handed-over';
/** 这台电脑已经改用桌面 App（安装包版）：App 转换时在 agent/.local 放这个文件，源码版看到就不再当电脑端跑（index.ts） */
export const MOVED_TO_APP = 'moved-to-app';

const read = (dir: string): { why?: unknown; handoff?: unknown; at?: unknown } | undefined => {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, HANDOVER_REQUEST), 'utf8'));
  } catch {
    return undefined;
  }
};

/** App 刚请求过交接、并且要求在跑的执行别停（Mac 上 App 先放请求再 launchctl bootout，SIGTERM 可能先到） */
export function handoffAsked(dir: string, now = Date.now()): boolean {
  const r = read(dir);
  return r?.handoff === true && typeof r.at === 'number' && Math.abs(now - r.at) < 120_000;
}

/** 源码版还能不能当电脑端跑；不能就写 handed-over（让 start.ps1 循环也停）并返回 true。只管默认配置，测试用自己的配置文件不受影响 */
export function movedToApp(dir: string): boolean {
  if (!fs.existsSync(path.join(dir, MOVED_TO_APP))) return false;
  try {
    fs.writeFileSync(path.join(dir, HANDED_OVER), new Date().toISOString());
  } catch {}
  return true;
}

/** 每 intervalMs 看一次 dir/handover-request；看到了就删掉它、写 handed-over，再调用 onRequest（只调一次） */
export function watchHandover(dir: string, onRequest: (why: string, handoff: boolean) => void, intervalMs = 2000): () => void {
  const req = path.join(dir, HANDOVER_REQUEST);
  let done = false;
  const timer = setInterval(() => {
    if (done || !fs.existsSync(req)) return;
    done = true;
    clearInterval(timer);
    let why = '桌面 App 接管接活';
    const handoff = handoffAsked(dir);
    const r = read(dir);
    if (typeof r?.why === 'string' && r.why.trim()) why = r.why.trim().slice(0, 60);
    try {
      fs.rmSync(req, { force: true });
      fs.writeFileSync(path.join(dir, HANDED_OVER), new Date().toISOString());
    } catch {}
    onRequest(why, handoff);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
