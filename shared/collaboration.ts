// 两端只交换本轮必要的文本。会话、账号、机器、项目的路由完全由 Relay 决定。
/** trusted：被授权方选了“以后这个人的型号改文件、跑测试都不用问我”（也不再问共享） */
export interface PeerChoice { id: string; owner: string; model: string; automatic?: true; trusted?: true;
  /** agreed：同意过共享事项内容；machine：对方电脑名；problem：现在用不了的原因 */
  agreed?: true; machine?: string; problem?: string;
  /** Awen 借它回话现在用不了的原因（对方没开放、电脑端太旧、逐轮确认的授权……）；能借 = 没有 */
  awenProblem?: string }
export interface PeerView {
  incoming: PeerChoice[];
  outgoing: { id: string; member: string; machine: string; model: string; expires: number | null; automatic: boolean; machineId: string;
    /** 授权方关了“也给对方的 Awen 用” */ noAwen?: true; /** 今天对方的 Awen 借它回了几轮 */ awenToday?: number }[];
  turns: { id: string; member: string; model: string; project: string; prompt?: string; running: boolean }[];
  reviews: { id: string; sessionId: string; tool: string; args: Record<string, unknown> }[];
  /** 被授权方：选了“这个事项里都允许”的会话 */
  allowed?: string[];
}
export type PeerRequest =
  | { t: 'peer_offer'; reqId: string; member: string; machineId: string; model: string; authorization?: 'until_revoked' | 'day' }
  | { t: 'peer_revoke'; reqId: string; id: string }
  | { t: 'peer_decide'; reqId: string; id: string; allow: boolean; /** 被授权方允许时：session 这个事项里都允许，always 以后这个人的都允许 */ scope?: 'session' | 'always' }
  | { t: 'peer_lookup'; reqId: string; member: string }
  | { t: 'peer_models'; reqId: string; machineId: string }
  /** 被授权方改“要不要问我”：id 给一份授权（以后这个人的都不问），sessionId 给一个事项 */
  | { t: 'peer_trust'; reqId: string; id?: string; sessionId?: string; trust: boolean }
  /** 被授权方提醒授权方（推送给对方：谁想用哪个型号、现在为什么用不了），10 分钟一次 */
  | { t: 'peer_nudge'; reqId: string; id: string }
  /** 授权方开 / 关“也给对方的 Awen 用”（ids：同一个人同一台电脑的几份授权） */
  | { t: 'peer_awen_allow'; reqId: string; ids: string[]; allow: boolean };

export type PeerAgentMessage =
  | { t: 'peer_ready'; turn: string }
  | { t: 'peer_call'; turn: string; call: string; tool: string; args: Record<string, unknown> }
  | { t: 'peer_reply'; turn: string; call: string; text: string; error?: boolean }
  | { t: 'peer_end'; turn: string; text: string; error?: boolean };

export type PeerCommand =
  | { t: 'peer_prepare'; turn: string; projectId: string; sessionId: string; workspace?: import('./protocol').WorkspaceSpec }
  | { t: 'peer_model'; turn: string; model: string; prompt: string }
  | { t: 'peer_cancel'; turn: string }
  | PeerAwenRun
  | Extract<PeerAgentMessage, { t: 'peer_call' | 'peer_reply' | 'peer_end' }>;

/** 电脑端能用 Gemini（Antigravity CLI）跑协作（agent/src/peer-gemini.ts）；没报这个的老电脑端不能把 Gemini 型号授权出去 */
export const PEER_GEMINI_FEATURE = 'peer_gemini_v1';

/** 电脑端能把被授权方的 Awen 回合跑在本机（agent/src/peer-awen.ts）；没报这个的老电脑端不借给 Awen */
export const PEER_AWEN_FEATURE = 'peer_awen_v1';
/**
 * 被授权方的 Awen 借授权方电脑上的型号跑一轮（只有模型电脑、没有项目电脑）：
 * 电脑端按 trigger 用自己代码里 Awen 那一类的系统提示和工具，隔离照协作（临时空目录、只订阅登录、只放行 errand 工具），
 * 工具调用走 peer_call → relay 按这一轮的被授权方账号执行 → peer_reply。nonce：这一轮不可信数据的标记。
 */
export type PeerAwenRun = { t: 'peer_awen'; turn: string; model: string; prompt: string; trigger: import('./protocol').SupTrigger; nonce: string; remember?: boolean };
