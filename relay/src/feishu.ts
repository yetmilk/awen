// 飞书通道（我的代表用）：长连接收消息（官方 SDK，不用公网回调地址），用机器人身份在话题里回复。只管收、发、认人，不管权限（delegates.ts）。
// 认人用事件里的 open_id（昵称能改，不看）；名字事件里没有，查通讯录接口，查不到就用编号后几位。
// 消息真假：长连接是我们用 App ID / Secret 主动连飞书建的，事件只会从这条连接上来。
// SDK 有几十 MB，只有真的有代表开着才加载。
import type { DelegateView } from '../../shared/delegate';

export interface InMsg {
  id: string;
  /** 话题里的消息：话题第一条的 id */
  root?: string;
  uid: string;
  text: string;
  /** 单聊里说的（不是群里） */
  direct?: boolean;
  /** 看不懂的消息类型（图片、语音……） */
  unsupported?: string;
  /** 群里没有 @ 机器人的（开了“收群里全部消息”权限才会来） */
  stray?: boolean;
}
export interface Channel {
  stop(): void;
  state(): DelegateView['link'];
  /** 在这条消息的话题里回一句 */
  reply(msgId: string, text: string): Promise<void>;
  image(msgId: string, buf: Buffer): Promise<void>;
  file(msgId: string, name: string, buf: Buffer): Promise<void>;
  nameOf(uid: string): Promise<string>;
}

const TEXT_MAX = 4000;
const base = () => (process.env.FEISHU_DOMAIN || 'https://open.feishu.cn').replace(/\/$/, '');

/** 事件 → 消息；不是人发的返回 undefined。botId：机器人自己的 open_id */
export function parseEvent(ev: any, botId?: string): InMsg | undefined {
  const m = ev?.message, uid = ev?.sender?.sender_id?.open_id;
  if (!m?.message_id || !uid || (ev.sender.sender_type && ev.sender.sender_type !== 'user')) return undefined;
  let c: any = {};
  try { c = JSON.parse(m.content || '{}'); } catch {}
  const at: any[] = Array.isArray(m.mentions) ? m.mentions : [];
  let text = '';
  if (m.message_type === 'text') text = String(c.text ?? '');
  else if (m.message_type === 'post') {
    const body = Array.isArray(c.content) ? c : Object.values(c)[0] as any;
    text = [body?.title, ...(body?.content ?? []).map((l: any[]) => l.map(x => x.tag === 'at' ? x.user_id ?? '' : x.text ?? x.href ?? '').join(''))].filter(Boolean).join('\n');
  }
  for (const x of at) text = text.split(x.key).join(x.id?.open_id === botId ? '' : '@' + (x.name ?? ''));
  text = text.replace(/[ \t]+/g, ' ').trim();
  const known = m.message_type === 'text' || m.message_type === 'post';
  return { id: m.message_id, uid, text, ...(m.root_id ? { root: m.root_id } : {}), ...(m.chat_type === 'p2p' ? { direct: true } : {}), ...(known ? {} : { unsupported: String(m.message_type) }),
    ...(m.chat_type === 'group' && botId && !at.some(x => x.id?.open_id === botId) ? { stray: true } : {}) };
}

export function feishuChannel(o: { appId: string; appSecret: string; onMessage: (m: InMsg) => void; onState: () => void }): Channel {
  let link: DelegateView['link'] = { state: 'connecting' };
  let client: { close: (o?: any) => void } | undefined;
  let stopped = false, botId: string | undefined, retry: NodeJS.Timeout | undefined;
  let token: { v: string; until: number } | undefined;
  const names = new Map<string, string>();
  const set = (s: DelegateView['link']) => { if (stopped) return; link = s; o.onState(); };

  async function call(method: string, url: string, body?: unknown, form?: FormData): Promise<any> {
    const r = await fetch(base() + '/open-apis' + url, { method, signal: AbortSignal.timeout(30_000),
      headers: { authorization: 'Bearer ' + (await auth()), ...(form ? {} : { 'content-type': 'application/json; charset=utf-8' }) },
      body: form ?? (body ? JSON.stringify(body) : undefined) });
    const j: any = await r.json().catch(() => ({}));
    if (j.code !== 0) throw new Error(`飞书返回 ${j.code ?? r.status}：${j.msg ?? r.statusText}`);
    return j;
  }
  async function auth(): Promise<string> {
    if (token && token.until > Date.now()) return token.v;
    const r = await fetch(base() + '/open-apis/auth/v3/tenant_access_token/internal', { method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_id: o.appId, app_secret: o.appSecret }) });
    const j: any = await r.json().catch(() => ({}));
    if (j.code !== 0) throw Object.assign(new Error(`App ID 或 App Secret 不对（飞书返回 ${j.code ?? r.status}：${j.msg ?? ''}）`), { fatal: true });
    token = { v: j.tenant_access_token, until: Date.now() + Math.max(60, (j.expire ?? 7200) - 300) * 1000 };
    return token.v;
  }
  async function start() {
    try {
      botId = (await call('GET', '/bot/v3/info')).bot?.open_id;
      const lark: any = await import('@larksuiteoapi/node-sdk');
      const L = lark.default ?? lark;
      if (stopped) return;
      const quiet = { error: (...a: unknown[]) => console.warn('[feishu]', ...a.map(x => String(x).slice(0, 300))), warn() {}, info() {}, debug() {}, trace() {} };
      const dispatcher = new L.EventDispatcher({ logger: quiet }).register({
        // 立刻返回（飞书 3 秒没回会重发），处理放后面；重发的由 delegates.ts 按消息 id 去重
        'im.message.receive_v1': (ev: any) => { const m = parseEvent(ev, botId); if (m && !stopped) setImmediate(() => o.onMessage(m)); },
      });
      const ws = new L.WSClient({ appId: o.appId, appSecret: o.appSecret, domain: base(), logger: quiet, handshakeTimeoutMs: 15_000,
        onReady: () => set({ state: 'on' }), onReconnecting: () => set({ state: 'connecting' }), onReconnected: () => set({ state: 'on' }),
        onError: (err: Error) => { set({ state: 'error', error: String(err?.message ?? err).slice(0, 200) }); again(); } });
      client = ws;
      await ws.start({ eventDispatcher: dispatcher });
    } catch (err) {
      set({ state: 'error', error: (err as Error).message.slice(0, 200) });
      if (!(err as { fatal?: boolean }).fatal) again();
    }
  }
  function again() {
    if (stopped) return;
    clearTimeout(retry);
    retry = setTimeout(() => { try { client?.close(); } catch {} void start(); }, 60_000);
    retry.unref();
  }
  const send = (msgId: string, type: string, content: unknown) =>
    call('POST', `/im/v1/messages/${encodeURIComponent(msgId)}/reply`, { msg_type: type, content: JSON.stringify(content), reply_in_thread: true });
  void start();
  return {
    stop() { stopped = true; clearTimeout(retry); try { client?.close({ force: true }); } catch {} },
    state: () => link,
    async reply(msgId, text) {
      for (let i = 0; i < text.length; i += TEXT_MAX) await send(msgId, 'text', { text: text.slice(i, i + TEXT_MAX) });
    },
    async image(msgId, buf) {
      const f = new FormData();
      f.set('image_type', 'message');
      f.set('image', new Blob([new Uint8Array(buf)]), 'image.png');
      await send(msgId, 'image', { image_key: (await call('POST', '/im/v1/images', undefined, f)).data.image_key });
    },
    async file(msgId, name, buf) {
      const f = new FormData();
      f.set('file_type', 'stream');
      f.set('file_name', name);
      f.set('file', new Blob([new Uint8Array(buf)]), name);
      await send(msgId, 'file', { file_key: (await call('POST', '/im/v1/files', undefined, f)).data.file_key });
    },
    async nameOf(uid) {
      const had = names.get(uid);
      if (had) return had;
      try {
        const n = (await call('GET', `/contact/v3/users/${encodeURIComponent(uid)}?user_id_type=open_id`)).data?.user?.name;
        if (n) { names.set(uid, String(n)); return String(n); }
      } catch (err) { console.warn('[feishu] 查不到名字', (err as Error).message); }
      return '飞书用户 ' + uid.slice(-4);
    },
  };
}
