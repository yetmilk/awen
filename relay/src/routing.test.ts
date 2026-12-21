// 按能力分工：原始型号 ID、各电脑上报的型号列表、出厂推荐现算、退回、调研合并 / 采纳 / 恢复出厂、调研编排、派活定型号
// （npx tsx --test src/routing.test.ts，在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RelayToAgent } from '../../shared/protocol';
import {
  FACTORY_DATE,
  adoptResearch,
  availFrom,
  classifyOpenAi,
  cleanModelLists,
  cleanResearchOutput,
  cleanTable,
  factoryModel,
  factoryTable,
  mergeResearch,
  modelChoices,
  providerOf,
  readyProviders,
  researchPrompt,
  resolveModel,
  type ModelList,
  type ProviderInfo,
  type ResearchOutput,
} from '../../shared/routing';
import { RoutingHub, type RoutingMachine } from './routing';

const CL: ModelList = {
  provider: 'claude',
  source: 'anthropic_oauth',
  at: 1,
  models: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-4-5-20251101'].map((id) => ({ id, kind: 'text' as const })),
};
const CODEX: ModelList = { provider: 'openai', source: 'codex_cache', at: 1, models: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna'].map((id) => ({ id, kind: 'text' as const })) };
const OAPI: ModelList = {
  provider: 'openai',
  source: 'openai_api',
  at: 1,
  models: [
    { id: 'gpt-6.2-sol', kind: 'text' },
    { id: 'gpt-6-mini', kind: 'text' },
    { id: 'gpt-image-2', kind: 'image' },
    { id: 'text-embedding-3-large', kind: 'other' },
  ],
};
const claude = (models = [CL]): ProviderInfo => ({ id: 'claude', label: 'Claude', ready: true, canResearch: true, models });
const openai = (models: ModelList[], extra: Partial<ProviderInfo> = {}): ProviderInfo => ({ id: 'openai', label: 'OpenAI', ready: true, models, ...extra });

test('型号属于哪家、OpenAI 型号按 ID 分用途', () => {
  assert.equal(providerOf('claude-opus-5-5'), 'claude');
  assert.equal(providerOf('opus'), 'claude');
  assert.equal(providerOf('gpt-6.2-sol'), 'openai');
  assert.equal(providerOf('o3'), 'openai');
  assert.equal(providerOf('svg'), 'none');
  assert.equal(classifyOpenAi('gpt-image-2'), 'image');
  assert.equal(classifyOpenAi('dall-e-3'), 'image');
  assert.equal(classifyOpenAi('text-embedding-3-large'), 'other');
  assert.equal(classifyOpenAi('whisper-1'), 'other');
  assert.equal(classifyOpenAi('gpt-6-mini'), 'text');
});

test('出厂表：各行跟随出厂推荐（空串），按拿到的列表现算出原始型号 ID', () => {
  const t = factoryTable();
  assert.equal(FACTORY_DATE, '2026-12-12');
  assert.equal(t.meta.kind, 'factory');
  assert.ok(Object.values(t.rows).every((r) => r.model === '' && r.origin === 'factory'));
  const av = availFrom([claude(), openai([OAPI, CODEX])]);
  assert.equal(factoryModel('code', av), 'claude-opus-5-5', '列表里第一个 opus（新的在前）');
  assert.equal(factoryModel('art', av), 'gpt-image-2');
  assert.equal(factoryModel('vision', av), 'gpt-6.2-sol');
  assert.equal(factoryModel('light', av), 'claude-sonnet-5-5');
  // 没拿到列表（老版电脑端）：用写好的出厂型号
  assert.equal(factoryModel('code', availFrom(undefined)), 'claude-opus-5-5');
});

test('只有 Claude：画图退回 SVG、看图退回 Claude；选项只列 Claude 的原始型号', () => {
  const av = availFrom([claude()]);
  assert.deepEqual(readyProviders(undefined), ['claude']);
  assert.deepEqual(modelChoices('code', av), CL.models.map((m) => m.id));
  assert.deepEqual(modelChoices('art', av), ['svg']);
  const t = factoryTable();
  assert.deepEqual(resolveModel(t, 'art', av), { model: 'svg', fallback: false });
  assert.deepEqual(resolveModel(t, 'vision', av), { model: 'claude-sonnet-5-5', fallback: false });
  t.rows.vision = { model: 'gpt-6.2-sol', origin: 'user' };
  assert.deepEqual(resolveModel(t, 'vision', av), { model: 'claude-sonnet-5-5', fallback: true, want: 'gpt-6.2-sol' });
});

test('只有 ChatGPT 订阅（Codex 列表）：画图没有型号；写代码退回 GPT；画图行不能选文字型号', () => {
  const av = availFrom([{ ...claude(), ready: false }, openai([CODEX])]);
  assert.deepEqual(av.providers, ['openai']);
  assert.deepEqual(modelChoices('art', av), ['svg']);
  assert.deepEqual(modelChoices('code', av), ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-luna']);
  const t = factoryTable();
  assert.equal(resolveModel(t, 'code', av).model, 'gpt-6.2-sol');
  assert.equal(resolveModel(t, 'light', av).model, 'gpt-6-luna');
  t.rows.art = { model: 'gpt-6.2-sol', origin: 'user' };
  assert.equal(resolveModel(t, 'art', av).model, 'svg');
});

test('两种 OpenAI 来源合并；嵌入之类的列出来但选不了', () => {
  const av = availFrom([claude(), openai([OAPI, CODEX])]);
  const ids = modelChoices('code', av);
  assert.ok(ids.includes('gpt-6-mini') && ids.includes('gpt-6.2-astra'));
  assert.ok(!ids.includes('text-embedding-3-large'));
  assert.ok(!ids.includes('gpt-image-2'));
  assert.deepEqual(modelChoices('art', av), ['gpt-image-2', 'svg']);
});

test('存下来的表读回来：老版本的 claude:opus 写法和坏数据回到出厂；原始 ID 保留', () => {
  const t = cleanTable({
    rows: { code: { model: 'claude:opus', origin: 'ai' }, ui: { model: 'gpt-6.2-sol', origin: 'user' }, art: { model: 'x y', origin: 'user' } },
    meta: { kind: 'ai', at: 5, by: ['claude-opus-5-5'], low: true },
    remindDays: 30,
  });
  assert.deepEqual(t.rows.code, { model: '', origin: 'factory' });
  assert.deepEqual(t.rows.ui, { model: 'gpt-6.2-sol', origin: 'user' });
  assert.deepEqual(t.rows.art, { model: '', origin: 'factory' });
  assert.equal(t.remindDays, 30);
  assert.equal(cleanTable(null).meta.kind, 'factory');
});

test('电脑上报的列表整理：不认识的来源、坏 ID 去掉', () => {
  const l = cleanModelLists([
    { provider: 'openai', source: 'codex_cache', at: 3, models: [{ id: 'gpt-6.2-sol', kind: 'text', hidden: 1 }, { id: 'bad id', kind: 'text' }, { id: 'gpt-6.2-sol' }] },
    { provider: 'x', source: 'codex_cache', models: [] },
    { provider: 'claude', source: 'nope', models: [] },
  ]);
  assert.equal(l.length, 1);
  assert.deepEqual(l[0].models, [{ id: 'gpt-6.2-sol', kind: 'text', hidden: true }]);
});

test('调研说明列出原始型号 ID', () => {
  const p = researchPrompt(availFrom([claude()]), '2026-12-12');
  assert.match(p, /2026-12-12/);
  assert.match(p, /claude-opus-5-5/);
  assert.doesNotMatch(p, /gpt-/);
});

test('模型交回的结果整理：不认识的活、用不了的型号、非 http 链接去掉；没来源的降成低可信度', () => {
  const o = cleanResearchOutput(
    {
      summary: '  总结  ',
      recs: [
        { role: 'code', model: 'claude-opus-5-5', reason: '编程榜第一', confidence: 'high', sources: [{ title: 'Vals', url: 'https://vals.ai', date: '2026-12' }] },
        { role: 'code', model: 'claude-sonnet-5-5', reason: '重复的', confidence: 'high', sources: [] },
        { role: 'art', model: 'gpt-image-2', reason: '没连 OpenAI', confidence: 'high', sources: [] },
        { role: 'ui', model: 'claude-opus-5-5', reason: 'x', confidence: 'high', sources: [{ title: 'bad', url: 'javascript:alert(1)', date: '' }] },
        { role: 'light', model: 'claude-made-up-1', reason: '列表里没有', confidence: 'high', sources: [] },
        { role: 'nope', model: 'claude-opus-5-5', reason: 'x', confidence: 'low', sources: [] },
      ],
    },
    availFrom([claude()]),
  );
  assert.equal(o.summary, '总结');
  assert.deepEqual(o.recs.map((r) => r.role), ['code', 'ui']);
  assert.equal(o.recs[1].sources[0].url, undefined);
});

const out = (recs: [string, string, string?][]): ResearchOutput => ({
  recs: recs.map(([role, model, conf]) => ({ role: role as never, model, reason: `${role}→${model}`, confidence: (conf ?? 'high') as never, sources: [{ title: 's', url: 'https://x.test' }] })),
});

test('合并：一致的直接推荐，不一致的列出每家意见；只有一家时最多中可信度', () => {
  const two = mergeResearch(
    [
      { by: 'claude-opus-5-5', out: out([['code', 'claude-opus-5-5'], ['secretary', 'claude-opus-5-5']]) },
      { by: 'gpt-6.2-sol', out: out([['code', 'claude-opus-5-5', 'mid'], ['secretary', 'gpt-6.2-sol']]) },
    ],
    100,
  );
  assert.equal(two.low, false);
  assert.equal(two.recs.find((r) => r.role === 'code')!.confidence, 'high');
  assert.deepEqual(two.recs.find((r) => r.role === 'secretary')!.options!.map((o) => o.by), ['claude-opus-5-5', 'gpt-6.2-sol']);
  const one = mergeResearch([{ by: 'claude-opus-5-5', out: out([['code', 'claude-opus-5-5']]) }], 100);
  assert.equal(one.low, true);
  assert.equal(one.recs[0].confidence, 'mid');
});

test('采纳：勾选的改、和现在实际用的一样的标成 AI 推荐；全部采纳', () => {
  const t = factoryTable();
  t.rows.vision = { model: 'claude-sonnet-5-5', origin: 'user' };
  const res = mergeResearch(
    [
      { by: 'A', out: out([['code', 'claude-opus-5-5'], ['light', 'gpt-6-luna'], ['vision', 'gpt-6.2-sol'], ['secretary', 'claude-opus-5-5']]) },
      { by: 'B', out: out([['code', 'claude-opus-5-5'], ['light', 'gpt-6-luna'], ['vision', 'gpt-6.2-sol'], ['secretary', 'gpt-6.2-sol']]) },
    ],
    200,
  );
  const current = { code: 'claude-opus-5-5', light: 'claude-sonnet-5-5', vision: 'claude-sonnet-5-5', secretary: 'claude-opus-5-5' };
  const a = adoptResearch(t, res, { light: 'gpt-6-luna', secretary: 'gpt-6.2-sol' }, false, current);
  assert.equal(a.changed, 2);
  assert.deepEqual(a.table.rows.light, { model: 'gpt-6-luna', origin: 'ai' });
  assert.deepEqual(a.table.rows.code, { model: 'claude-opus-5-5', origin: 'ai' }, '出厂现算出来的和推荐一样：标成 AI 推荐');
  assert.deepEqual(a.table.rows.vision, { model: 'claude-sonnet-5-5', origin: 'user' }, '没勾的不改');
  const all = adoptResearch(t, res, {}, true, current);
  assert.equal(all.table.rows.vision.model, 'gpt-6.2-sol');
  assert.equal(all.table.rows.secretary.model, 'claude-opus-5-5', '意见不同的全部采纳时取第一家');
});

// ---------- RoutingHub ----------

function setup(providers: Record<string, ProviderInfo[]>, features = ['providers', 'research']) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-'));
  const sent: { key: string; msg: RelayToAgent }[] = [];
  const ms: RoutingMachine[] = Object.keys(providers).map((k) => ({ key: `acc:${k}`, name: k, online: true, features, send: (msg) => sent.push({ key: `acc:${k}`, msg }) }));
  let now = Date.UTC(2026, 11, 12, 8);
  const hub = new RoutingHub(dir, () => ms, () => now);
  for (const [k, ps] of Object.entries(providers)) hub.noteProviders(`acc:${k}`, ps);
  return { hub, sent, ms, dir, tick: (ms2: number) => (now += ms2) };
}
const view = (hub: RoutingHub) => hub.request('acc', { t: 'routing_get' }) as ReturnType<RoutingHub['view']>;

test('页面数据：原始型号列表按家和来源分组，带来源接口和上报的电脑', () => {
  const { hub } = setup({ mac: [claude()], pc: [claude(), openai([CODEX])] });
  const v = view(hub);
  assert.deepEqual(v.providers.ready, ['claude', 'openai']);
  const cl = v.lists.find((l) => l.provider === 'claude')!;
  assert.match(cl.label, /GET \/v1\/models/);
  assert.deepEqual(cl.machines, ['mac', 'pc']);
  const cx = v.lists.find((l) => l.source === 'codex_cache')!;
  assert.deepEqual(cx.models[0], { id: 'gpt-6.2-sol', kind: 'text', machines: ['pc'] });
  assert.equal(v.effective.art.model, 'svg', '只登录了订阅：没有画图型号');
  assert.equal(v.factory.rows.code.model, 'claude-opus-5-5');
  assert.equal(v.research, null);
});

test('老版电脑端（没有 providers 功能）：当作只有 Claude，不能调研', () => {
  const { hub } = setup({ old: [] }, ['lead']);
  const v = view(hub);
  assert.deepEqual(v.providers.ready, ['claude']);
  assert.equal(v.effective.code.model, 'claude-opus-5-5');
  assert.throws(() => hub.request('acc', { t: 'routing_research' }), /没有能联网调研的电脑/);
});

test('手动改一行：只能选上报过的、这一行能用的原始 ID；空串回到出厂；恢复出厂', () => {
  const { hub } = setup({ pc: [claude(), openai([OAPI], { canImage: true })] });
  assert.throws(() => hub.request('acc', { t: 'routing_set', role: 'code', model: 'gpt-image-2' }), /选不了/);
  assert.throws(() => hub.request('acc', { t: 'routing_set', role: 'code', model: 'gpt-made-up' }), /选不了/);
  let v = hub.request('acc', { t: 'routing_set', role: 'code', model: 'gpt-6-mini' }) as ReturnType<RoutingHub['view']>;
  assert.deepEqual(v.table.rows.code, { model: 'gpt-6-mini', origin: 'user' });
  assert.equal(hub.modelFor('acc', 'code').model, 'gpt-6-mini');
  v = hub.request('acc', { t: 'routing_set', role: 'code', model: '' }) as ReturnType<RoutingHub['view']>;
  assert.deepEqual(v.table.rows.code, { model: '', origin: 'factory' });
  hub.request('acc', { t: 'routing_remind', days: 30 });
  v = hub.request('acc', { t: 'routing_reset' }) as ReturnType<RoutingHub['view']>;
  assert.equal(v.table.remindDays, 30, '恢复出厂不动提醒设置');
});

test('已有分工记录不覆盖启动设置，采纳相同推荐不锁定默认别名', () => {
  const { hub: oldHub, dir, ms, sent } = setup({ mac: [claude()] });
  oldHub.request('acc', { t: 'routing_set', role: 'lead', model: 'claude-opus-5-5' });
  const writes: unknown[] = [];
  const hub = new RoutingHub(dir, () => ms, Date.now, {
    read: () => ({ secretary: { fallback: 'opus' }, lead: { fallback: 'sonnet' }, light: { fallback: 'haiku' } }),
    write: (acc, patch) => writes.push({ acc, patch }),
  });
  hub.noteProviders('acc:mac', [claude()]);
  assert.equal(view(hub).effective.lead.model, 'claude-sonnet-5-5');
  hub.request('acc', { t: 'routing_research' });
  const m = sent[0].msg as Extract<RelayToAgent, { t: 'research_run' }>;
  hub.onDone('acc:mac', { reqId: m.reqId, ok: true, output: out([
    ['lead', 'claude-sonnet-5-5'], ['light', 'claude-opus-5-5'], ['secretary', 'claude-haiku-5-5'],
  ]) });
  hub.request('acc', { t: 'routing_adopt', picks: { lead: 'claude-sonnet-5-5', light: 'claude-opus-5-5' } });
  assert.deepEqual(writes, [{ acc: 'acc', patch: { light: 'claude-opus-5-5' } }]);
  assert.equal(oldHub.load('acc').table.rows.lead.model, '');
});

test('派活定型号：按工人所在电脑；OpenAI 的写进会话，出厂的 Claude 不写；美术带画图型号', () => {
  const { hub } = setup({ mac: [claude()], pc: [claude(), openai([OAPI, CODEX], { canImage: true })] });
  // 出厂：写代码 Claude → 不写型号（照旧用电脑端默认）
  assert.equal(hub.workerModels('acc', 'code', 'acc:pc').model, undefined);
  // 看截图出厂推荐是 GPT：pc 上交给 GPT，mac 上没有 OpenAI → 退回 Claude（出厂，不写）
  assert.equal(hub.workerModels('acc', 'vision', 'acc:pc').model, 'gpt-6.2-sol');
  assert.equal(hub.workerModels('acc', 'vision', 'acc:mac').model, undefined);
  // 美术：文字型号按写代码那行，画图型号按美术那行
  const art = hub.workerModels('acc', 'art', 'acc:pc');
  assert.equal(art.imageModel, 'gpt-image-2');
  assert.match(art.note, /gpt-image-2/);
  const artMac = hub.workerModels('acc', 'art', 'acc:mac');
  assert.equal(artMac.imageModel, undefined);
  assert.match(artMac.note, /SVG/);
  // 你改成 Claude 的某个型号：写进会话
  hub.request('acc', { t: 'routing_set', role: 'code', model: 'claude-sonnet-5-5' });
  assert.equal(hub.workerModels('acc', 'code', 'acc:pc').model, 'claude-sonnet-5-5');
  hub.request('acc', { t: 'routing_set', role: 'code', model: 'gpt-6.2-astra' });
  assert.equal(hub.workerModels('acc', 'code', 'acc:pc').model, 'gpt-6.2-astra');
  // mac 上没这个型号：退回出厂的 Claude，说明原因
  const m = hub.workerModels('acc', 'code', 'acc:mac');
  assert.equal(m.model, undefined);
  assert.match(m.note, /gpt-6.2-astra 这台电脑用不了/);
});

test('两家都有：各发一份调研（带列表），交回后按实际型号 ID 记谁调研的；合并、采纳', () => {
  const { hub, sent } = setup({ mac: [claude()], pc: [openai([OAPI], { canResearch: true, canImage: true }), claude()] });
  let v = hub.request('acc', { t: 'routing_research' }) as ReturnType<RoutingHub['view']>;
  assert.equal(sent.length, 2);
  const runs = sent.map((s) => ({ key: s.key, msg: s.msg as Extract<RelayToAgent, { t: 'research_run' }> }));
  assert.equal(runs.find((r) => r.msg.provider === 'claude')!.key, 'acc:mac', '每家挑第一台能调研的电脑');
  assert.ok(runs[0].msg.lists!.some((l) => l.source === 'openai_api'));
  assert.ok(v.research);
  const c = runs.find((r) => r.msg.provider === 'claude')!;
  const o = runs.find((r) => r.msg.provider === 'openai')!;
  hub.onDone(c.key, { reqId: c.msg.reqId, ok: true, model: 'claude-opus-5-5', output: out([['code', 'claude-opus-5-5'], ['secretary', 'claude-opus-5-5']]) });
  assert.ok(view(hub).research, '另一家还没交');
  hub.onDone(o.key, { reqId: o.msg.reqId, ok: true, model: 'gpt-6.2-sol', output: out([['code', 'claude-opus-5-5'], ['secretary', 'gpt-6.2-sol'], ['light', 'gpt-6-mini']]) });
  v = view(hub);
  assert.equal(v.research, null);
  assert.deepEqual(v.pending!.by.sort(), ['claude-opus-5-5', 'gpt-6.2-sol']);
  const a = hub.request('acc', { t: 'routing_adopt', picks: { light: 'gpt-6-mini', secretary: 'gpt-6.2-sol' } }) as ReturnType<RoutingHub['view']> & { changed: number };
  assert.equal(a.changed, 2);
  assert.deepEqual(a.table.rows.light, { model: 'gpt-6-mini', origin: 'ai' });
  assert.deepEqual(a.table.rows.code, { model: 'claude-opus-5-5', origin: 'ai' });
  assert.throws(() => hub.request('acc', { t: 'routing_adopt', all: true }), /没有可以采纳/);
});

test('OpenAI 只登录了订阅：一家调研，可信度较低，说明另一家为什么没参加', () => {
  const { hub, sent } = setup({ pc: [claude(), openai([CODEX], { canResearch: false })] });
  const v = hub.request('acc', { t: 'routing_research' }) as ReturnType<RoutingHub['view']>;
  assert.equal(sent.length, 1);
  assert.match(v.research!.skipped[0], /API Key/);
  const m = sent[0].msg as Extract<RelayToAgent, { t: 'research_run' }>;
  hub.onDone('acc:pc', { reqId: m.reqId, ok: true, output: out([['code', 'claude-opus-5-5']]) });
  const after = view(hub);
  assert.equal(after.pending!.low, true);
  assert.deepEqual(after.pending!.by, ['Claude'], '没报型号时写家名');
  const d = hub.request('acc', { t: 'routing_research_drop' }) as ReturnType<RoutingHub['view']>;
  assert.equal(d.pending, null);
  assert.equal(d.history.length, 1);
});

test('取消 / 电脑断开', () => {
  const { hub, sent } = setup({ pc: [claude()] });
  hub.request('acc', { t: 'routing_research' });
  let v = hub.request('acc', { t: 'routing_research_cancel' }) as ReturnType<RoutingHub['view']>;
  assert.equal(v.research, null);
  assert.equal(v.pending, null, '取消不留失败结果');
  assert.equal(sent.at(-1)!.msg.t, 'research_stop');
  hub.request('acc', { t: 'routing_research' });
  hub.machineGone('acc:pc');
  v = view(hub);
  assert.equal(v.pending!.recs.length, 0);
  assert.match(v.pending!.errors![0], /断开/);
});

test('过期提醒：AI 推荐超过设定天数', () => {
  const { hub, sent, tick } = setup({ pc: [claude()] });
  hub.request('acc', { t: 'routing_research' });
  const m = sent[0].msg as Extract<RelayToAgent, { t: 'research_run' }>;
  hub.onDone('acc:pc', { reqId: m.reqId, ok: true, output: out([['code', 'claude-sonnet-5-5']]) });
  hub.request('acc', { t: 'routing_adopt', all: true });
  assert.equal(view(hub).stale, false);
  tick(61 * 86_400_000);
  assert.equal(view(hub).stale, true);
  hub.request('acc', { t: 'routing_remind', days: 0 });
  assert.equal(view(hub).stale, false);
});
