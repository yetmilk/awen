// 设置 → 模型账号（每台电脑一张卡）：在某台电脑上接入 ChatGPT 订阅（Codex 设备码登录）或 OpenAI API Key。
// 凭据只存在那台电脑上：
// - API Key：手机上用这台电脑上报的公钥（RSA-OAEP / SHA-256）加密后发出，relay 只转发看不懂的密文、不存、不写日志；
//   电脑解密后存进 ~/.errand/secrets/openai.json（只有本机用户能读），之后只上报末 4 位。
// - ChatGPT 订阅：电脑上运行 codex login --device-auth，把登录页地址和一次性验证码报给手机，用户在手机浏览器里登录、输入验证码；
//   登录凭据由 Codex 自己存在这台电脑的 ~/.codex/auth.json，Awen 不读、不传。
import type { GeminiConnectState } from './gemini';

// agent：agent/src/connect.ts；relay：relay/src/connect.ts；网页：relay/public/connect.js。

/** 设备码登录的进度 */
export interface DeviceLogin {
  phase: 'starting' | 'code' | 'done' | 'failed';
  /** 打开这个地址登录（phase code） */
  url?: string;
  /** 一次性验证码（phase code；只在这台电脑和你的手机之间显示，过期作废） */
  code?: string;
  /** 验证码大约什么时候过期 */
  expiresAt?: number;
  error?: string;
}

/** 测连接的结果 */
export interface ConnectTest {
  which: 'key' | 'subscription';
  ok: boolean;
  at: number;
  message: string;
}

/** 一台电脑的 OpenAI 接入状态（agent 上报：connect_state） */
export interface ConnectState {
  /** 加密 API Key 用的公钥（SPKI DER，base64） */
  pubKey?: string;
  codex: { installed: boolean; version?: string; installing?: boolean; error?: string };
  /** Codex 用 ChatGPT 账号登录了 */
  chatgpt: boolean;
  login?: DeviceLogin;
  /** 填了 API Key（只报末 4 位）；from：在哪填的（env / config 里写的不能在手机上删） */
  apiKey?: { tail: string; from: 'secrets' | 'config' | 'env' };
  test?: ConnectTest;
  /** 正在做的事（测试中…） */
  busy?: string;
  /** Gemini（Google 账号登录的 Antigravity CLI，见 shared/gemini.ts）；老电脑端不报 */
  gemini?: GeminiConnectState;
}

export type ConnectAction = 'install_codex' | 'login_start' | 'login_cancel' | 'logout' | 'set_key' | 'remove_key' | 'test_key' | 'test_subscription' | 'refresh_models'
  | 'gemini_install' | 'gemini_login_start' | 'gemini_login_code' | 'gemini_login_cancel' | 'gemini_logout' | 'gemini_refresh';

export const CONNECT_ACTIONS: ConnectAction[] = ['install_codex', 'login_start', 'login_cancel', 'logout', 'set_key', 'remove_key', 'test_key', 'test_subscription', 'refresh_models',
  'gemini_install', 'gemini_login_start', 'gemini_login_code', 'gemini_login_cancel', 'gemini_logout', 'gemini_refresh'];

/** API Key 的样子（sk- 开头，加密前在手机上先查一遍，电脑上再查一遍） */
export const OPENAI_KEY_RE = /^sk-[A-Za-z0-9_\-]{20,300}$/;
