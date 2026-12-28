import { execFile } from 'node:child_process';
import { descendants, killPids, leftovers, listProcs, type ProcRow } from './proctree';

function send(pid: number, signal: NodeJS.Signals) {
  try { process.kill(pid, signal); } catch {}
}

export async function stopPeerProcess(pid: number, ownGroup: boolean, exited: () => boolean) {
  if (pid <= 0 || pid === process.pid) return;
  if (process.platform === 'win32') {
    let rows = await listProcs();
    if (!rows.length && !exited()) rows = await listProcs();
    if (exited()) return;
    const ids = new Set([pid, ...descendants(rows, pid)]);
    const known = rows.filter(row => ids.has(row.pid));
    for (const id of ids) send(id, 'SIGKILL');
    if (known.length) await killPids(leftovers(known, await listProcs()));
    return;
  }

  const target = ownGroup ? -pid : pid;
  send(target, 'SIGSTOP');
  const rows = await new Promise<(ProcRow & { group: number; git: boolean })[]>(resolve => {
    execFile('ps', ['-A', '-o', 'pid=,ppid=,pgid=,comm='], { timeout: 3000, maxBuffer: 16 * 1024 * 1024 }, (_, stdout) => {
      resolve([...stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/gm)].map(match => ({
        pid: Number(match[1]), ppid: Number(match[2]), group: Number(match[3]), git: /(?:^|\/)git$/.test(match[4]),
      })));
    });
  });
  const ids = new Set([pid, ...descendants(rows, pid)]);
  const tree = rows.filter(row => ids.has(row.pid) || (ownGroup && row.group === pid));
  for (const row of tree) if (!ownGroup || row.group !== pid) send(row.pid, 'SIGSTOP');
  const git = tree.filter(row => row.git);
  for (const row of git) {
    send(row.pid, 'SIGTERM');
    send(row.pid, 'SIGCONT');
  }
  if (git.length) await new Promise(resolve => setTimeout(resolve, 200));
  send(target, 'SIGKILL');
  for (const row of tree) if (row.pid !== pid && (!ownGroup || row.group !== pid)) send(row.pid, 'SIGKILL');
}
