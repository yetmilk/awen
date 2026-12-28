// 事项详情页优化（public/taskdetail.js）：链接可点、路径精简、待你处理联动、冗余状态去重
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

function load(extra: Record<string, any> = {}) {
  const ctx: Record<string, any> = { ...extra };
  ctx.window = ctx;
  vm.runInNewContext(
    fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/taskdetail.js'), 'utf8'),
    ctx,
  );
  return ctx.AwenTaskDetail;
}

function linkify(D: any, s: string) {
  const held: string[] = [];
  const hold = (h: string) => `\u0001${held.push(h) - 1}\u0001`;
  return D.linkifyUrls(s, hold).replace(/\u0001(\d+)\u0001/g, (_: string, i: string) => held[Number(i)]);
}

test('linkifyUrls：支持带协议 URL 与裸域名，不吞中文标点、不误伤代码文件名', () => {
  const D = load();
  assert.equal(
    linkify(D, '请打开open.feishu.cn/app，进入应用设置。'),
    '请打开<a class="md-url" href="https://open.feishu.cn/app" target="_blank" rel="noopener">open.feishu.cn/app</a>，进入应用设置。',
  );
  assert.equal(
    linkify(D, '参考（https://github.com/org/repo/issues/12）即可'),
    '参考（<a class="md-url" href="https://github.com/org/repo/issues/12" target="_blank" rel="noopener">https://github.com/org/repo/issues/12</a>）即可',
  );
  // 代码文件名和邮箱不能误判成网址
  assert.equal(linkify(D, '修改了 app.js、style.css、mail.ts 和 config.json'), '修改了 app.js、style.css、mail.ts 和 config.json');
  assert.equal(linkify(D, '联系 test@open.feishu.cn 处理'), '联系 test@open.feishu.cn 处理');
});

test('shortPath / shortCmd：隐藏 ~/.errand/subwt 与 wt 等内部临时目录前缀', () => {
  const D = load();
  assert.equal(D.shortPath('/Users/alice/.errand/subwt/a8f31c09/src/feishu/mail.ts'), 'src/feishu/mail.ts');
  assert.equal(D.shortPath('~/.errand/subwt/a8f31c09/config/feishu.json'), 'config/feishu.json');
  assert.equal(D.shortPath('/Users/alice/.errand/wt/errand/5949a7c8e9914c03/relay/public/app.js'), 'relay/public/app.js');
  assert.equal(D.shortPath('C:\\Users\\alice\\.errand\\subwt\\abc123\\src\\index.ts'), 'src/index.ts');
  assert.equal(D.shortPath('/tmp/demo/src/a.ts', '/tmp/demo'), 'src/a.ts');
  assert.equal(
    D.shortCmd('cat ~/.errand/subwt/a8f31c09/src/mail.ts && ls /Users/alice/.errand/wt/errand/5949/relay/'),
    'cat src/mail.ts && ls relay/',
  );
});

test('noticeRole：准确区分流转类 notice', () => {
  const D = load();
  assert.equal(D.noticeRole('Awen 来处理，先不用你管：需要开通权限'), 'handoff');
  assert.equal(D.noticeRole('Awen 放进了“待你处理”：开通飞书应用邮箱权限'), 'uask');
  assert.equal(D.noticeRole('Awen 更新了“待你处理”：开通飞书应用邮箱权限'), 'uask');
  assert.equal(D.noticeRole('已放进“待你处理”并提醒用户：开通飞书应用邮箱权限'), 'uask');
  assert.equal(D.noticeRole('普通提示'), '');
});

test('sessionPillHtml / pendingBoxHtml / pinText：联动当前事项的待你处理项', () => {
  const uask = { id: 'u1', taskId: 't1', sessionId: 's1', kind: 'act', title: '开通飞书应用邮箱权限', state: 'open' };
  const D = load({
    S: { uasks: [uask] },
    taskOfSession: () => ({ id: 't1', direct: true }),
    AwenAskTab: {
      list: () => [uask],
      itemHtml: (a: any, opt: any) => `<card id="${a.id}" where="${opt.where}">${a.title}</card>`,
    },
  });
  assert.equal(D.sessionPillHtml({ id: 's1' }), '<span class="pill s-wait">要你动手</span>');
  assert.equal(D.pendingBoxHtml({ id: 's1' }, '<fallback/>'), '<card id="u1" where="false">开通飞书应用邮箱权限</card>');
  assert.equal(D.pinText({ id: 's1' }), '要你动手：开通飞书应用邮箱权限');
});

test('dupPendingText：只在本轮可见主角回复已完整包含 pending.text 时去重，不反向误藏更长说明', () => {
  const mkNode = (cls: string, text?: string, hidden = false) => ({
    hidden,
    __ev: text != null ? { text } : undefined,
    matches: (sel: string) => sel === '.msg.user' ? cls.includes('user') : cls.includes('assistant') && cls.includes('r-done'),
    previousElementSibling: null as any,
  });
  const makeDoc = (nodes: any[]) => {
    for (let i = 1; i < nodes.length; i++) nodes[i].previousElementSibling = nodes[i - 1];
    const tl = { lastElementChild: nodes[nodes.length - 1] ?? null };
    return { getElementById: (id: string) => (id === 'timeline' ? tl : null) };
  };

  // 本轮可见正文已完整包含 pending.text -> 去重（true）
  const D1 = load({ document: makeDoc([mkNode('msg user'), mkNode('msg assistant r-done', '已查完配置，请打开 open.feishu.cn/app 开通权限。')]) });
  assert.equal(D1.dupPendingText('请打开 open.feishu.cn/app 开通权限'), true);

  // pending.text 比可见正文更长（包含额外方案说明）-> 不得反向误藏（false）
  const D2 = load({ document: makeDoc([mkNode('msg user'), mkNode('msg assistant r-done', '#1868 已结单')]) });
  assert.equal(D2.dupPendingText('#1868 已结单\n\n#1874 最小改动方案：只改发版平台'), false);

  // 隐藏节点不算可见正文（false）
  const D3 = load({ document: makeDoc([mkNode('msg user'), mkNode('msg assistant r-done', '方案说明', true)]) });
  assert.equal(D3.dupPendingText('方案说明'), false);

  // 上一轮的正文不参与本轮去重（false）
  const D4 = load({ document: makeDoc([mkNode('msg assistant r-done', '方案说明'), mkNode('msg user')]) });
  assert.equal(D4.dupPendingText('方案说明'), false);
});
