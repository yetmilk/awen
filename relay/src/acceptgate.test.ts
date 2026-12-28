// 等你验收：npx tsx --test src/acceptgate.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import test from 'node:test';
import { ACCEPT_PASS, ACCEPT_REDO, acceptNeed, acceptNeedThisTask, acceptReply, gateText, mediaPaths, missingMediaText, selectAcceptMedia } from './acceptgate';
import type { DeliverItem } from '../../shared/protocol';

test('#247 的项目规矩：录实机视频给用户看 → 要你看视频验收', () => {
  const rules = '# 通用\n- 先说结论\n# 项目：MyGame\n- 这个项目以后所有修复和功能的验收，都要录实机视频给用户看效果（只管验收方式，不因此扩展到部署上线）（12-17）';
  const n = acceptNeed([rules]);
  assert.equal(n?.kind, 'video');
  assert.match(n!.basis, /录实机视频给用户看/);
});

test('各种说法', () => {
  assert.equal(acceptNeed(['验收标准是我要看视频'])?.kind, 'video');
  assert.equal(acceptNeed(['做完截图给我看'])?.kind, 'image');
  assert.equal(acceptNeed(['验收要我亲自试玩一下'])?.kind, 'play');
  assert.equal(acceptNeed(['等我确认了再结束'])?.kind, 'check');
  assert.equal(acceptNeed(['验收由我来确认'])?.kind, 'check');
});

test('不相干 / 明说不用的不算', () => {
  assert.equal(acceptNeed(['默认终点：上线', '上线指：合进 main，用 deploy/deploy.sh 部署，核对线上版本']), undefined);
  assert.equal(acceptNeed(['这次验收不用给我看视频']), undefined);
  assert.equal(acceptNeed(['修好视频播放的 bug']), undefined);
  assert.equal(acceptNeed(['UI 测试会把截图存到 out/']), undefined);
  assert.equal(acceptNeed([undefined, '']), undefined);
});

test('你的回答：通过 / 要改 / 别的', () => {
  for (const t of [ACCEPT_PASS, '通过', '看过了，没问题', '可以', 'OK', '没问题，谢谢', '视频看了 挺好']) assert.equal(acceptReply(t), 'pass', t);
  for (const t of [ACCEPT_REDO, '要改', '有问题', '不对']) assert.equal(acceptReply(t), 'redo', t);
  for (const t of ['剑技第二段还是会放出来', '可以吗？', '谢谢', '不可以', '可以，但是速度太快了，再改慢一点']) assert.equal(acceptReply(t), 'other', t);
});

test('从汇报里找视频路径', () => {
  assert.deepEqual(mediaPaths('前后对比视频已交付：`.uloop/outputs/Videos/剑技尸体修复_前后对比.mp4`', 'video'), ['.uloop/outputs/Videos/剑技尸体修复_前后对比.mp4']);
  assert.deepEqual(mediaPaths('录屏在 out/demo.webm 里，截图 out/a.png', 'video'), ['out/demo.webm']);
  assert.deepEqual(mediaPaths('看 https://x.com/a.mp4', 'video'), []);
});

test('提醒的文字', () => {
  const g = gateText({ kind: 'video', title: '修剑技', summary: '已修好并合进主分支', hasMedia: true, basis: '录实机视频给用户看效果' });
  assert.match(g.text, /请看下面的验收视频/);
  assert.match(g.text, /验收通过/);
  assert.match(g.title, /等你看验收视频/);
  assert.match(gateText({ kind: 'video', title: 'x', summary: 'y', hasMedia: false, basis: 'z' }).question, /没交上验收视频/);
  assert.match(missingMediaText('video', 'z'), /deliverables/);
});

test('事项里的话：只认明确说这一次的，讨论别的项目 / 以后的都不算', () => {
  // 2026-12-17 Awen 自己的这个事项：标题和讨论里提到看视频验收，说的是 MyGame 的规矩，不是这个事项要看视频
  assert.equal(acceptNeedThisTask(['要我看视频验收时先提醒我、等我确认再结束']), undefined);
  assert.equal(acceptNeedThisTask(['我是想要看那个最后的视频，我要看验收视频，他应该提醒我看验收视频吗？而且我给这个是这个项目的验收标准，是我要看视频。']), undefined);
  assert.equal(acceptNeedThisTask(['以后所有修复的验收都要录视频给我看']), undefined);
  assert.equal(acceptNeedThisTask(['这次验收要录个视频给我看'])?.kind, 'video');
  assert.equal(acceptNeedThisTask(['这个事项做完截图给我看'])?.kind, 'image');
});

test('Awen 的判断：要 / 不要 / 答不上来', async () => {
  const { parseAcceptJudge, mayNeedAccept } = await import('./acceptgate');
  assert.deepEqual(parseAcceptJudge('{"need":true,"kind":"video","basis":"做完发个录屏我瞧瞧再算完"}'), { kind: 'video', basis: '做完发个录屏我瞧瞧再算完' });
  assert.equal(parseAcceptJudge('好的：{"need":false,"reason":"说的是别的项目"}'), null);
  assert.equal(parseAcceptJudge('{"need":true,"kind":"什么"}')?.kind, 'check');
  assert.equal(parseAcceptJudge(''), undefined);
  assert.equal(parseAcceptJudge('{"action":"none"}'), undefined);
  assert.equal(mayNeedAccept('默认终点：上线'), false);
  assert.equal(mayNeedAccept('做完发个录屏我瞧瞧'), true);
});

test('selectAcceptMedia：多视频 + 补交截图不吞核心视频，按 id 去重，超上限优先保视频', () => {
  const mk = (id: string, kind: 'video' | 'image' | 'html'): DeliverItem => ({ id, kind, name: `${id}.${kind === 'video' ? 'mp4' : kind === 'image' ? 'png' : 'html'}` });
  // #653 场景：5 个视频 + 1 个清单 HTML + 补交 2 张截图 → check 保留全部 7 件且视频在前，HTML 不混入
  const batch = [mk('v1', 'video'), mk('v2', 'video'), mk('v3', 'video'), mk('v4', 'video'), mk('v5', 'video'), mk('h1', 'html'), mk('i1', 'image'), mk('i2', 'image')];
  assert.deepEqual(selectAcceptMedia(batch, 'check').map((x) => x.id), ['v1', 'v2', 'v3', 'v4', 'v5', 'i1', 'i2']);
  assert.deepEqual(selectAcceptMedia(batch, 'video').map((x) => x.id), ['v1', 'v2', 'v3', 'v4', 'v5']);
  assert.deepEqual(selectAcceptMedia(batch, 'image').map((x) => x.id), ['i1', 'i2']);

  // 先交截图再交视频再补截图：视频排在前面，且按 id 去重不占重复名额
  const mixed = [mk('i0', 'image'), mk('v1', 'video'), mk('v1', 'video'), mk('v2', 'video'), mk('i1', 'image')];
  assert.deepEqual(selectAcceptMedia(mixed, 'check').map((x) => x.id), ['v1', 'v2', 'i0', 'i1']);

  // 超上限时补交再多截图也不能把同轮核心视频顶掉
  const manyImgs = Array.from({ length: 10 }, (_, i) => mk(`img${i}`, 'image'));
  const capped = selectAcceptMedia([mk('v1', 'video'), mk('v2', 'video'), mk('v3', 'video'), mk('v4', 'video'), mk('v5', 'video'), ...manyImgs], 'check', 7);
  assert.deepEqual(capped.map((x) => x.id), ['v1', 'v2', 'v3', 'v4', 'v5', 'img8', 'img9']);
});
