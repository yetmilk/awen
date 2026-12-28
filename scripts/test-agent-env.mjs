// 独立启动电脑端的集成测试不能继承外层电脑端的目录、令牌或连接配置。
import fs from 'node:fs';
import path from 'node:path';

export function testAgentEnv(home, config, { gemini = false } = {}) {
  const cfg = JSON.parse(fs.readFileSync(config, 'utf8'));
  const url = new URL(cfg.relayUrl);
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || !url.port ||
      !cfg.agentToken || [process.env.ERRAND_AGENT_TOKEN, process.env.RELAY_AGENT_TOKEN].includes(cfg.agentToken)) {
    throw Error('电脑端测试需要本地 relay 和独立测试令牌');
  }
  fs.mkdirSync(home, { recursive: true });
  const env = { ...process.env, NODE_ENV: 'test', HOME: home, USERPROFILE: home };
  for (const key of Object.keys(env)) {
    if (/^(ERRAND_|RELAY_|AWEN_AGENT_TOKEN)/i.test(key)) delete env[key];
  }
  // 默认不碰本机装的 agy（Gemini.app 自带的也会被找到）：换了 HOME 它找不到钥匙串，可能在用户屏幕上弹窗。
  // 专门测 Gemini 的：传 { gemini: true }（记得把 Library/Keychains 链接进测试 HOME），或者配置里写 gemini.path
  if (!gemini) env.AGY_BIN = path.join(home, 'no-agy');
  if (process.platform === 'win32') {
    env.APPDATA = path.join(home, 'AppData', 'Roaming');
    env.LOCALAPPDATA = path.join(home, 'AppData', 'Local');
  }
  return env;
}
