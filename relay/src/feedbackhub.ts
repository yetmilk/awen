// 反馈的接线（规则在 feedback.ts）：网页的 feedback_* / /api/feedback 请求、秘书 / 负责 AI 的 report_errand_issue 工具、
// 秘书聊天里反馈卡的【发送】【不发】、管理员「反馈池」查看/一键转事项/按编号回告用户。
// server.ts 只把依赖（脱敏用的名字、版本信息、写秘书聊天、管理员判定、建事项）传进来。

import type { QuoteRef } from '../../shared/quote';
import type { SupOption } from '../../shared/protocol';
import { FeedbackStore, fbForward, fbInput, fbText, fbView, type FbEnv, type FbRec, type FbSource, type FbWhere, type ScrubCtx, FEEDBACK } from './feedback';

export interface FeedbackDeps {
  store: FeedbackStore;
  /** 这个账号自己的名字（项目、电脑、账号），脱敏时换成占位 */
  ctx(acc: string): ScrubCtx;
  /** 版本信息（服务器、这个账号的电脑端）；client 是网页报上来的设备 */
  env(acc: string, client?: string): FbEnv;
  /** 写一条秘书聊天（反馈卡、结果、回告） */
  appendSup(acc: string, body: Record<string, unknown>): void;
  /** 这个账号是不是在开发 Awen（是的话 AI 不用反馈，照旧开事项修） */
  dev(acc: string): boolean;
  /** 服务器管理员的账号 id（收反馈的人；没有就不通知） */
  adminId(): string | undefined;
  /** 判断某个账号是不是管理员（反馈池权限） */
  isAdmin?(acc: string): boolean;
  /** 管理员一键将反馈转为事项 */
  createTask?(adminAcc: string, info: { title: string; goal: string; text: string }): { id: string; no?: number; title: string };
  /** 转成的事项现在怎样（事项没了返回 undefined） */
  taskState?(taskId: string): { closed: boolean; fixed: boolean } | undefined;
  /** 交给聊天里带工具的 Awen 去办；她用不了回告工具时返回 false */
  handOver?(acc: string, taskId: string, text: string): boolean;
  /** 推送通知（例如回告用户） */
  notifyUser?(acc: string, title: string, body: string, url: string): void;
  /** 服务器配置的转发地址（FEEDBACK_URL，默认没配） */
  forwardUrl: string;
  fetchImpl?: typeof fetch;
}

/** 事项关了，交给 Awen 的那句 */
export const closedTodo = (code: string) => `反馈 ${code} 转成的这个事项关了，反馈人还没收到回告。修好了就用 reply_feedback 按编号回告（这类不用问用户），再在聊天里告诉用户发了什么；其实没修好就别发，跟用户说一声。`;

const CARD_HEAD = '要不要把下面这些反馈给 Awen 的开发者？发出去的就是下面这些，不带你的代码、聊天原文、密钥和本机路径。';

export class FeedbackHub {
  /** 最近一次转发（测试等它） */
  forwarding: Promise<void> | null = null;
  constructor(private d: FeedbackDeps) {}

  get store() {
    return this.d.store;
  }

  checkAdmin(acc: string) {
    const ok = this.d.isAdmin ? this.d.isAdmin(acc) : this.d.adminId() === acc;
    if (!ok) {
      const err = new Error('只有管理员可以查看反馈池') as Error & { status?: number };
      err.status = 403;
      throw err;
    }
  }

  /** 发到哪、谁能看（网页、卡片上都照实说） */
  destination(acc: string): string {
    const admin = this.d.adminId();
    const fwd = this.d.forwardUrl ? '，并转发到服务器配置的反馈地址' : '';
    if (!admin) return `存在这台服务器上${fwd}`;
    return admin === acc ? `存在这台服务器上（管理员就是你），可在「反馈池」查看${fwd}` : `发给这台服务器的管理员（落入管理员的「反馈池」，不带你的账号名）${fwd}`;
  }

  draftFrom(
    acc: string,
    src: FbSource,
    a: Record<string, unknown>,
    client?: string,
    images?: { name: string; mime: string; data: Buffer }[],
    reuseDraftId?: string,
  ) {
    const inp = fbInput(a, this.d.ctx(acc));
    return this.d.store.draft(acc, src, inp, this.d.env(acc, client), Date.now(), images, reuseDraftId);
  }

  /** 转成的事项现在怎样：关了没有、有没有做出结果 */
  taskState(r: FbRec) {
    return r.linkedTaskId ? this.d.taskState?.(r.linkedTaskId) : undefined;
  }
  /** 事项关了、还没回告 */
  waitingReply(r: FbRec) {
    return r.status === 'sent' && r.poolStatus !== 'resolved' && !!this.taskState(r)?.closed;
  }
  /** 状态跟着转成的事项走：waitReply 事项关了还没回告（fixed 有结果 / closed 没做出结果就关了） */
  view(r: FbRec) {
    return { ...fbView(r, this.d.store.serverId), ...(this.waitingReply(r) ? { waitReply: this.taskState(r)!.fixed ? 'fixed' : 'closed' } : {}) };
  }

  /** 网页的请求：feedback_draft 起草（返回将发送的全部内容）/ feedback_send 发送 / feedback_skip 不发 / feedback_list 我发过的 */
  request(acc: string, msg: Record<string, unknown>) {
    switch (msg.t) {
      case 'feedback_draft': {
        const src: FbSource = msg.source === 'viewer' ? 'viewer' : msg.source === 'quick' ? 'quick' : 'user';
        const { rec, dup } = this.draftFrom(acc, src, msg, typeof msg.client === 'string' ? msg.client : undefined, undefined, typeof msg.draftId === 'string' ? msg.draftId : undefined);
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
        this.d.appendSup(admin, {
          kind: 'sup_msg',
          title: `收到反馈 ${r.code}`,
          text: `收到一条 Awen 的问题反馈（${r.code}，来自这台服务器上的成员，已落入「反馈池」可一键转事项或回告）：\n\n${text}`,
        });
      } catch (err) {
        console.warn('[feedback] 通知管理员失败', err);
      }
    // 转发在后台做（不让用户等）；结果记在这条上
    if (this.d.forwardUrl)
      this.forwarding = fbForward(this.d.forwardUrl, r, this.d.store.serverId, this.d.fetchImpl).then((ok) => this.d.store.mark(r.id, { forwarded: ok ? 'ok' : 'failed' }));
    return r;
  }

  /** 管理员反馈池列表 */
  adminList(acc: string, status?: string) {
    this.checkAdmin(acc);
    return {
      items: this.d.store.listSent(status).map((r) => this.view(r)),
      counts: this.counts(),
    };
  }

  private counts() {
    const c = this.d.store.counts();
    const waiting = this.d.store.listSent('triaged', FEEDBACK.keep).filter((r) => this.waitingReply(r)).length;
    return { ...c, triaged: c.triaged - waiting, waiting };
  }

  /** 管理员：一键将一条反馈转为事项 */
  adminTriage(acc: string, id: string, customTitle?: string) {
    this.checkAdmin(acc);
    const r = this.d.store.getById(id);
    if (!r || r.status !== 'sent') throw new Error('这条反馈不存在或尚未发出');
    if (r.linkedTaskId) return { item: this.view(r), already: true };
    if (!this.d.createTask) throw new Error('当前环境不支持直接建事项');
    const cleanCustom = String(customTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const title = cleanCustom || `修复 ${r.code}：${r.summary.slice(0, 36)}`;
    const text = fbText(r, this.d.store.serverId);
    const goal = `处理成员反馈 ${r.code}（${r.summary.slice(0, 80)}），定位根因、修复验证并上线；修好、事项关闭后 Awen 会自己按编号 ${r.code} 回告反馈用户，不用请用户确认。`;
    const task = this.d.createTask(acc, {
      title,
      goal,
      text: `请根据下面这条成员反馈（已脱敏，编号 ${r.code}）排查并修复问题：\n\n${text}`,
    });
    const updated = this.d.store.triage(r.id, task);
    return { item: this.view(updated), task };
  }

  /** 管理员：标记修好并按编号匿名回告原反馈用户 */
  adminResolve(acc: string, id: string, replyNote: string) {
    this.checkAdmin(acc);
    const r = this.d.store.resolve(id, replyNote);
    const msgTitle = `你反馈的 ${r.code} 已修好`;
    const body = `你之前反馈的问题（编号 ${r.code}）开发者已经修好：\n\n${r.replyNote}\n\n原反馈：${r.summary}`;
    let told = true;
    try {
      this.d.appendSup(r.acc, { kind: 'sup_msg', title: msgTitle, text: body });
    } catch (err) {
      told = false;
      console.warn('[feedback] 回告用户失败', err);
    }
    try {
      this.d.notifyUser?.(r.acc, msgTitle, r.replyNote ?? '已修复', '/#/settings/feedback');
    } catch {}
    return { item: this.view(r), told };
  }

  /** 关联的修复事项关了（不管谁关的）：没回告的交给 Awen 去回告；她手里没有工具（旧版电脑端）时在聊天里提一句 */
  onTaskClosed(acc: string, taskId: string) {
    for (const r of this.d.store.byLinkedTask(taskId).filter((x) => x.poolStatus !== 'resolved')) {
      try {
        if (this.d.handOver?.(acc, taskId, closedTodo(r.code!))) continue;
        this.d.appendSup(acc, { kind: 'notice', text: `事项已关闭，关联的用户反馈 ${r.code} 还未回告：可到「反馈池」标记修好并回告` });
      } catch (err) {
        console.warn('[feedback] 事项关了没交给 Awen', r.code, err);
      }
    }
  }

  /** 校验当前账号能否查看某条反馈的截图（仅发送者本人或管理员） */
  imageFor(acc: string, id: string, idx: number): { filePath: string; mime: string; name: string } {
    const r = this.d.store.getById(id);
    if (!r) throw Object.assign(new Error('反馈不存在'), { status: 404 });
    const isAdmin = this.d.isAdmin ? this.d.isAdmin(acc) : this.d.adminId() === acc;
    if (r.acc !== acc && !isAdmin) throw Object.assign(new Error('无权查看'), { status: 403 });
    const img = r.images?.[idx];
    if (!img) throw Object.assign(new Error('截图不存在'), { status: 404 });
    return { filePath: this.d.store.imagePath(img.blob), mime: img.mime, name: img.name };
  }

  /**
   * 秘书 / 负责 AI 的 report_errand_issue：只起草，在秘书聊天里出一张反馈卡（内容原样给用户看，点【发送】才发）。
   * 开发 Awen 的账号不用反馈（照旧当大事告诉用户、开事项到 Awen 的项目里修）
   */
  aiReport(acc: string, src: 'secretary' | 'lead', a: Record<string, unknown>, taskTitle?: string, replyTo?: QuoteRef) {
    if (this.d.dev(acc))
      return {
        ok: false,
        note: '这个账号在开发 Awen 本身，不用反馈：Awen 的毛病照旧处理（Awen 当大事告诉用户、开事项到 Awen 的项目里修；负责 AI 用 tell_secretary 告诉 Awen）',
      };
    const where: FbWhere | undefined = a.where == null ? (src === 'lead' ? 'lead' : 'secretary') : undefined;
    const { rec, dup } = this.draftFrom(acc, src, where ? { ...a, where } : a);
    if (dup) return { ok: true, note: `同一个问题今天已经反馈过了（编号 ${rec.code}），系统累加了次数，不用再提。跟用户说清对事项的影响和怎么绕过去就行` };
    const options: SupOption[] = [
      { label: '发送', feedback: { id: rec.id, act: 'send' } },
      { label: '不发', feedback: { id: rec.id, act: 'skip' } },
    ];
    const by = src === 'lead' ? `事项${taskTitle ? `「${taskTitle}」` : ''}` : 'Awen';
    const text = `${CARD_HEAD}\n（${by}${/[A-Za-z]$/.test(by) ? ' ' : ''}发现的；${this.destination(acc)}）\n\n${fbText(rec, this.d.store.serverId)}`;
    this.d.appendSup(acc, { kind: 'sup_msg', title: '反馈 Awen 的问题？', text, options, alert: true, ...(replyTo ? { replyTo } : {}) });
    return {
      ok: true,
      note: '已在 Awen 聊天里给用户出了一张反馈卡，用户看过、点【发送】才会发出去（你不用再催）。对用户只说清对事项的影响和怎么绕过去；不要开事项去改 Awen',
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
