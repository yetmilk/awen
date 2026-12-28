import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { TokenUsage } from '../../shared/protocol';

export function tokenUsage(u: any): TokenUsage | undefined {
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
  if (!u || (u.input_tokens == null && u.output_tokens == null)) return;
  return { ...(u.cache_creation_input_tokens != null ? { cacheWrite: count(u.cache_creation_input_tokens) } : {}), input: count(u.input_tokens), cached: count(u.cached_input_tokens ?? u.cache_read_input_tokens), output: count(u.output_tokens) };
}

/** 几次模型调用的用量加起来（提前收工、被停下时没有整轮的数）。一次都没报就是 undefined，缓存写入没报不补零 */
export function sumUsage(list: Iterable<unknown>): TokenUsage | undefined {
  let sum: TokenUsage | undefined;
  for (const raw of list) {
    const u = tokenUsage(raw);
    if (!u) continue;
    if (!sum) { sum = u; continue; }
    sum = { ...(u.cacheWrite != null || sum.cacheWrite != null ? { cacheWrite: (sum.cacheWrite ?? 0) + (u.cacheWrite ?? 0) } : {}),
      input: sum.input + u.input, cached: sum.cached + u.cached, output: sum.output + u.output };
  }
  return sum;
}

// No shell, caller-selected URLs, arbitrary patterns, writes or credential prompts.
export async function readOriginRef(cwd: string, branch: string) {
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,180}$/.test(branch) || branch.includes('..')) throw new Error('无效分支');
  const ref = 'refs/heads/' + branch;
  const { stdout } = await promisify(execFile)('git', ['ls-remote', '--refs', 'origin', ref], {
    cwd, timeout: 20_000, maxBuffer: 64 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout.trim().split('\n').find(row => row.endsWith('\t' + ref))?.split('\t')[0] ?? null;
}
