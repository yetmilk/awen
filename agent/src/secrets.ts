// 这台电脑上的凭据（只存本机，见 shared/connect.ts）：
// - ~/.errand/secrets/openai.json：OpenAI API Key（在手机上填的，加密传过来解开后存这里）
// - ~/.errand/secrets/connect-key.pem：解密用的私钥（公钥上报给 relay，手机用它加密 Key）
// 文件权限 600（Windows 上再用 icacls 去掉继承的权限，只留当前用户）。日志里只写末 4 位。
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { awenHome } from './diskguard';

export const secretsDir = () => process.env.ERRAND_SECRETS_DIR || path.join(awenHome(), 'secrets');

/** 只让当前用户读写 */
function lockDown(file: string) {
  try {
    fs.chmodSync(file, 0o600);
  } catch {}
  if (process.platform === 'win32') {
    const user = process.env.USERNAME || os.userInfo().username;
    execFile('icacls', [file, '/inheritance:r', '/grant:r', `${user}:F`], { windowsHide: true }, () => {});
  }
}

function writeSecret(name: string, text: string) {
  const dir = secretsDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const f = path.join(dir, name);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, f);
  lockDown(f);
}

export function readOpenAiKey(): string | undefined {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(secretsDir(), 'openai.json'), 'utf8'));
    return typeof j?.apiKey === 'string' && j.apiKey ? j.apiKey : undefined;
  } catch {
    return undefined;
  }
}

export function writeOpenAiKey(apiKey: string) {
  writeSecret('openai.json', JSON.stringify({ apiKey, savedAt: new Date().toISOString() }));
}

export function deleteOpenAiKey() {
  try {
    fs.rmSync(path.join(secretsDir(), 'openai.json'), { force: true });
  } catch {}
}

export const keyTail = (k: string) => k.slice(-4);

let pair: { publicKey: string; privateKey: crypto.KeyObject } | undefined;

/** 加密 Key 用的密钥对（第一次用时生成，私钥存本机） */
export function connectKeys() {
  if (pair && fs.existsSync(path.join(secretsDir(), 'connect-key.pem'))) return pair;
  const f = path.join(secretsDir(), 'connect-key.pem');
  let priv: crypto.KeyObject | undefined;
  try {
    priv = crypto.createPrivateKey(fs.readFileSync(f, 'utf8'));
  } catch {}
  if (!priv) {
    const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    priv = kp.privateKey;
    writeSecret('connect-key.pem', priv.export({ type: 'pkcs8', format: 'pem' }) as string);
  }
  const publicKey = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' }).toString('base64');
  pair = { publicKey, privateKey: priv };
  return pair;
}

/** 手机用公钥加密的 Key（RSA-OAEP、SHA-256，base64）解开 */
export function decryptFromPhone(b64: string): string {
  const buf = Buffer.from(String(b64 ?? ''), 'base64');
  if (!buf.length || buf.length > 1024) throw new Error('加密内容不对');
  try {
    return crypto.privateDecrypt({ key: connectKeys().privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, buf).toString('utf8');
  } catch {
    throw new Error('解不开：可能这台电脑的密钥换过了，刷新页面再填一次');
  }
}
