// 只有正式安装包、系统默认的用户目录和普通启动方式同时得到确认，才能管理本机服务。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function realSession(app, env = process.env, argv = process.argv, platform = process.platform) {
  try {
    if (app.isPackaged !== true || !['darwin', 'win32'].includes(platform)) return false;
    if ('NODE_ENV' in env && env.NODE_ENV !== 'production') return false;
    if (Object.keys(env).some(k => /^(CI$|NODE_TEST|NODE_OPTIONS|TEST$|E2E|ELECTRON_IS_TEST|JEST|VITEST|MOCHA|PLAYWRIGHT|PW_|CYPRESS|SELENIUM|WEBDRIVER|PUPPETEER|ELECTRON_RUN_AS_NODE|CHROMEDRIVER|ERRAND_(TEST|E2E|FAKE|IGNORE_GIT|NO_GIT|GIT_|USER_DATA|AGENT_HOME|HOME|DATA_DIR|STARTUP|LAUNCH_AGENTS|URL|QUIT_AFTER|SNAPSHOT))/i.test(k))) return false;
    if (argv.some(a => /^--(remote-debugging|enable-automation|headless|inspect|test|user-data-dir|webdriver|no-sandbox)/i.test(a))) return false;
    if (['remote-debugging-port', 'remote-debugging-pipe', 'enable-automation', 'headless', 'user-data-dir'].some(k => app.commandLine.hasSwitch(k))) return false;
    const base = app.getPath('appData');
    const expected = path.join(base, 'Errand'); // 旧名保留，匹配已安装的应用目录或进程
    if (!path.isAbsolute(base) || app.getPath('userData') !== expected) return false;
    if (platform === 'darwin' && base !== path.join(os.userInfo().homedir, 'Library', 'Application Support')) return false;
    if (platform === 'win32' && base !== env.APPDATA) return false;
    for (const dir of [expected, path.join(expected, 'agent-home')]) {
      try { if (!fs.lstatSync(dir).isDirectory()) return false; }
      catch (e) { if (e.code !== 'ENOENT') return false; }
    }
    return true;
  } catch { return false; }
}

function loopback(url) {
  try {
    const u = new URL(url);
    return ['http:', 'ws:'].includes(u.protocol) && u.hostname === '127.0.0.1' && !!u.port && !u.username && !u.password;
  } catch { return false; }
}

function configure(app) {
  if (realSession(app)) return { system: true };
  const e = process.env;
  // 即使自动化程序漏设 userData，也不能打开真实登录会话、旧的 git 配置或电脑令牌。
  const root = e.ERRAND_TEST_ROOT;
  const harness = root && path.isAbsolute(root) && /^awen-test-[\w-]+$/.test(path.basename(root)) &&
    fs.realpathSync(root) === root && e.ERRAND_USER_DATA === path.join(root, 'userdata') &&
    e.HOME === path.join(root, 'home') && loopback(e.ERRAND_URL);
  const dir = harness ? e.ERRAND_USER_DATA : fs.mkdtempSync(path.join(os.tmpdir(), 'awen-isolated-'));
  fs.mkdirSync(dir, { recursive: true });
  if (fs.realpathSync(dir) !== path.join(fs.realpathSync(path.dirname(dir)), path.basename(dir))) throw Error('不安全的测试目录');
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
  if (!harness) {
    e.ERRAND_NO_APP_UPDATE = '1';
    e.HOME = e.USERPROFILE = dir;
  }
  if (!loopback(e.ERRAND_URL)) e.ERRAND_URL = 'http://127.0.0.1:9/';
  for (const k of ['AGENT_HOME', 'HOME', 'DATA_DIR', 'PREV_DATA_DIRS', 'LAUNCH_AGENTS_DIR']) delete e['ERRAND_' + k];
  e.ERRAND_FAKE_LOGIN_ITEM = '1';
  e.ERRAND_SKIP_TASKS = '1';
  // Windows 真机集成测试只管理本轮生成的假仓库和假启动文件夹。
  if (harness && process.platform === 'win32' && e.ERRAND_GIT_HOST_TEST === '1' &&
      /^Local\\ErrandE2EGitHost-\d+$/.test(e.ERRAND_LOOP_MUTEX)) {
    const git = path.join(root, 'repo', 'agent');
    const startup = path.join(root, 'Startup');
    if (e.ERRAND_GIT_AGENT_DIR === git && e.ERRAND_STARTUP_DIR === startup &&
        fs.realpathSync(git) === git && fs.realpathSync(startup) === startup) return { git, startup };
  }
  return { bundled: !!harness };
}
module.exports = { realSession, loopback, configure };
