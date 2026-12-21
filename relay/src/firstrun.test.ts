// 新用户第一次用：聊天式报到（firstrun.ts）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FirstRun, parseName, parseShip, readyMsg, shipMsg, SHIP_AUTO_RULE, type SharedPick, type SupMsg } from './firstrun';
import { SHIP_ASK_RULE } from './awendefaults';

function setup(o: { isNew?: boolean; machines?: { name: string; projects: string[] }[]; own?: string[] | null; shared?: SharedPick[] } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-'));
  const log = { posts: [] as SupMsg[], voices: [] as SupMsg[], mem: '', ship: undefined as boolean | undefined, finished: 0 };
  let ms = o.machines ?? [];
  let own: string[] | null = o.own === undefined ? ['Claude'] : o.own;
  const d = {
    models: () => own,
    shared: () => o.shared ?? [],
    dataDir,
    isNew: () => o.isNew ?? true,
    username: () => 'zaicheng',
    machines: () => ms,
    memText: () => log.mem,
    memSet: (_: string, t: string) => { log.mem = t; },
    setShipAsk: (_: string, on: boolean) => { log.ship = on; },
    post: (_: string, b: SupMsg) => { log.posts.push(b); },
    voice: (_: string, b: SupMsg) => { log.voices.push(b); },
    finish: () => { log.finished++; },
    readyDelayMs: 5,
  };
  return { fr: new FirstRun(d), log, d, setMachines: (x: typeof ms) => { ms = x; }, setOwn: (x: string[] | null) => { own = x; } };
}

test('parseName：短的称呼认，长句 / 在交代事情的不认', () => {
  assert.deepEqual(parseName('叫我在成'), { name: '在成' });
  assert.deepEqual(parseName('老刘吧'), { name: '老刘' });
  assert.deepEqual(parseName('你就叫我小刘就行。'), { name: '小刘' });
  assert.deepEqual(parseName('随便叫'), { name: '' });
  assert.equal(parseName('帮我看看 errand 这周改了啥'), null);
  assert.equal(parseName('今天还有啥没弄完？'), null);
  assert.equal(parseName(''), null);
});

test('parseShip：按钮和常见说法', () => {
  assert.equal(parseShip('先问我'), 'ask');
  assert.equal(parseShip('测试过了直接上'), 'auto');
  assert.equal(parseShip('要问'), 'ask');
  assert.equal(parseShip('不用问，直接上'), 'auto');
  assert.equal(parseShip('好'), 'ask');
  assert.equal(parseShip('帮我把登录页的按钮颜色改成绿色，然后部署一下'), null);
});

test('新账号：报到 → 称呼记进规矩 → 上线前先问 → 接电脑卡片', () => {
  const { fr, log } = setup();
  assert.equal(fr.start('a'), true);
  assert.equal(fr.start('a'), false, '发过不再发');
  assert.match(log.posts[0].text, /我怎么称呼你/);
  assert.deepEqual(log.posts[0].options?.map((x) => x.label), ['叫我zaicheng', '随便叫']);
  assert.equal(fr.onUser('a', '叫我在成'), 'handled');
  assert.match(log.mem, /叫我在成就行。/);
  assert.equal(log.posts[1].firstRun?.rule, '叫我在成就行。');
  assert.deepEqual(log.posts[1].options?.map((x) => x.label), ['先问我', '测试过了直接上']);
  assert.equal(fr.onUser('a', '先问我'), 'handled');
  assert.equal(log.ship, true);
  assert.ok(log.mem.includes(SHIP_ASK_RULE));
  assert.equal(log.posts[2].firstRun?.pair, true);
  assert.equal(fr.step('a'), 'pair');
  assert.equal(fr.onUser('a', '随便说一句'), 'pass', '到了接电脑这步就照常交给 Awen');
});

test('选“直接上”：shipAsk 关、写自己的规矩', () => {
  const { fr, log } = setup();
  fr.start('a');
  fr.onUser('a', '随便叫');
  assert.match(log.mem, /不用特意称呼我/);
  fr.onUser('a', '测试过了直接上');
  assert.equal(log.ship, false);
  assert.ok(log.mem.includes(SHIP_AUTO_RULE));
});

test('答非所问：不再追问，引到接电脑，这句留给电脑接上后的 Awen', () => {
  const { fr, log } = setup();
  fr.start('a');
  assert.equal(fr.onUser('a', '帮我看看 errand 这周都改了啥，列个三五条'), 'keep');
  assert.equal(log.posts.at(-1)?.firstRun?.pair, true);
  assert.equal(fr.step('a'), 'pair');
  assert.equal(log.ship, undefined, '没回答就不动 shipAsk');
});

test('电脑接上：交给 Awen 说“接上了”，附只看不改的小事，清掉 needsSetup；只说一次', async () => {
  const { fr, log } = setup();
  fr.start('a');
  fr.onUser('a', '叫我在成');
  fr.onUser('a', '先问我');
  fr.machineReady('a', 'MacBook Pro', [{ name: 'errand' }, { name: 'MyGame' }]);
  fr.machineReady('a', 'MacBook Pro', [{ name: 'errand' }, { name: 'MyGame' }]);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(log.voices.length, 1);
  assert.match(log.voices[0].text, /MacBook Pro 接上了.*errand、MyGame/);
  assert.deepEqual(log.voices[0].options?.map((x) => x.label), ['看看 errand 这周都改了啥']);
  assert.equal(log.finished, 1);
  assert.equal(fr.step('a'), 'done');
  fr.machineReady('a', 'MacBook Pro', [{ name: 'errand' }]);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(log.voices.length, 1, '走完了不再说');
});

test('先在电脑上配好才打开网页：答完第二个问题就直接交给 Awen', () => {
  const { fr, log } = setup({ machines: [{ name: 'Win 台式机', projects: ['builda-workflow'] }] });
  fr.start('a');
  fr.machineReady('a', 'Win 台式机', [{ name: 'builda-workflow' }]); // 还在问称呼：先不说
  assert.equal(log.voices.length, 0);
  fr.onUser('a', '叫我老刘');
  fr.onUser('a', '先问我');
  assert.equal(log.posts.at(-1)?.firstRun?.pair, undefined, '有电脑了不再给接电脑卡片');
  assert.equal(log.voices.length, 1);
  assert.match(log.voices[0].text, /Win 台式机 接上了/);
  assert.equal(fr.step('a'), 'done');
});

test('老账号不走；状态存盘，重启后接着走', () => {
  const old = setup({ isNew: false });
  assert.equal(old.fr.start('a'), false);
  assert.equal(old.fr.onUser('a', '叫我在成'), 'pass');
  const { fr, d } = setup();
  fr.start('a');
  fr.onUser('a', '叫我在成');
  const again = new FirstRun(d);
  assert.equal(again.step('a'), 'ship');
  assert.equal(again.start('a'), false);
});

// ---------- 模型三家平权 + 共享订阅（方案 A，docs/onboard-models-plan.md 第二节） ----------
const LIU: SharedPick = { id: 'o1', owner: '刘玉辰', model: 'claude-opus-5-5', machine: 'MacBook Air' };

test('有人共享给你：“记下了”那句提一下谁共享了什么；对方用不了的不提', () => {
  assert.match(shipMsg('r', false, [LIU, { ...LIU, id: 'o2', model: 'claude-sonnet-5-5' }]).text, /刘玉辰\*\*已经把他 MacBook Air 上的 claude-opus-5-5、claude-sonnet-5-5 共享给你了/);
  assert.doesNotMatch(shipMsg('r', false, [{ ...LIU, problem: '对方电脑不在线' }]).text, /共享给你/);
  assert.doesNotMatch(shipMsg('r', false).text, /共享给你/);
});

test('电脑接上 · 自己接好了：交给 Awen 说，写清用哪几家、额度用完换另一家', () => {
  const m = readyMsg('MacBook Pro', ['errand'], ['Claude', 'ChatGPT']);
  assert.equal(m.awen, true);
  assert.match(m.text, /\*\*Claude\*\*、\*\*ChatGPT\*\* 都接好了.*一家额度用完换另一家/);
  assert.deepEqual(m.options?.map((x) => x.label), ['看看 errand 这周都改了啥']);
  assert.equal(m.firstRun?.models, undefined);
});

test('电脑接上 · 只有别人共享的：照原话发（Awen 回不了话），按钮直接开协作事项', () => {
  const { fr, log } = setup({ machines: [], own: [], shared: [LIU] });
  fr.start('a');
  fr.onUser('a', '叫我在成');
  fr.onUser('a', '先问我');
  assert.match(log.posts[2].text, /刘玉辰\*\*已经把/);
  fr.machineReady('a', 'MacBook Pro', [{ name: 'errand' }]);
  return new Promise<void>((r) => setTimeout(r, 30)).then(() => {
    assert.equal(log.voices.length, 0, '不交给 Awen');
    const m = log.posts.at(-1)!;
    assert.match(m.text, /先用 \*\*刘玉辰 共享的 claude-opus-5-5\*\* 干活/);
    assert.deepEqual(m.options, [{ label: '用 刘玉辰 的 claude-opus-5-5 开个事项', href: '#/t/new/peer/o1' }, { label: '接我自己的会员', href: '#/settings/models' }]);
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
  fr.onUser('a', '叫我在成');
  fr.onUser('a', '先问我');
  fr.machineReady('a', 'MacBook Pro', [{ name: 'errand' }]);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.voices.length + log.posts.length, 3, '还在等');
  setOwn(['Gemini']);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.voices.length, 1);
  assert.match(log.voices[0].text, /\*\*Gemini\*\* 接好了/);
});

test('老电脑端不报接了哪几家：照以前交给 Awen 说，不误判成“还没有”', () => {
  const m = readyMsg('MacBook Pro', ['errand'], 'unknown');
  assert.equal(m.awen, true);
  assert.deepEqual(m.options?.map((x) => x.label), ['看看 errand 这周都改了啥']);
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
