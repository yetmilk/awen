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

test('清单 / 报告 / 与视频同轮交付的普通 HTML 不算待定稿交互稿', () => {
  // 5 个视频 + 1 个视频清单 index.html（#653 场景）
  const vids = [1, 2, 3, 4, 5].map((i) => ({ kind: 'video', id: `v${i}`, name: `out/v${i}.mp4` }));
  const idx = { kind: 'html', id: 'idx1', version: 1, title: '视频清单', name: 'out/index.html' };
  assert.deepEqual(draftsOfRound([ev(1, { kind: 'deliver', items: [...vids, idx] })]), []);

  // 即使标题中性（不含“清单”），与视频同轮交付的普通 HTML 也不误触发定稿
  const neutral = { kind: 'html', id: 'idx2', version: 1, title: '狼王动捕对比', name: 'out/index.html' };
  assert.deepEqual(draftsOfRound([ev(1, { kind: 'deliver', items: [...vids, neutral] })]), []);

  // 单独交付的测试报告 / 验收清单也不触发定稿
  assert.deepEqual(draftsOfRound([ev(1, { kind: 'deliver', items: [{ kind: 'html', id: 'r1', version: 1, title: '验收报告', name: 'out/report.html' }] })]), []);

  // 明确标明“交互稿”的仍然算待定稿
  const realDraft = { kind: 'html', id: 'd1', version: 1, title: '登录页交互稿', name: 'out/login.html' };
  assert.deepEqual(draftsOfRound([ev(1, { kind: 'deliver', items: [...vids, realDraft] })]), [{ id: 'd1', v: 1, title: '登录页交互稿' }]);
});
