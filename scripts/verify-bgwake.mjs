// 真实场景验证：工人把 sleep 放后台、结束这一轮之后，几分钟内有没有被叫醒接着做（见 docs/bg-tasks.md）。
// 用法：node scripts/verify-bgwake.mjs <工人会话 id> [--max-min 9] [--file 本地 events.jsonl]
//   不给 --file 就 ssh 到服务器读 /opt/remote-claude/relay/data/events/<id>.jsonl（DEPLOY_SSH_KEY / DEPLOY_HOST 可改）
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const sid = args.find((a) => !a.startsWith('--'));
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
if (!sid) {
  console.error('用法：node scripts/verify-bgwake.mjs <工人会话 id> [--max-min 9] [--file events.jsonl]');
  process.exit(2);
}
const maxMin = Number(opt('--max-min', 9));
let text;
if (opt('--file')) text = fs.readFileSync(opt('--file'), 'utf8');
else {
  const key = process.env.DEPLOY_SSH_KEY || path.join(os.homedir(), '.ssh', process.platform === 'win32' ? 'id_ed25519_remote_claude' : 'id_ed25519');
  const host = process.env.DEPLOY_HOST || 'root@203.0.113.10';
  text = execFileSync('ssh', ['-i', key, '-o', 'BatchMode=yes', host, `cat /opt/remote-claude/relay/data/events/${sid}.jsonl`], { encoding: 'utf8', maxBuffer: 64 << 20 });
}
const ev = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const hhmm = (ts) => new Date(ts + 8 * 3600e3).toISOString().slice(11, 19);

// 最后一次放后台的命令（run_in_background）
const bgIdx = ev.findLastIndex((e) => e.kind === 'tool' && e.input?.run_in_background);
if (bgIdx < 0) {
  console.log('✘ 没找到 run_in_background 的命令');
  process.exit(1);
}
const bg = ev[bgIdx];
const sleepSec = Number(/sleep\s+(\d+)|Start-Sleep\s+(?:-Seconds\s+)?(\d+)/i.exec(String(bg.input.command))?.slice(1).find(Boolean) ?? 0);
console.log(`${hhmm(bg.ts)} 放后台：${String(bg.input.command).slice(0, 100)}（预计 ${sleepSec} 秒后结束）`);
// 这一轮结束
const endIdx = ev.findIndex((e, i) => i > bgIdx && e.kind === 'status' && e.state !== 'running');
if (endIdx < 0) {
  console.log('… 这一轮还没结束（工人在前台等，不是这次要验的情况）');
  process.exit(1);
}
const end = ev[endIdx];
console.log(`${hhmm(end.ts)} 这一轮结束（${end.state}${end.parked ? `，停靠：${end.parked.bg} 个后台任务` : '，没有停靠'}）`);
for (const e of ev.slice(bgIdx, endIdx + 1)) if (e.kind === 'notice') console.log(`         提示：${e.text.slice(0, 100)}`);
// 之后第一次醒来：自己开新一轮（status running 前没有用户消息）或系统叫醒（user source wait-wake）或别人发消息
let woke;
for (let i = endIdx + 1; i < ev.length; i++) {
  const e = ev[i];
  if (e.kind === 'status' && e.bgLost) console.log(`${hhmm(e.ts)} 电脑端报：后台任务${e.bgLost.why === 'ended' ? '结束了没人接' : '停了'}`);
  if (e.kind === 'user') { woke = { ts: e.ts, by: e.source === 'wait-wake' ? '系统叫醒（wait-wake）' : `消息（${e.source || 'user'}）` }; break; }
  if (e.kind === 'status' && e.state === 'running') { woke = { ts: e.ts, by: '自己醒（后台完成，Claude Code 开新一轮）' }; break; }
}
const due = Math.max(end.ts, bg.ts + sleepSec * 1000);
if (!woke) {
  const late = Math.round((Date.now() - due) / 60000);
  console.log(`✘ 到现在还没醒（后台任务应该在 ${hhmm(due)} 结束，已过 ${late} 分钟）`);
  process.exit(1);
}
const gap = (woke.ts - due) / 60000;
console.log(`${hhmm(woke.ts)} 醒来：${woke.by}，后台结束后 ${gap.toFixed(1)} 分钟`);
const done = ev.slice(endIdx + 1).find((e) => e.kind === 'report' && e.status === 'done');
if (done) console.log(`${hhmm(done.ts)} 工人报 done：${String(done.text).slice(0, 100)}`);
const ok = gap <= maxMin && !/消息（(user|lead)）/.test(woke.by);
console.log(ok ? `✔ 通过：${maxMin} 分钟内没人催就自己接着做了` : `✘ 不通过：${gap > maxMin ? `超过 ${maxMin} 分钟` : '是靠人发消息才醒的'}`);
process.exit(ok ? 0 : 1);
