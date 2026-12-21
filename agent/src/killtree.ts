// 杀掉一个子进程连同它拉起的整棵子树（git worktree add → git reset --hard 之类）。
// - Mac / Linux：子进程用 detached 起（自己一个进程组），杀进程组 -pid；不是 detached 起的退回只杀它自己。
// - Windows：先按父子关系 + 创建时间列出整棵树（proctree.ts，避免 taskkill /T 只看父 pid、碰到被复用的 pid 误杀不相干的进程），
//   一起 taskkill /F；列不出来再退回 taskkill /T /F /PID。
import { execFile, type ChildProcess } from 'node:child_process';
import { descendants, killPids, listProcs } from './proctree';

export function killTree(child: Pick<ChildProcess, 'pid' | 'kill'>): void {
  const pid = child.pid;
  if (!pid) {
    try {
      child.kill('SIGKILL');
    } catch {}
    return;
  }
  if (process.platform === 'win32') {
    void listProcs()
      .then(async (rows) => {
        if (!rows.some((r) => r.pid === pid)) throw new Error('列不出进程');
        await killPids([pid, ...descendants(rows, pid)]);
      })
      .catch(
        () =>
          new Promise<void>((r) => execFile('taskkill.exe', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, timeout: 15_000 }, () => r())),
      )
      .finally(() => {
        try {
          child.kill('SIGKILL');
        } catch {}
      });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
    return;
  } catch {}
  try {
    child.kill('SIGKILL');
  } catch {}
}
