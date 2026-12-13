// Unity 资源管理：npx tsx --test src/unityguard.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  isUnityLaunch,
  launchProjectPath,
  parseMemInfo,
  parseUnityProcs,
  parseVmStat,
  resolveProjectPaths,
  UnityGate,
  unitySettings,
  type UnityProc,
  type UnitySettings,
} from './unityguard';

const GB = 1024 ** 3;
const EDITOR = '/Applications/Unity/Hub/Editor/2022.3.62f2c1/Unity.app/Contents/MacOS/Unity';

test('设置：只剩空闲多久自动关（默认 15 分钟）；旧的个数 / 内存门槛 / 排队超时不再生效', () => {
  assert.deepEqual(unitySettings(undefined, {}), { idleCloseMs: 15 * 60_000 });
  assert.deepEqual(unitySettings({ maxConcurrent: 1, minFreeMemGB: 4, maxWaitMinutes: 10 } as any, { ERRAND_UNITY_MAX: '1' }), { idleCloseMs: 15 * 60_000 });
  assert.deepEqual(unitySettings({ idleCloseMinutes: 30 }, {}), { idleCloseMs: 30 * 60_000 });
  assert.deepEqual(unitySettings({ idleCloseMinutes: 30 }, { ERRAND_UNITY_IDLE_MIN: '5' }), { idleCloseMs: 5 * 60_000 });
  assert.deepEqual(unitySettings({ idleCloseMinutes: 0 }, { ERRAND_UNITY_IDLE_MIN: 'x' }), { idleCloseMs: 15 * 60_000 });
});

test('launchProjectPath：认出启动命令里的项目目录', () => {
  assert.equal(launchProjectPath(`${EDITOR} -batchmode -projectPath /wt/a/Client -quit`, '/x'), '/wt/a/Client');
  assert.equal(launchProjectPath(`"${EDITOR}" -batchmode -projectPath "/wt/a b/Client" -quit`, '/x'), '/wt/a b/Client');
  assert.equal(launchProjectPath(`${EDITOR} -projectPath=Client -batchmode`, '/wt/a'), path.resolve('/wt/a/Client'));
  assert.equal(launchProjectPath(`open -a Unity --args -projectPath ./Client`, '/wt/a'), path.resolve('/wt/a/Client'));
  assert.equal(launchProjectPath(`$UNITY -batchmode -projectPath "$PROJ"`, '/wt/a'), undefined);
  assert.equal(launchProjectPath(`${EDITOR} -batchmode -quit`, '/wt/a'), undefined);
});

test('认出启动 Unity 的命令', () => {
  for (const c of [
    `${EDITOR} -batchmode -quit -projectPath . -executeMethod Build.Run`,
    `"${EDITOR}" -projectPath /tmp/p`,
    `cd proj && nohup ${EDITOR} -projectPath . > log 2>&1 &`,
    `timeout 600 ${EDITOR} -batchmode -quit`,
    `$UNITY -batchmode -quit -projectPath "$PWD" -runTests`,
    `open -a Unity --args -projectPath ~/p`,
    `open "/Applications/Unity/Hub/Editor/2022.3/Unity.app" --args -projectPath x`,
    `"C:\\Program Files\\Unity\\Hub\\Editor\\2022.3\\Editor\\Unity.exe" -batchmode`,
    `UNITY_LOG=1 /opt/unity/Editor/Unity -batchmode -nographics`,
  ]) assert.equal(isUnityLaunch(c), true, c);
  for (const c of [
    'ps aux | grep Unity.app/Contents/MacOS/Unity',
    `pkill -f "${EDITOR}"`,
    `kill 1234; ls /Applications/Unity/Hub/Editor/2022.3/Unity.app`,
    'grep -rn "-batchmode" docs',
    'open -a "Unity Hub"',
    'git status && npm test',
    'cat Logs/Editor.log | tail -50',
    'git commit -m "CI: run Unity -batchmode tests; Unity.exe -quit"',
    `cat > build.sh <<'EOF'\n${EDITOR} -batchmode -quit\nEOF\nchmod +x build.sh`,
    'mkdir -p Assets/Editor/Unity',
    'git add Assets/Editor/Unity/Foo.cs',
    'echo -batchmode',
  ]) assert.equal(isUnityLaunch(c), false, c);
  // heredoc 后面真的启动了也认得出
  assert.equal(isUnityLaunch(`cat > a.txt <<EOF\nhi\nEOF\n${EDITOR} -batchmode -quit`), true);
});

test('从 ps 输出挑出 Unity 编辑器主进程', () => {
  const ps = [
    ` 6889 ${EDITOR} -adb2 -batchMode -noUpm -name AssetImportWorker2 -projectPath /Users/u/Game -logFile Logs/A.log`,
    ` 6890 /Applications/Unity/Hub/Editor/2022.3.62f2c1/Unity.app/Contents/Tools/UnityAutoQuitter 6889`,
    ` 7086 /Applications/Unity/Hub/Editor/2022.3.62f2c1/Unity.app/Contents/Tools/UnityShaderCompiler x`,
    `25232 /Applications/Unity Hub.app/Contents/Frameworks/Unity Hub Helper (Renderer).app/Contents/MacOS/Unity Hub Helper (Renderer)`,
    ` 4000 ${EDITOR} -projectPath /Users/u/wt/a -useHub -hubIPC`,
    ` 4001 ${EDITOR} -batchmode -quit -projectPath="/Users/u/wt/b c" -executeMethod X`,
    ` 4002 ${EDITOR}`,
    ` 4003 /usr/bin/grep Unity`,
    ` 4004 ${EDITOR} -batchmode -projectPath /Users/u/My Proj -logFile -`,
    ` 4005 ${EDITOR} -batchmode -projectPath . -quit`,
  ].join('\n');
  assert.deepEqual(parseUnityProcs(ps), [
    { pid: 4000, projectPath: '/Users/u/wt/a' },
    { pid: 4001, projectPath: '/Users/u/wt/b c', batch: true },
    { pid: 4002, projectPath: undefined },
    { pid: 4004, projectPath: '/Users/u/My Proj', batch: true },
    { pid: 4005, projectPath: '.', batch: true },
  ]);
});

test('相对的 -projectPath 按进程当前目录算', async () => {
  const r = await resolveProjectPaths(
    [{ pid: 1, projectPath: '.' }, { pid: 2, projectPath: 'Game' }, { pid: 3, projectPath: '/abs' }],
    async (pid) => (pid === 1 ? '/wt/a' : undefined),
  );
  // Windows 上 path.resolve 会带盘符：按本机的规则算期望值
  assert.deepEqual(r, [{ pid: 1, projectPath: path.resolve('/wt/a', '.') }, { pid: 2, projectPath: undefined }, { pid: 3, projectPath: '/abs' }]);
});

test('读可用内存', () => {
  const vm = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    1000.
Pages active:                                 533720.
Pages inactive:                               2000.
Pages speculative:                              300.
Pages purgeable:                               100.`;
  assert.equal(parseVmStat(vm), 3400 * 16384);
  assert.equal(parseVmStat('garbage'), undefined);
  assert.equal(parseMemInfo('MemTotal: 100 kB\nMemAvailable:    2048 kB\n'), 2048 * 1024);
});

/** 假的环境：进程列表、内存、时钟、哪些会话在跑都由测试控制；sleep 推进时钟并调用 tick；kill 把进程从列表里去掉 */
function fakeGate(opts: { procs?: UnityProc[]; mem?: number; total?: number; s?: Partial<UnitySettings>; tick?: (now: number) => void; running?: Set<string>; slowExit?: boolean }) {
  const env = { procs: opts.procs ?? [], mem: opts.mem ?? 16 * GB, now: 1_000_000, sleeps: 0, killed: [] as number[], forced: [] as number[], running: opts.running ?? new Set<string>() };
  const gate = new UnityGate({
    listProcs: async () => env.procs,
    availMem: async () => env.mem,
    totalMem: () => opts.total ?? 32 * GB,
    settings: () => ({ idleCloseMs: 15 * 60_000, ...opts.s }),
    now: () => env.now,
    kill: (pid, force) => {
      (force ? env.forced : env.killed).push(pid);
      // slowExit：退出信号不管用（编辑器弹“保存吗”卡住），只有强制结束才退出
      if (!opts.slowExit || force) env.procs = env.procs.filter((p) => p.pid !== pid);
    },
    isRunning: (id) => env.running.has(id),
    workerRoot: () => '/home/u/.errand/wt',
    sleep: async () => {
      env.now += 5000;
      env.sleeps++;
      opts.tick?.(env.now);
      await new Promise((r) => setImmediate(r));
    },
  });
  return { gate, env };
}

const args = (sessionId: string, cwd: string, notes: string[], extra: object = {}) => ({
  sessionId,
  cwd,
  label: sessionId,
  toolUseId: `${sessionId}-tool`,
  notify: (t: string) => notes.push(t),
  ...extra,
});

test('不限个数：别的工人、用户都开着 Unity，内存够就直接放行', async () => {
  const { gate, env } = fakeGate({ procs: [{ pid: 1, projectPath: '/wt/x' }, { pid: 2, projectPath: '/Users/u/Mine' }, { pid: 3 }], mem: 3 * GB });
  const notes: string[] = [];
  env.running.add('A');
  assert.equal(await gate.acquire(args('A', '/wt/a', notes, { projectPath: '/wt/a/Game' })), undefined);
  assert.equal(await gate.acquire(args('B', '/wt/b', notes)), undefined);
  assert.equal(env.sleeps, 0);
  assert.deepEqual(notes, []);
  assert.deepEqual(env.killed, []);
});

test('内存真的快耗尽：先关空闲的 Unity；没有可关的就排队，内存回来自动启动（不超时）', async () => {
  // 32GB：兜底线约 0.96GB
  let env!: ReturnType<typeof fakeGate>['env'];
  const f = fakeGate({ mem: 0.5 * GB, tick: () => { if (env.sleeps >= 400) env.mem = 8 * GB; } });
  env = f.env;
  const notes: string[] = [];
  assert.equal(await f.gate.acquire(args('A', '/wt/a', notes)), undefined);
  assert.match(notes[0], /Unity 排队中：.*只剩 0\.5GB（快耗尽了.*不用处理/);
  assert.equal(env.sleeps, 400); // 等了半个多小时也不拒绝
  assert.equal(notes.at(-1), 'Unity 可以启动了，开始启动');

  // 有工人 B 留着的空闲 Unity：先关它，关掉后内存回来了就直接启动
  const g = fakeGate({});
  await g.gate.acquire(args('B', '/wt/b', []));
  g.env.procs = [{ pid: 8, projectPath: '/wt/b/Game' }];
  await g.gate.sessionEnded('B'); // B 这一轮结束（没在跑）
  g.env.mem = 0.5 * GB;
  const na: string[] = [];
  const kill = g.env.killed;
  const origPush = kill.push.bind(kill);
  kill.push = (...x: number[]) => ((g.env.mem = 6 * GB), origPush(...x));
  assert.equal(await g.gate.acquire(args('A', '/wt/a', na)), undefined);
  assert.deepEqual([...g.env.killed], [8]);
  assert.match(na[0], /自动关掉了空闲的 工人「B」的 Unity（Game，pid 8）/);
});

test('同一个项目：自己上次留着的 Unity 先自动关掉再启动（复用的那个）', async () => {
  const { gate, env } = fakeGate({});
  env.running.add('A');
  await gate.acquire(args('A', '/wt/a', [], { projectPath: '/wt/a/Game' }));
  env.procs = [{ pid: 42, projectPath: '/wt/a/Game' }, { pid: 43, projectPath: '/wt/c/Game' }];
  const notes: string[] = [];
  assert.equal(await gate.acquire(args('A', '/wt/a', notes, { projectPath: '/wt/a/Game' })), undefined);
  assert.deepEqual(env.killed, [42]); // 只关同一个项目的
  assert.match(notes[0], /工人「A」的 Unity（Game，pid 42）还开着.*系统先关掉它再启动/);
});

test('同一个项目被别的、正在跑的工人用着：排队等它用完；用户自己开的不动，说明原因', async () => {
  let env!: ReturnType<typeof fakeGate>['env'];
  const f = fakeGate({ tick: () => { if (env.sleeps >= 3) env.procs = []; } });
  env = f.env;
  env.running.add('A');
  await f.gate.acquire(args('A', '/proj', [], { projectPath: '/proj' }));
  env.procs = [{ pid: 5, projectPath: '/proj' }];
  const nb: string[] = [];
  assert.equal(await f.gate.acquire(args('B', '/proj', nb, { projectPath: '/proj' })), undefined);
  assert.match(nb[0], /Unity 排队中：项目 proj 正被工人「A」的 Unity（proj，pid 5）用着/);
  assert.deepEqual(env.killed, []);

  const u = fakeGate({ procs: [{ pid: 9, projectPath: '/Users/u/Mine' }] });
  const r = await u.gate.acquire(args('C', '/wt/c', [], { projectPath: '/Users/u/Mine' }));
  assert.match(r!, /用户自己开着的（pid 9）.*不会关用户开的/);
  assert.deepEqual(u.env.killed, []);
});

test('会话停了：不再等', async () => {
  const { gate } = fakeGate({ procs: [{ pid: 1 }], mem: 0 });
  const ac = new AbortController();
  ac.abort();
  assert.match((await gate.acquire(args('A', '/wt/a', [], { signal: ac.signal })))!, /会话已停止/);
});

test('空闲回收：工人这一轮结束后留着的 Unity 空闲 15 分钟自动关；会话又在跑就重新计；用户开的不关', async () => {
  const { gate, env } = fakeGate({});
  await gate.acquire(args('A', '/wt/a', []));
  env.procs = [{ pid: 7, projectPath: '/wt/a/Game' }, { pid: 99, projectPath: '/Users/u/Mine' }];
  assert.deepEqual(await gate.sessionEnded('A'), [{ pid: 7, projectPath: '/wt/a/Game' }]);
  env.now += 10 * 60_000;
  assert.deepEqual(await gate.sweep(), []); // 才 10 分钟
  env.running.add('A'); // 同一事项又开始干活（可能接着用）
  env.now += 10 * 60_000;
  assert.deepEqual(await gate.sweep(), []);
  env.running.delete('A');
  assert.deepEqual(await gate.sweep(), []); // 从现在重新算空闲
  env.now += 14 * 60_000;
  assert.deepEqual(await gate.sweep(), []);
  env.now += 2 * 60_000;
  const closed = await gate.sweep();
  assert.equal(closed.length, 1);
  assert.match(closed[0], /工人「A」的 Unity（Game，pid 7）/);
  assert.deepEqual(env.killed, [7]);
  env.now += 60 * 60_000;
  assert.deepEqual(await gate.sweep(), []); // 用户自己开的从不关
  assert.deepEqual(env.killed, [7]);
});

test('reclaimIdle：内存紧时空闲的立刻关（不等 15 分钟），正在跑的工人的不关', async () => {
  const { gate, env } = fakeGate({});
  await gate.acquire(args('A', '/wt/a', []));
  await gate.acquire(args('B', '/wt/b', []));
  env.procs = [{ pid: 1, projectPath: '/wt/a/G' }, { pid: 2, projectPath: '/wt/b/G' }];
  await gate.sessionEnded('A');
  env.running.add('B');
  await gate.sweep(); // 认出 B 的进程
  const closed = await gate.reclaimIdle();
  assert.deepEqual(env.killed, [1]);
  assert.equal(closed.length, 1);
});

test('没接上“会话在不在跑”时一律当在跑，不会误关', async () => {
  const gate = new UnityGate({ listProcs: async () => [{ pid: 3, projectPath: '/wt/a' }], kill: () => assert.fail('不该关'), now: () => 1 });
  await gate.acquire({ sessionId: 'A', cwd: '/wt/a', label: 'A', notify: () => {} }).catch(() => {});
  assert.deepEqual(await gate.reclaimIdle(), []);
});

test('早就跑完的放行记录不会把用户后来开的 Unity 认成工人的', async () => {
  const { gate, env } = fakeGate({});
  await gate.acquire(args('A', '/proj', []));
  gate.toolDone('A-tool');
  env.now += 10 * 60_000; // 命令早跑完了，过了启动期
  env.procs = [{ pid: 99, projectPath: '/proj' }]; // 用户自己在同一个项目开了编辑器
  assert.deepEqual(await gate.sessionEnded('A'), []);
  assert.deepEqual(await gate.reclaimIdle(), []);
  assert.deepEqual(env.killed, []);
});

test('认过的进程一直算这个工人的（过了启动期也算）', async () => {
  const { gate, env } = fakeGate({});
  await gate.acquire(args('A', '/wt/a', []));
  env.procs = [{ pid: 5, projectPath: '/wt/a' }];
  await gate.sweep(); // 这时认出 pid 5 是 A 的
  gate.toolDone('A-tool');
  env.now += 10 * 60_000;
  assert.deepEqual([...gate.owners().entries()], [[5, { sessionId: 'A', label: 'A' }]]);
});

test('关旧的时它退出得慢：等它退出（不会误认成用户开的），30 秒还不退出就强制结束', async () => {
  const { gate, env } = fakeGate({ slowExit: true });
  env.running.add('A');
  await gate.acquire(args('A', '/wt/a', [], { projectPath: '/wt/a/Game' }));
  env.procs = [{ pid: 42, projectPath: '/wt/a/Game' }];
  await gate.sweep(); // 认出 pid 42 是 A 的
  gate.toolDone('A-tool');
  env.now += 10 * 60_000; // 过了启动期：认进程只靠 pid
  const notes: string[] = [];
  assert.equal(await gate.acquire(args('A', '/wt/a', notes, { projectPath: '/wt/a/Game' })), undefined);
  assert.deepEqual(env.killed, [42]); // 只发了一次退出信号
  assert.deepEqual(env.forced, [42]); // 卡住了，强制结束
  assert.ok(env.sleeps >= 6 && env.sleeps <= 8, `等了 ${env.sleeps} 次`);
  assert.ok(!notes.some((t) => /用户自己开着/.test(t)));
});

test('电脑端重启后：开在工人 worktree 里的 Unity 认回成工人的——空闲回收能关，同一个工人再启动先关旧的；用户项目里的不碰', async () => {
  const wt = '/home/u/.errand/wt/game/abcd1234abcd1234';
  const { gate, env } = fakeGate({ procs: [{ pid: 5, projectPath: `${wt}/Client` }, { pid: 6, projectPath: '/Users/u/Mine' }] });
  // 会话没在跑（以 wt:<目录名> 问）：空闲 15 分钟后关
  assert.deepEqual(await gate.sweep(), []);
  env.now += 16 * 60_000;
  const closed = await gate.sweep();
  assert.match(closed[0], /abcd1234abcd1234.*pid 5/);
  assert.deepEqual(env.killed, [5]);

  // 同一个工人（cwd 是那个 worktree）再启动同一个项目：先关它留着的，不当成用户开的
  const g = fakeGate({ procs: [{ pid: 7, projectPath: `${wt}/Client` }] });
  g.env.running.add('wt:abcd1234abcd1234');
  g.env.running.add('S');
  const notes: string[] = [];
  assert.equal(await g.gate.acquire(args('S', wt, notes, { projectPath: `${wt}/Client` })), undefined);
  assert.deepEqual(g.env.killed, [7]);
  assert.match(notes[0], /系统先关掉它再启动/);
  // 用户自己项目里的 Unity 从不认领
  assert.deepEqual(await g.gate.reclaimIdle(), []);
});

test('-batchmode 的一次性命令不算空闲（可能是后台还在跑的构建），空闲回收和内存紧时都不关', async () => {
  const { gate, env } = fakeGate({});
  await gate.acquire(args('A', '/wt/a', []));
  env.procs = [{ pid: 3, projectPath: '/wt/a/G', batch: true }];
  await gate.sessionEnded('A');
  env.now += 60 * 60_000;
  assert.deepEqual(await gate.sweep(), []);
  assert.deepEqual(await gate.reclaimIdle(), []);
  assert.deepEqual(env.killed, []);
});

test('进程没了就从记录里去掉：pid 被系统复用给用户新开的 Unity 时不会被当成工人的关掉', async () => {
  const { gate, env } = fakeGate({});
  await gate.acquire(args('A', '/wt/a', []));
  await gate.acquire(args('A', '/wt/a2', [])); // 同一会话另一个还在用的 Unity，让记录留着
  env.procs = [{ pid: 7, projectPath: '/wt/a/G' }, { pid: 8, projectPath: '/wt/a2/G' }];
  await gate.sessionEnded('A');
  env.procs = [{ pid: 8, projectPath: '/wt/a2/G' }]; // pid 7 退出了
  await gate.sweep();
  env.procs = [{ pid: 8, projectPath: '/wt/a2/G' }, { pid: 7, projectPath: '/Users/u/Mine' }]; // 系统把 7 给了用户新开的 Unity
  env.now += 60 * 60_000;
  await gate.sweep();
  assert.deepEqual(env.killed, [8]);
});

test('parseUnityProcs：认出 -batchmode', () => {
  const ps = `  10 ${EDITOR} -batchmode -projectPath /wt/a -quit\n  11 ${EDITOR} -projectPath /wt/b\n`;
  assert.deepEqual(parseUnityProcs(ps), [{ pid: 10, projectPath: '/wt/a', batch: true }, { pid: 11, projectPath: '/wt/b' }]);
});

test('电脑端启动之后用户自己在工人 worktree 里打开的 Unity：不认成工人的，不会被空闲回收 / 同项目重启关掉', async () => {
  const wt = '/home/u/.errand/wt/game/abcd1234abcd1234';
  const { gate, env } = fakeGate({});
  await gate.sweep(); // 启动时没有 Unity
  env.procs = [{ pid: 9, projectPath: `${wt}/Client` }]; // 之后用户自己打开来看工人的结果
  env.now += 60 * 60_000;
  assert.deepEqual(await gate.sweep(), []);
  assert.deepEqual(await gate.reclaimIdle(), []);
  env.running.add('S');
  const r = await gate.acquire(args('S', wt, [], { projectPath: `${wt}/Client` }));
  assert.match(r!, /用户自己开着的（pid 9）/);
  assert.deepEqual(env.killed, []);
});
