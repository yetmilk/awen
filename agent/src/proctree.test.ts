// proctree.ts：从某个进程往下找整棵树、结束它们。真进程测试只结束测试自己开的进程。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { descendants, killDescendants, listProcs, parseProcs } from './proctree';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};
async function waitFor<T>(fn: () => T, ms = 10_000): Promise<NonNullable<T>> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = fn();
    if (v) return v as NonNullable<T>;
    await sleep(50);
  }
  throw new Error('等不到');
}

test('parseProcs / descendants：整棵树，父在前', () => {
  const rows = parseProcs('1 0\r\n10 1\n11 10\n12 11\n20 1\n13 10\n垃圾行\n');
  assert.deepEqual(descendants(rows, 10), [11, 13, 12]);
  assert.deepEqual(descendants(rows, 99), []);
});

test('descendants：父 pid 被复用的（子进程比父进程早创建）不算', () => {
  // 10 是新进程（创建于 500）；11 的父 pid 也写着 10，但它创建于 100，原来的父进程早没了，pid 10 被复用
  const rows = parseProcs('10 1 500\n11 10 100\n12 10 600\n13 12 700\n');
  assert.deepEqual(descendants(rows, 10), [12, 13]);
});

test('listProcs 能列出本进程', async () => {
  const rows = await listProcs();
  assert.ok(rows.some((r) => r.pid === process.pid && r.ppid === process.ppid));
});

test('killDescendants：子、孙、曾孙都结束，根和别的进程不动', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proctree-'));
  const pidFile = path.join(dir, 'pids.txt');
  // 根进程 → 子进程 → 孙进程（模拟 agent → Claude Code → 它开的 npm / 开发服务器）
  const grand = "setInterval(()=>{},1000)";
  const kid = `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore'}); require('fs').appendFileSync(${JSON.stringify(pidFile)}, c.pid+'\\n'); setInterval(()=>{},1000)`;
  const root = `for (let i=0;i<2;i++){ const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(kid)}],{stdio:'ignore'}); require('fs').appendFileSync(${JSON.stringify(pidFile)}, c.pid+'\\n'); } setInterval(()=>{},1000)`;
  const bystander = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  const r = spawn(process.execPath, ['-e', root], { stdio: 'ignore' });
  try {
    const pids = await waitFor(() => {
      const l = fs.existsSync(pidFile) ? fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number) : [];
      return l.length >= 4 ? l : undefined;
    });
    assert.ok(pids.every(alive));
    const killed = await killDescendants(r.pid!);
    for (const p of pids) assert.ok(killed.includes(p), `结束名单里有 ${p}`);
    await waitFor(() => pids.every((p) => !alive(p)), 8000);
    assert.ok(alive(r.pid!), '根进程不动');
    assert.ok(alive(bystander.pid!), '别的进程不动');
  } finally {
    r.kill();
    bystander.kill();
  }
});
