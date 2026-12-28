import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rememberReply, rememberRequest, settleRemember } from './rememberwait';

test('relay 拒了：工具结果是错误，要工人如实说没记上，不能说已记下', async () => {
  const { reqId, result } = rememberRequest(1000);
  settleRemember({ reqId, ok: false, text: '没记进规矩：用户的话像是这一次的安排' });
  const r = rememberReply(await result, '这个项目', '验收要录视频');
  assert.equal(r.isError, true);
  assert.match(r.text, /没记进规矩/);
  assert.match(r.text, /不能说已记下/); assert.match(r.text, /不要请用户补话/);
  assert.doesNotMatch(r.text, /回复里带一行“已记进/);
});

test('relay 记下了：才让工人说已记进', async () => {
  const { reqId, result } = rememberRequest(1000);
  settleRemember({ reqId, ok: true, text: '记下了（项目 MyGame）：验收要录视频（12-17）' });
  const r = rememberReply(await result, '这个项目', '验收要录视频');
  assert.ok(!r.isError);
  assert.match(r.text, /已记进 Awen 的规矩（这个项目）：验收要录视频/);
});

test('等不到结果（旧版 relay）：不让说已记下', async () => {
  const { result } = rememberRequest(20);
  const r = rememberReply(await result, '这个项目', '验收要录视频');
  assert.match(r.text, /不要说“已记下”/);
});

test('已经有的、交给 Awen 核对的：都不向用户提、不让用户补话', async () => {
  for (const [state, re] of [['known', /已记过/], ['awen', /由 Awen 定/]] as const) {
    const { reqId, result } = rememberRequest(1000);
    settleRemember({ reqId, ok: true, held: true, state, text: '那条原文' });
    const r = rememberReply(await result, '这个项目', '验收要录视频');
    assert.ok(!r.isError);
    assert.match(r.text, re); assert.match(r.text, /那条原文/);
    assert.doesNotMatch(r.text, /请用户说|回复里带一行/);
  }
});
