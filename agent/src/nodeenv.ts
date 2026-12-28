// 安装包版的电脑端是桌面 App 用 Electron 当 Node 跑的（ELECTRON_RUN_AS_NODE=1），另外带着一串只给电脑端自己看的环境变量。
// - 执行 AI、终端不能继承它们：带着 ELECTRON_RUN_AS_NODE，用户项目里的 electron . 会变成普通 node；带着 ERRAND_PACKAGED，
//   在 Awen 自己的仓库里跑测试会当成安装包版、碰到真实的数据目录。用 workerEnv 去掉。
// - 反过来，用 process.execPath 起我们自己的脚本（MCP 工具桥）时必须带上：Codex 起 MCP 时不继承环境变量，不写明就会再开一个 App。用 asNode。
// 源码版什么都不改。
import fs from 'node:fs';
import path from 'node:path';

const PRIVATE = ['ELECTRON_RUN_AS_NODE', 'NODE_PATH', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE', 'ERRAND_PACKAGED', 'ERRAND_PKG_HOME', 'ERRAND_DATA_DIR', 'ERRAND_PREV_DATA_DIRS', 'ERRAND_BAD_VERSIONS', 'ERRAND_APP_VERSION', 'ERRAND_APP_PUSH'];
const inApp = (env: NodeJS.ProcessEnv) => env.ELECTRON_RUN_AS_NODE === '1' || env.ERRAND_PACKAGED === '1';

/** 给执行 AI / 终端的环境变量（返回新的一份） */
export function workerEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  if (inApp(env)) for (const k of PRIVATE) delete out[k];
  return out;
}

/** 用 process.execPath 跑脚本要另外带的环境变量 */
export const asNode = (env: NodeJS.ProcessEnv = process.env): Record<string, string> => (env.ELECTRON_RUN_AS_NODE === '1' ? { ELECTRON_RUN_AS_NODE: '1' } : {});

/** 是不是能运行的程序文件：PATH 里会有同名文件夹（emsdk 目录在 PATH 上时，里面的 node/ 是文件夹），只看存不存在会拿文件夹去启动 */
export function isProgram(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 用户自己装的 node（安装包版才找）；没有就是 undefined */
function systemNode(env: NodeJS.ProcessEnv): string | undefined {
  const exe = process.platform === 'win32' ? 'node.exe' : 'node';
  return (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe)).find(isProgram);
}

/** 跑 JS 命令行（npm 装的 codex.js）、钩子脚本用哪个 node：安装包版优先用户自己的 node，这样不用把 ELECTRON_RUN_AS_NODE 传下去 */
export const nodeBin = (env: NodeJS.ProcessEnv = process.env): string => (env.ELECTRON_RUN_AS_NODE === '1' && systemNode(env)) || process.execPath;

/** 给 Codex / Gemini 命令行的环境变量：没有系统 node 时它们自己可能就是用 App 跑的，得留着 ELECTRON_RUN_AS_NODE */
export function cliEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return { ...workerEnv(env), ...(systemNode(env) ? {} : asNode(env)) };
}
