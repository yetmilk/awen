// 反馈给 Awen 开发者（feedback.ts / feedbackhub.ts）：脱敏、去重、每天上限、反馈卡、开发 Awen 的账号照旧
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FEEDBACK, FeedbackStore, agentLine, clientLine, errKind, fbInput, fbText, keepAwenFrames, scrub } from './feedback';
import { FeedbackHub } from './feedbackhub';

// 假密钥在运行时拼出来：源码里不出现像真密钥的字面值（免得被 GitHub 推送保护当成泄露）
const FAKE_ANT = ['sk', 'ant', 'api03', 'ABCDEFGHIJKLMNOP'].join('-');
const FAKE_GHP = 'gh' + 'p_' + 'ABCDEFGHIJKLMNOPQRSTUVWX';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fb-'));

test('脱敏：本机路径、网址、邮箱、IP、密钥、长串、项目名 / 电脑名 / 账号名都换掉', () => {
  const ctx = { projects: ['MyGame', 'shop'], machines: ['家里Mac'], accounts: ['alice'] };
  const s = scrub(
    [
      '打开 /Users/alice/code/MyGame/src/main.ts:12 失败',
      'D:\\work\\shop\\Assets\\a.cs 报错',
      '~/secret/notes.txt',
      '请求 https://errand.example.com:8443/api/tasks?x=1 超时，另见 https://github.com/org/repo/issues/1',
      '联系 bob@example.com，服务器 10.0.0.12:22',
      `key ${FAKE_ANT} token=abc123def password: hunter2 Authorization: Bearer abcdefghijklmnop1234`,
      `${FAKE_GHP} 提交 0123456789abcdef0123456789abcdef01234567`,
      'base64 QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVoxMjM0NTY3ODkw',
      '在 家里Mac 上 alice 的 shop 项目里',
    ].join('\n'),
    ctx,
  );
  for (const leak of ['/Users', 'alice', 'MyGame', 'D:\\', 'secret/notes', 'errand.example.com', 'github.com', 'bob@', '10.0.0.12', FAKE_ANT.slice(0, 6), 'abc123def', 'hunter2', 'abcdefghijklmnop1234', FAKE_GHP.slice(0, 4), '0123456789abcdef0123', 'QUJDREVG', '家里Mac', 'shop'])
    assert.ok(!s.includes(leak), `不该还有 ${leak}：\n${s}`);
  assert.match(s, /<服务器>\/api\/tasks/, 'Awen 自己的路径留着，主机换掉');
  assert.match(s, /<网址>/);
  assert.match(s, /<邮箱>/);
  assert.match(s, /<IP>/);
  assert.match(s, /<项目>/);
  assert.match(s, /<电脑>/);
  assert.match(s, /<账号>/);
});

test('脱敏：Awen 自己的文件留相对路径和行号', () => {
  assert.equal(scrub('at /opt/remote-claude/relay/src/server.ts:123:4'), 'at relay/src/server.ts:123');
  assert.equal(scrub('C:\\Users\\bob\\errand\\agent\\src\\runner.ts:9'), 'agent/src/runner.ts:9');
});

test('堆栈：只留 Awen 自己文件的帧，别的帧整行删掉', () => {
  const err = ['TypeError: x is undefined', '    at foo (/Users/a/proj/node_modules/lib/index.js:1:2)', '    at bar (/opt/remote-claude/relay/src/lead.ts:50:3)', 'draw@https://host/a/x/artifact/guard.js:30:1', 'mine@https://host/a/x/index.html:5:1'].join('\n');
  assert.equal(keepAwenFrames(err), 'TypeError: x is undefined\n  at relay/src/lead.ts:50\n  at artifact/guard.js:30');
});

test('错误类型 / 指纹：同一环节同一错误类型算一个问题', () => {
  assert.equal(errKind('TypeError: a is null', '随便'), 'TypeError');
  assert.equal(errKind(undefined, '推送丢了 3 次'), '推送丢了 # 次');
});

test('起草：内容脱敏；当天同一个问题发过的只累加次数；没处理的草稿复用；每天最多发 5 条', () => {
  const st = new FeedbackStore(tmp());
  const env = { server: '2026.12.09.3', agents: ['2026.1209.3（安装包，Windows）'] };
  const inp = fbInput({ where: 'web', summary: '看板在 /Users/bob/x 下不刷新', error: 'TypeError: boom' }, { accounts: ['bob'] });
  assert.equal(inp.summary, '看板在 <路径> 下不刷新');
  const d1 = st.draft('a', 'user', inp, env);
  const d2 = st.draft('a', 'user', { ...inp, summary: '看板又不刷新' }, env);
  assert.equal(d2.rec.id, d1.rec.id, '没发的草稿复用');
  const sent = st.send('a', d1.rec.id);
  assert.match(sent.code!, /^FB-\d{4}-[0-9a-f]{4}$/);
  const d3 = st.draft('a', 'user', inp, env);
  assert.equal(d3.dup, true);
  assert.equal(d3.rec.count, 2, '重复的只累加次数');
  assert.throws(() => st.send('a', d1.rec.id), /已经发过/);
  for (let i = 1; i < FEEDBACK.perDay; i++) {
    const d = st.draft('a', 'user', { where: 'other', summary: `问题 ${'甲乙丙丁戊'[i]}` }, env);
    st.send('a', d.rec.id);
  }
  const over = st.draft('a', 'user', { where: 'agent', summary: '电脑端崩溃' }, env);
  assert.throws(() => st.send('a', over.rec.id), /每天上限/);
  // 别的账号不受影响，也看不到 a 的
  assert.equal(st.list('b').length, 0);
  assert.equal(st.get('b', d1.rec.id), undefined);
  // 重启后还在，服务器编号不变
  const st2 = new FeedbackStore((st as unknown as { file: string }).file.replace(/feedback\.json$/, ''));
  assert.equal(st2.serverId, st.serverId);
  assert.equal(st2.sentToday('a'), FEEDBACK.perDay);
});

test('卡片内容 = 发出去的全部内容：不带账号名、服务器地址', () => {
  const t = fbText({ where: 'artifact', summary: '预览器出错', error: 'TypeError: x', env: { server: '2026.12.09.3', agents: ['源码 abc1234（源码，macOS）'], client: '网页 Chrome（iOS）' }, at: Date.UTC(2026, 11, 9, 1, 2), count: 1 }, 'srv-1234abcd');
  assert.equal(t, '现象：预览器出错\n环节：交互稿预览\n报错：TypeError: x\n版本：服务器 2026.12.09.3；电脑端 源码 abc1234（源码，macOS）\n设备：网页 Chrome（iOS）\n时间：2026-12-09 01:02 UTC\n服务器编号：srv-1234abcd');
  assert.equal(agentLine({ version: { pkg: '2026.1209.3' }, managed: 'app' }), '2026.1209.3（安装包）');
  assert.equal(agentLine({ version: { commit: 'abcdef1234' }, release: '2026.12.09.2', managed: 'launchd' }), '2026.12.09.2（源码，macOS）');
  assert.equal(clientLine('网页 Chrome（iOS）<script>'), '网页 Chrome（iOS）script');
});

function hub(opts: { dev?: boolean; admin?: string; url?: string; fetchImpl?: typeof fetch } = {}) {
  const sup: { acc: string; body: Record<string, unknown> }[] = [];
  const h = new FeedbackHub({
    store: new FeedbackStore(tmp()),
    ctx: () => ({ projects: ['shop'] }),
    env: () => ({ server: '2026.12.09.3' }),
    appendSup: (acc, body) => void sup.push({ acc, body }),
    dev: () => !!opts.dev,
    adminId: () => opts.admin ?? 'admin',
    forwardUrl: opts.url ?? '',
    fetchImpl: opts.fetchImpl,
  });
  return { h, sup };
}

test('AI 起草：Awen 聊天里出反馈卡（内容原样、【发送】【不发】），点发送才发，管理员收到（不带账号名）', () => {
  const { h, sup } = hub();
  const r = h.aiReport('u1', 'lead', { summary: 'shop 项目里 check_commit 一直报系统错误', error: 'Error: agent 没回复' }, '修登录');
  assert.equal(r.ok, true);
  assert.equal(sup.length, 1);
  const card = sup[0];
  assert.equal(card.acc, 'u1');
  const opts = card.body.options as { label: string; feedback: { id: string; act: string } }[];
  assert.deepEqual(opts.map((o) => o.label), ['发送', '不发']);
  assert.match(String(card.body.text), /环节：事项/);
  assert.match(String(card.body.text), /现象：<项目> 项目里 check_commit/, '项目名脱敏');
  assert.ok(!String(card.body.text).includes('修登录') || String(card.body.text).indexOf('修登录') < String(card.body.text).indexOf('现象：'), '事项名只在卡片说明里，不在发出去的内容里');
  // 发出去的内容（fbText）里没有事项标题
  const listed = h.request('u1', { t: 'feedback_list' }) as { items: unknown[] };
  assert.equal(listed.items.length, 1);
  h.option('u1', opts[0].feedback as { id: string; act: 'send' });
  const admin = sup.find((x) => x.acc === 'admin');
  assert.ok(admin, '管理员的 Awen 聊天收到');
  assert.ok(!String(admin!.body.text).includes('u1') && !String(admin!.body.text).includes('修登录'));
  assert.match(String(sup.at(-1)!.body.text), /反馈已发出，编号 FB-/);
  assert.throws(() => h.option('u1', opts[1].feedback as { id: string; act: 'skip' }), /已经发过/);
});

test('不发：记成不发，不通知管理员；同一个问题再起草出新卡', () => {
  const { h, sup } = hub();
  h.aiReport('u1', 'secretary', { summary: '推送丢了' });
  const id = (sup[0].body.options as { feedback: { id: string } }[])[0].feedback.id;
  h.option('u1', { id, act: 'skip' });
  assert.ok(!sup.some((x) => x.acc === 'admin'));
  assert.throws(() => h.request('u1', { t: 'feedback_send', id }), /选了不发/);
});

test('管理员自己发的不再通知自己；配了 FEEDBACK_URL 才转发，转发的就是卡片内容', async () => {
  const posted: string[] = [];
  const fake = (async (_url: string, init: { body: string }) => {
    posted.push(init.body);
    return { ok: true } as Response;
  }) as unknown as typeof fetch;
  const { h, sup } = hub({ url: 'https://feedback.example/hook', fetchImpl: fake });
  const d = h.request('admin', { t: 'feedback_draft', where: 'web', summary: '设置页打不开', client: '网页 Safari（iOS）' }) as { id: string; text: string; dest: string };
  assert.match(d.dest, /管理员就是你/);
  h.request('admin', { t: 'feedback_send', id: d.id });
  await h.forwarding;
  assert.equal(sup.length, 0, '自己不通知自己');
  assert.equal(posted.length, 1);
  assert.equal(JSON.parse(posted[0]).text, d.text, '转发的就是用户看过的内容');
  // 没配地址：不转发
  const { h: h2 } = hub();
  const d2 = h2.request('u', { t: 'feedback_draft', where: 'web', summary: '设置页打不开' }) as { id: string; dest: string };
  assert.match(d2.dest, /发给这台服务器的管理员/);
  assert.doesNotMatch(d2.dest, /转发/);
  h2.request('u', { t: 'feedback_send', id: d2.id });
  assert.equal(h2.forwarding, null);
});

test('开发 Awen 的账号：AI 不用反馈，退回让它照旧处理（不出卡片）', () => {
  const { h, sup } = hub({ dev: true });
  const r = h.aiReport('me', 'secretary', { summary: '推送丢了' });
  assert.equal(r.ok, false);
  assert.match(String(r.note), /照旧/);
  assert.equal(sup.length, 0);
});

test('就近一键反馈：上下文脱敏、体验类不去重误吞、截图保存与管理员转事项回告闭环', () => {
  const sup: { acc: string; body: Record<string, unknown> }[] = [];
  const created: { title: string; goal: string; text: string }[] = [];
  const h = new FeedbackHub({
    store: new FeedbackStore(tmp()),
    ctx: () => ({ projects: ['SecretGame'], machines: ['家里Mac'], accounts: ['tester'] }),
    env: () => ({ server: '2026.12.22.1' }),
    appendSup: (acc, body) => void sup.push({ acc, body }),
    dev: () => false,
    adminId: () => 'admin',
    isAdmin: (acc) => acc === 'admin',
    createTask: (_adminAcc, info) => {
      created.push(info);
      return { id: 'task-99', no: 329, title: info.title };
    },
    forwardUrl: '',
  });
  const d1 = h.draftFrom(
    'u1',
    'quick',
    {
      where: 'secretary',
      kind: 'misunderstood',
      summary: '在 /Users/tester/SecretGame 里刚说过项目名',
      context: {
        targetSeq: 12,
        targetRole: 'awen',
        targetText: '你在 家里Mac 上说的是哪个项目？',
        recent: [{ role: 'user', text: '查一下 SecretGame 报错' }],
        taskNo: 326,
        taskStatus: '出错停下',
        toolError: 'TimeoutError: boom\n    at foo (/opt/errand/relay/src/lead.ts:412:1)\n    at bar (/Users/tester/SecretGame/x.ts:1:1)',
      },
    },
    'iPhone App 1.4.2',
    [{ name: 'shot.png', mime: 'image/png', data: Buffer.from([137, 80, 78, 71]) }],
  );
  const v1 = h.view(d1.rec);
  assert.ok(!/SecretGame|家里Mac|tester|\/Users/.test(v1.text), '所有上下文敏感信息已脱敏');
  assert.match(v1.text, /分类：没听懂/);
  assert.match(v1.text, /关联事项：#326/);
  assert.match(v1.text, /relay\/src\/lead\.ts:412/);
  assert.equal(v1.images?.length, 1);

  const s1 = h.send('u1', d1.rec.id);
  // 同天第二次就近反馈不同体验问题：不能被粗指纹当 dup 吞掉
  const d2 = h.draftFrom('u1', 'quick', { where: 'secretary', kind: 'unsolved', summary: '另一处回复太长' });
  assert.ok(!d2.dup && d2.rec.id !== d1.rec.id, '不同体验反馈不被误吞');

  // 非管理员无权访问反馈池
  assert.throws(() => h.adminList('u1'), /管理员/);
  assert.throws(() => h.imageFor('u2', s1.id, 0), /无权查看/);
  assert.ok(h.imageFor('u1', s1.id, 0).mime === 'image/png');
  assert.ok(h.imageFor('admin', s1.id, 0).mime === 'image/png');

  // 管理员查看、转事项、标记修好并回告
  const pool = h.adminList('admin');
  assert.equal(pool.counts.open, 1);
  const triaged = h.adminTriage('admin', s1.id);
  assert.equal(triaged.item.poolStatus, 'triaged');
  assert.equal(triaged.item.linkedTaskNo, 329);
  assert.equal(created.length, 1);

  const resolved = h.adminResolve('admin', s1.id, '已修复上下文记忆，刷新生效');
  assert.equal(resolved.item.poolStatus, 'resolved');
  const cb = sup.find((x) => x.acc === 'u1' && /已修好/.test(String(x.body.title ?? '')));
  assert.ok(cb && String(cb.body.text).includes(s1.code!) && String(cb.body.text).includes('已修复上下文记忆'), '按编号回告原用户');
});
