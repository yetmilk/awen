// 查询存文件（savefile.ts）、往聊天里发文件（sendfiles.ts）：npx tsx --test src/chatfiles.test.ts（在 agent 目录下）
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { SAVE_TOOL, cleanName, pruneQueryFiles, queryDir, querySaver } from './savefile';
import { checkSendable, prepareSend } from './sendfiles';
import { DELIVER_DIR } from './deliver';
import { codexArgs } from './codexrun';
import { startSaveMcp, geminiMcpConfig } from './askbridge';
import { SECRETARY_FULL_PROMPT, SECRETARY_OWN_TOOLS } from './secretary';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chatfiles-')));
const sid = `test-${process.pid}-${Date.now()}`;
const made: string[] = [queryDir(sid), tmp];
const pathOf = (text: string) => /已存到 (.+?)（/.exec(text)![1];
let refs: (string | undefined)[] = [];
const server = http.createServer((req, res) => {
  refs.push(req.headers.referer);
  if (req.url === '/a.png' || req.url?.startsWith('/img?')) return void res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
  if (req.url === '/page.jpg') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><p>要登录</p>');
  if (req.url === '/hop') return void res.writeHead(302, { location: 'file:///etc/hosts' }).end();
  res.writeHead(404).end('no');
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
// 本机代理环境变量会把 127.0.0.1 也送去代理
process.env.NO_PROXY = process.env.no_proxy = '127.0.0.1';
after(() => {
  server.close();
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

test('save_file：下载进这次查询的临时目录，补扩展名、不覆盖，带 referer', async () => {
  const save = querySaver(sid);
  const a = await save({ url: `${base}/a.png` });
  assert.ok(!a.isError, a.text);
  const f = pathOf(a.text);
  assert.equal(path.dirname(f), queryDir(sid));
  assert.deepEqual(fs.readFileSync(f), PNG);
  const b = await save({ url: `${base}/img?x=1&y=2`, name: '../../谱子 1', referer: 'https://example.com/p' });
  assert.equal(pathOf(b.text), path.join(queryDir(sid), '谱子 1.png'));
  assert.equal(refs.at(-1), 'https://example.com/p');
  assert.match(pathOf((await save({ url: `${base}/a.png` })).text), /a-2\.png$/);
  const t = await save({ text: 'a,b\n1,2', name: 'x.csv' });
  assert.equal(fs.readFileSync(pathOf(t.text), 'utf8'), 'a,b\n1,2');
});

test('save_file：不是 http 的、跳去本机文件的、404、参数不对的都存不成；网页说清楚', async () => {
  const save = querySaver(sid);
  for (const a of [{ url: 'file:///etc/hosts' }, { url: `${base}/hop` }, { url: `${base}/none` }, { url: '-o /tmp/x' }, {}, { url: `${base}/a.png`, text: 'x' }, { text: 'x' }])
    assert.equal((await save(a)).isError, true, JSON.stringify(a));
  assert.match((await save({ url: `${base}/page.jpg` })).text, /是一个网页/);
  assert.ok(!fs.readdirSync(queryDir(sid)).some((n) => n.startsWith('.part')), '半截文件清掉');
  assert.equal(cleanName('/etc/../.bashrc'), 'bashrc');
});

test('过期的清掉；夹着别的文件（.DS_Store）也照样清', () => {
  const root = path.join(tmp, 'q');
  const old = path.join(root, '2026-01-01', 's1');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(root, '.DS_Store'), 'x');
  fs.writeFileSync(path.join(old, 'a'), 'x');
  pruneQueryFiles(root);
  assert.ok(fs.existsSync(old));
  pruneQueryFiles(root, Date.now() + 8 * 86400_000);
  assert.ok(!fs.existsSync(path.join(root, '2026-01-01')));
});

test('三家只读查询都挂上 save_file：Codex 照旧只读沙箱、联网搜索开着；Gemini 写进工作区配置；工具桥真能存', async () => {
  const dir = path.join(tmp, 'mcp');
  fs.mkdirSync(dir);
  const m = await startSaveMcp(dir, querySaver(sid));
  try {
    const c = codexArgs({ readOnly: true, cwd: '/p', model: 'gpt-6' }, 's.json', m).join(' ');
    assert.match(c, /--sandbox read-only/);
    assert.match(c, /web_search="live"/);
    assert.match(c, /tools\.save_file\.approval_mode="approve"/);
    assert.doesNotMatch(c, /ask_awen/);
    geminiMcpConfig(dir, m, [SAVE_TOOL]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.agents/mcp_config.json'), 'utf8')).mcpServers.errand.enabledTools, ['save_file']);
    const r = await (await fetch(`${m.env.ERRAND_LEAD_URL}/call`, { method: 'POST', headers: { authorization: `Bearer ${m.env.ERRAND_LEAD_TOKEN}` }, body: JSON.stringify({ name: 'save_file', arguments: { url: `${base}/a.png`, name: '桥.png' } }) })).json();
    assert.match(r.text, /桥\.png/);
  } finally {
    await m.close();
  }
});

test('能发哪些文件：只有给定目录里的；隐藏文件、密钥、链接出去的不发；用户自己写出路径的可以', () => {
  const root = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  const put = (f: string, s: string | Buffer = 'x') => (fs.writeFileSync(f, s), f);
  const good = put(path.join(root, '报告.zip'));
  assert.equal(checkSendable([root], good), good);
  const outside = put(path.join(tmp, 'outside.txt'));
  fs.symlinkSync(outside, path.join(root, 'link.txt'));
  for (const f of [outside, path.join(root, 'link.txt'), path.join(root, '..', 'outside.txt'), put(path.join(root, '.env')), put(path.join(root, '.git', 'x.png')), put(path.join(root, 'id_rsa')), put(path.join(root, 'a.pem')), put(path.join(root, 'credentials.json')), put(path.join(root, 'empty'), ''), root, 'proj/报告.zip', path.join(root, 'none.png')])
    assert.throws(() => checkSendable([root], f), Error, f);
  assert.equal(checkSendable([root], outside, true), outside);
});

test('prepareSend：图片原样留快照、改名；别的文件当下载；有一个不行就都不给', async () => {
  const root = path.join(tmp, 'p2');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'a.png'), PNG);
  fs.writeFileSync(path.join(root, 'wrong.jpg'), PNG);
  fs.writeFileSync(path.join(root, 'web.png'), '<!doctype html><html></html>');
  fs.writeFileSync(path.join(root, 'b.zip'), `zip-${sid}`);
  const cfg = { projects: [] };
  const ask = (files: { path: string; name?: string }[]) => prepareSend(cfg, files.map((f) => ({ ...f, path: path.join(root, f.path) })), [root]);
  const r = await ask([{ path: 'a.png', name: '谱子' }, { path: 'wrong.jpg' }, { path: 'b.zip' }]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.items.map((x) => [x.kind, x.name]), [['image', '谱子.png'], ['image', 'wrong.png'], ['file', 'b.zip']]);
  for (const x of r.items) {
    assert.ok(x.path!.startsWith(DELIVER_DIR + path.sep));
    made.push(path.dirname(x.path!));
  }
  assert.deepEqual(fs.readFileSync(r.items[0].path!), PNG);
  const bad = await ask([{ path: 'a.png' }, { path: 'none.png' }]);
  assert.equal(bad.items.length, 0);
  assert.equal(bad.missing, true);
  assert.match((await ask([{ path: 'web.png' }])).errors[0], /网页/);
});

test('Awen 看到的说明：电脑能上网、下载、发文件，没有“没有能力”那句', () => {
  const desc = (n: string) => SECRETARY_OWN_TOOLS.find((t) => t.name === n)!;
  assert.match(SECRETARY_FULL_PROMPT, /上网搜索/);
  assert.doesNotMatch(SECRETARY_FULL_PROMPT, /没有读写文件、运行命令的能力/);
  assert.match(desc('quick_query').desc, /上网搜索.*下载/);
  assert.match(desc('create_task').desc, /装软件/);
  assert.ok(desc('post_message').schema.files);
});
