// 这台电脑各家能用的型号（原始 ID，从各家实际的接口拿，尽量全）：上报给 relay（providers 消息的 models），选模型的地方照原样列出来。
// - Anthropic：API Key 账号用 x-api-key；订阅账号用 Claude Code 登录的 OAuth 令牌（~/.claude/.credentials.json，macOS 在钥匙串里），
//   都是 GET https://api.anthropic.com/v1/models（分页取全，新的在前）。令牌只在本机用来调这个接口，不上报、不写日志。
// - OpenAI API Key：GET https://api.openai.com/v1/models（按发布时间新的在前；嵌入、语音这类标成 other，列出来但不能选）。
// - ChatGPT 订阅（Codex）：按这台电脑实际用的 codex 版本问 ChatGPT 的 codex/models 接口（新型号只下发给新版本），
//   问不到再读 Codex 自己缓存的 ~/.codex/models_cache.json（models[].slug，按 priority 排），
//   再补一项 codex-image-gen（Codex 自带的画图工具，订阅就能画）。
// 每 6 小时刷新一次；接入 / 删除 Key、登录后马上刷新。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fromCodexLevels, guessEfforts } from '../../shared/effort';
import { CODEX_IMAGE, classifyOpenAi, type ModelEntry, type ModelList, type ProviderId } from '../../shared/routing';

export const MODELS_REFRESH_MS = 6 * 3600_000;
const TIMEOUT_MS = 20_000;

const day = (sec: unknown) => (typeof sec === 'number' && sec > 0 ? new Date(sec * 1000).toISOString().slice(0, 10) : undefined);
const isoDay = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : undefined);

function fail(provider: ProviderId, source: ModelList['source'], error: string): ModelList {
  return { provider, source, at: Date.now(), models: [], error: error.slice(0, 200) };
}

async function getJson(f: typeof fetch, url: string, headers: Record<string, string>) {
  const res = await f(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) throw new Error(`${res.status} ${String(body?.error?.message ?? res.statusText ?? '').slice(0, 120)}`.trim());
  return body;
}

/** Anthropic /v1/models（分页） */
export async function anthropicModels(auth: { apiKey?: string; oauthToken?: string }, f: typeof fetch = fetch): Promise<ModelList> {
  const source = auth.apiKey ? 'anthropic_api' : 'anthropic_oauth';
  const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' };
  if (auth.apiKey) headers['x-api-key'] = auth.apiKey;
  else if (auth.oauthToken) {
    headers.authorization = `Bearer ${auth.oauthToken}`;
    headers['anthropic-beta'] = 'oauth-2025-04-20';
  } else return fail('claude', source, '这台电脑上找不到 Claude 的登录凭据');
  try {
    const models: ModelEntry[] = [];
    let after = '';
    for (let page = 0; page < 10; page++) {
      const b = await getJson(f, `https://api.anthropic.com/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, headers);
      for (const m of Array.isArray(b.data) ? b.data : []) if (typeof m?.id === 'string') models.push({ id: m.id, kind: 'text', ...(isoDay(m.created_at) ? { created: isoDay(m.created_at) } : {}), ...(typeof m.display_name === 'string' && m.display_name ? { name: m.display_name.replace(/^Claude\s+/i, '') } : {}), efforts: guessEfforts(m.id) });
      if (!b.has_more || !b.last_id) break;
      after = String(b.last_id);
    }
    return { provider: 'claude', source, at: Date.now(), models };
  } catch (err) {
    return fail('claude', source, `拿型号列表失败：${(err as Error).message}`);
  }
}

/** OpenAI /v1/models（API Key） */
export async function openAiModels(apiKey: string, f: typeof fetch = fetch): Promise<ModelList> {
  try {
    const b = await getJson(f, 'https://api.openai.com/v1/models', { authorization: `Bearer ${apiKey}` });
    const data = (Array.isArray(b.data) ? b.data : []).filter((m: any) => typeof m?.id === 'string');
    data.sort((a: any, b2: any) => (b2.created ?? 0) - (a.created ?? 0) || String(a.id).localeCompare(String(b2.id)));
    const models: ModelEntry[] = data.map((m: any) => ({ id: m.id, kind: classifyOpenAi(m.id), ...(day(m.created) ? { created: day(m.created) } : {}), efforts: guessEfforts(m.id) }));
    return { provider: 'openai', source: 'openai_api', at: Date.now(), models };
  } catch (err) {
    return fail('openai', 'openai_api', `拿型号列表失败：${(err as Error).message}`);
  }
}

/** Codex（ChatGPT 订阅）缓存的型号列表 */
export function codexModels(codexHome: string): ModelList {
  try {
    return codexList(JSON.parse(fs.readFileSync(path.join(codexHome, 'models_cache.json'), 'utf8')));
  } catch {
    return fail('openai', 'codex_cache', '还没有型号列表：Codex 登录后第一次运行时才会生成（测一次连接就会有）');
  }
}

/**
 * 按这台电脑实际用的 codex 版本，直接问 ChatGPT 能用哪些型号（和 Codex 自己刷新 models_cache.json 是同一个接口）。
 * 为什么不只读缓存：ChatGPT 按 client_version 下发型号（0.174 拿不到 gpt-6.3-astra，0.177.1 才有），
 * 而缓存是这台电脑上最后跑的那个 Codex（桌面版、旧命令行……）写的，会被旧版本写回去。
 * 令牌只在本机用来调这个接口，不上报、不写日志。拿不到（没登录、令牌过期、断网）返回 undefined，调用方退回读缓存。
 */
export async function codexLiveModels(codexHome: string, codexVersion: string | undefined, f: typeof fetch = fetch): Promise<ModelList | undefined> {
  const v = codexVersion?.match(/\d+\.\d+\.\d+/)?.[0];
  if (!v) return undefined;
  try {
    const auth = JSON.parse(fs.readFileSync(path.join(codexHome, 'auth.json'), 'utf8'));
    const token = auth?.tokens?.access_token;
    if (typeof token !== 'string' || !token) return undefined;
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, originator: 'codex_cli_rs', 'user-agent': `codex_cli_rs/${v}` };
    if (typeof auth.tokens.account_id === 'string' && auth.tokens.account_id) headers['chatgpt-account-id'] = auth.tokens.account_id;
    const j = await getJson(f, `https://chatgpt.com/backend-api/codex/models?client_version=${encodeURIComponent(v)}`, headers);
    const list = codexList({ ...j, fetched_at: undefined });
    return list.models.some((m) => m.kind === 'text') ? list : undefined;
  } catch {
    return undefined;
  }
}

/** ChatGPT 订阅能用的型号：先按实际用的 codex 版本问接口，问不到读 Codex 的缓存 */
export async function subscriptionModels(codexHome: string, codexVersion: string | undefined, f: typeof fetch = fetch): Promise<ModelList> {
  return (await codexLiveModels(codexHome, codexVersion, f)) ?? codexModels(codexHome);
}

/** Codex 的型号目录（缓存文件 / 接口返回的格式一样：models[].slug，按 priority 排）→ ModelList */
function codexList(j: any): ModelList {
  const list = (Array.isArray(j?.models) ? j.models : []).filter((m: any) => typeof m?.slug === 'string');
  list.sort((a: any, b: any) => (a.priority ?? 999) - (b.priority ?? 999));
  // display_name、supported_reasoning_levels（能调的推理强度）Codex 缓存里有就带上，没有按 ID 猜
  const models: ModelEntry[] = list.map((m: any) => ({
    id: m.slug,
    kind: classifyOpenAi(m.slug),
    ...(m.visibility && m.visibility !== 'list' ? { hidden: true } : {}),
    ...(typeof m.display_name === 'string' && m.display_name && m.display_name !== m.slug ? { name: m.display_name } : {}),
    efforts: fromCodexLevels(m.supported_reasoning_levels) ?? guessEfforts(m.slug),
  }));
  // 订阅登录也能画图：Codex 自带 image_gen 工具（不在型号列表里，补一项给分工表的画图那行选）
  if (!models.some((m) => m.id === CODEX_IMAGE)) models.push({ id: CODEX_IMAGE, kind: 'image' });
  const at = Date.parse(j?.fetched_at) || Date.now();
  return { provider: 'openai', source: 'codex_cache', at, models };
}

/** Claude Code 登录的 OAuth 令牌（只在本机用来调 /v1/models） */
export async function claudeOauthToken(configDir?: string): Promise<string | undefined> {
  const dir = configDir || path.join(os.homedir(), '.claude');
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, '.credentials.json'), 'utf8'));
    const t = j?.claudeAiOauth?.accessToken;
    if (typeof t === 'string' && t) return t;
  } catch {}
  if (process.platform !== 'darwin' || configDir) return undefined;
  // macOS：Claude Code 把凭据放在钥匙串里
  return new Promise((resolve) =>
    execFile('security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(undefined);
      try {
        const t = JSON.parse(String(out).trim())?.claudeAiOauth?.accessToken;
        resolve(typeof t === 'string' && t ? t : undefined);
      } catch {
        resolve(undefined);
      }
    }),
  );
}
