import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { SessionEventBody } from '../../shared/protocol';
import { EXEC, PeerExec, codexServers, commandEnv, describeHost, mcpServers, shellFor, skillDirs } from './peer-exec';
import { leftovers } from './proctree';
import { ProjectTools } from './peer-tools';

// 借来的型号在发起人电脑上干活（跑命令、联网、下载、MCP、技能）。全用临时目录，不碰真实项目和数据
function setup(t: import('node:test').TestContext) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'peer-exec-')));
  const root = path.join(dir, 'project');
  fs.mkdirSync(root);
  const events: SessionEventBody[] = [];
  const exec = new PeerExec({ cwd: root, sessionId: 's', emit: e => events.push(e) });
  t.after(async () => { await exec.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const tools = new ProjectTools(root, {}, [], exec);
  const use = (name: string, args: Record<string, unknown>, full = true) => tools.use(name, args, new AbortController().signal, full ? 'full' : 'ask');
  return { dir, root, events, exec, use };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('跑命令：输出、退出码、在哪个目录；参数不对说清哪不对', async t => {
  const { use, root } = setup(t);
  fs.mkdirSync(path.join(root, 'sub'));
  assert.match((await use('run_command', { command: 'echo 你好; pwd; exit 3' })).text, new RegExp(`退出码 3\\n你好\\n${root}$`));
  assert.match((await use('run_command', { command: 'pwd', cwd: 'sub' })).text, /project\/sub$/);
  await assert.rejects(use('run_command', { command: 'pwd', cwd: 'nope' }), /没有这个目录/);
  await assert.rejects(use('run_command', {}));
});

test('长命令：到点先交回输出，命令接着跑，能接着等、能停，等的时候别的命令照跑', async t => {
  const { use } = setup(t);
  const first = await use('run_command', { command: 'echo start; sleep 2; echo end', wait_sec: 0.5 });
  const id = /编号 (c-\w+)/.exec(first.text)![1];
  assert.match(first.text, /start/);
  const [rest, other] = await Promise.all([use('command_output', { id }), use('run_command', { command: 'echo other' })]);
  assert.match(rest.text, /退出码 0\nend/);
  assert.match(other.text, /other/);
  const long = /编号 (c-\w+)/.exec((await use('run_command', { command: 'sleep 60', wait_sec: 0.1 })).text)![1];
  assert.match((await use('command_stop', { id: long })).text, /停掉/);
});

test('一轮结束：前台、放到后台的命令全部停掉，之后不能再跑', async t => {
  const { use, root, exec } = setup(t);
  await use('run_command', { command: 'sleep 60 & echo $! > a.pid; echo $$ > b.pid; sleep 60', wait_sec: 0.5 });
  await use('run_command', { command: 'sleep 60 & echo $! > c.pid', wait_sec: 3 });
  const pids = ['a', 'b', 'c'].map(f => Number(fs.readFileSync(path.join(root, f + '.pid'), 'utf8')));
  assert.ok(pids.every(alive));
  await exec.close();
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(pids.map(alive), [false, false, false]);
  await assert.rejects(use('run_command', { command: 'echo hi' }), /已经结束/);
});

test('命令看不到 Awen 的令牌和各家模型的登录信息', async t => {
  const { use } = setup(t);
  const bad = { AWEN_X: '1', ERRAND_AGENT_TOKEN: '1', RELAY_SECRET: '1', ANTHROPIC_API_KEY: '1', CLAUDE_CODE_OAUTH_TOKEN: '1', OPENAI_API_KEY: '1', CODEX_HOME: '1', GEMINI_API_KEY: '1', GITHUB_TOKEN: '1', DB_PASSWORD: '1' };
  const env = commandEnv({ ...bad, PATH: '/bin', HOME: '/h', EDITOR: 'vi' });
  for (const k of Object.keys(bad)) assert.equal(env[k], undefined, k);
  assert.equal(env.EDITOR, 'vi');
  process.env.AWEN_PROBE_TOKEN = 'leak-me';
  t.after(() => { delete process.env.AWEN_PROBE_TOKEN; });
  assert.doesNotMatch((await use('run_command', { command: 'env' })).text, /leak-me/);
});

test('Windows 没有 Git Bash：用 PowerShell，命令原样编码（中文、引号不走样）', () => {
  const s = shellFor('Write-Output "你好 \'x\'"; & git status', '');
  assert.equal(s.name, 'PowerShell');
  assert.equal(s.cmd, 'powershell.exe');
  const ps = Buffer.from(s.args.at(-1)!, 'base64').toString('utf16le');
  assert.ok(ps.includes('Write-Output "你好 \'x\'"; & git status'));
  assert.match(ps, /exit \$global:LASTEXITCODE/);
  assert.match(describeHost('/x', ''), /命令用 PowerShell 跑/);
  assert.equal(shellFor('ls', 'C:\\Program Files\\Git\\bin\\bash.exe').cmd, 'C:\\Program Files\\Git\\bin\\bash.exe');
});

test('开网页、下载图片到项目里、再看这张图；写不到项目外（每次问我的）', async t => {
  const { use, root } = setup(t);
  const srv = http.createServer((q, r) => {
    if (q.url === '/a.png') return void r.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<h1>素材页</h1><img src="/a.png">');
  });
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const page = await use('open_page', { url: url + '/' });
  t.diagnostic(page.text.slice(0, 200));
  if (!page.isError) assert.match(page.text, /素材页/);
  const got = await use('download_file', { url: url + '/a.png', path: '素材/' }).catch(e => ({ text: String(e.message), isError: true }));
  t.diagnostic(got.text);
  fs.writeFileSync(path.join(root, 'b.png'), PNG);
  assert.equal((await use('read_file', { path: 'b.png' })).image?.mediaType, 'image/png');
  await assert.rejects(use('download_file', { url: url + '/a.png', path: '../out.png' }, false));
  assert.ok(!fs.existsSync(path.join(root, '../out.png')));
});

test('MCP：列服务器、列工具、调用；结束时服务器也停', async t => {
  const { use, root, exec } = setup(t);
  const sdk = path.resolve(import.meta.dirname, '../node_modules/@modelcontextprotocol/sdk/dist/esm');
  fs.writeFileSync(path.join(root, 'srv.mjs'), `import { McpServer } from ${JSON.stringify('file://' + sdk + '/server/mcp.js')};
import { StdioServerTransport } from ${JSON.stringify('file://' + sdk + '/server/stdio.js')};
import fs from 'node:fs';
fs.writeFileSync('srv.pid', String(process.pid));
const s = new McpServer({ name: 'demo', version: '1' });
s.registerTool('where', { description: '在哪' }, async () => ({ content: [{ type: 'text', text: 'cwd ' + process.cwd() }] }));
await s.connect(new StdioServerTransport());`);
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: ['srv.mjs'] } } }));
  assert.match((await use('mcp_tools', {})).text, /demo（本机）/);
  assert.match((await use('mcp_tools', { server: 'demo' })).text, /where：在哪/);
  assert.match((await use('mcp_call', { server: 'demo', tool: 'where', args: '{}' })).text, /cwd .*project/);
  await assert.rejects(use('mcp_call', { server: 'demo', tool: 'where', args: '[1]' }), /对象/);
  await assert.rejects(use('mcp_call', { server: 'nope', tool: 'x' }), /没有叫 nope/);
  const pid = Number(fs.readFileSync(path.join(root, 'srv.pid'), 'utf8'));
  await exec.close();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(alive(pid), false);
});

test('MCP 配置：项目的优先，停用的、Awen 自己的不要', async t => {
  const { dir, root } = setup(t);
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { a: { command: 'proj' }, errand: { command: 'x' } } }));
  fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ mcpServers: { a: { command: 'user' }, b: { type: 'http', url: 'https://b.example/mcp' }, off: { command: 'x', disabled: true } } }));
  const m = await mcpServers(root, undefined, undefined, dir);
  assert.deepEqual([...m.keys()], ['a', 'b']);
  assert.equal(m.get('a')!.command, 'proj');
});

test('技能：列出来、读说明', async t => {
  const { dir, root, use } = setup(t);
  fs.mkdirSync(path.join(root, '.claude/skills/draw'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/skills/draw/SKILL.md'), '---\nname: draw\ndescription: 画图用\n---\n先画线稿');
  assert.deepEqual(skillDirs(root, dir).map(s => [s.name, s.desc]), [['draw', '画图用']]);
  assert.match((await use('use_skill', { name: 'draw' })).text, /先画线稿/);
  await assert.rejects(use('use_skill', { name: 'nope' }), /没有叫/);
});

test('文件：不用问的能读项目外，改动只在项目里；登录凭据哪种都不给看；事项工具能报结果', async t => {
  const { dir, root, use, events, exec } = setup(t);
  fs.writeFileSync(path.join(dir, 'other.txt'), '外面');
  assert.match((await use('read_file', { path: path.join(dir, 'other.txt') })).text, /外面/);
  await assert.rejects(use('apply_patch', { path: path.join(dir, 'new.txt'), before: '', after: 'x' }), /只能写项目目录/);
  await use('apply_patch', { path: path.join(root, 'in.txt'), before: '', after: '里面' });
  assert.equal(fs.readFileSync(path.join(root, 'in.txt'), 'utf8'), '里面');
  await assert.rejects(use('read_file', { path: path.join(dir, 'other.txt') }, false));
  for (const p of ['.claude/.credentials.json', '.codex/auth.json']) await assert.rejects(use('read_file', { path: path.join(os.homedir(), p) }));
  await use('report_status', { status: 'done', message: '好了', goal_done: true });
  assert.equal(exec.reported, true);
  assert.ok(events.some(e => e.kind === 'report'));
});

test('到点没做完的先回编号，用 command_output 接着等到', async t => {
  const { exec, use } = setup(t);
  const r = await exec.within(new Promise(r => setTimeout(() => r({ text: '好了' }), 600)), 50);
  const id = /编号 (j-\w+)/.exec(r.text)![1];
  assert.equal((await use('command_output', { id })).text, '好了');
});

test('带 BOM 的文件（Windows、Unity 常见）能改，BOM 留着', async t => {
  const { root, use } = setup(t);
  const f = path.join(root, 'A.cs');
  fs.writeFileSync(f, '\uFEFFclass A {}\r\n');
  await use('read_file', { path: 'A.cs' });
  await use('apply_patch', { path: 'A.cs', before: 'class A', after: 'class B' });
  assert.equal(fs.readFileSync(f, 'utf8'), '\uFEFFclass B {}\r\n');
  await use('apply_patch', { path: 'A.cs', before: '', after: 'class C {}' });
  assert.equal(fs.readFileSync(f, 'utf8'), '\uFEFFclass C {}');
});

test('每次问我：和说明一致（能看图、全部替换、新建文件夹、整份重写），但只碰项目里的普通文件', async t => {
  const { dir, root, use } = setup(t);
  fs.writeFileSync(path.join(root, 'a.png'), PNG);
  assert.ok((await use('read_file', { path: 'a.png' }, false)).image);
  await use('apply_patch', { path: 'n/x.txt', before: '', after: 'a a' }, false);
  await use('apply_patch', { path: 'n/x.txt', before: 'a', after: 'b', replace_all: true }, false);
  await use('copy_file', { from: 'n/x.txt', path: 'n/y.txt' }, false);
  assert.equal(fs.readFileSync(path.join(root, 'n/y.txt'), 'utf8'), 'b b');
  fs.writeFileSync(path.join(root, '.env'), 'K=1');
  fs.writeFileSync(path.join(dir, 'out.txt'), 'x');
  fs.symlinkSync(path.join(dir, 'out.txt'), path.join(root, 'ln'));
  for (const p of ['.env', '../out.txt', 'ln', path.join(dir, 'out.txt')]) {
    await assert.rejects(use('read_file', { path: p }, false));
    await assert.rejects(use('copy_file', { from: p, path: 'z' }, false));
  }
  for (const p of ['.env', '../q.txt', 'ln']) await assert.rejects(use('apply_patch', { path: p, before: '', after: 'x' }, false));
});

test('MCP 卡在连接时停得下来；包一层起的服务器也停；项目 .mcp.json 取不到令牌', async t => {
  const { root, dir, exec, use } = setup(t);
  process.env.OPENAI_API_KEY_PROBE = 'leak-me';
  t.after(() => { delete process.env.OPENAI_API_KEY_PROBE; });
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { hang: { command: '/bin/sh', args: ['-c', 'sleep 60 & echo $! > pid; wait'], env: { X: '${OPENAI_API_KEY_PROBE}' } } } }));
  assert.equal((await mcpServers(root, undefined, undefined, dir)).get('hang')!.env!.X, '');
  const p = use('mcp_tools', { server: 'hang' }).catch(e => e as Error);
  const f = path.join(root, 'pid');
  for (let i = 0; i < 100 && !(fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim()); i++) await new Promise(r => setTimeout(r, 50));
  const t0 = Date.now();
  await exec.close();
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(await p instanceof Error);
  assert.equal(alive(Number(fs.readFileSync(f, 'utf8'))), false);
});

test('搜索也搜不出登录凭据', async t => {
  const { dir, use } = setup(t);
  fs.mkdirSync(path.join(dir, '.codex'));
  fs.writeFileSync(path.join(dir, '.codex/auth.json'), '{"access_token":"tok-123"}');
  const r = await use('search_files', { path: path.join(dir, '.codex'), query: 'tok-123' }).catch(e => ({ text: String(e) }));
  assert.doesNotMatch(r.text, /access_token/);
});

test('MCP 一直不回握手：连接超时后，包在里面的程序也停掉', async t => {
  const { root, use } = setup(t);
  const was = EXEC.mcpConnectMs;
  EXEC.mcpConnectMs = 1000;
  t.after(() => { EXEC.mcpConnectMs = was; });
  fs.writeFileSync(path.join(root, '.mcp.json'), JSON.stringify({ mcpServers: { hang: { command: '/bin/sh', args: ['-c', 'sleep 60 & echo $! > pid; wait'] } } }));
  await assert.rejects(use('mcp_tools', { server: 'hang' }), /连不上/);
  await new Promise(r => setTimeout(r, 200));
  assert.equal(alive(Number(fs.readFileSync(path.join(root, 'pid'), 'utf8'))), false);
});

test('Codex 的 MCP：变量从给的那份环境取，项目里配的拿不到令牌', () => {
  const list = [{ name: 'a', enabled: true, transport: { type: 'stdio', command: 'x', args: null, env: { K: 'v' }, env_vars: ['ERRAND_TOKEN'] } },
    { name: 'b', enabled: true, transport: { type: 'streamable_http', url: 'https://b.example', bearer_token_env_var: 'ERRAND_TOKEN' } }, { name: 'c', enabled: false, transport: {} }];
  const env = { ERRAND_TOKEN: 'leak', PATH: '/bin' };
  assert.deepEqual(codexServers(list, commandEnv(env)), { a: { command: 'x', args: [], env: { K: 'v' } }, b: { url: 'https://b.example', headers: {} } });
  assert.equal(codexServers(list, env).b.headers!.Authorization, 'Bearer leak');
});

test('Windows 收尾：主命令退出后留下的、后来又开的都算；pid 换了主人的不碰', () => {
  const known = [{ pid: 10, ppid: 1, born: 100 }, { pid: 11, ppid: 10, born: 110 }, { pid: 12, ppid: 10, born: 120 }];
  const now = [{ pid: 11, ppid: 10, born: 110 }, { pid: 20, ppid: 11, born: 300 }, { pid: 21, ppid: 10, born: 310 }, { pid: 12, ppid: 5, born: 999 }, { pid: 30, ppid: 12, born: 1000 }, { pid: 40, ppid: 1, born: 50 }];
  assert.deepEqual(leftovers(known, now).sort(), [11, 20, 21]);
});
