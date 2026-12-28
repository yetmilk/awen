// 点停止要停干净：正在跑的 A 停掉，同一串里后面的 B 一次都不能执行，不留残余进程。只动测试自己起的进程，全在临时目录里
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PeerExec } from './peer-exec';
import { ProjectTools } from './peer-tools';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const unix = { skip: process.platform === 'win32', concurrency: true };
let n = 0;
function setup(t: import('node:test').TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'peer-stop-')));
  const exec = new PeerExec({ cwd: root, sessionId: 's', emit: () => {} });
  t.after(async () => { await exec.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const tools = new ProjectTools(root, {}, [], exec);
  const use = (name: string, args: Record<string, unknown>, signal = new AbortController().signal) => tools.use(name, args, signal, 'full');
  return { root, exec, use, tools };
}
/** 每个用例的 sleep 秒数不一样：按它认自己的进程，不会认到别的 */
const mark = () => `${600 + ++n}.${process.pid}`;
const left = (m: string) => execFileSync('ps', ['-A', '-o', 'pid=,stat=,command='], { encoding: 'utf8' }).split('\n').filter(l => l.includes(m) && !/^\s*\d+\s+Z/.test(l));

// A = 一直在跑的那条；B = touch B
const CHAINS: Record<string, (a: string, root: string) => string> = {
  '分号': a => `${a}; touch B`,
  '&&（A 自己处理结束信号、退出码 0）': a => `bash -c 'trap "exit 0" TERM; ${a} & wait' && touch B`,
  '||': a => `${a} || touch B`,
  '换行': a => `${a}\ntouch B`,
  '管道，后面还有': a => `${a} | cat; touch B`,
  '管道里的下一段': a => `${a} | (cat; touch B)`,
  '管道里的下一段，不理会结束信号': a => `${a} | (trap '' TERM; cat; touch B)`,
  '管道里读完再干活的程序': a => `${a} | '${process.execPath}' -e "process.on('SIGTERM',()=>{});process.stdin.resume().on('end',()=>require('fs').writeFileSync('B',''))"`,
  '子 shell': a => `(${a}; touch B)`,
  '里面再套 bash': a => `bash -c '${a}; touch B'; touch B`,
  '循环': a => `for i in 1 2 3; do ${a}; touch B; done`,
  '后台的一串': a => `(${a}; touch B) & wait; touch B`,
  '自己一个进程组': a => `set -m; (${a}; touch B) & wait; touch B`,
  '收到结束信号接着跑': a => `trap 'touch B' TERM EXIT; ${a}; touch B`,
  '不理会结束信号': a => `trap '' TERM INT HUP; ${a}; touch B`,
  '程序里起的子进程': a => `'${process.execPath}' -e "process.on('SIGTERM',()=>{});require('child_process').spawn('sh',['-c','${a}']).on('exit',()=>require('fs').writeFileSync('B',''))"`,
};
for (const [name, chain] of Object.entries(CHAINS)) test(`停止后 B 不执行、不留进程：${name}`, unix, async t => {
  for (const how of ['一轮结束', 'command_stop']) {
    const { root, exec, use } = setup(t);
    const m = mark();
    const r = await use('run_command', { command: chain(`sleep ${m}`, root), wait_sec: 0.1 });
    for (let i = 0; i < 100 && !left(m).some(l => /\d\s+\S+\s+sleep /.test(l)); i++) await wait(50);
    assert.ok(left(m).length, 'A 在跑');
    const t0 = Date.now();
    if (how === '一轮结束') await exec.close();
    else await use('command_stop', { id: /编号 (c-\w+)/.exec(r.text)![1] });
    assert.ok(Date.now() - t0 < 5000, '停得快');
    await wait(700);
    assert.equal(fs.existsSync(path.join(root, 'B')), false, `${how}：B 执行了`);
    assert.deepEqual(left(m), [], `${how}：有残余进程`);
  }
});

test('主命令退出了，留在后台的一串也停干净', unix, async t => {
  const { root, exec, use } = setup(t);
  const m = mark();
  await use('run_command', { command: `(trap '' TERM; sleep ${m}; touch B) >/dev/null 2>&1 & echo ok`, wait_sec: 3 });
  assert.ok(left(m).length);
  await exec.close();
  await wait(500);
  assert.equal(fs.existsSync(path.join(root, 'B')), false);
  assert.deepEqual(left(m), []);
});

test('每次问我的“跑测试”：停止后脚本里后面的命令不执行', unix, async t => {
  const { root, tools } = setup(t);
  const m = mark();
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: `sleep ${m}; touch B` } }));
  const abort = new AbortController();
  const p = tools.call('run_test', {}, abort.signal).catch(e => e as Error);
  for (let i = 0; i < 100 && !left(m).some(l => /\s+sleep /.test(l)); i++) await wait(50);
  assert.ok(left(m).length);
  abort.abort();
  assert.ok(await p instanceof Error);
  await wait(700);
  assert.equal(fs.existsSync(path.join(root, 'B')), false);
  assert.deepEqual(left(m), []);
});

test('停止时 git 来得及收拾：不留 index.lock，后面的命令也不跑', unix, async t => {
  const { root, exec, use } = setup(t);
  const m = mark();
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a');
  git('add', '.');
  git('commit', '-qm', 'a');
  fs.writeFileSync(path.join(root, '.git/hooks/pre-commit'), `#!/bin/sh\nsleep ${m}\ntouch B\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'a.txt'), 'b');
  await use('run_command', { command: `git -c user.name=t -c user.email=t@example.com commit -qam b; touch B`, wait_sec: 0.1 });
  for (let i = 0; i < 100 && !left(m).length; i++) await wait(50);
  assert.ok(fs.existsSync(path.join(root, '.git/index.lock')), '提交中途锁着');
  await exec.close();
  await wait(500);
  assert.equal(fs.existsSync(path.join(root, '.git/index.lock')), false);
  assert.equal(fs.existsSync(path.join(root, 'B')), false);
  assert.deepEqual(left(m), []);
});
