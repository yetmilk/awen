import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import safety from '../src/runtime-safety.js';

const roots = new Set();
export function testRoot() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-test-')));
  roots.add(root);
  return root;
}

// 只接受本进程新建的临时目录。旧版安装包也要显式关闭接管，不能只靠新版的保护。
export function launchDesktop(root, exe, args, { env, ...options }) {
  if (!roots.has(root) || !safety.loopback(env.ERRAND_URL)) throw Error('桌面测试必须使用独立目录和本地 relay');
  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });
  const fixture = process.platform === 'win32' && env.ERRAND_GIT_HOST_TEST === '1' &&
    env.ERRAND_GIT_AGENT_DIR === path.join(root, 'repo', 'agent') && env.ERRAND_STARTUP_DIR === path.join(root, 'Startup');
  // 不把父进程的自启目录、测试开关或令牌传给旧版 App。
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(RELAY_|AWEN_AGENT_TOKEN|ELECTRON_RUN_AS_NODE|ERRAND_(STARTUP_DIR|GIT_|AGENT_TOKEN|LAUNCH_AGENTS_DIR|PKG_HOME))/i.test(key)));
  if (fixture) Object.assign(clean, {
    ERRAND_GIT_HOST_TEST: '1', ERRAND_GIT_AGENT_DIR: env.ERRAND_GIT_AGENT_DIR, ERRAND_STARTUP_DIR: env.ERRAND_STARTUP_DIR,
  });
  return spawn(exe, args, { ...options, env: {
    ...clean, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    NODE_ENV: 'test', HOME: home, USERPROFILE: home, ERRAND_TEST_ROOT: root,
    ERRAND_USER_DATA: path.join(root, 'userdata'), ERRAND_FAKE_LOGIN_ITEM: '1',
    ERRAND_IGNORE_GIT_AGENT: '1', ERRAND_NO_GIT_HOST: fixture ? '0' : '1', ERRAND_SKIP_TASKS: '1',
    ERRAND_AGENT_HOME: '', ERRAND_HOME: '', ERRAND_DATA_DIR: '', ERRAND_PREV_DATA_DIRS: '',
    ERRAND_AGENT_TOKEN: '', RELAY_AGENT_TOKEN: '', ERRAND_LAUNCH_AGENTS_DIR: '',
  } });
}
