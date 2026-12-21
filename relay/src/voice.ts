// Awen 自己说（你 2026-12-17 定的）：系统要在 Awen 聊天里说的事（事项有结果、要你拍板、回你、还在办、等你验收、几件做完了、电脑的事），
// 不再用固定模板直接发，先交给 Awen 用她自己的话说；按钮、卡片、推送照旧。她没回上来（电脑不在线、太旧、超时、回得不对）就照模板发。
// 内置的话越少越好：她怎么说话不由产品写死，靠你的规矩 / 偏好（rules）和你们最近的聊天（chat）慢慢形成——
// 你嫌她说得不好时说一句，记进规矩，下次她就照着说。agent 那边的系统提示只有几句（supervisor.ts 的 VOICE_PROMPT）。
import type { SessionEventBody } from '../../shared/protocol';

type SupMsgBody = Extract<SessionEventBody, { kind: 'sup_msg' }>;

export const VOICE = {
  /** 等她多久，过了照模板发 */
  timeoutMs: Number(process.env.AWEN_VOICE_MS) || 45_000,
  /** 带最近几条聊天 */
  chat: 16,
  titleMax: 40,
  /** 防失控上限：她写的正文超过这么长才退回模板（以前 800，事项结果一认真写就被丢掉换回一句模板，12-19 #295） */
  textMax: 2000,
  /** 给她看的完整汇报最多多少字 */
  fullMax: 5000,
};

/** 交给她的输入：news 是系统拼的原话（事实来源），keep 是系统会原样附在后面的（建议下一步、⚠ 留着的改动……）；
 * here：用户本人最近在这个事项页里的动作（开着页面、直接跟执行 AI 说了什么，见 userhere.ts），只是事实；
 * user：用户此刻的状态（几台设备开着什么页面、前台 / 后台 / 锁屏、在哪打字、最后操作、看没看过），标着几点的数据 */
export function voiceInput(o: { news: { title: string; detail?: string; full?: string; options?: string[] }; keep?: string[]; task?: string; state?: string; here?: string[]; user?: string[]; rules: string; chat: string[]; ledger?: string[] }) {
  return JSON.stringify({
    news: { title: o.news.title, ...(o.news.detail ? { detail: o.news.detail } : {}), ...(o.news.full?.trim() ? { full: o.news.full.trim().slice(0, VOICE.fullMax) } : {}), ...(o.news.options?.length ? { options: o.news.options } : {}) },
    ...(o.state ? { state: o.state } : {}),
    ...(o.here?.length ? { here: o.here } : {}),
    ...(o.user?.length ? { user: o.user } : {}),
    ...(o.keep?.length ? { keep: o.keep } : {}),
    ...(o.task ? { task: o.task } : {}),
    ...(o.ledger?.length ? { ledger: o.ledger } : {}),
    rules: o.rules,
    chat: o.chat,
  });
}

/** 她回的 JSON：{"title":"…","text":"…"}，或者 {"skip":true}（聊天里刚说过了）；不对就返回 undefined（照模板发） */
export function parseVoice(raw: string): { title: string; text: string } | { skip: true } | undefined {
  const r = voiceVerdict(raw);
  return 'why' in r ? undefined : r;
}

/** 同上，不对时说为什么（退回模板时打日志，以后查得到） */
export function voiceVerdict(raw: string): { title: string; text: string } | { skip: true } | { why: string } {
  const m = /\{[\s\S]*\}/.exec(raw || '');
  if (!m) return { why: raw?.trim() ? `不是 JSON（${raw.trim().length} 字）` : '空回复' };
  try {
    const j = JSON.parse(m[0]);
    if (j.skip === true) return { skip: true };
    let title = String(j.title ?? '').replace(/\s+/g, ' ').trim();
    const text = String(j.text ?? '').trim();
    if (!title) return { why: '没有标题' };
    if (text.length > VOICE.textMax) return { why: `正文太长（${text.length} 字）` };
    // 标题长了截短，不整段丢掉
    if (title.length > VOICE.titleMax) title = title.slice(0, VOICE.titleMax - 1) + '…';
    return { title, text };
  } catch {
    return { why: 'JSON 解析不了' };
  }
}

/** 换上她的话：标题、正文换掉，keep 原样接在后面；按钮、卡片、提醒标记都不动 */
export function applyVoice(body: SupMsgBody, v: { title: string; text: string }, keep: string[] = []): SupMsgBody {
  const detail = [v.text, ...keep].filter(Boolean).join('\n\n');
  return { ...body, title: v.title, text: detail ? `${v.title}\n\n${detail}` : v.title, ...(detail ? { detail } : { detail: undefined }), voiced: true };
}
