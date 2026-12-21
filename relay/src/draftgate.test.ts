import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionEvent } from '../../shared/protocol';
import { DRAFT_GO, draftOptions, draftPick, draftsOfRound, draftText, isImplement } from './draftgate';
import { implMarker } from './artifacts';

const ev = (seq: number, body: Record<string, unknown>) => ({ seq, ts: seq, ...body }) as unknown as SessionEvent;
const html = (id: string, version: number, title: string) => ({ kind: 'html', id, version, title, name: `out/${title}.html` });

test('这一轮的交互稿：只看最后一条消息之后交的，同一份取最新版，图片视频不算', () => {
  const evs = [
    ev(1, { kind: 'deliver', items: [html('aaaaaaaa1', 1, '旧稿')] }),
    ev(2, { kind: 'user', text: '改一下' }),
    ev(3, { kind: 'deliver', items: [html('bbbbbbbb1', 1, '方案A'), { kind: 'image', id: 'x', name: 'a.png' }] }),
    ev(4, { kind: 'deliver', items: [html('bbbbbbbb1', 2, '方案A'), html('cccccccc1', 1, '方案B')] }),
  ];
  assert.deepEqual(draftsOfRound(evs), [{ id: 'bbbbbbbb1', v: 2, title: '方案A' }, { id: 'cccccccc1', v: 1, title: '方案B' }]);
  assert.deepEqual(draftsOfRound([...evs, ev(5, { kind: 'user', text: '好' })]), [], '你说过话之后没交新稿：不是出稿的一轮');
  assert.deepEqual(draftsOfRound([ev(1, { kind: 'deliver', items: [{ kind: 'video', id: 'v', name: 'a.mp4' }] })]), []);
});

test('定稿按钮和你的回答：一份稿“按这版实现”/“可以”都算定这一版；几份稿要点明哪份', () => {
  const one = [{ id: 'a', v: 3, title: '宣传页' }];
  const two = [{ id: 'a', v: 1, title: '方案A' }, { id: 'b', v: 1, title: '一个特别特别长的方案标题' }];
  assert.deepEqual(draftOptions(one), [DRAFT_GO, '要改，我来说']);
  assert.deepEqual(draftOptions(two), ['按「方案A」实现', '按「一个特别特别长的方案…」实现', '要改，我来说']);
  assert.equal(draftPick(DRAFT_GO, one), 0);
  assert.equal(draftPick('可以', one, true), 0, '回“可以 / 验收通过”= 定这一版');
  assert.equal(draftPick('就这版', one), 0);
  assert.equal(draftPick('要改，我来说', one), -1);
  assert.equal(draftPick('标题再大一点', one), -1);
  assert.equal(draftPick('按「一个特别特别长的方案…」实现', two), 1);
  assert.equal(draftPick('可以', two, true), -1, '几份稿时“可以”不知道是哪份');
  assert.equal(draftPick(DRAFT_GO, two), -1);
  assert.match(draftText(two, '出了两套', '要我看'), /出了 2 份稿（「方案A」v1、「一个特别特别长的方案标题」v1），挑一份，等你定稿/);
  assert.ok(!/验收通过/.test(draftText(one, 'x', 'y')));
});

test('认得出“按这版实现”的消息（带 implMarker），普通消息不算', () => {
  assert.ok(isImplement('请按交互稿「宣传页」v2 实现……\n' + implMarker('abcdef1234', 2, 0)));
  assert.ok(!isImplement('按这版实现'));
  assert.ok(!isImplement('[[交互稿实现 abc/1/0]] 后面还有字'));
});
