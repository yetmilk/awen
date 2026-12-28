import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionMeta } from '../../shared/protocol';
import { PEER_REFS_MAX, peerRefs, peerRefsNotice, peerRefsSection } from './peerrefs';

const s = (n: number, o: Partial<SessionMeta> = {}) => ({ id: `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`, accountId: 'me', projectId: 'pc/game', title: 't' + n, createdAt: 0, updatedAt: n,
  state: 'idle', lastSeq: 0, workspace: { mode: 'worktree', branch: 'errand/b' + n }, ...o }) as SessionMeta;
const none = () => undefined;

test('只带本人、同一台电脑同一项目、有自己工作目录的；别人委托来的、快速查询、别的账号都不带', () => {
  const me = s(99);
  const list = [me, s(1), s(2, { accountId: 'other' }), s(3, { projectId: 'pc/other' }), s(4, { projectId: 'pc2/game' }), s(5, { workspace: { mode: 'shared' } }),
    s(6, { quick: {} as never }), s(7, { type: 'lead' }), s(8), s(10, { workspace: undefined })];
  const refs = peerRefs(me, list, (id) => (id === s(8).id ? { no: 8, title: 'x', initiator: { name: '小林' } as never } : undefined), '');
  assert.deepEqual(refs.map((r) => r.sessionId), [s(1).id]);
});

test('提到的（#编号、目录名、分支）不会被挤掉，最多 20 个', () => {
  const list = Array.from({ length: 40 }, (_, i) => s(i + 1));
  const refs = peerRefs(s(99), list, (id) => ({ no: Number(id.slice(0, 8)), title: '事项' }), '基于 #3 的预览，参考 E:\\Awen\\wt\\game\\0000000400004000\\docs 和 errand/b5，不是 #300');
  assert.equal(refs.length, PEER_REFS_MAX);
  assert.deepEqual(refs.slice(0, 4).map((r) => r.key), ['5', '4', '3', '40']);
  assert.match(peerRefsSection(refs), /@3：事项（分支 errand\/b3）/);
  assert.match(peerRefsNotice(refs), /20 个/);
  assert.equal(peerRefsNotice(undefined), '');
});

test('清理过的带快照；同编号的几个会话名字不重复', () => {
  const refs = peerRefs(s(99), [s(1, { workspace: { mode: 'worktree', branch: 'b', removed: true, restore: 'abc1234' } }), s(2)], () => ({ no: 7, title: 'x' }), '');
  assert.equal(new Set(refs.map((r) => r.key)).size, 2);
  assert.deepEqual(refs.map((r) => r.restore), [undefined, 'abc1234']);
  assert.deepEqual(peerRefs(s(99), [], none, ''), []);
});
