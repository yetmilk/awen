// 给接活程序（和环境检查、一键安装）用的 PATH。
// 从访达 / 程序坞打开的 Mac App 只拿到很短的 PATH（/usr/bin:/bin:/usr/sbin:/sbin），用户在终端里用的
// Claude Code（nvm / npm 全局装的、自己加到 PATH 的）都找不到，于是会落到 Homebrew 里可能很旧的那个。
// 做法：先用用户登录 shell 里的 PATH（和终端里一样），再接上 App 自己的 PATH，最后补常见目录兜底。
// 顺序要紧：靠前的先被找到，兜底目录不能排在用户自己的 PATH 前面。
'use strict';

const { execFileSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const MARK = '__ERRAND_PATH__';

/** 纯函数：按顺序合并、去重 */
function buildAgentPath({ platform, home, envPath = '', shellPath = '', localAppData = '' }) {
  const delim = platform === 'win32' ? ';' : ':';
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const extra = platform === 'win32'
    ? [join(home, '.local', 'bin'), 'C:\\Program Files\\Git\\cmd', join(localAppData, 'Programs', 'Git', 'cmd')]
    : [join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  const split = (s) => String(s || '').split(delim).filter(Boolean);
  return [...new Set([...split(shellPath), ...split(envPath), ...extra])].join(delim);
}

/** 从 shell 输出里取出 PATH（rc 文件可能打印别的东西，用标记包起来） */
function parseShellOutput(out) {
  const m = String(out || '').match(new RegExp(`${MARK}(.*?)${MARK}`, 's'));
  return m ? m[1].trim() : '';
}

let cached = null;
/** Mac / Linux：问一次用户的登录 shell 要 PATH（3 秒超时，失败就当没有）；Windows 不需要 */
function loginShellPath(o = {}) {
  const { platform = process.platform, shell = process.env.SHELL || '/bin/zsh', timeout = 3000 } = o;
  if (platform === 'win32') return '';
  const useCache = !o.shell; // 测试指定了 shell 就不走缓存
  if (useCache && cached !== null) return cached;
  let v = '';
  try {
    const out = execFileSync(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], {
      encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' }, // oh-my-zsh 别在这时候自更新
    });
    v = parseShellOutput(out);
  } catch {
    v = '';
  }
  if (useCache) cached = v;
  return v;
}

function agentPath() {
  return buildAgentPath({
    platform: process.platform,
    home: os.homedir(),
    envPath: process.env.PATH,
    shellPath: loginShellPath(),
    localAppData: process.env.LOCALAPPDATA,
  });
}

module.exports = { agentPath, buildAgentPath, parseShellOutput, loginShellPath };
