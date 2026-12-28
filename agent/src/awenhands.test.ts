// Awen 自己动手的工具：npx tsx --test src/awenhands.test.ts（在 agent 目录下）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { HANDS, HAND_TOOLS, handCommandReason, imageAsFile, nativeSearch, roundHands, sandbox, secretPath } from './awenhands';
import { htmlToText } from './htmltext';
import { leadCodexArgs, mcpContent } from './leadcodex';
import { awenRoundSpec } from './supervisor';
import { peerAwenSpec } from './peer-awen';
import { HANDS_LINE } from './secretary';
import { QUERY_DIR } from './savefile';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awenhands-')));
const saved: string[] = [];
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); for (const f of saved) fs.rmSync(f, { force: true }); });
const hands = () => roundHands(new AbortController().signal);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const posix = { skip: process.platform === 'win32' };

test('读文件：文字按行、能接着看；图片给画面；文件夹列出来；凭据不读', async () => {
  const f = path.join(tmp, 'a.txt');
  fs.writeFileSync(f, ['第一行', '第二行', '第三行'].join('\n'));
  const r = await hands()('open_file', { path: f, offset: 2, limit: 1 });
  assert.match(r.text, /共 3 行，这里是 2–2/);
  assert.match(r.text, /第二行\n……还有 1 行/);
  fs.writeFileSync(path.join(tmp, 'p.png'), PNG);
  const img = await hands()('open_file', { path: path.join(tmp, 'p.png') });
  assert.equal(img.image?.mediaType, 'image/png');
  assert.equal(mcpContent(img)[1].type, 'image');
  assert.match((await hands()('open_file', { path: tmp })).text, /a\.txt/);
  fs.mkdirSync(path.join(tmp, '.ssh'));
  fs.writeFileSync(path.join(tmp, '.ssh', 'k'), 'x');
  fs.symlinkSync(path.join(tmp, '.ssh', 'k'), path.join(tmp, 'link'));
  for (const p of ['.ssh/k', 'link']) assert.ok((await hands()('open_file', { path: path.join(tmp, p) })).isError, p);
  assert.ok((await hands()('open_file', { path: path.join(tmp, '没有') })).isError);
  assert.ok(secretPath('/x/id_rsa') && !secretPath('/x/id_rsa.md'));
});

test('只读命令：能跑、能指定目录；改东西的拦下；沙箱里白名单漏了也写不了', posix, async () => {
  assert.match((await hands()('run_readonly', { command: 'ls | grep a.txt', cwd: tmp })).text, /^a\.txt/);
  for (const c of ['rm a.txt', 'echo 1 > b', 'cat ~/.ssh/id_rsa', 'node x.js']) {
    assert.ok(handCommandReason(c), c);
    assert.ok((await hands()('run_readonly', { command: c, cwd: tmp })).isError, c);
  }
  for (const c of ['cat .ssh/k', 'gh auth status --show-token', 'gh auth status -t', 'cat /proc/1/environ', 'ps eww', 'ps -axE', 'ps "-E" -ww', '/bin/ps -ww\\E', 'env ps e', 'PS -E', 'ps $x', 'ps -?', 'gh auth status "-t"', 'gh auth status --show-"token"', 'cat ~/.config/gh/hosts.yml', 'ls ~/.config/gcloud']) assert.ok(handCommandReason(c, tmp), c);
  for (const c of ['ps aux', 'ps -ef', 'ps -axo pid,etime,command | grep -E node', 'ps -p 1', 'gh auth status', 'grep ps README.md']) assert.equal(handCommandReason(c, tmp), undefined, c);
  if (process.platform !== 'darwin') return;
  assert.match((await hands()('run_readonly', { command: 'ps -p 1 -o pid' })).text, /1/);
  // 放到后台的跟着停
  await hands()('run_readonly', { command: 'tail -f /etc/hosts -n 7654 >/dev/null 2>&1 &' });
  await new Promise((r) => setTimeout(r, 200));
  assert.doesNotMatch(execFileSync('/bin/ps', ['-axo', 'command']).toString(), /^tail -f \/etc\/hosts -n 7654$/m);
  // 根证书也是 .pem：拦了的话 curl 打不开 https
  assert.match((await hands()('run_readonly', { command: 'grep -c BEGIN /etc/ssl/cert.pem' })).text, /^\d+/);
  // 校验认不出来的（通配、递归），沙箱这一层挡住
  fs.writeFileSync(path.join(tmp, 'id_rsa'), 'KEY-SECRET');
  fs.writeFileSync(path.join(tmp, '.env'), 'KEY-SECRET');
  for (const c of ['cat id_rs?', 'grep -r KEY-SECRET .', 'cat .en?']) assert.doesNotMatch((await hands()('run_readonly', { command: c, cwd: tmp })).text, /KEY-SECRET/, c);
  assert.throws(() => execFileSync('/usr/bin/sandbox-exec', ['-p', sandbox(), '/bin/bash', '-c', `echo 1 > ${tmp}/no`], { stdio: 'pipe' }));
  assert.ok(!fs.existsSync(path.join(tmp, 'no')));
});

test('命令看不到电脑端自己的令牌', posix, async () => {
  process.env.ERRAND_AGENT_TOKEN = 'tok-secret-x';
  try {
    assert.doesNotMatch((await hands()('run_readonly', { command: 'env' })).text, /tok-secret-x/);
  } finally {
    delete process.env.ERRAND_AGENT_TOKEN;
  }
});

test('打开网页：文字、链接和图片的完整地址、国标编码；存图存文字都在自己的文件夹', async () => {
  const srv = http.createServer((q, s) => {
    if (q.url === '/p.png') return s.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    if (q.url === '/gb') return s.writeHead(200, { 'content-type': 'text/html; charset=gbk' }).end(Buffer.from([0xbc, 0xaa, 0xcb, 0xfb, 0xc6, 0xd7]));
    s.writeHead(200, { 'content-type': 'text/html' }).end('<html><head><title>谱 &amp; 子</title><script>bad()</script></head><body><h1>算了吧</h1><a href="/b">下一页</a><img src="loading.gif" data-src="/p.png" alt="第一张"></body></html>');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const h = hands();
    const t = (await h('open_page', { url: base })).text;
    for (const x of ['标题：谱 & 子', '# 算了吧', `[下一页](${base}/b)`, `![第一张](${base}/p.png)`]) assert.ok(t.includes(x), `${x}\n${t}`);
    assert.doesNotMatch(t, /bad\(\)|loading/);
    assert.match((await h('open_page', { url: `${base}/gb` })).text, /吉他谱/);
    assert.match((await h('open_page', { url: `${base}/p.png` })).text, /这是一个文件（image\/png/);
    assert.ok((await h('open_page', { url: 'file:///etc/hosts' })).isError);
    const s = await h('save_file', { url: `${base}/p.png`, name: '../../测试谱' });
    const file = /已存到 (.+?\.png)（/.exec(s.text)![1];
    saved.push(file);
    assert.ok(file.startsWith(QUERY_DIR) && fs.readFileSync(file).equals(PNG), file);
    assert.ok((await h('open_file', { path: file })).image);
  } finally {
    srv.close();
  }
});

test('一轮的次数、时间有上限；停掉后不再动手', async () => {
  let t = 0;
  const h = roundHands(new AbortController().signal, () => t);
  t = HANDS.roundMs + 1;
  assert.match((await h('open_file', { path: tmp })).text, /跑得太久/);
  const c = hands();
  for (let i = 0; i < HANDS.perRound; i++) await c('open_file', { path: tmp });
  assert.match((await c('open_file', { path: tmp })).text, /到上限/);
  const ac = new AbortController();
  ac.abort();
  assert.ok((await roundHands(ac.signal)('open_file', { path: tmp })).isError);
});

test('只有本机的 Awen 聊天轮带动手工具和联网搜索；借给别人的、判断轮不带', () => {
  const { tools } = awenRoundSpec('user', true);
  const peer = peerAwenSpec({ trigger: 'user', remember: true });
  for (const x of [tools, peer.tools]) assert.ok(!nativeSearch(x));
  assert.ok(!peer.system.includes(HANDS_LINE) && !peer.claudeSystem!.includes('open_page'));
  const args = (t: typeof HAND_TOOLS) => leadCodexArgs({ cwd: '/w', model: 'm', mcp: 'x', bridge: { url: 'u', token: 't' }, tools: t });
  assert.ok(args(HAND_TOOLS).includes('web_search="live"'));
  assert.ok(args([]).includes('web_search="disabled"'));
});

test('Gemini 看图：存成工作区里的文件再看', () => {
  const r = imageAsFile({ text: '图片', image: { data: PNG.toString('base64'), mediaType: 'image/png' } }, tmp);
  assert.ok(!r.image);
  assert.ok(fs.readFileSync(/看：(.+)$/.exec(r.text)![1]).equals(PNG));
});

test('网页转文字：懒加载图、相对地址、实体', () => {
  assert.equal(htmlToText('<base href="https://a.com/x/"><p>1&nbsp;&lt;2</p><a href="javascript:1">点</a><img src="i.jpg">', 'https://b.com'), '1 <2\n点 ![](https://a.com/x/i.jpg)');
});

test('网页转文字：属性里的 > 不截断标签', () => {
  assert.match(htmlToText('<a title="x>y" href="/z">点我</a>', 'https://a.com'), /^\[点我\]\(https:\/\/a\.com\/z\)$/);
});

test('恶意网页（一直不闭合的标签）不会卡住', () => {
  const t0 = Date.now();
  for (const x of ['<', '<p ', '<!--', '<meta ', '<a ', '<a href="', "<img src='", '<script', '<script>', '<title>', '</a', '&#', ' ', '<a>x', "<a b='c\""]) htmlToText(x.repeat(Math.ceil(2e6 / x.length)), 'https://a.com');
  assert.ok(Date.now() - t0 < 15 * 2500, `${Date.now() - t0}ms`);
});
