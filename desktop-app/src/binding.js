// 这台电脑接在哪个账号上：读写电脑端 config.json 里的令牌（格式同 agent/src/binding.ts），断开后请服务器收尾。只用 node 自带模块。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function read(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return {}; }
}
/** 要改写时用：没有这个文件当空的；读不了就报错，不拿空配置盖掉；内容坏了留一份备份再重写 */
function readForWrite(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`读不了电脑端的配置：${err.message}`);
  }
  try { return JSON.parse(text); } catch {
    fs.copyFileSync(file, `${file}.bad-${Date.now()}`);
    return {};
  }
}
const localId = (cfg) => String(cfg.machineId || os.hostname()).toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '') || 'pc';
function write(file, raw) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(raw, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

/** 在各个账号里用过的电脑 id（用户名 → id）：接回来还是原来那台。以前配对的只记在 local.json */
function homes(cfg, local = {}) {
  const user = cfg.username || local.username;
  return { ...(cfg.homes || {}), ...(user && cfg.agentToken ? { [user]: cfg.machineId || local.machineId || localId(cfg) } : {}) };
}

/** was：服务器说的原来那个账号和 id（release 的返回），比本机记的准 */
const known = (was) => (was && was.username && was.machineId ? { [was.username]: was.machineId } : {});

function bind(file, r, local, was) {
  const { unbound, ...old } = readForWrite(file);
  write(file, {
    ...old, relayUrl: r.relayUrl, agentToken: r.agentToken, machineId: r.machineId, machineName: r.machineName, projects: old.projects || [],
    username: r.username, homes: { ...homes(old, local), ...known(was), [r.username]: r.machineId },
  });
}

/** 清掉令牌；项目、模型账号这些设置留着 */
function unbind(file, local, was) {
  const raw = readForWrite(file);
  if (!raw.relayUrl) return;
  const { agentToken, username, ...rest } = raw;
  write(file, { ...rest, homes: { ...homes(raw, local), ...known(was) }, unbound: { at: Date.now() } });
}

/** 凭原来的令牌告诉服务器：这台电脑不在那个账号里了。to：刚接上的新令牌（还是同一个账号同一台就什么都不做） */
async function release(old, { to } = {}) {
  const u = new URL(old.relayUrl);
  const res = await fetch(new URL('/api/agent/unbind', `${u.protocol === 'ws:' ? 'http:' : 'https:'}//${u.host}`), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${old.agentToken}` },
    body: JSON.stringify({ machineId: localId(old), ...(to ? { to } : {}) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw Object.assign(new Error(`服务器返回 ${res.status}`), { status: res.status });
  return res.json();
}

module.exports = { read, write, localId, homes, bind, unbind, release };
