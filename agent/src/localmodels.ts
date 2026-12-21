// 桌面 App “本机”窗口的“模型”区（向导第 2 步“接入模型”、本机页“模型”）：三家（Claude / ChatGPT·Codex / Gemini）平级，
// 加上别人共享给你的（relay 推来的 peer_shared）。
// 状态：从 OpenAiConnect（Codex、Gemini 的安装 / 登录进度）和 providerInfos（三家 ready）拼出来，随 LocalStatus 推给 App；
// 动作：App 发 { t: 'connect', action, code? }，只放行在电脑上就能做完的那几个（安装、设备码登录、Google 授权码、刷新），
// API Key 那条要手机加密，不走这里（Claude 的 API Key 照旧走 claude add_api_key）。
import type { ConnectAction, ConnectState } from '../../shared/connect';
import type { ProviderInfo } from '../../shared/routing';
import type { SharedModel } from '../../shared/sharedmodels';

export interface LocalModels {
  /** 三家现在能不能用（providerInfos 的精简版） */
  providers: { id: string; label: string; ready: boolean; note?: string }[];
  /** Codex / Gemini 的安装、登录进度（不含公钥、Key） */
  connect?: Omit<ConnectState, 'pubKey'>;
  /** 别人共享给你的；undefined = relay 还没推过（老服务器） */
  shared?: SharedModel[];
}

/** App 能发的动作 */
export const LOCAL_CONNECT_ACTIONS: ConnectAction[] = [
  'install_codex', 'login_start', 'login_cancel', 'test_subscription', 'refresh_models', 'logout',
  'gemini_install', 'gemini_login_start', 'gemini_login_code', 'gemini_login_cancel', 'gemini_refresh', 'gemini_logout',
];

let shared: SharedModel[] | undefined;

const str = (v: unknown, n: number) => String(v ?? '').slice(0, n);

/** relay 推来的共享列表（peer_shared）；只留界面要用的字段 */
export function setShared(list: unknown): void {
  shared = (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x === 'object' && (x as SharedModel).id && (x as SharedModel).model)
    .slice(0, 50)
    .map((x: SharedModel) => ({
      id: str(x.id, 80), owner: str(x.owner, 40), model: str(x.model, 64), machine: str(x.machine, 60),
      expires: typeof x.expires === 'number' ? x.expires : null,
      ...(x.problem ? { problem: str(x.problem, 120) } : {}),
    }));
}

export function sharedNow(): SharedModel[] | undefined {
  return shared;
}

/** 拼给 App 的“模型”状态 */
export function localModels(providers: ProviderInfo[], connect: ConnectState | undefined): LocalModels {
  const c = connect ? (({ pubKey: _k, ...rest }) => rest)(connect) : undefined;
  return {
    providers: providers.map((p) => ({ id: p.id, label: p.label, ready: !!p.ready, ...(p.note ? { note: p.note } : {}) })),
    ...(c ? { connect: c } : {}),
    ...(shared ? { shared } : {}),
  };
}

/** App 发来的动作：不在名单里的不做；gemini_login_code 的 code 是用户贴的授权码（不写日志） */
export function localConnectArgs(action: unknown, code: unknown): { action: ConnectAction; enc?: string } {
  const a = String(action ?? '') as ConnectAction;
  if (!LOCAL_CONNECT_ACTIONS.includes(a)) throw new Error('这个操作不能在本机窗口里做');
  return a === 'gemini_login_code' ? { action: a, enc: String(code ?? '').trim().slice(0, 2400) } : { action: a };
}
