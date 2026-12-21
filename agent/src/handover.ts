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

/** 每 intervalMs 看一次 dir/handover-request；看到了就删掉它、写 handed-over，再调用 onRequest（只调一次） */
export function watchHandover(dir: string, onRequest: (why: string) => void, intervalMs = 2000): () => void {
  const req = path.join(dir, HANDOVER_REQUEST);
  let done = false;
  const timer = setInterval(() => {
    if (done || !fs.existsSync(req)) return;
    done = true;
    clearInterval(timer);
    let why = '桌面 App 接管接活';
    try {
      const r = JSON.parse(fs.readFileSync(req, 'utf8')) as { why?: unknown };
      if (typeof r.why === 'string' && r.why.trim()) why = r.why.trim().slice(0, 60);
    } catch {}
    try {
      fs.rmSync(req, { force: true });
      fs.writeFileSync(path.join(dir, HANDED_OVER), new Date().toISOString());
    } catch {}
    onRequest(why);
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
