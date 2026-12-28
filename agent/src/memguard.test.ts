// 整机内存保护：npx tsx --test src/memguard.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MemLevel } from '../../shared/protocol';
import {
  appName,
  hogsText,
  MemGuard,
  memLevel,
  memSettings,
  memStatusText,
  memThresholds,
  alertText,
  parseLsofCwd,
  parsePs,
  parseWinProcs,
  subtree,
  topProcs,
  type MemSettings,
  type ProcInfo,
} from './memguard';

const GB = 1024 ** 3;

test('memSettings：只剩 topN；旧的 GB 阈值 / 排队超时不再生效', () => {
  assert.deepEqual(memSettings(undefined, {}), { topN: 5 });
  assert.deepEqual(memSettings({ warnFreeGB: 12, pauseFreeGB: 6, topN: 8, maxWaitMinutes: 10 } as any, { ERRAND_MEM_PAUSE_GB: '6', ERRAND_MEM_TOP: 'x' }), { topN: 8 });
  assert.deepEqual(memSettings({ topN: 8 }, { ERRAND_MEM_TOP: '3' }), { topN: 3 });
});

test('memThresholds：按总内存算兜底线（3%，512MB–1.5GB），不是固定的 4GB / 2GB', () => {
  const MB = 1024 ** 2;
  assert.equal(memThresholds(16 * GB).pauseBytes, 512 * MB);
  assert.equal(memThresholds(32 * GB).pauseBytes, Math.round(32 * GB * 0.03));
  assert.equal(memThresholds(128 * GB).pauseBytes, 1.5 * GB);
  assert.equal(memThresholds(0).pauseBytes, 512 * MB);
  const t = memThresholds(16 * GB);
  assert.equal(t.criticalBytes, 256 * MB);
  assert.equal(t.warnBytes, 3 * 512 * MB);
});

test('memLevel：分级；填 0 的那级不算', () => {
  const s = memThresholds(16 * GB); // 兜底线 512MB
  assert.equal(memLevel(10 * GB, s), 'ok');
  assert.equal(memLevel(3.5 * GB, s), 'ok'); // 以前 4GB 就暂停
  assert.equal(memLevel(1 * GB, s), 'warn');
  assert.equal(memLevel(0.4 * GB, s), 'pause');
  assert.equal(memLevel(0.2 * GB, s), 'critical');
  assert.equal(memLevel(0.2 * GB, { ...s, criticalBytes: 0 }), 'pause');
  assert.equal(memLevel(0.1 * GB, { warnBytes: 0, pauseBytes: 0, criticalBytes: 0 }), 'ok');
});

test('parsePs：macOS 路径带空格；rss 是 KB', () => {
  const out = `    1     0  12000 /sbin/launchd
  500     1 2048000 /Applications/Unity/Hub/Editor/2022.3.1f1/Unity.app/Contents/MacOS/Unity
  600     1  10240 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  601   600  20480 /Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)
garbage`;
  const ps = parsePs(out);
  assert.equal(ps.length, 4);
  assert.deepEqual(ps[1], { pid: 500, ppid: 1, rss: 2048000 * 1024, comm: '/Applications/Unity/Hub/Editor/2022.3.1f1/Unity.app/Contents/MacOS/Unity' });
  assert.equal(appName(ps[2].comm), 'Google Chrome');
  assert.equal(appName(ps[3].comm), 'Google Chrome'); // Helper 算到 Chrome
  assert.equal(appName('node'), 'node');
});

test('parseWinProcs：Windows 每行 pid ppid 工作集 名字', () => {
  const ps = parseWinProcs('4 0 1000 System\r\n1200 800 3221225472 Unity.exe\r\n1300 800 104857600 chrome.exe\r\n');
  assert.equal(ps.length, 3);
  assert.deepEqual(ps[1], { pid: 1200, ppid: 800, rss: 3 * GB, comm: 'Unity.exe' });
  assert.equal(appName(ps[1].comm), 'Unity');
  assert.equal(appName('C:\\Program Files\\Unity\\Editor\\Unity.exe'), 'Unity');
});

test('topProcs：同名合并、按占用排序、取前 n 个', () => {
  const procs: ProcInfo[] = [
    { pid: 1, ppid: 0, rss: 1 * GB, comm: 'chrome.exe' },
    { pid: 2, ppid: 1, rss: 1.5 * GB, comm: 'chrome.exe' },
    { pid: 3, ppid: 0, rss: 3 * GB, comm: 'Unity.exe' },
    { pid: 4, ppid: 0, rss: 0.1 * GB, comm: 'small.exe' },
  ];
  assert.deepEqual(topProcs(procs, 2), [
    { name: 'Unity', bytes: 3 * GB, count: 1 },
    { name: 'chrome', bytes: 2.5 * GB, count: 2 },
  ]);
  assert.deepEqual(topProcs(procs, 0), []);
});

test('subtree：进程树（含根），不存在的根忽略', () => {
  const procs: ProcInfo[] = [
    { pid: 10, ppid: 1, rss: 1, comm: 'claude' },
    { pid: 11, ppid: 10, rss: 1, comm: 'bash' },
    { pid: 12, ppid: 11, rss: 1, comm: 'Unity' },
    { pid: 20, ppid: 1, rss: 1, comm: 'other' },
  ];
  assert.deepEqual([...subtree(procs, [10])].sort(), [10, 11, 12]);
  assert.deepEqual([...subtree(procs, [99])], []);
});

test('parseLsofCwd', () => {
  const m = parseLsofCwd('p100\nfcwd\nn/Users/a/wt/x\np200\nfcwd\nn/Users/a/proj\n');
  assert.equal(m.get(100), '/Users/a/wt/x');
  assert.equal(m.get(200), '/Users/a/proj');
});

function guard(o: { avail: number; procs: ProcInfo[]; cwds?: Record<number, string>; s?: Partial<MemSettings>; unity?: Map<number, { sessionId: string; label: string }> }) {
  let now = 1_000_000;
  const state: { avail: number; procs: ProcInfo[]; slept: number; onSleep?: () => void; freeIdle: () => Promise<string[]> } = { avail: o.avail, procs: o.procs, slept: 0, freeIdle: async () => [] };
  const g = new MemGuard({
    readMem: async () => ({ total: 32 * GB, avail: state.avail }),
    listProcs: async () => state.procs,
    procCwds: async (pids) => new Map(pids.filter((p) => o.cwds?.[p]).map((p) => [p, o.cwds![p]])),
    unityOwners: () => o.unity ?? new Map(),
    freeIdle: () => state.freeIdle(),
    settings: () => ({ ...memSettings(undefined, {}), ...o.s }),
    now: () => now,
    sleep: async (ms) => {
      now += ms;
      state.slept++;
      if (state.onSleep) state.onSleep();
    },
    selfPid: 1,
  });
  return Object.assign(state, { g, advance: (ms: number) => (now += ms) });
}

test('check：统计 Top N 和各工人占用（按工作目录认 Claude 进程，加上它开的 Unity）', async () => {
  const t = guard({
    avail: 0.8 * GB,
    procs: [
      { pid: 100, ppid: 1, rss: 0.5 * GB, comm: '/usr/local/bin/claude' },
      { pid: 101, ppid: 100, rss: 1 * GB, comm: '/bin/bash' },
      { pid: 200, ppid: 1, rss: 0.4 * GB, comm: '/usr/local/bin/claude' },
      { pid: 300, ppid: 50, rss: 6 * GB, comm: '/Applications/Unity.app/Contents/MacOS/Unity' },
      { pid: 400, ppid: 50, rss: 2 * GB, comm: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
    ],
    cwds: { 100: '/wt/a/sub', 200: '/wt/b' },
    unity: new Map([[300, { sessionId: 'sB', label: 'b' }]]),
  });
  t.g.track('sA', '/wt/a', 'a');
  t.g.track('sB', '/wt/b', 'b');
  const st = await t.g.check();
  assert.equal(st.level, 'pause');
  assert.equal(st.pauseBytes, Math.round(32 * GB * 0.03));
  assert.deepEqual(st.top?.[0], { name: 'Unity', bytes: 6 * GB, count: 1 });
  assert.deepEqual(
    st.workers?.map((w) => [w.sessionId, w.label, Math.round((w.bytes / GB) * 10) / 10]),
    [
      ['sB', 'b', 6.4],
      ['sA', 'a', 1.5],
    ],
  );
  assert.match(memStatusText(st), /内存快耗尽.*新开的事项排队.*占内存最多：Unity 6\.0GB.*事项占用：「b」6\.4GB/);
  assert.match(hogsText(st), /Google Chrome 2\.0GB/);
});

test('check：读不到当前目录（Windows）时按排除法认', async () => {
  const t = guard({ avail: 20 * GB, procs: [{ pid: 100, ppid: 1, rss: 1 * GB, comm: 'claude.exe' }, { pid: 101, ppid: 1, rss: 1 * GB, comm: 'pwsh.exe' }] });
  t.g.track('sA', 'C:\\wt\\a', 'a');
  const st = await t.g.check();
  assert.equal(st.level, 'ok');
  assert.deepEqual(st.workers?.map((w) => w.sessionId), ['sA']);
  assert.equal(st.workers?.[0].bytes, 1 * GB);
  // 两个会话都没认出来：不乱认
  const t2 = guard({ avail: 20 * GB, procs: [{ pid: 100, ppid: 1, rss: 1 * GB, comm: 'claude.exe' }, { pid: 102, ppid: 1, rss: 1 * GB, comm: 'claude.exe' }] });
  t2.g.track('sA', 'C:\\wt\\a', 'a');
  t2.g.track('sB', 'C:\\wt\\b', 'b');
  assert.equal((await t2.g.check()).workers, undefined);
});

test('onAlert：变严重时说明一次，回到兜底线以上后重新计；说明里不让工人自己去关程序', async () => {
  const t = guard({ avail: 0.8 * GB, procs: [] }); // 32GB：兜底线约 0.96GB，严重线约 0.48GB
  const alerts: MemLevel[] = [];
  t.g.onAlert = (lv) => alerts.push(lv);
  await t.g.check(); // pause
  await t.g.check(); // 还是 pause：不重复
  t.avail = 0.3 * GB;
  await t.g.check(); // critical
  t.avail = 0.8 * GB;
  await t.g.check(); // 回到 pause：不告警
  t.avail = 10 * GB;
  await t.g.check(); // ok
  t.avail = 0.3 * GB;
  await t.g.check(); // 又 critical
  assert.deepEqual(alerts, ['pause', 'critical', 'critical']);
  const txt = alertText('pause', await t.g.check(), ['工人「a」的 Unity（Game，pid 7）']);
  assert.match(txt, /系统已自动关掉空闲的 Unity：工人「a」的 Unity/);
  assert.match(txt, /不用自己去关程序/);
  assert.doesNotMatch(txt, /请关掉/);
});

test('check：内存快耗尽时先自动关空闲的 Unity，关完重新读内存', async () => {
  const t = guard({ avail: 0.5 * GB, procs: [] });
  let calls = 0;
  t.freeIdle = async () => {
    calls++;
    t.avail = 5 * GB; // 关掉空闲 Unity 后内存回来了
    return ['工人「a」的 Unity（pid 7）'];
  };
  const freed: string[][] = [];
  t.g.onAlert = (_lv, _st, f) => freed.push(f);
  const st = await t.g.check();
  assert.equal(calls, 1);
  assert.equal(st.level, 'ok');
  assert.deepEqual(freed, []); // 已经处理好了，不用告警
  // 内存够的时候不去关
  await t.g.check();
  assert.equal(calls, 1);
});

test('waitForNewWorker：内存够直接开始；不够先排队提示，回来后自动开始', async () => {
  const ok = guard({ avail: 3 * GB, procs: [] }); // 以前低于 4GB 就排队
  const notes: string[] = [];
  assert.equal(await ok.g.waitForNewWorker({ notify: (x) => notes.push(x) }), undefined);
  assert.equal(notes.length, 0);

  const t = guard({ avail: 0.5 * GB, procs: [{ pid: 9, ppid: 0, rss: 5 * GB, comm: 'Unity.exe' }] });
  t.onSleep = () => {
    if (t.slept >= 2) t.avail = 6 * GB;
  };
  assert.equal(await t.g.waitForNewWorker({ notify: (x) => notes.push(x) }), undefined);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /排队中：.*只剩 0\.5GB.*自动关空闲的 Unity.*不用处理.*Unity 5\.0GB/);
  assert.match(notes[1], /内存够了/);
});

test('waitForNewWorker：不超时（等多久都不拒绝）；会话停了直接返回', async () => {
  const t = guard({ avail: 0.5 * GB, procs: [] });
  t.onSleep = () => {
    if (t.slept >= 500) t.avail = 8 * GB; // 15 秒一次，等了两个多小时
  };
  assert.equal(await t.g.waitForNewWorker({ notify: () => {} }), undefined);
  assert.equal(t.slept, 500);

  const ac = new AbortController();
  ac.abort();
  assert.equal(await guard({ avail: 0.5 * GB, procs: [] }).g.waitForNewWorker({ signal: ac.signal, notify: () => {} }), '会话已停止');
});
