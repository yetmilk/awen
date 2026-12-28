// 在电脑本机上断开 / 接账号（源码版、没装桌面 App 时用；有桌面 App 的在它的“本机设置”里点）：
//   npm run unbind              断开现在的账号（要确认；加 -- --yes 不问）
//   npm run bind                出一个 6 位数，在新账号的“添加电脑”里填
//   npm run bind -- <安装码>     用新账号“添加电脑”里生成的 10 位安装码直接接
// 只改 config.json；正在跑的电脑端看到令牌变了会自己换过去。
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { bindConfig, isUnbound, localMachineId, readRaw, unbindConfig } from './binding';

const [cmd, ...args] = process.argv.slice(2);
const file = path.resolve(process.env.ERRAND_CONFIG || 'config.json');
const raw = readRaw(file);
const base = new URL(raw.relayUrl);
base.protocol = base.protocol === 'ws:' ? 'http:' : 'https:';
const device = () => ({ hostname: os.hostname(), machineName: raw.machineName, os: `${os.platform()} ${os.release()}`, machineId: localMachineId(raw), homes: raw.homes ?? {} });

async function post(p: string, body: unknown, token?: string) {
  const res = await fetch(new URL(p, base.origin), {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `服务器返回 ${res.status}`), { status: res.status });
  return data;
}

async function unbind() {
  if (isUnbound(file)) return console.log('这台电脑没有接账号，不用断开。要接上：npm run bind');
  if (!args.includes('--yes')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const a = await rl.question(`把「${raw.machineName || raw.machineId}」和现在的账号断开？正在干的事会停下，项目文件不动。(y/N) `);
    rl.close();
    if (!/^y(es)?$/i.test(a.trim())) return console.log('没有断开');
  }
  let r: any = {};
  try {
    r = await post('/api/agent/unbind', { machineId: localMachineId(raw), pair: true }, raw.agentToken);
  } catch (err) {
    if ((err as { status?: number }).status !== 401) console.log(`没能通知服务器（${(err as Error).message}），只清掉了这台电脑上的登录；原账号里它会显示离线，可以在那边移除。`);
  }
  // 电脑端在跑的话已经自己清好了（带着配对码），别盖掉
  if (!isUnbound(file)) unbindConfig(file, { token: raw.agentToken, pair: r.pair, username: r.username, machineId: r.machineId });
  console.log('已断开。');
  if (r.pair) console.log(`接到别的账号：登录那个账号，「设置 → 电脑 → 添加电脑」填 ${r.pair.code}（10 分钟内有效）。过期了就运行 npm run bind。`);
  else console.log('接到别的账号：npm run bind');
}

async function bind() {
  if (!isUnbound(file)) throw new Error('这台电脑还接在一个账号上，先运行 npm run unbind');
  if (args[0]) bindConfig(file, await post('/api/pair/redeem', { ...device(), code: args[0] }));
  else {
    const p = await post('/api/pair/start', device());
    console.log(`登录要接的账号，「设置 → 电脑 → 添加电脑」填 ${p.code}（10 分钟内有效），或者打开 ${p.url}`);
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const r = await post('/api/pair/poll', { secret: p.secret });
      if (r.status === 'pending') continue;
      if (r.status !== 'approved') throw new Error(r.status === 'rejected' ? '那边点了“不是我的电脑”' : '过期了，再运行一次');
      bindConfig(file, r);
      break;
    }
  }
  console.log(`已接到账号「${readRaw(file).username}」。电脑端在后台运行的话，几秒后就会连上；自己用 npm start 开的，要重新开一次。`);
}

(cmd === 'unbind' ? unbind() : bind()).catch((err) => {
  console.error(err.message);
  process.exit(1);
});
