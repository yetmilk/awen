// 断开账号以后的电脑端：不连服务器、不干活，等着接到新账号。接上（返回）以后 index.ts 再加载 main.ts。
// 两种接法：断开时服务器给了配对码的，隔几秒问一次有没有账号认领；别处写进了新令牌的（桌面 App、npm run bind），看到就走。
import { bindConfig, hasToken, readRaw, type PairOffer } from './binding';

const POLL_MS = Number(process.env.ERRAND_UNBOUND_POLL_MS) || 3000;

export async function waitForBinding(file: string): Promise<void> {
  const raw = readRaw(file);
  let pair: PairOffer | undefined = raw.unbound?.pair;
  console.log(`[agent] 这台电脑没有接到任何账号，等着接上${pair ? `（配对码 ${pair.code}）` : ''}`);
  const ipc = typeof process.send === 'function';
  const status = () => process.send?.({
    t: 'status', unbound: true, online: false, running: 0, machineId: raw.machineId ?? '', machineName: raw.machineName ?? '', relayUrl: raw.relayUrl,
    projects: [], claude: { active: 'default', profiles: [] },
  });
  const onMessage = (m: any) => {
    if (m?.t === 'quit') process.exit(0);
    if (m?.t === 'status') status();
    if (m?.id != null) process.send?.(m.t === 'status' ? { t: 'reply', id: m.id, ok: true } : { t: 'reply', id: m.id, ok: false, error: '这台电脑还没接到账号' });
  };
  const gone = () => process.exit(0);
  if (ipc) {
    process.on('message', onMessage);
    process.on('disconnect', gone);
    status();
  }
  const api = new URL(raw.relayUrl);
  api.protocol = api.protocol === 'ws:' ? 'http:' : 'https:';
  while (!hasToken(file)) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (!pair || hasToken(file)) continue;
    if (pair.expiresAt <= Date.now()) { pair = undefined; continue; }
    try {
      const res = await fetch(new URL('/api/pair/poll', api.origin), {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: pair.secret }), signal: AbortSignal.timeout(20_000),
      });
      const r: any = await res.json();
      if (r.status === 'approved') bindConfig(file, r, true); // 服务器地址沿用原来能连上的那个
      else if (r.status !== 'pending' && res.ok) pair = undefined;
    } catch (err) {
      console.warn('[agent] 查配对结果失败：', (err as Error).message);
    }
  }
  if (ipc) {
    process.off('message', onMessage);
    process.off('disconnect', gone);
  }
  console.log('[agent] 接到新账号了');
}
