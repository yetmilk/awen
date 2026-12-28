// 认用户放行切分支的话：npx tsx --test src/switchok.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOwnReply, switchApproval } from './switchok';

const card = (title: string, choice: string) => `（待你处理）「${title}」：${choice}`;
const T492 = '切主目录的命令被自动规则拦了。你想自己在终端切，还是放行这一次让事项 AI 切？';

test('放行的认得出来，带上卡片标题', () => {
  assert.equal(switchApproval(card(T492, '放行这一次，让事项 AI 切')), `${T492}\n放行这一次，让事项 AI 切`);
  for (const [t, q] of [
    [card('放行在 /x/errand 切到 main 分支？', '放行这一次')], [card('允许把主目录切回 main 吗', '可以')],
    ['放行'], ['放行这一次'], ['放行主目录切分支，不用再问我'], ['切回 main 吧'], ['可以，你直接切', '主目录要切回 main，行不行'], ['放行吧', '要不要放行 git switch main？'],
    ...['切吧', '好，切吧', '没问题', 'OK', '可以的', '可以啊', '行吧', '可以，继续', '放行，不过不要动别的文件', '可以切，别忘了先拉最新', '放行，特别着急'].map((x) => [card('放行在 /x/errand 切到 main 分支？', x)]),
  ]) assert.ok(switchApproval(t, q), t);
});

test('拒绝、反问、别的事、说不清的都不算', () => {
  for (const [t, q] of [
    [card(T492, '我自己在终端切')], [card(T492, '可以')], [card(T492, '用户说不用了。')], [card('放行在 /x 切到 main 分支？', '不切')],
    ['（待你处理）「放行切到 main 分支？」过期了，用户没赶上。要用的时候再发起一次。'],
    ['先别放行切分支'], ['为什么切主目录要放行？'], ['不同意切分支'], ['切好了'], ['继续'],
    [card('允许发版到全量？', '放行')], ['放行', '要不要发到全量？'], [card('切换 Claude 账号', '允许')], ['一切都可以，放行发版'],
    ['切回 main 之前先问我'], ['等我同意后再切主目录'], ['先让我看看 diff 再切到 main'], ['谁让你切主目录的'], ['没有我允许禁止切主目录'],
    ['放行切主目录\n算了，别切分支了'], ['放行切主目录，先别'], ['可以', '下一步先重构登录页吗'],
  ]) assert.equal(switchApproval(t, q), undefined, t);
});

test('只认用户本人的来源', () => {
  for (const s of [undefined, 'user', 'ask-answer', 'supervisor-button'] as const) assert.ok(isOwnReply(s));
  for (const s of ['supervisor', 'secretary', 'delegate', 'share', 'wait-wake', 'user-confirmed'] as const) assert.ok(!isOwnReply(s));
});
