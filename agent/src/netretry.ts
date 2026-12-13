// 网络类瞬时失败（连接被断、超时、DNS、代理抖动）自动重试：git fetch / ls-remote / push 用。
// 只重试网络错误；冲突、权限、non-fast-forward（远端又变了）这类不是网络问题的，立刻原样抛出，不重试。

/** 看错误信息像不像网络 / 代理类的瞬时错误 */
export function isTransientNetError(msg: string): boolean {
  if (/non-fast-forward|\[rejected\]|fetch first|Permission denied|Authentication failed|could not read Username|not found|does not appear to be a git repository|CONFLICT|returned error: 4\d\d/i.test(msg)) return false;
  return /Connection (closed|reset|refused|timed out)|connection was (closed|reset)|Could not resolve host|Couldn't resolve|Failed to connect|timed out|Operation timed out|early EOF|unexpected disconnect|remote end hung up|RPC failed|TLS|SSL_|gnutls|schannel|kex_exchange_identification|ssh_exchange_identification|Broken pipe|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|Proxy CONNECT aborted|HTTP\/2 stream|curl \d+|fatal: unable to access/i.test(msg);
}

export type RetryOpts = { tries?: number; delays?: number[]; sleep?: (ms: number) => Promise<void>; onRetry?: (attempt: number, err: Error) => void };

/**
 * 跑 fn，网络类失败按退避重试（默认共 3 次：等 2 秒、6 秒）。最后还失败就抛出，信息里注明重试过几次。
 */
export async function withNetRetry<T>(fn: () => Promise<T>, opts: RetryOpts = {}): Promise<T> {
  const tries = opts.tries ?? 3;
  const delays = opts.delays ?? [2_000, 6_000];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const e = err as Error;
      if (i >= tries || !isTransientNetError(e.message)) {
        if (i > 1) e.message = `${e.message}（网络类错误，已重试 ${i - 1} 次）`;
        throw e;
      }
      opts.onRetry?.(i, e);
      await sleep(delays[Math.min(i - 1, delays.length - 1)] ?? 0);
    }
  }
}
