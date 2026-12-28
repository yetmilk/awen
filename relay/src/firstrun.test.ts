// 新用户第一次用：聊天式报到（firstrun.ts）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FirstRun, FIRST_WAIT_MS, firstNote, openingMsg, readyMsg, type SharedPick, type SupMsg } from './firstrun';
import { SHIP_ASK_RULE } from './awendefaults';

function setup(o: { isNew?: boolean; machines?: { name: string; projects: string[] }[]; own?: string[] | null; shared?: SharedPick[]; canReply?: boolean } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-'));
  const log = { posts: [] as SupMsg[], wakes: [] as string[], mem: '', ship: undefined as boolean | undefined, finished: 0, spoke: false };
  let ms = o.machines ?? [];
  let own: string[] | null = o.own === undefined ? ['Claude'] : o.own;
  const d = {
    models: () => own,
    shared: () => o.shared ?? [],
    dataDir,
    isNew: () => o.isNew ?? true,
    machines: () => ms,
    memText: () => log.mem,
    memSet: (_: string, t: string) => { log.mem = t; },
    setShipAsk: (_: string, on: boolean) => { log.ship = on; },
    post: (_: string, b: SupMsg) => { log.posts.push(b); },
    wake: (_: string, note: string) => { log.wakes.push(note); },
    spoke: () => log.spoke,
    canReply: () => !!o.canReply,
    finish: () => { log.finished++; },
    readyDelayMs: 5,
  };
  return { fr: new FirstRun(d), log, d, setMachines: (x: typeof ms) => { ms = x; }, setOwn: (x: string[] | null) => { own = x; } };
}
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('开场不问问题：说能帮什么 + 接电脑卡片；上线前先问是默认，写进规矩', () => {
  const { fr, log } = setup();
  assert.equal(fr.start('a'), true);
  assert.equal(fr.start('a'), false, '发过不再发');
  assert.equal(log.posts.length, 1);
  assert.equal(log.posts[0].firstRun?.pair, true);
  assert.equal(log.posts[0].options, undefined);
  assert.doesNotMatch(log.posts[0].text, /[？?]|怎么称呼|事项|执行 AI/);
  assert.equal(log.ship, true);
  assert.ok(log.mem.includes(SHIP_ASK_RULE));
});

test('接电脑前说什么都留着：不当称呼、不写规矩，电脑接上后交给 Awen', async () => {
  const { fr, log } = setup();
  fr.start('a');
  const mem = log.mem;
  assert.equal(fr.onUser('a', '你有啥用'), 'keep');
  assert.match(log.posts.at(-1)!.text, /留着了.*第一件就回你/);
  assert.equal(fr.onUser('a', '不是，我是问你能干什么'), 'keep');
  assert.equal(log.posts.at(-1)!.text, '也留着了。');
  assert.equal(log.mem, mem, '规矩一个字没动');
  fr.machineReady('a', 'MacBook Pro', [{ name: '普通对话', chat: true }, { name: '官网改版' }]);
  fr.machineReady('a', 'MacBook Pro', [{ name: '普通对话', chat: true }, { name: '官网改版' }]);
  await wait();
  assert.equal(log.wakes.length, 1, '只叫醒一次');
  assert.match(log.wakes[0], /「你有啥用」、「不是，我是问你能干什么」/);
  assert.match(log.wakes[0], /官网改版/);
  assert.doesNotMatch(log.wakes[0] + log.posts.at(-1)!.text, /普通对话/);
  assert.equal(log.finished, 1);
  assert.equal(fr.step('a'), 'done');
  assert.equal(fr.onUser('a', '好'), 'pass');
});

test('她开口了就不发模板；一直没开口才照模板发一次', async () => {
  const a = setup();
  a.fr.start('a'); a.fr.machineReady('a', 'M', [{ name: '官网改版' }]); await wait();
  const n = a.log.posts.length;
  a.fr.tick(); assert.equal(a.log.posts.length, n, '还没到时间');
  a.log.spoke = true; a.fr.tick(Date.now() + FIRST_WAIT_MS + 1); assert.equal(a.log.posts.length, n);
  const b = setup();
  b.fr.start('a'); b.fr.machineReady('a', 'M', [{ name: '官网改版' }]); await wait();
  b.fr.tick(Date.now() + FIRST_WAIT_MS + 1); b.fr.tick(Date.now() + FIRST_WAIT_MS * 3);
  assert.equal(b.log.posts.length, n + 1);
  assert.deepEqual(b.log.posts.at(-1)!.options?.map((x) => x.label), ['看看 官网改版 哪里能改进']);
});

test('先在电脑上配好才打开网页：开场后直接叫醒 Awen，不给接电脑卡片', () => {
  const { fr, log } = setup({ machines: [{ name: 'Win 台式机', projects: ['订单系统'] }] });
  fr.start('a');
  assert.equal(log.posts[0].firstRun?.pair, undefined);
  assert.equal(log.wakes.length, 1);
  assert.equal(fr.step('a'), 'done');
});

test('有人共享型号、没接电脑也能回：照常交给 Awen', () => {
  const { fr, log } = setup({ canReply: true });
  fr.start('a');
  assert.equal(fr.onUser('a', '你有啥用'), 'pass');
  assert.equal(log.posts.length, 1);
});

test('老账号不走；老版本停在问称呼 / 问上线的，当成等接电脑', () => {
  const old = setup({ isNew: false });
  assert.equal(old.fr.start('a'), false);
  assert.equal(old.fr.onUser('a', '叫我小明'), 'pass');
  const { d } = setup();
  fs.writeFileSync(path.join(d.dataDir, 'firstrun.json'), JSON.stringify({ a: { step: 'name', at: 1 }, b: { step: 'ship', at: 1 } }));
  const again = new FirstRun(d);
  assert.equal(again.step('a'), 'pair');
  assert.equal(again.step('b'), 'pair');
  assert.equal(again.onUser('a', '帮我看看'), 'keep');
});

test('一家模型都没接：给接模型卡，接好了再叫醒 Awen，之前说的话还在', async () => {
  const { fr, log, setOwn } = setup({ own: [] });
  fr.start('a');
  fr.onUser('a', '帮我改个价');
  fr.machineReady('a', 'M', [{ name: '官网改版' }]);
  await wait();
  assert.equal(log.posts.at(-1)!.firstRun?.models, true);
  assert.equal(fr.step('a'), 'models');
  assert.equal(fr.onUser('a', '还有电话'), 'keep');
  fr.tick(); assert.equal(log.wakes.length, 0);
  setOwn(['ChatGPT']); fr.tick(); fr.tick();
  assert.equal(log.wakes.length, 1);
  assert.match(log.wakes[0], /「帮我改个价」、「还有电话」/);
});

test('叫醒她时没有项目也说清楚', () => { assert.match(firstNote('M', [], []), /还没有项目/); });

// ---------- 模型三家平权 + 共享订阅（方案 A，docs/onboard-models-plan.md 第二节） ----------
const LIU: SharedPick = { id: 'o1', owner: '林小雨', model: 'claude-opus-5-5', machine: 'MacBook Air' };

test('有人共享给你：开场提一下谁共享了什么；对方用不了的不提', () => {
  assert.match(openingMsg(false, [LIU, { ...LIU, id: 'o2', model: 'claude-sonnet-5-5' }]).text, /林小雨\*\*已经把他 MacBook Air 上的 claude-opus-5-5、claude-sonnet-5-5 共享给你了/);
  assert.doesNotMatch(openingMsg(false, [{ ...LIU, problem: '对方电脑不在线' }]).text, /共享给你/);
});

test('电脑接上 · 自己接好了：交给 Awen 说，写清用哪几家、额度用完换另一家', () => {
  const m = readyMsg('MacBook Pro', ['errand'], ['Claude', 'ChatGPT']);
  assert.equal(m.awen, true);
  assert.match(m.text, /\*\*Claude\*\*、\*\*ChatGPT\*\* 都接好了.*一家额度用完换另一家/);
  assert.deepEqual(m.options?.map((x) => x.label), ['看看 errand 哪里能改进']);
  assert.equal(m.firstRun?.models, undefined);
});

test('电脑接上 · 只有别人共享的：照原话发（Awen 回不了话），按钮直接开协作事项', () => {
  const { fr, log } = setup({ machines: [], own: [], shared: [LIU] });
  fr.start('a');
  assert.match(log.posts[0].text, /林小雨\*\*已经把/);
  fr.machineReady('a', 'MacBook Pro', [{ name: 'errand' }]);
  return new Promise<void>((r) => setTimeout(r, 30)).then(() => {
    assert.equal(log.wakes.length, 0, '不交给 Awen');
    const m = log.posts.at(-1)!;
    assert.match(m.text, /先用 \*\*林小雨 共享的 claude-opus-5-5\*\* 干活/);
    assert.deepEqual(m.options, [{ label: '用 林小雨 的 claude-opus-5-5 开个事项', href: '#/t/new/peer/o1' }, { label: '接我自己的会员', href: '#/settings/models' }]);
    assert.equal(log.finished, 1);
  });
});

test('电脑接上 · 还没有：照原话发，带“接一家模型”卡，三家都提到、能先不接', () => {
  const m = readyMsg('MacBook Pro', ['errand'], [], [{ ...LIU, problem: '对方电脑不在线' }]);
  assert.equal(m.awen, false);
  assert.equal(m.firstRun?.models, true);
  assert.match(m.text, /Claude、ChatGPT、Gemini 接任一家就行/);
  assert.match(m.text, /先不接也行/);
  assert.doesNotMatch(m.text, /会失败/);
});

test('电脑刚连上还没报接了哪几家：等报上来再说，不误判成“还没有”', async () => {
  const { fr, log, setOwn } = setup({ machines: [], own: null });
  fr.start('a');
  fr.machineReady('a', 'MacBook Pro', [{ name: 'errand' }]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.wakes.length + log.posts.length, 1, '还在等');
  setOwn(['Gemini']);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.wakes.length, 1);
});

test('老电脑端不报接了哪几家：照以前交给 Awen 说，不误判成“还没有”', () => {
  const m = readyMsg('MacBook Pro', ['errand'], 'unknown');
  assert.equal(m.awen, true);
  assert.deepEqual(m.options?.map((x) => x.label), ['看看 errand 哪里能改进']);
  assert.doesNotMatch(m.text, /接好了|还差一步/);
});

test('ownModelsOf：Claude 要有登录好的账号才算；没报全就等；全是老电脑端才是 unknown', async () => {
  const { ownModelsOf } = await import('./firstrun');
  const c = (ready: boolean) => ({ id: 'claude', label: 'Claude', ready });
  assert.equal(ownModelsOf([]), null, '没有在线电脑：等');
  assert.equal(ownModelsOf([{ providers: false }]), 'unknown');
  assert.equal(ownModelsOf([{ providers: true }]), null, '还没报 providers：等');
  assert.equal(ownModelsOf([{ providers: true, reported: [c(true)] }]), null, 'Claude 账号状态还没报：等');
  assert.deepEqual(ownModelsOf([{ providers: true, reported: [c(true)], claude: { profiles: [{}] } }]), [], '账号还没查过登录：不算接好');
  assert.deepEqual(ownModelsOf([{ providers: true, reported: [c(true)], claude: { profiles: [{ auth: 'signed_in' }] } }]), ['Claude']);
  assert.deepEqual(ownModelsOf([{ providers: true, reported: [c(false), { id: 'openai', label: 'x', ready: true }], claude: { profiles: [] } }]), ['ChatGPT']);
  assert.equal(ownModelsOf([{ providers: true, reported: [], claude: { profiles: [] } }, { providers: false }]), 'unknown', '新的没有、还有老电脑端：不下结论');
});
