// 电脑网络调不通它用的模型引擎：全不通按离线处理，部分不通只是不派那个引擎的活。npx tsx --test src/netstate.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanNet, engineDown, engineOfModel, eventNetError, netDown, netSig, netView, partialDown } from './netstate';
import { NetBlocks } from './netblock';

const BLOCKED = "API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed";
const OAI_BLOCKED = 'stream error: 403 {"error":{"code":"unsupported_country_region_territory"}}';

test('agent 报的 net 检查一遍；旧版没报 engines 的按只用 Claude 补一项', () => {
  assert.equal(cleanNet(null), undefined);
  assert.equal(cleanNet({ ok: 'yes' }), undefined);
  const old = cleanNet({ ok: true, at: 5, ip: '1.2.3.4', loc: 'US', junk: 1 }, 10)!;
  assert.equal(old.ok, true);
  assert.equal(old.ip, '1.2.3.4');
  assert.equal((old as unknown as Record<string, unknown>).junk, undefined);
  assert.deepEqual(old.engines?.map((e) => [e.engine, e.label, e.ok]), [['claude', 'Claude API', true]]);
  const n = cleanNet({ ok: false, kind: 'weird', reason: 'x'.repeat(500), at: 99 }, 10)!;
  assert.equal(n.kind, undefined);
  assert.equal(n.reason!.length, 200);
  assert.equal(n.at, 10, '时间不能在未来');
  assert.match(cleanNet({ ok: false }, 1)!.reason!, /连不上/);
  const neu = cleanNet({ ok: true, at: 1, engines: [{ engine: 'claude', label: 'Claude API', ok: true, at: 1 }, { engine: 'openai', ok: false, kind: 'blocked', at: 1 }, { engine: 'BAD id', ok: false }, { engine: 'openai', ok: true }] }, 10)!;
  assert.deepEqual(neu.engines?.map((e) => [e.engine, e.ok]), [['claude', true], ['openai', false]], '非法 id、重复的丢掉');
  assert.match(neu.engines![1].reason!, /^OpenAI \/ Codex 被拦截/, '没写原因按引擎补');
});

test('在线、用到的引擎全不通才算“网络不可用”；离线、能用都不算', () => {
  const nb = new NetBlocks({ avoidMs: 1000 });
  const down = cleanNet({ ok: false, kind: 'blocked', reason: 'Claude API 被拦截（HTTP 403）', at: 1, ip: '1.2.3.4', loc: 'CN' }, 10)!;
  assert.equal(netDown({ key: 'a:pc', ws: {}, net: down }, nb), '网络不可用：Claude API 被拦截（HTTP 403）（出口 1.2.3.4 · CN）');
  assert.equal(engineDown({ key: 'a:pc', ws: {}, net: down }, 'claude', nb), '网络不可用：Claude API 被拦截（HTTP 403）（出口 1.2.3.4 · CN）', '旧版：按 Claude 算');
  assert.equal(netDown({ key: 'a:pc', ws: null, net: down }, nb), undefined, '离线就是离线');
  assert.equal(netDown({ key: 'a:pc', ws: {}, net: { ok: true, at: 1 } }, nb), undefined);
  assert.equal(netDown({ key: 'a:pc', ws: {} }, nb), undefined);
  assert.equal(netView({ key: 'a:pc', ws: {} }, nb), undefined);
});

test('部分引擎不通：电脑照常在线，只是那个引擎不派活；没用到的引擎不受影响', () => {
  const net = cleanNet({ ok: true, at: 1, ip: '5.5.5.5', engines: [{ engine: 'claude', ok: true, at: 1 }, { engine: 'openai', ok: false, kind: 'blocked', at: 1 }] }, 10)!;
  const m = { key: 'a:pc', ws: {}, net };
  assert.equal(netDown(m), undefined, '还有 Claude 能用，不算离线');
  assert.equal(engineDown(m, 'claude'), undefined);
  assert.match(engineDown(m, 'openai')!, /^网络不可用：OpenAI \/ Codex 被拦截.*出口 5\.5\.5\.5/);
  assert.deepEqual(partialDown(m).length, 1);
  assert.match(netSig(m)!, /OpenAI/);
  // 只用 Codex 的电脑：Claude 不在 engines 里 → 不因 Claude 判它不可用
  const codexOnly = { key: 'a:mac', ws: {}, net: cleanNet({ ok: true, at: 1, engines: [{ engine: 'openai', ok: true, at: 1 }] }, 10)! };
  assert.equal(engineDown(codexOnly, 'claude'), undefined);
  assert.equal(netDown(codexOnly), undefined);
  assert.equal(netSig(codexOnly), undefined);
  // 全不通：按离线，partialDown 不重复报
  const all = { key: 'a:pc', ws: {}, net: cleanNet({ ok: false, at: 1, engines: [{ engine: 'openai', ok: false, kind: 'timeout', at: 1 }] }, 10)! };
  assert.match(netDown(all)!, /^网络不可用：连不上 OpenAI \/ Codex/);
  assert.deepEqual(partialDown(all), []);
});

test('型号 → 引擎：OpenAI 型号是 Codex 跑的，其余 / 没写按 Claude', () => {
  assert.equal(engineOfModel(undefined), 'claude');
  assert.equal(engineOfModel('claude-opus-5-5'), 'claude');
  assert.equal(engineOfModel('opus'), 'claude');
  assert.equal(engineOfModel('gpt-6.3-astra'), 'openai');
});

test('旧版电脑端（没报过 net）：最近报了被拦的 403 也算，过期解除；新版电脑端以它报的为准', () => {
  const nb = new NetBlocks({ avoidMs: 1000 });
  nb.note('a:old', { ok: false, error: BLOCKED }, 0);
  assert.match(netDown({ key: 'a:old', ws: {} }, nb, 10)!, /^网络不可用：Claude API 请求被拦截/);
  assert.match(engineDown({ key: 'a:old', ws: {} }, 'claude', nb, 10)!, /Claude API/);
  assert.equal(netDown({ key: 'a:old', ws: {} }, nb, 2000), undefined);
  nb.note('a:new', { ok: false, error: BLOCKED }, 0);
  assert.equal(netDown({ key: 'a:new', ws: {}, net: { ok: true, at: 5 } }, nb, 10), undefined);
});

test('工人事件里的“网络被拦”：按所属引擎认', () => {
  assert.deepEqual(eventNetError({ kind: 'error', message: BLOCKED }), { text: BLOCKED, engine: 'claude' });
  assert.deepEqual(eventNetError({ kind: 'error', message: OAI_BLOCKED }), { text: OAI_BLOCKED, engine: 'openai' });
  assert.equal(eventNetError({ kind: 'result', ok: false, summary: BLOCKED })?.engine, 'claude');
  assert.equal(eventNetError({ kind: 'result', ok: true, summary: BLOCKED }), undefined);
  assert.equal(eventNetError({ kind: 'text', text: BLOCKED })?.engine, 'claude');
  assert.equal(eventNetError({ kind: 'text', text: `用户说：${BLOCKED}` }), undefined);
  assert.equal(eventNetError({ kind: 'error', message: 'API Error: 429' }), undefined);
  assert.equal(eventNetError(undefined), undefined);
});
