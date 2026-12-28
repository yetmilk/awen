import test from 'node:test';
import assert from 'node:assert/strict';
import type { PlanUsage, QuotaSlot, SupervisorSettings } from '../../shared/protocol';
import { providerOf } from '../../shared/routing';
import { awenJobModel, preferredJobModel } from './awenmodels';
import { changesNotice, equalModel, mergeChanges, QuotaSwitchHub, quotaHealth, type QuotaSource, type QuotaSwitchDeps } from './quotaswitch';

const NOW = Date.UTC(2026, 11, 22, 6);
const H = 3600_000;
const plan = (o: Record<string, number>, at = NOW, resetsAt = NOW + 3 * H): PlanUsage => ({ at, windows: Object.entries(o).map(([key, percent]) => ({ key, label: key === 'five_hour' ? '5 小时额度' : key, percent, resetsAt })) });

test('额度：只看会卡住这个型号的窗口', () => {
  const m: QuotaSource = { usage: plan({ five_hour: 20, seven_day: 40, seven_day_opus: 95, 'model:Fable': 97 }) };
  assert.equal(quotaHealth(m, 'claude-opus-5-6', NOW).state, 'low');
  assert.equal(quotaHealth(m, 'claude-haiku-5-5', NOW).state, 'ok');
  assert.equal(quotaHealth(m, 'claude-fable-5-2', NOW).state, 'low');
  assert.equal(quotaHealth({ usage: plan({ five_hour: 20, seven_day: 91 }) }, 'claude-haiku-5-5', NOW).state, 'low', '周额度不够，5 小时够也算不够');
  assert.equal(quotaHealth({ usage: plan({ five_hour: 90 }) }, 'claude-haiku-5-5', NOW).state, 'mid', '剩 10% 不算低于 10%');
  const o: QuotaSource = { quotas: { openai: plan({ five_hour: 50, 'five_hour_GPT-5.3-Codex-Spark': 99 }) } };
  assert.equal(quotaHealth(o, 'gpt-6.3-astra', NOW).state, 'ok');
  assert.equal(quotaHealth(o, 'gpt-5.3-codex-spark', NOW).state, 'low');
  const g = (buckets: { model: string; remaining: number }[]): QuotaSource => ({ quotas: { google: { at: NOW, buckets } } });
  const grouped = g([{ model: 'Gemini 4 Neon / Carbon · Weekly Limit', remaining: 0.05 }, { model: 'Claude / GPT · Weekly Limit', remaining: 0 }]);
  assert.equal(quotaHealth(grouped, 'gemini-4-neon-high', NOW).state, 'low');
  assert.equal(quotaHealth(grouped, 'gemini-3.5-flash', NOW).state, 'unknown', '别的型号组不能拿来算');
  assert.equal(quotaHealth(g([{ model: 'Five Hour Limit Remaining · five_hour', remaining: 0.6 }]), 'gemini-4-neon-high', NOW).state, 'ok');
  assert.equal(quotaHealth(g([{ model: 'gemini-4-neon-high', remaining: 0 }, { model: 'gemini-4-carbon-low', remaining: 0.9 }]), 'gemini-4-carbon-low', NOW).state, 'ok');
});

test('额度：过期、缺失算不知道；过了重置点算重新计', () => {
  assert.equal(quotaHealth({}, 'claude-opus-5-6', NOW).state, 'unknown');
  assert.equal(quotaHealth({ usage: plan({ five_hour: 95 }, NOW - H) }, 'claude-opus-5-6', NOW).state, 'unknown');
  assert.equal(quotaHealth({ usage: plan({ five_hour: 95 }, NOW - 10 * 60_000, NOW - 60_000) }, 'claude-opus-5-6', NOW).state, 'ok');
  const weekly = plan({ five_hour: 95 }, NOW - H, NOW - 60_000);
  weekly.windows.push({ key: 'seven_day', label: '本周额度', percent: 50, resetsAt: NOW + 48 * H });
  assert.equal(quotaHealth({ usage: weekly }, 'claude-opus-5-6', NOW).state, 'unknown', '5 小时重置了，但周额度数据过期：不能断定恢复');
});

test('Claude 还有别的账号能轮换：不算快用完，也不当替补', () => {
  const profiles = [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }];
  const usage = plan({ five_hour: 96 });
  assert.deepEqual(quotaHealth({ usage, claudeAccounts: { active: 'a', profiles } }, 'claude-opus-5-6', NOW), { state: 'ok', spare: true });
  assert.equal(quotaHealth({ usage, claudeAccounts: { active: 'a', rotation: ['a'], profiles } }, 'claude-opus-5-6', NOW).state, 'low');
  assert.equal(quotaHealth({ usage, claudeAccounts: { active: 'a', profiles: [profiles[0], { ...profiles[1], limitedUntil: NOW + H }] } }, 'claude-opus-5-6', NOW).state, 'low');
});

const MODELS = ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna',
  'gemini-4-neon-xhigh', 'gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-carbon-high', 'gemini-4-carbon-low'];
test('别家档位相当的型号，三家互换都有', () => {
  assert.equal(equalModel('claude-opus-5-6', 'openai', MODELS), 'gpt-6.3-astra');
  assert.equal(equalModel('claude-opus-5-6', 'google', MODELS), 'gemini-4-neon-high');
  assert.equal(equalModel('claude-sonnet-5-5', 'openai', MODELS), 'gpt-6.2-sol');
  assert.equal(equalModel('claude-sonnet-5-5', 'google', MODELS), 'gemini-4-neon-medium');
  assert.equal(equalModel('claude-haiku-5-5', 'openai', MODELS), 'gpt-6-luna');
  assert.equal(equalModel('claude-haiku-5-5', 'google', MODELS), 'gemini-4-carbon-low');
  assert.equal(equalModel('gpt-6.3-astra', 'claude', MODELS), 'claude-opus-5-6');
  assert.equal(equalModel('gemini-4-neon-medium', 'claude', MODELS), 'claude-sonnet-5-5');
  assert.equal(equalModel('claude-opus-5-6', 'google', ['gemini-4-carbon-high', 'gemini-3.5-flash']), undefined, '只有更差的：不换');
  assert.equal(equalModel('claude-opus-5-6', 'openai', ['gpt-6.2-sol', 'gpt-6-luna']), undefined);
});

/** 一台电脑、三家额度随时能改的小场景 */
function world(o: { direct?: boolean; settings?: SupervisorSettings } = {}) {
  const w = {
    now: NOW, direct: o.direct ?? true, online: true, off: new Set<string>(),
    left: { claude: 60, openai: 60, google: 60 } as Record<string, number | undefined>,
    s: { model: 'claude-opus-5-6', models: { lead: 'claude-opus-5-6' }, awenModels: Object.fromEntries(['call', 'quick_query', 'background', 'manager', 'accept', 'voice', 'habits'].map(k => [k, 'claude-haiku-5-5'])), ...o.settings } as SupervisorSettings,
    notices: [] as string[], asks: [] as (string | undefined)[], askSlots: [] as QuotaSlot[], pc: 'pc',
  };
  const src = (): QuotaSource => {
    const u = (p: string) => w.left[p] === undefined ? undefined : plan({ five_hour: 100 - w.left[p]! }, w.now, w.now + 3 * H);
    return { usage: u('claude'), quotas: { openai: u('openai'), ...(w.left.google === undefined ? {} : { google: { at: w.now, buckets: [{ model: 'five_hour', remaining: w.left.google / 100, resetsAt: w.now + 3 * H }] } }) } };
  };
  const chat = () => w.s.model!;
  const deps: QuotaSwitchDeps = {
    accounts: () => ['a'], settings: () => w.s, chatModel: chat,
    save: (_a, next) => { w.s = { ...w.s, quotaSwitch: next }; },
    preferred: (_a, slot) => slot === 'task' ? w.s.models!.lead! : preferredJobModel(w.s, slot, chat(), MODELS),
    place: (_a, _slot, model) => w.online && !w.off.has(providerOf(model)) && MODELS.includes(model) ? w.pc : undefined,
    home: () => w.online ? w.pc : undefined,
    source: () => w.online ? src() : undefined,
    models: () => MODELS, busy: () => false, direct: () => w.direct,
    ask: (_a, label, _why, slots) => { w.asks.push(label); if (slots) w.askSlots = slots; }, notify: (_a, n) => void w.notices.push(n.text), label: s => s, tz: () => 'Asia/Shanghai',
  };
  const hub = new QuotaSwitchHub(deps, () => w.now);
  const using = (slot: QuotaSlot) => slot === 'task' ? hub.forTask('a', w.pc)?.to ?? w.s.models!.lead : awenJobModel(w.s, slot, chat(), MODELS);
  return { w, hub, using, run: (min = 10) => { w.now += min * 60_000; hub.run('a'); } };
}

test('Claude 快用完换到剩得多的那家，恢复到 30% 才换回；首选不改写，通知各一条', () => {
  const { w, using, run } = world();
  const before = JSON.stringify([w.s.models, w.s.awenModels]);
  run(); assert.equal(w.notices.length, 0);
  w.left = { claude: 8, openai: 40, google: 80 }; run();
  assert.equal(using('task'), 'gemini-4-neon-high');
  assert.equal(using('manager'), 'gemini-4-carbon-low');
  assert.equal(w.notices.length, 1);
  assert.match(w.notices[0], /剩 8%/);
  assert.equal(JSON.stringify([w.s.models, w.s.awenModels]), before);
  w.left.claude = 20; run(40); assert.equal(using('task'), 'gemini-4-neon-high', '20% 还不换回');
  w.left.claude = 100; run(40);
  assert.equal(using('task'), 'claude-opus-5-6'); assert.equal(using('manager'), 'claude-haiku-5-5');
  assert.equal(w.notices.length, 2); assert.equal(w.s.quotaSwitch, undefined);
});

test('三家平权：首选是 Gemini / Codex 时一样换；按用户排的先后', () => {
  const g = world({ settings: { models: { lead: 'gemini-4-neon-high' } } });
  g.w.left = { claude: 70, openai: 50, google: 5 }; g.run();
  assert.equal(g.using('task'), 'claude-opus-5-6');
  const o = world({ settings: { models: { lead: 'gpt-6.3-astra' }, switching: { claude: 'ask', codex: 'ask', order: ['google', 'claude', 'openai'] } } });
  o.w.left = { claude: 90, openai: 5, google: 40 }; o.run();
  assert.equal(o.using('task'), 'gemini-4-neon-high');
});

test('不乱切：三家都不够、没有别家数据、电脑离线、额度没了', () => {
  for (const left of [{ claude: 5, openai: 20, google: 9 }, { claude: 5, openai: undefined, google: undefined }, { claude: undefined, openai: 90, google: 90 }]) {
    const { w, using, run } = world(); w.left = left; run();
    assert.equal(using('task'), 'claude-opus-5-6'); assert.equal(w.notices.length, 0);
  }
  const { w, using, run } = world();
  w.left.claude = 5; run(); const to = using('task'); assert.notEqual(to, 'claude-opus-5-6');
  w.online = false; w.left.claude = 100; run();
  assert.ok(w.s.quotaSwitch?.slots?.task, '离线：保持，不误切回');
  w.online = true; w.left.claude = undefined; run(); assert.equal(using('task'), to, '数据没了：保持');
  w.left.claude = 100; w.off.add('claude'); run(); assert.equal(using('task'), to, '额度够但 Claude 跑不了（登录失效）：不换回');
  w.off.clear(); run(); assert.equal(using('task'), 'claude-opus-5-6');
});

test('临时用的那家也快用完：换第三家；没有第三家就留着', () => {
  const { w, using, run } = world();
  w.left = { claude: 5, openai: 50, google: 80 }; run(); assert.equal(using('task'), 'gemini-4-neon-high');
  w.left.google = 6; run(); assert.equal(using('task'), 'gpt-6.3-astra');
  w.left.openai = 3; run(); assert.equal(using('task'), 'gpt-6.3-astra');
});

test('固定的不动；换了型号固定自动失效；额度不足时用户亲手选回来的不再换走，恢复过才重新参与', () => {
  const { w, hub, using, run } = world();
  hub.pin('a', ['task'], true);
  w.left.claude = 5; run();
  assert.equal(using('task'), 'claude-opus-5-6'); assert.notEqual(using('voice'), 'claude-haiku-5-5');
  hub.pin('a', ['task'], false); run(); assert.notEqual(using('task'), 'claude-opus-5-6');
  hub.pin('a', ['task'], true); assert.equal(using('task'), 'claude-opus-5-6');
  w.s = { ...w.s, models: { lead: 'claude-opus-5-5' } }; run(); assert.notEqual(using('task'), 'claude-opus-5-5');
  hub.chosen('a', ['task']); run(); assert.equal(using('task'), 'claude-opus-5-5');
  w.left.claude = 90; run(); w.left.claude = 5; run(); assert.notEqual(using('task'), 'claude-opus-5-5');
});

test('首选改了：临时型号马上失效；跟着聊天走的，聊天型号变了也算', () => {
  const { w, using, run } = world({ settings: { awenModels: { voice: 'same' } } });
  w.left.claude = 5; run(); assert.notEqual(using('voice'), 'claude-opus-5-6');
  w.s = { ...w.s, model: 'gpt-6.2-sol' };
  assert.equal(using('voice'), 'gpt-6.2-sol'); assert.equal(using('manager'), 'gpt-6.2-sol', '没有通用低档的：照旧跟聊天一样');
});

test('严谨档：先问，同意才换；不同意等恢复过再问；换回首选不用问', () => {
  const { w, hub, using, run } = world({ direct: false });
  w.left.claude = 5; run();
  assert.match(w.asks.at(-1)!, /task → /); assert.equal(using('task'), 'claude-opus-5-6');
  hub.decline('a', w.askSlots); run(); assert.equal(w.asks.at(-1), undefined);
  w.left.claude = 90; run(); w.left.claude = 5; run(); assert.ok(w.asks.at(-1));
  assert.match(hub.approve('a'), /已临时换模型/); assert.notEqual(using('task'), 'claude-opus-5-6');
  w.left.claude = 90; run(); assert.equal(using('task'), 'claude-opus-5-6');
});

test('知会合并：30 分钟内反复变化不刷屏，绕回原样的不提', () => {
  const { w, run } = world();
  for (let i = 0; i < 6; i++) { w.left.claude = i % 2 ? 90 : 5; run(4); }
  assert.equal(w.notices.length, 1);
  run(60); assert.equal(w.notices.length, 2, '最后确实换回了：补一条');
  const c = { slot: 'task' as const, before: 'a', after: 'b', kind: 'away' as const, why: '' };
  assert.deepEqual(mergeChanges([c], [{ ...c, before: 'b', after: 'a', kind: 'back' }]), []);
  assert.match(changesNotice([c, { ...c, slot: 'voice' }], s => s).detail, /task、voice：a → b/);
});

test('换了当前电脑，那台首选也不够：临时型号跟过去，不再通知；那台够用就用首选', () => {
  const { w, hub, using, run } = world();
  w.left.claude = 5; run(); const to = using('task');
  w.pc = 'pc2'; run();
  assert.equal(using('task'), to); assert.equal(hub.forTask('a', 'pc'), undefined); assert.equal(w.notices.length, 1);
  w.pc = 'pc3'; w.left.claude = 80; run(); assert.equal(using('task'), 'claude-opus-5-6');
});

test('临时用的那家登录掉了：换另一家；没有另一家、首选还剩一些就回首选', () => {
  const { w, using, run } = world();
  w.left = { claude: 5, openai: 50, google: 80 }; run(); assert.equal(using('task'), 'gemini-4-neon-high');
  w.off.add('google'); run(); assert.equal(using('task'), 'gpt-6.3-astra'); assert.equal(using('manager'), 'gpt-6-luna');
  w.off.add('openai'); run(); assert.ok(w.s.quotaSwitch?.slots?.task, '都不行：不乱动');
  w.left.claude = 20; run(); assert.equal(using('task'), 'claude-opus-5-6');
});

test('严谨档：第二次换不同意，留在已同意的那个；查不到额度时点不同意也记得住', () => {
  const { w, hub, using, run } = world({ direct: false });
  w.left = { claude: 5, openai: 50, google: 80 }; run(); hub.approve('a'); assert.equal(using('task'), 'gemini-4-neon-high');
  w.left.google = 6; run(); assert.match(w.asks.at(-1)!, /gpt-6.3-astra/);
  hub.decline('a', w.askSlots); run(); assert.equal(using('task'), 'gemini-4-neon-high'); assert.equal(w.asks.at(-1), undefined);
  const b = world({ direct: false });
  b.w.left.claude = 5; b.run(); b.w.left.claude = undefined; b.run(); assert.ok(b.w.asks.at(-1), '卡片留着');
  assert.match(b.hub.approve('a'), /查不到额度/);
  b.hub.decline('a', b.w.askSlots); b.w.left.claude = 5; b.run(); assert.equal(b.w.asks.at(-1), undefined);
});

test('剩 12% 时点“现在换回”：掉到 9% 也不再换走；只是重新设了首选的照常自动换', () => {
  const { w, hub, using, run } = world();
  w.left.claude = 5; run(); w.left.claude = 12; run(); assert.notEqual(using('task'), 'claude-opus-5-6');
  hub.chosen('a', ['task']); w.left.claude = 9; run(); assert.equal(using('task'), 'claude-opus-5-6');
  const b = world(); b.w.left.claude = 20; b.run(); b.hub.chosen('a', ['task']); b.w.left.claude = 9; b.run();
  assert.notEqual(b.using('task'), 'claude-opus-5-6');
});

test('攒着没发的知会：用户自己又改过的不再提', () => {
  const { w, hub, run } = world({ settings: { awenModels: {} } });
  w.left.claude = 5; run(); const n = w.notices.length;
  w.left.claude = 90; run(4); assert.equal(w.notices.length, n, '先攒着');
  hub.pin('a', ['task'], true); w.s = { ...w.s, models: { lead: 'gpt-6.2-sol' } }; run(40);
  assert.equal(w.notices.length, n + 1); assert.doesNotMatch(w.notices.at(-1)!, /task/);
});

test('GPT 订阅与积分独立判断，不把积分折成百分比或跨型号借用', () => {
  const u = plan({ seven_day: 100, 'five_hour_gpt-5.3-codex-spark': 100 });
  const health = (model = 'gpt-6.3-astra', now = NOW) => quotaHealth({ quotas: { openai: u } }, model, now);
  const w = u.windows[0];
  assert.equal(health().state, 'unknown');
  w.credits = { state: 'available', balance: 20 };
  assert.deepEqual(health(), { state: 'ok' });
  assert.equal(health('gpt-5.3-codex-spark').state, 'unknown');
  assert.equal(health(undefined, NOW + H).state, 'unknown');
  w.credits = { state: 'blocked', balance: 20 };
  assert.equal(health().state, 'low');
  w.credits = { state: 'empty', balance: 0 };
  assert.equal(health().state, 'low');
  w.percent = 25;
  assert.equal(health().left, 75);
  assert.equal(health().state, 'ok');
});

test('新事项双向均衡有回差，接近时回首选，旧任务和聊天配置不动', () => {
  const lead = 'gemini-4-neon-high';
  const { w, hub, run, using } = world({ settings: { models: { lead }, model: lead } });
  w.left = { claude: 100, google: 49, openai: 73 };
  run(); assert.equal(using('task'), lead);
  w.left.openai = 90;
  run(); assert.equal(using('task'), 'gpt-6.3-astra');
  assert.equal(hub.view('a').temp?.[0].preferredLeft, 49);
  assert.match(w.notices[0], /均衡/);
  assert.equal(w.s.model, lead);
  w.left.google = 79;
  run(); assert.equal(using('task'), 'gpt-6.3-astra');
  w.left.google = 80;
  run(); assert.equal(using('task'), lead);
  w.s.models!.lead = 'gpt-6.3-astra';
  w.left.openai = 55;
  run(); assert.equal(using('task'), lead);
  hub.chosen('a', ['task']);
  run(); assert.equal(using('task'), 'gpt-6.3-astra');
});

test('均衡不越过固定、未启用、未知额度、异档和拒绝', () => {
  const lead = 'gemini-4-neon-high';
  const { w, hub, run, using } = world({ settings: { models: { lead } } });
  w.left = { claude: 100, google: 49, openai: 90 };
  hub.pin('a', ['task'], true);
  run(); assert.equal(using('task'), lead);
  hub.pin('a', ['task'], false);
  w.off.add('openai');
  run(); assert.equal(using('task'), lead);
  w.off.clear();
  w.s.switching = { claude: 'ask', codex: 'auto', toCodex: 'gpt-6-luna' };
  run(); assert.equal(using('task'), lead);
  w.s.switching = undefined;
  w.left.openai = undefined;
  run(); assert.equal(using('task'), lead);
  w.left.openai = 90;
  w.direct = false;
  run(); assert.deepEqual(w.askSlots, ['task']);
  hub.decline('a', ['task']);
  w.direct = true;
  run(); assert.equal(using('task'), lead);
});
