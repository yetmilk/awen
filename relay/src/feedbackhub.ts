// 反馈的接线（规则在 feedback.ts）：网页的 feedback_* 请求、秘书 / 负责 AI 的 report_errand_issue 工具、秘书聊天里反馈卡的【发送】【不发】。
// server.ts 只把依赖（脱敏用的名字、版本信息、写秘书聊天、是不是开发 Awen 的账号）传进来。

import type { SupOption } from '../../shared/protocol';
import { FeedbackStore, fbForward, fbInput, fbText, fbView, type FbEnv, type FbRec, type FbSource, type FbWhere, type ScrubCtx, FEEDBACK } from './feedback';

export interface FeedbackDeps {
  store: FeedbackStore;
  /** 这个账号自己的名字（项目、电脑、账号），脱敏时换成占位 */
  ctx(acc: string): ScrubCtx;
  /** 版本信息（服务器、这个账号的电脑端）；client 是网页报上来的设备 */
  env(acc: string, client?: string): FbEnv;
  /** 写一条秘书聊天（反馈卡、结果） */
  appendSup(acc: string, body: Record<string, unknown>): void;
  /** 这个账号是不是在开发 Awen（是的话 AI 不用反馈，照旧开事项修） */
  dev(acc: string): boolean;
  /** 服务器管理员的账号 id（收反馈的人；没有就不通知） */
  adminId(): string | undefined;
  /** 服务器配置的转发地址（FEEDBACK_URL，默认没配） */
  forwardUrl: string;
  fetchImpl?: typeof fetch;
}

const CARD_HEAD = '要不要把下面这些反馈给 Awen 的开发者？发出去的就是下面这些，不带你的代码、聊天原文、密钥和本机路径。';

export class FeedbackHub {
  /** 最近一次转发（测试等它） */
  forwarding: Promise<void> | null = null;
  constructor(private d: FeedbackDeps) {}

  /** 发到哪、谁能看（网页、卡片上都照实说） */
  destination(acc: string): string {
    const admin = this.d.adminId();
    const fwd = this.d.forwardUrl ? '，并转发到服务器配置的反馈地址' : '';
    if (!admin) return `存在这台服务器上${fwd}`;
    return admin === acc ? `存在这台服务器上（管理员就是你）${fwd}` : `发给这台服务器的管理员（在管理员的 Awen 聊天里看到，不带你的账号名）${fwd}`;
  }

  private draft(acc: string, src: FbSource, a: Record<string, unknown>, client?: string) {
    const inp = fbInput(a, this.d.ctx(acc));
    return this.d.store.draft(acc, src, inp, this.d.env(acc, client));
  }

  private view(r: FbRec) {
    return fbView(r, this.d.store.serverId);
  }

  /** 网页的请求：feedback_draft 起草（返回将发送的全部内容）/ feedback_send 发送 / feedback_skip 不发 / feedback_list 我发过的 */
  request(acc: string, msg: Record<string, unknown>) {
    switch (msg.t) {
      case 'feedback_draft': {
        const { rec, dup } = this.draft(acc, msg.source === 'viewer' ? 'viewer' : 'user', msg, typeof msg.client === 'string' ? msg.client : undefined);
        return { ...this.view(rec), ...(dup ? { dup: true } : {}), dest: this.destination(acc), perDay: FEEDBACK.perDay, sentToday: this.d.store.sentToday(acc) };
      }
      case 'feedback_send':
        return this.view(this.send(acc, String(msg.id ?? '')));
      case 'feedback_skip':
        return this.view(this.d.store.skip(acc, String(msg.id ?? '')));
      case 'feedback_list':
        return { items: this.d.store.list(acc).map((r) => this.view(r)), dest: this.destination(acc), perDay: FEEDBACK.perDay, sentToday: this.d.store.sentToday(acc) };
    }
    throw new Error('不支持的请求');
  }

  /** 用户确认发送：记成已发、通知管理员、配了 FEEDBACK_URL 就转发 */
  send(acc: string, id: string): FbRec {
    const r = this.d.store.send(acc, id);
    const text = fbText(r, this.d.store.serverId);
    const admin = this.d.adminId();
    if (admin && admin !== acc)
      try {
        this.d.appendSup(admin, { kind: 'sup_msg', title: `收到反馈 ${r.code}`, text: `收到一条 Awen 的问题反馈（${r.code}，来自这台服务器上的成员）：\n\n${text}` });
      } catch (err) {
        console.warn('[feedback] 通知管理员失败', err);
      }
    // 转发在后台做（不让用户等）；结果记在这条上
    if (this.d.forwardUrl)
      this.forwarding = fbForward(this.d.forwardUrl, r, this.d.store.serverId, this.d.fetchImpl).then((ok) => this.d.store.mark(r.id, { forwarded: ok ? 'ok' : 'failed' }));
    return r;
  }

  /**
   * 秘书 / 负责 AI 的 report_errand_issue：只起草，在秘书聊天里出一张反馈卡（内容原样给用户看，点【发送】才发）。
   * 开发 Awen 的账号不用反馈（照旧当大事告诉用户、开事项到 Awen 的项目里修）
   */
  aiReport(acc: string, src: 'secretary' | 'lead', a: Record<string, unknown>, taskTitle?: string) {
    if (this.d.dev(acc))
      return {
        ok: false,
        note: '这个账号在开发 Awen 本身，不用反馈：Awen 的毛病照旧处理（Awen 当大事告诉用户、开事项到 Awen 的项目里修；负责 AI 用 tell_secretary 告诉 Awen）',
      };
    const where: FbWhere | undefined = a.where == null ? (src === 'lead' ? 'lead' : 'secretary') : undefined;
    const { rec, dup } = this.draft(acc, src, where ? { ...a, where } : a);
    if (dup) return { ok: true, note: `同一个问题今天已经反馈过了（编号 ${rec.code}），系统累加了次数，不用再提。跟用户说清对事项的影响和怎么绕过去就行` };
    const options: SupOption[] = [
      { label: '发送', feedback: { id: rec.id, act: 'send' } },
      { label: '不发', feedback: { id: rec.id, act: 'skip' } },
    ];
    const by = src === 'lead' ? `事项${taskTitle ? `「${taskTitle}」` : ''}的负责 AI` : 'Awen';
    const text = `${CARD_HEAD}\n（${by}${/[A-Za-z]$/.test(by) ? ' ' : ''}发现的；${this.destination(acc)}）\n\n${fbText(rec, this.d.store.serverId)}`;
    this.d.appendSup(acc, { kind: 'sup_msg', title: '反馈 Awen 的问题？', text, options, alert: true });
    return {
      ok: true,
      note: '已在 Awen 聊天里给用户出了一张反馈卡，用户看过、点【发送】才会发出去（你不用再催）。对用户只说清对事项的影响和怎么绕过去；不要开事项、不要派工人去改 Awen',
    };
  }

  /** 反馈卡上的按钮 */
  option(acc: string, o: NonNullable<SupOption['feedback']>) {
    if (o.act === 'skip') {
      this.d.store.skip(acc, o.id);
      this.d.appendSup(acc, { kind: 'notice', text: '这条反馈没有发出去' });
      return { to: 'feedback', act: 'skip' };
    }
    if (o.act !== 'send') throw new Error('按钮不存在');
    const r = this.send(acc, o.id);
    this.d.appendSup(acc, { kind: 'notice', text: `反馈已发出，编号 ${r.code}` });
    return { to: 'feedback', act: 'send', code: r.code };
  }
}
