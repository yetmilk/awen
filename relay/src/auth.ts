import crypto from 'node:crypto';
import { config } from './env';
import { activeAccount, legacyAccountId, safeEqual, type Account } from './accounts';

const TOKEN_DAYS = 90;

function sign(payload: string) {
  return crypto.createHmac('sha256', config.secret).update(payload).digest('base64url');
}

/** 登录令牌：client.<账号 id>.<改密码次数>.<过期时间>.<签名> */
export function issueToken(a: Account): string {
  const exp = Date.now() + TOKEN_DAYS * 86400_000;
  const payload = `client.${a.id}.${a.tokenGen ?? 0}.${exp}`;
  return `${payload}.${sign(payload)}`;
}

/** 校验登录令牌，每次都查一下账号还在、没停用、没改过密码。返回账号。 */
export function verifyToken(token: string | null | undefined): Account | null {
  if (!token) return null;
  const i = token.lastIndexOf('.');
  if (i < 0) return null;
  const payload = token.slice(0, i);
  if (!safeEqual(token.slice(i + 1), sign(payload))) return null;
  const parts = payload.split('.');
  if (parts[0] !== 'client' || (parts.length !== 2 && parts.length !== 4)) return null;
  // 升级前签发的令牌（client.<过期时间>）：只有知道全局密码的人才拿得到，算管理员的
  const [accountId, gen, exp] = parts.length === 2 ? [legacyAccountId, '0', parts[1]] : parts.slice(1);
  if (!(Number(exp) > Date.now())) return null;
  const a = activeAccount(accountId);
  return a && String(a.tokenGen ?? 0) === gen ? a : null;
}
