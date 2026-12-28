// 假飞书：HTTP 接口 + 长连接（官方 SDK 用的 protobuf 帧，手写编码）。只给测试用；relay 用 FEISHU_DOMAIN 指过来。
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
const { WebSocketServer } = createRequire(path.resolve(process.argv[2] || 'relay', 'package.json'))('ws');

const varint = n => { const o = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return Buffer.from(o); };
const int = (f, n) => Buffer.concat([varint(f << 3), varint(n)]);
const bytes = (f, b) => { const x = Buffer.from(b); return Buffer.concat([varint((f << 3) | 2), varint(x.length), x]); };
const frame = (seq, headers, payload) => Buffer.concat([int(1, seq), int(2, 1), int(3, 1), int(4, 1),
  ...Object.entries(headers).map(([k, v]) => bytes(5, Buffer.concat([bytes(1, k), bytes(2, String(v))]))), bytes(8, payload)]);

export async function fakeFeishu({ appId = 'cli_0123456789abcdef', secret = 'sec-test-1', names = {} } = {}) {
  const sent = [], socks = new Set();
  let seq = 0, n = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks), url = new URL(req.url, 'http://x');
    const out = o => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    const body = () => { try { return JSON.parse(raw.toString()); } catch { return {}; } };
    if (url.pathname === '/callback/ws/endpoint') {
      const b = body();
      if (b.AppID !== appId || b.AppSecret !== secret) return out({ code: 10014, msg: 'app secret invalid' });
      return out({ code: 0, msg: '', data: { URL: `ws://127.0.0.1:${server.address().port}/ws?device_id=d1&service_id=1`, ClientConfig: { PingInterval: 120, ReconnectCount: -1, ReconnectInterval: 1, ReconnectNonce: 1 } } });
    }
    if (url.pathname.endsWith('/tenant_access_token/internal')) {
      const b = body();
      return out(b.app_id === appId && b.app_secret === secret ? { code: 0, tenant_access_token: 'tk', expire: 7200 } : { code: 10014, msg: 'app secret invalid' });
    }
    if (req.headers.authorization !== 'Bearer tk') return out({ code: 99991663, msg: 'token invalid' });
    if (url.pathname.endsWith('/bot/v3/info')) return out({ code: 0, bot: { open_id: 'ou_bot' } });
    const u = /\/contact\/v3\/users\/(.+)$/.exec(url.pathname);
    if (u) return out(names[u[1]] ? { code: 0, data: { user: { name: names[u[1]] } } } : { code: 41050, msg: 'no authority' });
    if (/\/im\/v1\/(images|files)$/.test(url.pathname)) return out({ code: 0, data: { image_key: 'img_1', file_key: 'file_1' }, size: raw.length });
    const r = /\/im\/v1\/messages\/([^/]+)\/reply$/.exec(url.pathname);
    if (r) { const b = body(); sent.push({ to: r[1], type: b.msg_type, text: JSON.parse(b.content).text, thread: b.reply_in_thread }); return out({ code: 0, data: { message_id: 'om_bot' + ++n } }); }
    out({ code: 404, msg: 'unknown ' + url.pathname });
  });
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', s => { socks.add(s); s.on('close', () => socks.delete(s)); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return {
    url: 'http://127.0.0.1:' + server.address().port, sent, socks,
    /** 某人发一句；root 是话题第一条。返回消息 id */
    say(uid, text, { root, group, at, id = 'om_' + ++n, type = 'text' } = {}) {
      const ev = { schema: '2.0', header: { event_id: 'e' + ++seq, event_type: 'im.message.receive_v1', app_id: appId, tenant_key: 't1', create_time: String(Date.now()), token: '' },
        event: { sender: { sender_id: { open_id: uid }, sender_type: 'user', tenant_key: 't1' }, message: { message_id: id, ...(root ? { root_id: root, parent_id: root, thread_id: 'omt_' + root } : {}), create_time: String(Date.now()), chat_id: 'oc_1',
          chat_type: group ? 'group' : 'p2p', message_type: type, content: JSON.stringify(type === 'text' ? { text: (at ? '@_user_1 ' : '') + text } : { image_key: 'x' }),
          ...(at ? { mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Awen' }] } : {}) } } };
      for (const s of socks) s.send(frame(seq, { type: 'event', message_id: 'm' + seq, sum: 1, seq: 0, trace_id: 't' }, JSON.stringify(ev)));
      return id;
    },
    close() { for (const s of socks) s.terminate(); server.close(); },
  };
}
