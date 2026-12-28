// 源码版（git）电脑端转成安装包版：和普通用户跑同一个电脑端、走同一条更新链路，源码目录只留着开发用。
// 沿用原来的身份（令牌、machineId）、项目、模型账号和数据目录，服务器上还是同一台电脑；以前的附件、成品留在原处接着能读（oldLocalDirs）。
// 这里只管文件（方便单独测试），停进程、挪开机自启、起新的在 local.js 的 convertGitAgent。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const binding = require('./binding');

const MARKER = 'moved-to-app'; // 和 agent/src/handover.ts 的 MOVED_TO_APP 一致

/** 用原来的配置算出安装包版的配置和 local.json 要改的字段；配置读不出令牌就报错（什么都没动） */
function plan(spec, home = os.homedir()) {
  const cfg = binding.read(path.join(spec.dir, 'config.json'));
  if (!cfg.relayUrl || !cfg.agentToken) throw new Error(`读不到源码版的配置（${path.join(spec.dir, 'config.json')}）`);
  const abs = (p) => path.resolve(spec.dir, String(p).replace(/^~(?=[/\\]|$)/, home));
  const { dataDir, ...rest } = cfg;
  const dir = abs((spec.env && spec.env.ERRAND_HOME) || dataDir || path.join(home, '.errand'));
  const machineId = binding.localId(cfg);
  // 启动项里另外配的（代理、模型账号目录……）接着用；PATH 由 App 自己算，ERRAND_* 是管源码版用的
  const extra = Object.fromEntries(Object.entries(spec.env || {}).filter(([k]) => !/^(PATH$|ERRAND_|NODE_)/i.test(k)));
  return {
    config: {
      ...rest,
      machineId,
      machineName: cfg.machineName || os.hostname(),
      projects: (Array.isArray(cfg.projects) ? cfg.projects : []).map((p) => ({ ...p, path: abs(p.path) })),
      oldLocalDirs: [...new Set([...(cfg.oldLocalDirs || []), path.join(spec.dir, '.local')])],
    },
    local: { mode: 'agent', machineId, ...(cfg.username ? { username: cfg.username } : {}), dataDir: dir, dataDirChosen: true, gitAgent: null, agentEnv: extra, convertedFrom: { dir: spec.dir, at: Date.now() } },
  };
}

/** 写安装包版的配置；原来有一份（以前断开过、换过方式）先留备份 */
function writeConfig(file, config) {
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.before-convert-${Date.now()}`);
  binding.write(file, config);
}

/** 源码版以后不再当电脑端跑（agent/src/index.ts 看到这个文件就退出） */
function markMoved(dir) {
  fs.mkdirSync(path.join(dir, '.local'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.local', MARKER), new Date().toISOString());
}

module.exports = { plan, writeConfig, markMoved, MARKER };
