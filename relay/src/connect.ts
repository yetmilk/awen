// 设置 → 模型账号（网页 relay/public/connect.js）：每台电脑一张卡，在那台电脑上接入 ChatGPT 订阅（Codex 设备码登录）或 OpenAI API Key。
// relay 只做转发和展示：
// - 电脑上报的 connect_state 存在内存里（设备码只给本账号的网页看，不落盘、不写日志）；
// - 网页的 connect_action 原样转给那台电脑（openai_connect）。填 Key 时网页已经用那台电脑的公钥加密过，relay 解不开，也不记下来。
// server.ts 里只有几行接线。
import type { ConnectAction, ConnectState, DeviceLogin } from '../../shared/connect';
import { CONNECT_ACTIONS } from '../../shared/connect';
import { MODEL_SOURCE_LABEL, type ProviderInfo } from '../../shared/routing';
import { GEMINI_CODE_RE, cleanGeminiState } from '../../shared/gemini';

export const CONNECT_FEATURE = 'connect';

export interface ConnectMachine {
  key: string;
  id: string;
  name: string;
  online: boolean;
  features: string[];
}

const s = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);

/** 电脑上报的状态整理一遍（只留认识的字段、限长） */
export function cleanState(x: unknown): ConnectState {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, any>;
  const login = o.login && typeof o.login === 'object' && ['starting', 'code', 'done', 'failed'].includes(o.login.phase) ? (o.login as DeviceLogin) : undefined;
  const url = s(login?.url, 300);
  return {
    ...(s(o.pubKey, 1200) && /^[A-Za-z0-9+/=]+$/.test(o.pubKey) ? { pubKey: o.pubKey } : {}),
    codex: { installed: !!o.codex?.installed, ...(s(o.codex?.version, 40) ? { version: s(o.codex.version, 40) } : {}), ...(o.codex?.installing ? { installing: true } : {}), ...(s(o.codex?.error, 300) ? { error: s(o.codex.error, 300) } : {}) },
    chatgpt: !!o.chatgpt,
    ...(login
      ? {
          login: {
            phase: login.phase,
            ...(url && /^https:\/\//.test(url) ? { url } : {}),
            ...(s(login.code, 20) ? { code: s(login.code, 20) } : {}),
            ...(typeof login.expiresAt === 'number' ? { expiresAt: login.expiresAt } : {}),
            ...(s(login.error, 300) ? { error: s(login.error, 300) } : {}),
          },
        }
      : {}),
    ...(o.apiKey && /^[\w-]{1,4}$/.test(o.apiKey.tail ?? '') ? { apiKey: { tail: o.apiKey.tail, from: ['secrets', 'config', 'env'].includes(o.apiKey.from) ? o.apiKey.from : 'secrets' } } : {}),
    ...(o.test && typeof o.test === 'object' ? { test: { which: o.test.which === 'subscription' ? 'subscription' : 'key', ok: !!o.test.ok, at: Number(o.test.at) || 0, message: s(o.test.message, 300) ?? '' } } : {}),
    ...(s(o.busy, 60) ? { busy: s(o.busy, 60) } : {}),
    ...(cleanGeminiState(o.gemini) ? { gemini: cleanGeminiState(o.gemini) } : {}),
  };
}

export class ConnectHub {
  private states = new Map<string, ConnectState>();

  constructor(
    private machines: (acc: string) => ConnectMachine[],
    /** 这台电脑上报的 providers（routing.ts 存着） */
    private providers: (machineKey: string) => ProviderInfo[] | undefined,
  ) {}

  codexInstalled(machineKey: string) {
    return this.states.get(machineKey)?.codex.installed;
  }

  noteState(machineKey: string, state: unknown) {
    this.states.set(machineKey, cleanState(state));
  }

  /** 电脑断开：设备码登录没法接着做了 */
  machineGone(machineKey: string) {
    const st = this.states.get(machineKey);
    if (st?.login && ['starting', 'code'].includes(st.login.phase)) this.states.set(machineKey, { ...st, login: undefined });
    const g = this.states.get(machineKey);
    if (g?.gemini?.login && ['starting', 'url', 'checking'].includes(g.gemini.login.phase)) this.states.set(machineKey, { ...g, gemini: { ...g.gemini, login: undefined } });
  }

  view(acc: string) {
    return {
      machines: this.machines(acc).map((m) => {
        const supported = m.features.includes(CONNECT_FEATURE);
        const ps = this.providers(m.key) ?? [];
        return {
          id: m.id,
          name: m.name,
          online: m.online,
          supported,
          state: supported ? (this.states.get(m.key) ?? null) : null,
          providers: ps.map((p) => ({
            id: p.id,
            label: p.label,
            ready: p.ready,
            auth: p.auth,
            note: p.note,
            canImage: !!p.canImage,
            canResearch: !!p.canResearch,
            lists: (p.models ?? []).map((l) => ({ source: l.source, label: MODEL_SOURCE_LABEL[l.source], count: l.models.length, usable: l.models.filter((x) => x.kind !== 'other').length, ...(l.error ? { error: l.error } : {}) })),
            ...(p.quota ? { quota: p.quota } : {}),
          })),
        };
      }),
    };
  }

  /** 网页要在某台电脑上做的操作：检查后返回要转给电脑的消息 */
  action(acc: string, msg: { machineId?: unknown; action?: unknown; enc?: unknown }): { machine: ConnectMachine; forward: { t: 'openai_connect'; reqId: string; action: ConnectAction; enc?: string } } {
    const m = this.machines(acc).find((x) => x.id === msg.machineId);
    if (!m) throw new Error('没有这台电脑');
    if (!m.online) throw new Error(`「${m.name}」不在线：开机、电脑端连上后再接入`);
    if (!m.features.includes(CONNECT_FEATURE)) throw new Error(`「${m.name}」的电脑端是旧版：先在 设置 → 电脑 → ${m.name} 里更新`);
    const action = CONNECT_ACTIONS.find((a) => a === msg.action);
    if (!action) throw new Error('不认识的操作');
    let enc: string | undefined;
    if (action === 'set_key') {
      enc = typeof msg.enc === 'string' ? msg.enc : '';
      // 只接受加密后的内容（base64、RSA-2048 的长度）；明文 Key 发过来直接拒绝，不转发
      if (!/^[A-Za-z0-9+/]{300,400}={0,2}$/.test(enc)) throw new Error('Key 要先在手机上加密再发：刷新页面后重试');
    }
    if (action.startsWith('gemini_') && !m.features.includes('gemini_worker')) throw new Error(`「${m.name}」的电脑端是旧版，还不能接 Gemini：先在 设置 → 电脑 → ${m.name} 里更新`);
    if (action === 'gemini_login_code') {
      // Google 登录页给的授权码（一次性，配合电脑上的校验串才有用）：只转发、不记
      enc = typeof msg.enc === 'string' ? msg.enc.trim() : '';
      if (!GEMINI_CODE_RE.test(enc)) throw new Error('这不像 Google 给的授权码：把登录完页面上显示的那串完整复制过来');
    }
    return { machine: m, forward: { t: 'openai_connect', reqId: '', action, ...(enc ? { enc } : {}) } };
  }
}
