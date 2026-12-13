// 模型引擎连通性探测（按 shared/netcheck.ts 的 ENGINE_PROBES）。npx tsx --test src/netprobe.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentToRelay, EngineNet } from '../../shared/protocol';
import { ENGINE_PROBES, aggregateNet, blockedEngine, classifyProbe, engineProbe, isNetBlocked, netDownText, netText, parseTrace, type EngineProbe } from '../../shared/netcheck';
import { NetProbe, NETPROBE, parseCurl, probeOnce, proxyOf } from './netprobe';

const BLOCKED = "API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed: usually an unsupported region, or a VPN, proxy or hosting network";
const OAI_BLOCKED = 'unexpected status 403 Forbidden: {"error":{"code":"unsupported_country_region_territory","message":"Country, region, or territory not supported"}}';
const hdr = (h: Record<string, string>) => (n: string) => h[n.toLowerCase()];
const CLAUDE = engineProbe('claude')!;
const OPENAI = engineProbe('openai')!;

test('探测表：Claude 是默认的一项，OpenAI / Codex 是另一项；每项有名称、地址、判定、文案', () => {
  assert.deepEqual(ENGINE_PROBES.map((p) => p.id), ['claude', 'openai']);
  for (const p of ENGINE_PROBES) {
    assert.ok(p.label);
    assert.ok(p.target({})?.url.startsWith('https://'));
    assert.match(netText(p.id, 'blocked'), new RegExp(p.label.replace(/[/()]/g, '.')));
  }
  assert.equal(netText('nope', 'unreachable'), '连不上 nope', '没登记的引擎按 id 说');
});

test('Claude 判断规则：源站回的（带 request-id）都算通，403 没有 request-id 才算被拦', () => {
  assert.deepEqual(classifyProbe(CLAUDE, { res: { status: 401, header: hdr({ 'request-id': 'req_011abc', 'cf-ray': 'x' }) } }), { engine: 'claude', label: 'Claude API', ok: true });
  assert.equal(classifyProbe(CLAUDE, { res: { status: 403, header: hdr({ 'request-id': 'req_011abc', 'cf-ray': 'x' }) } }).ok, true);
  assert.equal(classifyProbe(CLAUDE, { res: { status: 403, header: hdr({ 'cf-ray': 'a691-LAX', server: 'cloudflare' }) } }).kind, 'blocked');
  assert.match(classifyProbe(CLAUDE, { res: { status: 403, header: hdr({ server: 'cloudflare' }) } }).reason!, /^Claude API 被拦截.*HTTP 403.*VPN/);
  assert.equal(classifyProbe(CLAUDE, { res: { status: 403, header: hdr({ server: 'squid' }) } }).kind, 'refused');
  assert.equal(classifyProbe(CLAUDE, { timeout: true }).kind, 'timeout');
  const u = classifyProbe(CLAUDE, { error: 'ENOTFOUND' });
  assert.equal(u.kind, 'unreachable');
  assert.match(u.reason!, /^连不上 Claude API.*ENOTFOUND/);
  assert.equal(classifyProbe(CLAUDE, { res: { status: 502, header: hdr({}) } }).ok, true);
});

test('OpenAI 判断规则：401 / 源站 JSON 的 403 算通；地区不支持、Cloudflare 拦截页算被拦', () => {
  assert.equal(classifyProbe(OPENAI, { res: { status: 401, header: hdr({ 'cf-ray': 'x' }), body: '{"error":{"code":"invalid_api_key"}}' } }).ok, true);
  assert.equal(classifyProbe(OPENAI, { res: { status: 403, header: hdr({ 'cf-ray': 'x' }), body: '{"error":{"code":"forbidden"}}' } }).ok, true);
  const b = classifyProbe(OPENAI, { res: { status: 403, header: hdr({ 'cf-ray': 'x' }), body: '{"error":{"code":"unsupported_country_region_territory"}}' } });
  assert.equal(b.kind, 'blocked');
  assert.match(b.reason!, /^OpenAI \/ Codex 被拦截/);
  assert.equal(classifyProbe(OPENAI, { res: { status: 403, header: hdr({ server: 'cloudflare' }), body: '<html>Attention Required</html>' } }).kind, 'blocked');
  assert.equal(classifyProbe(OPENAI, { res: { status: 403, header: hdr({}), body: 'Forbidden by proxy' } }).kind, 'refused');
});

test('报错文字：按引擎认出“网络被拦”，别的 403 不算', () => {
  assert.equal(blockedEngine(BLOCKED), 'claude');
  assert.equal(blockedEngine(OAI_BLOCKED), 'openai');
  assert.equal(isNetBlocked(BLOCKED), true);
  assert.equal(isNetBlocked('API Error: 403 {"error":{"type":"forbidden"}}'), false);
  assert.equal(isNetBlocked(undefined), false);
});

test('探测地址：自定义网关、Bedrock 不探测；代理从环境里找', () => {
  assert.equal(CLAUDE.target({})?.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(CLAUDE.target({ ANTHROPIC_BASE_URL: 'https://api.anthropic.com/' })?.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(CLAUDE.target({ ANTHROPIC_BASE_URL: 'https://gw.example.com' }), undefined);
  assert.equal(CLAUDE.target({ CLAUDE_CODE_USE_BEDROCK: '1' }), undefined);
  assert.equal(OPENAI.target({})?.url, 'https://api.openai.com/v1/models');
  assert.equal(OPENAI.target({ OPENAI_BASE_URL: 'https://my-gw.example.com/v1' }), undefined);
  assert.equal(proxyOf({ https_proxy: 'http://127.0.0.1:7890' }), 'http://127.0.0.1:7890');
  assert.equal(proxyOf({}), undefined);
});

const en = (engine: string, ok: boolean, extra: Partial<EngineNet> = {}): EngineNet => ({ engine, label: engineProbe(engine)?.label ?? engine, ok, at: 1, ...(ok ? {} : { kind: 'blocked', reason: netText(engine, 'blocked') }), ...extra });

test('汇总：用到的引擎全不通才算网络不可用；有一个通就算可用（不通的留在 engines 里）', () => {
  assert.equal(aggregateNet([], 1).ok, true);
  const part = aggregateNet([en('claude', true, { ip: '1.1.1.1' }), en('openai', false)], 5);
  assert.equal(part.ok, true);
  assert.equal(part.ip, '1.1.1.1');
  assert.equal(part.engines?.length, 2);
  const all = aggregateNet([en('claude', false), en('openai', false)], 5);
  assert.equal(all.ok, false);
  assert.match(all.reason!, /^Claude API 被拦截.*；OpenAI \/ Codex 被拦截/);
  assert.equal(aggregateNet([en('openai', false)], 5).ok, false, '只用 Codex 的电脑：Codex 不通就是不可用');
});

test('出口 IP / 地区、给人看的一句', () => {
  assert.deepEqual(parseTrace('fl=1\nip=1.2.3.4\nloc=CN\nwarp=off\n'), { ip: '1.2.3.4', loc: 'CN' });
  assert.deepEqual(parseTrace('nothing'), {});
  assert.equal(netDownText({ reason: 'X', ip: '1.2.3.4', loc: 'CN' }), '网络不可用：X（出口 1.2.3.4 · CN）');
  assert.equal(netDownText({ reason: 'X' }), '网络不可用：X');
});

test('curl 输出：跳过代理的 200 Connection established，取最后一段响应头', () => {
  const r = parseCurl('HTTP/1.1 200 Connection established\r\n\r\nHTTP/2 403\r\nserver: cloudflare\r\ncf-ray: abc\r\n\r\n<html>blocked</html>');
  assert.equal(r.status, 403);
  assert.equal(r.header('CF-Ray'), 'abc');
  assert.equal(r.body, '<html>blocked</html>');
  assert.equal(parseCurl('HTTP/2 401\nrequest-id: req_1\n\n{}').header('request-id'), 'req_1');
});

test('真的发请求：本地假服务器模拟源站 401 / 边缘 403 / 不回话（两个引擎都试）', async () => {
  let mode: 'origin' | 'edge' | 'oai-region' | 'hang' = 'origin';
  const srv = http.createServer((req, res) => {
    if (req.url === '/cdn-cgi/trace') return res.end('ip=9.9.9.9\nloc=JP\n');
    if (mode === 'hang') return; // 不回话
    if (mode === 'origin') {
      res.writeHead(401, { 'request-id': 'req_011xyz', 'content-type': 'application/json' });
      return res.end('{"error":{"type":"error"}}');
    }
    if (mode === 'oai-region') {
      res.writeHead(403, { 'content-type': 'application/json', 'cf-ray': 'x' });
      return res.end('{"error":{"code":"unsupported_country_region_territory"}}');
    }
    res.writeHead(403, { server: 'cloudflare', 'cf-ray': 'abc-HKG' });
    res.end('<html>Forbidden</html>');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const ok = await probeOnce(CLAUDE, {}, { base, trace: true, timeoutMs: 2000 });
    assert.equal(ok.ok, true);
    assert.equal(ok.engine, 'claude');
    assert.equal(ok.ip, '9.9.9.9');
    assert.equal(ok.loc, 'JP');
    assert.equal((await probeOnce(OPENAI, {}, { base, timeoutMs: 2000 })).ok, true);
    mode = 'edge';
    const bad = await probeOnce(CLAUDE, {}, { base, timeoutMs: 2000 });
    assert.equal(bad.ok, false);
    assert.equal(bad.kind, 'blocked');
    mode = 'oai-region';
    const ob = await probeOnce(OPENAI, {}, { base, timeoutMs: 2000 });
    assert.equal(ob.kind, 'blocked');
    assert.equal(ob.engine, 'openai');
    mode = 'hang';
    const slow = await probeOnce(CLAUDE, {}, { base, timeoutMs: 300 });
    assert.equal(slow.kind, 'timeout');
    const down = await probeOnce(CLAUDE, {}, { base: 'http://127.0.0.1:1', timeoutMs: 2000 });
    assert.equal(down.kind, 'unreachable');
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});

function harness(results: Record<string, Partial<EngineNet>[]>, used: string[] = ['claude']) {
  const sent: AgentToRelay[] = [];
  let t = 1000;
  const probed: string[] = [];
  const cfg = { ...NETPROBE, holdMs: 1000, recheckMs: 10, failMs: 10_000, okMs: 10_000 };
  const probe = async (spec: EngineProbe): Promise<EngineNet> => {
    probed.push(spec.id);
    const r = results[spec.id]?.shift() ?? { ok: true };
    return { engine: spec.id, label: spec.label, ok: true, ...r, at: t } as EngineNet;
  };
  const p = new NetProbe((m) => sent.push(m), () => ({}), () => used, cfg, probe, () => t);
  const last = () => (sent[sent.length - 1] as Extract<AgentToRelay, { t: 'net' }>).net;
  return { p, sent, probed, last, advance: (ms: number) => (t += ms) };
}

test('只探测这台电脑用到的引擎；没报用到哪些时按 Claude', async () => {
  const h = harness({}, ['openai']);
  await h.p.tick();
  assert.deepEqual(h.probed, ['openai']);
  h.p.stop();
  const h2 = harness({}, []);
  await h2.p.tick();
  assert.deepEqual(h2.probed, ['claude']);
  h2.p.stop();
});

test('只用 Codex 的电脑：Claude 不在探测里，Codex 通就算可用；Codex 被拦才不可用', async () => {
  const h = harness({ openai: [{ ok: true }, { ok: false, kind: 'blocked', reason: netText('openai', 'blocked') }] }, ['openai']);
  await h.p.tick();
  assert.equal(h.last().ok, true);
  assert.deepEqual(h.last().engines?.map((e) => e.engine), ['openai']);
  await h.p.tick();
  assert.equal(h.last().ok, false);
  assert.match(h.last().reason!, /OpenAI \/ Codex/);
  h.p.stop();
});

test('两个引擎：一个被拦只标那一个（整体还算可用），全被拦才不可用', async () => {
  const blocked = { ok: false, kind: 'blocked' as const, reason: netText('claude', 'blocked') };
  const h = harness({ claude: [blocked, blocked], openai: [{ ok: true }, { ok: false, kind: 'timeout', reason: netText('openai', 'timeout') }] }, ['claude', 'openai']);
  await h.p.tick();
  assert.equal(h.last().ok, true);
  assert.equal(h.last().engines?.find((e) => e.engine === 'claude')?.ok, false);
  await h.p.tick();
  assert.equal(h.last().ok, false);
  h.p.stop();
});

test('定期探测：变了才发；工人报 403 按所属引擎马上标成不可用，保持期内探测通了也先不恢复', async () => {
  const h = harness({ claude: [{ ok: true, ip: '1.1.1.1' }, { ok: true }, { ok: true }, { ok: true }] }, ['claude', 'openai']);
  await h.p.tick();
  assert.equal(h.sent.length, 1);
  await h.p.tick();
  assert.equal(h.sent.length, 1, '没变不发');
  // 工人的 Codex 请求被拦：只标 openai，整体还可用
  h.p.watch({ t: 'event', sessionId: 's', event: { kind: 'error', message: OAI_BLOCKED } });
  assert.equal(h.sent.length, 2);
  assert.equal(h.last().ok, true);
  const o = h.last().engines!.find((e) => e.engine === 'openai')!;
  assert.equal(o.ok, false);
  assert.equal(o.source, 'run');
  assert.match(o.reason!, /^OpenAI \/ Codex 请求被拦截/);
  // 工人的 Claude 请求也被拦：两个都不通 → 不可用
  h.p.watch({ t: 'event', sessionId: 's', event: { kind: 'error', message: BLOCKED } });
  assert.equal(h.last().ok, false);
  assert.equal(h.last().source, 'run');
  assert.equal(h.last().ip, '1.1.1.1', '带上之前取到的出口 IP');
  await h.p.tick();
  assert.equal(h.p.status?.ok, false, '保持期内探测通了也不恢复');
  h.advance(2000);
  await h.p.tick();
  assert.equal(h.p.status?.ok, true, '过了保持期，探测通了就恢复');
  assert.ok(h.p.status?.engines?.every((e) => e.ok));
  h.p.stop();
});

test('只认运行器合成的报错：模型自己说的话、别的错不算', () => {
  const h = harness({});
  h.p.watch({ t: 'event', sessionId: 's', event: { kind: 'text', text: `我查到用户的报错是 ${BLOCKED}` } });
  h.p.watch({ t: 'event', sessionId: 's', event: { kind: 'error', message: 'API Error: 429 rate_limit_error' } });
  h.p.watch({ t: 'sup_done', roundId: 'r', ok: true });
  assert.equal(h.sent.length, 0);
  h.p.watch({ t: 'sup_done', roundId: 'r', ok: false, error: BLOCKED });
  assert.equal(h.sent.length, 1);
  h.p.stop();
});
