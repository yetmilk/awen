// 网络状态的“实质变化”（netKey）：只有 通 ↔ 不通、不通的引擎集合变了才算变（记日志、提醒）；原因文字变了（超时 ↔ 403）不算。
// npx tsx --test src/netkey.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanNet, netKey, netSig } from './netstate';
import { NetBlocks } from './netblock';

const pc = (net: unknown) => ({ key: 'a:pc', ws: {}, net: cleanNet(net, 10)! });
const okNet = { ok: true, at: 1, engines: [{ engine: 'claude', ok: true, at: 1 }, { engine: 'openai', ok: true, at: 1 }] };
const allDown = (kind: string, reason: string) => ({ ok: false, kind, reason, at: 1, engines: [{ engine: 'claude', ok: false, kind, reason, at: 1 }, { engine: 'openai', ok: false, kind, reason, at: 1 }] });
const partDown = (engine: string, kind: string, reason: string) => ({
  ok: true,
  at: 1,
  engines: [
    { engine: 'claude', ok: engine !== 'claude', ...(engine === 'claude' ? { kind, reason } : {}), at: 1 },
    { engine: 'openai', ok: engine !== 'openai', ...(engine === 'openai' ? { kind, reason } : {}), at: 1 },
  ],
});

/** 照 server.ts 的 netChanged：上报一串网络状态，数要记日志 / 提醒几次 */
function alerts(seq: unknown[]): number {
  let was: string | undefined;
  let n = 0;
  for (const net of seq) {
    const key = netKey(pc(net));
    if (key === was) continue;
    was = key;
    n++;
  }
  return n;
}

test('不通（超时）→ 不通（403）：原因文字变了不算变化，不记日志不提醒', () => {
  const a = pc(allDown('timeout', '连不上 Claude API（超时）'));
  const b = pc(allDown('blocked', 'Claude API 被拦截（HTTP 403）'));
  assert.notEqual(netSig(a), netSig(b), '指纹（含原因）确实不同');
  assert.equal(netKey(a), netKey(b));
  assert.equal(netKey(a), 'all:claude,openai');
  // 线上那种每 30–60 秒来回跳：只在第一次不通时提醒一次
  assert.equal(alerts([okNet, ...Array.from({ length: 10 }, (_, i) => (i % 2 ? allDown('blocked', '403') : allDown('timeout', '超时')))]), 1);
  // 部分不通同理
  assert.equal(netKey(pc(partDown('openai', 'timeout', '超时'))), netKey(pc(partDown('openai', 'blocked', '403'))));
});

test('通 → 不通、不通 → 通：照常算变化', () => {
  assert.equal(netKey(pc(okNet)), undefined);
  assert.notEqual(netKey(pc(okNet)), netKey(pc(allDown('timeout', '超时'))));
  assert.equal(alerts([allDown('timeout', '超时'), okNet]), 2, '不通一次、恢复一次');
  assert.equal(alerts([okNet, partDown('openai', 'blocked', '403'), okNet]), 2, '不通一次、恢复一次（一开始就通不算变化）');
});

test('不通的引擎集合变了：照常算变化', () => {
  const o = netKey(pc(partDown('openai', 'blocked', '403')));
  const c = netKey(pc(partDown('claude', 'blocked', '403')));
  const all = netKey(pc(allDown('blocked', '403')));
  assert.equal(o, 'part:openai');
  assert.equal(c, 'part:claude');
  assert.notEqual(o, c);
  assert.notEqual(o, all, '部分不通 → 全不通');
  assert.equal(alerts([partDown('openai', 'timeout', 'x'), partDown('claude', 'timeout', 'x'), allDown('timeout', 'x')]), 3);
});

test('离线、旧版电脑端（被拦记录）', () => {
  assert.equal(netKey({ key: 'a:pc', ws: null, net: cleanNet(allDown('timeout', 'x'), 10)! }), undefined, '离线就是离线');
  assert.equal(netKey(undefined), undefined);
  const nb = new NetBlocks({ avoidMs: 1000 });
  nb.note('a:old', { ok: false, error: "API Error: Request blocked before it reached Anthropic's API (HTTP 403)" }, 0);
  assert.equal(netKey({ key: 'a:old', ws: {} }, nb, 10), 'all:claude');
  assert.equal(netKey({ key: 'a:old', ws: {} }, nb, 2000), undefined);
  // 旧版 net 没报 engines：按默认引擎补
  assert.equal(netKey(pc({ ok: false, kind: 'timeout', at: 1 })), 'all:claude');
});
