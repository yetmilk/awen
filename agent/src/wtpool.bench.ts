// 手动实测（不进测试）：ERRAND_HOME=~/.errand-bench npx tsx src/wtpool.bench.ts <项目目录>
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const main = process.argv[2];
const pool = await import('./wtpool');
const { prepareWorkspace, cleanupWorktree } = await import('./workspace');
const { setDiskSettings, diskSettings } = await import('./diskguard');
const { listUnityProcs } = await import('./unityguard');
setDiskSettings(diskSettings({}, {}));
const p = { id: 'mygame', name: 'MyGame', path: main };
const spec = (branch: string) => ({ mode: 'worktree' as const, branch });
const T = async <X>(label: string, fn: () => Promise<X>) => {
  const t = Date.now();
  const r = await fn();
  console.log(`${label.padEnd(44)} ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return r;
};
const sid = (n: string) => `bench${n}00000000000000000000`;
console.log('Unity 开着的项目：', (await listUnityProcs()).map((u) => u.projectPath).join(', ') || '无');
// 1. 老流程（池子关着）
pool.setPoolConfig({ enabled: false });
const a = await T('老流程：新建 worktree（池子关）', () => prepareWorkspace(p, sid('a'), spec('errand/bench-pool-a'), false));
await T('老流程：归档删除（池子关）', () => cleanupWorktree(p, sid('a'), 'errand/bench-pool-a', 'main'));
// 2. 预热（后台做的事）
pool.setPoolConfig({ enabled: true });
console.log('慢项目：', await pool.isSlowProject(p));
await T('预热一个（后台：worktree add + 克隆 Library）', () => pool.prewarm(p));
console.log('池条目：', pool.listEntries(p).map((e) => `${e.id} caches=${e.meta.caches} bytes=${((e.meta.bytes ?? 0) / 1e9).toFixed(1)}GB`).join('; '));
// 3. 领取
const notes: string[] = [];
const b = await T('新工人：从池里领（复用）', () => prepareWorkspace(p, sid('b'), spec('errand/bench-pool-b'), false, { notify: (t) => notes.push(t) }));
console.log('  时间线：', notes.join(' | '));
const git = (d: string, ...x: string[]) => execFileSync('git', x, { cwd: d, encoding: 'utf8' }).trim();
console.log('  分支', git(b.cwd, 'symbolic-ref', '--short', 'HEAD'), ' 提交一致', git(b.cwd, 'rev-parse', 'HEAD') === git(main, 'rev-parse', 'HEAD'), ' 残留', git(b.cwd, 'status', '--porcelain').split('\n').filter(Boolean).length, ' Library', fs.existsSync(path.join(b.cwd, 'Library')));
// 工人在里面留点东西：Temp、Library 新文件
fs.mkdirSync(path.join(b.cwd, 'Temp'), { recursive: true });
fs.writeFileSync(path.join(b.cwd, 'Temp', 'x'), 'x');
// 4. 回收
await T('归档：放回池子（回收）', () => cleanupWorktree(p, sid('b'), 'errand/bench-pool-b', 'main'));
console.log('  池条目', pool.listEntries(p).length);
// 5. 再领一次（领的是回收来的）
const notes2: string[] = [];
const c = await T('第二个新工人：领回收来的', () => prepareWorkspace(p, sid('c'), spec('errand/bench-pool-c'), false, { notify: (t) => notes2.push(t) }));
console.log('  时间线：', notes2.join(' | '), ' 分支', git(c.cwd, 'symbolic-ref', '--short', 'HEAD'), ' Temp 清掉', !fs.existsSync(path.join(c.cwd, 'Temp')));
// 收尾：全部删掉
pool.setPoolConfig({ enabled: false });
await T('收尾：删除第二个工人目录', () => cleanupWorktree(p, sid('c'), 'errand/bench-pool-c', 'main'));
await new Promise((r) => setTimeout(r, 3000)); // 等后台预热（如果有）
pool.setPoolConfig({ enabled: true });
pool.setPoolConfig({ enabled: false });
await T('收尾：清空池子', () => pool.trimPool(p));
console.log('done', a.cwd);
