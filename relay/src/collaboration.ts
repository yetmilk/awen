import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PEER_AWEN_FEATURE, PEER_CALL_MAX_S, PEER_CUT, PEER_GEMINI_FEATURE, PEER_HOLD, PEER_HOLD_FEATURE, PEER_IMAGE_MAX, PeerReplies, PEER_NEW_READ, PEER_NEW_REVIEW, PEER_OLD_READ, PEER_OLD_REVIEW, PEER_REVIEW_LATE, PEER_TOOLS_FEATURE, peerNeedsReview, type PeerImage, type PeerScope, type PeerAgentMessage, type PeerChoice, type PeerCommand, type PeerRef, type PeerRequest, type PeerView } from '../../shared/collaboration';
import { isGeminiId } from '../../shared/gemini';
import { supToolAllowed, type SupTool, type SupTrigger, type WorkspaceSpec } from '../../shared/protocol';

type Offer = { id: string; owner: string; member: string; machine: string; model: string; expires: number | null; automatic?: true; tokenId?: string; /** 被授权方：这个人的型号改文件、跑测试不用问我 */ trusted?: true; /** 被授权方同意过共享事项内容（之后用这个人的型号不再勾） */ agreed?: true;
  /** 授权方关了“也给对方的 Awen 用”（默认给） */ noAwen?: true;
  /** 被授权方看过新范围（能跑命令、联网）后定的；没有 = 还没看过，只给老的项目工具。同一个人的几份授权一起定 */ scope?: PeerScope };
type Link = { key: string; tokenId?: string; accountId: string; ws: object | null; features?: string[]; name: string };
type Endpoint = { machine: Link; socket: object; /** 开始时的配对，重新配对过就不接着跑 */ tokenId?: string; /** 什么时候发现断了 */ lostAt?: number; /** 电脑端自己说要走 */ left?: true };
/** 别人授权给我的一个型号（problem：现在用不了的原因） */
export type Borrowable = { id: string; owner: string; model: string; machine: string; expires: number | null; automatic: boolean; trusted?: boolean; scope?: PeerScope; problem?: string;
  /** Awen 借它回话现在用不了的原因（能借 = 没有） */ awenProblem?: string };
/** Awen 借来的一轮：只有模型电脑（授权方的），工具在 relay 上按被授权方账号执行（server.ts 的 call） */
type AwenTurn = {
  id: string; offer: Offer; host: Endpoint; trigger: SupTrigger; deadline: number; seen: Set<string>; pending: number;
  call(tool: SupTool, args: Record<string, unknown>): Promise<unknown>;
  end(r: { ok: boolean; text?: string; error?: string; model: string }): void;
};
/** Awen 借用的限额：被授权方同时几轮（聊天 1 + 后台判断 2）、单轮多久、一轮多少次工具调用、每份授权每天多少轮 */
export const AWEN_PEER = { concurrent: 3, minutes: 6, calls: 60, perDay: Number(process.env.AWEN_PEER_PER_DAY) || 200 };
/**
 * 项目协作一轮里的工具调用限额（只防失控）。模型常一次并行读十几个文件、一轮读上百次，都是正常干活：
 * 超了退回一条错误让它调整，不停整轮；到总次数还一直调（超过 grace 次）才停。
 * pending：同时没返回的（项目电脑本来就逐个执行）；reviews：同时等确认的。
 */
export const PEER_LIMIT = { calls: 400, grace: 20, pending: 64, reviews: 8, args: 70000, /** 给了全部工具的一轮 */ full: { calls: 3000, args: 600000 } };
/** 一轮多久（只防失控）：最多 total，最后 wrap 里不再开始新的动作、让模型收尾；两边都没动静 idle 才算卡死。老电脑端（没报 PEER_TOOLS_FEATURE）自己 31 分钟就停，照旧 30 分钟 */
export const PEER_TURN = { old: 30, total: 12 * 60, wrap: 20, idle: 60 };
/** 一个账号最多同时授权出去多少份（一人一型号算一份）。只防失控，正常用碰不到：以前是 20，给两个人各选十来个型号就满了 */
export const MAX_GRANTS = 2000;
/** 一次授权 / 一次改开关最多带多少个型号 */
const MAX_MODELS = 200;
type ToolCall = Extract<PeerAgentMessage, { t: 'peer_call' }>;
type Turn = {
  id: string; offer: Offer; session: string; guest: Endpoint; host: Endpoint; prompt: string; project: string;
  phase: 'preparing' | 'waiting' | 'running'; deadline: number; seen: Set<string>; /** 这一轮给模型的工具按哪个范围（开始时定） */ scope?: PeerScope; /** 项目电脑什么样 */ env?: string; /** 什么时候起让模型收尾 */ wrap?: number; /** 最近一次有动静 */ active?: number;
  calls: Map<string, { request: ToolCall; review?: string; /** 从什么时候开始等确认 */ since?: number; /** 什么时候收到的 */ at: number }>;
  /** 发给模型电脑的工具结果：断线丢了的补发 */ replies: PeerReplies; /** 目录准备好了、模型电脑正好断着：连回来再开始 */ ready?: true;
};
interface Deps {
  file: string;
  machine(acc: string, id: string): Link | undefined;
  username(acc: string): string | undefined;
  member(name: string): string | undefined;
  send(machine: Link, command: PeerCommand | { t: 'stop'; sessionId: string }): void;
  change(acc: string, view: PeerView): void;
  valid(acc: string, session: string, offerId: string): boolean;
  /** 这个事项是不是借着这份授权（不管这会儿在不在跑）；不给就用 valid */
  owns?(acc: string, session: string, offerId: string): boolean;
  notify(acc: string, path: string, title: string): void;
  /** 授权了：告诉被授权方（推送 + Awen 聊天，见 server.ts） */
  granted?(member: string, owner: string, offers: { id: string; model: string; machine: string }[]): void;
  /** 这台电脑上报的文字型号（原始 ID）；老电脑端没报就是空 */
  models?(acc: string, machineId: string): string[];
  /** 授权方的 Claude 同时在跑的满了（claudecap.ts）：返回原因 */
  full?(owner: string, machineId: string, model: string): string | undefined;
  /** 项目电脑已断开时结束协作：peer_end 发不到对方，通知 relay 直接记下失败原因 */
  guestLost?(sessionId: string, text: string, error: boolean): void;
}
/** 电脑端等 10 分钟（agent/src/collaboration.ts PEER_CALL_WAIT.review），路上有延迟，留半分钟 */
const REVIEW_WAIT_MS = 10 * 60000;
const REVIEW_LATE_MS = 9.5 * 60000;
const OLD = new Set([...PEER_OLD_READ, ...PEER_OLD_REVIEW]);
const TOOLS = new Set([...OLD, ...PEER_NEW_READ, ...PEER_NEW_REVIEW]);
const WANTS: Record<string, string> = { run_test: '跑测试', run_command: '跑命令', open_page: '打开网页', download_file: '下载文件', mcp_call: '用 MCP 工具', mcp_tools: '连 MCP 服务器' };
const online = (m?: Link) => !!m?.ws && m.features?.includes('peer_tools_v1');
const connected = (e: Endpoint) => e.machine.ws === e.socket;
const canHold = (m: Link) => !!m.features?.includes(PEER_HOLD_FEATURE);
/** 刚断开、还在等它连回来（back 接上）；连着，或者等不到了 = false */
const held = (e: Endpoint) => {
  if (connected(e) || e.machine.ws || e.left || !canHold(e.machine)) return false;
  return Date.now() - (e.lostAt ??= Date.now()) < PEER_HOLD.relay;
};
const sendIf = (d: Deps, e: Endpoint, cmd: PeerCommand | { t: 'stop'; sessionId: string }) => {
  if (connected(e)) d.send(e.machine, cmd);
};
const MODEL = /^(?:gpt-[a-z0-9.-]+|claude-[a-z0-9.-]+|opus|sonnet|haiku|(?:gemini|gemma)-[a-z0-9.-]+)$/i;
/** 这台电脑能不能把这个型号拿来协作：Gemini 要电脑端报了 peer_gemini_v1（老电脑端会把它当 Claude 跑） */
const canRun = (m: Link | undefined, model: string) => MODEL.test(model) && model.length <= 64 && (!isGeminiId(model) || !!m?.features?.includes(PEER_GEMINI_FEATURE));
const goodImage = (x: PeerImage | undefined): x is PeerImage => !!x && typeof x.data === 'string' && x.data.length <= PEER_IMAGE_MAX && typeof x.mediaType === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(x.mediaType);
const minutes = (n: number) => Date.now() + n * 60000;

// 旧邀请没有 automatic 字段，升级后仍需逐轮确认。长期授权必须显式指定。
const activeOffer = (o: Offer) => o.expires === null ? o.automatic === true : o.expires > Date.now();
const choiceFor = (o: Offer, owner: string, extra: { machine?: string; problem?: string; busyIn?: string } = {}): PeerChoice => ({
  id: o.id, owner, model: o.model, ...(o.automatic === true ? { automatic: true } : {}), ...(o.trusted ? { trusted: true } : {}),
  ...(o.agreed ? { agreed: true } : {}), ...(o.scope ? { scope: o.scope } : {}), ...(extra.machine ? { machine: extra.machine } : {}), ...(extra.problem ? { problem: extra.problem } : {}),
  ...(extra.busyIn ? { busyIn: extra.busyIn } : {}),
});
const sameDevice = (o: Offer, m: Link) => o.automatic !== true || o.tokenId === m.tokenId;
const today = () => new Date().toISOString().slice(0, 10);

// 仅保存授权范围，提示词、工具审批和在途调用不落盘。
export class Collaboration {
  private offers: Offer[];
  private turns = new Map<string, Turn>();
  private awenTurns = new Map<string, AwenTurn>();
  /** 每份授权今天被 Awen 借了几轮（不落盘，relay 重启从 0 算） */
  private awenCount = new Map<string, { day: string; n: number }>();
  /** 选了“这个事项里都允许”的会话 → 被授权方账号（不落盘，relay 重启后再问一次） */
  private allowed = new Map<string, string>();
  /** 其中看过新范围后选的：命令、联网也不用问 */
  private allowedFull = new Set<string>();
  constructor(private d: Deps) {
    this.offers = fs.existsSync(d.file) ? JSON.parse(fs.readFileSync(d.file, 'utf8')) : [];
  }
  private save(next: Offer[]) {
    fs.writeFileSync(this.d.file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(this.d.file + '.tmp', this.d.file);
    this.offers = next;
  }
  private refresh(o: Offer) {
    for (const a of [o.owner, o.member]) this.d.change(a, this.view(a));
  }
  view(acc: string): PeerView {
    const v: PeerView = { incoming: [], outgoing: [], turns: [], reviews: [] };
    for (const o of this.offers) {
      if (!activeOffer(o) || (acc !== o.owner && acc !== o.member)) continue;
      const owner = this.d.username(o.owner), member = this.d.username(o.member);
      if (acc === o.owner) {
        const n = this.awenToday(o);
        v.outgoing.push({ id: o.id, member: member ?? '已停用', machine: this.d.machine(acc, o.machine)?.name ?? '离线', model: o.model, expires: o.expires, automatic: o.automatic === true, machineId: o.machine,
          ...(o.noAwen ? { noAwen: true as const } : {}), ...(n ? { awenToday: n } : {}) });
      }
      if (acc === o.member && owner) {
        const awen = this.awenProblem(o);
        v.incoming.push({ ...choiceFor(o, owner, { machine: this.d.machine(o.owner, o.machine)?.name, problem: this.problemOf(o), busyIn: this.busyIn(o) }), ...(awen ? { awenProblem: awen } : {}) });
      }
    }
    for (const t of this.turns.values()) {
      if (acc === t.offer.owner && t.phase !== 'preparing') v.turns.push({
        id: t.id, member: this.d.username(t.offer.member) ?? '已停用', model: t.offer.model,
        project: t.project, prompt: t.phase === 'waiting' ? t.prompt : undefined, running: t.phase === 'running',
      });
      if (acc === t.offer.member) for (const c of t.calls.values()) {
        if (c.review) v.reviews.push({ id: c.review, sessionId: t.session, tool: c.request.tool, args: c.request.args, ...(c.since ? { until: c.since + REVIEW_WAIT_MS } : {}) });
      }
    }
    const allowed = [...this.allowed].filter(([, a]) => a === acc).map(([sid]) => sid);
    if (allowed.length) v.allowed = allowed;
    const wide = allowed.filter(sid => this.allowedFull.has(sid));
    if (wide.length) v.allowedFull = wide;
    return v;
  }
  request(acc: string, m: PeerRequest) {
    if (m.t === 'peer_lookup') {
      const id = this.d.member(String(m.member ?? '').trim());
      return { found: !!id && id !== acc, self: !!id && id === acc };
    }
    if (m.t === 'peer_models') {
      const machine = this.d.machine(acc, String(m.machineId));
      if (!machine || !online(machine)) throw Error('请选择在线且支持协作的电脑');
      const models = [...new Set(this.d.models?.(acc, m.machineId) ?? [])].filter(x => canRun(machine, x));
      // 老电脑端不上报型号列表：只能给 Claude Code 认得的三个别名
      return { models: models.length ? models : ['opus', 'sonnet', 'haiku'], reported: models.length > 0 };
    }
    if (m.t === 'peer_offer') {
      if (typeof m.machineId !== 'string' || typeof m.member !== 'string') throw Error('需要指定电脑和成员');
      const member = this.d.member(String(m.member).trim());
      if (!member || member === acc) throw Error('请输入另一位已注册成员的准确用户名');
      const machine = this.d.machine(acc, m.machineId);
      if (!machine || !online(machine)) throw Error('请选择在线且支持协作的电脑');
      if (m.authorization !== undefined && m.authorization !== 'until_revoked' && m.authorization !== 'day')
        throw Error('无效的授权期限');
      const automatic = m.authorization !== undefined;
      if (typeof m.model !== 'string' || m.model.length > MAX_MODELS * 65) throw Error('无效的模型列表');
      const models = [...new Set((automatic ? m.model.split(/[,，]/) : [m.model]).map(x => x.trim()))];
      if (models.length > MAX_MODELS) throw Error(`一次最多授权 ${MAX_MODELS} 个型号`);
      if (models.some(model => !MODEL.test(model) || model.length > 64))
        throw Error('请指定 Codex、Claude Code 或 Gemini 的文字模型');
      if (models.some(model => !canRun(machine, model))) throw Error('这台电脑的电脑端版本太旧，更新后才能授权 Gemini 型号');
      const active = this.offers.filter(activeOffer);
      if (active.filter(o => o.owner === acc).length + models.length > MAX_GRANTS) throw Error(`授权出去的型号太多了（最多 ${MAX_GRANTS} 个），请先撤销不用的`);
      const duplicate = active.find(o => o.owner === acc && o.member === member && models.includes(o.model));
      if (duplicate) throw Error(duplicate.model + ' 已有邀请，变更权限请先撤销原邀请');
      const expires = m.authorization === 'until_revoked' ? null : minutes(24 * 60);
      // 对方已经对我的型号定过范围：再加型号不用重新问
      const scope = active.find(o => o.owner === acc && o.member === member && o.scope)?.scope;
      const offers: Offer[] = models.map(model => ({
        id: randomUUID(), owner: acc, member, machine: m.machineId, model, expires,
        ...(automatic ? { automatic: true, tokenId: machine.tokenId } : {}), ...(scope ? { scope, agreed: true, ...(scope === 'full' ? { trusted: true } : {}) } : {}),
      }));
      this.save([...active, ...offers]);
      this.refresh(offers[0]);
      this.d.granted?.(member, this.d.username(acc) ?? '', offers.map(o => ({ id: o.id, model: o.model, machine: machine.name })));
      return { id: offers[0].id, ids: offers.map(o => o.id) };
    }
    if (m.t === 'peer_revoke') {
      const o = this.offers.find(x => x.id === m.id && (x.owner === acc || x.member === acc));
      if (!o) throw Error('邀请已失效');
      this.save(this.offers.filter(x => x !== o));
      for (const t of this.turns.values()) if (t.offer === o) this.end(t, '协作邀请已撤销', true);
      for (const t of this.awenTurns.values()) if (t.offer === o) this.awenEnd(t, { ok: false, error: '授权已撤销' });
      this.refresh(o);
      return {};
    }
    if (m.t === 'peer_nudge') {
      const o = this.offers.find(x => x.id === m.id && x.member === acc && activeOffer(x));
      if (!o) throw Error('授权已失效');
      if (Date.now() - (this.nudged.get(o.id) ?? 0) < 10 * 60000) return { already: true };
      this.nudged.set(o.id, Date.now());
      const why = this.problemOf(o);
      this.d.notify(o.owner, '/#/settings/peer', `${this.d.username(acc) ?? '对方'} 想用你授权的 ${o.model}${why ? '，但' + why.replace(/^对方/, '你的') : ''}`);
      return {};
    }
    if (m.t === 'peer_awen_allow') {
      if (typeof m.allow !== 'boolean' || !Array.isArray(m.ids) || !m.ids.length || m.ids.length > MAX_GRANTS) throw Error('无效的设置');
      const list = this.offers.filter(o => m.ids.includes(o.id) && o.owner === acc && activeOffer(o));
      if (!list.length) throw Error('授权已失效');
      for (const o of list) if (m.allow) delete o.noAwen; else o.noAwen = true;
      this.save([...this.offers]);
      if (!m.allow) for (const t of this.awenTurns.values()) if (list.includes(t.offer)) this.awenEnd(t, { ok: false, error: '对方关了“也给你的 Awen 用”' });
      for (const o of list) this.refresh(o);
      return {};
    }
    if (m.t === 'peer_scope') {
      if (m.scope !== 'full' && m.scope !== 'ask') throw Error('无效的设置');
      const o = this.offers.find(x => x.id === m.id && x.member === acc && activeOffer(x));
      if (!o) throw Error('授权已失效');
      if (!m.sessionId) { this.setScope(acc, o.id, m.scope); return {}; }
      if (!(this.d.owns ?? this.d.valid)(acc, m.sessionId, o.id)) throw Error('事项或授权已失效');
      if (m.scope === 'full') { this.allowed.set(m.sessionId, acc); this.allowedFull.add(m.sessionId); }
      else if (this.allowed.get(m.sessionId) === acc) { this.allowed.delete(m.sessionId); this.allowedFull.delete(m.sessionId); }
      this.release(t => t.session === m.sessionId && t.offer.member === acc);
      this.refresh(o);
      return {};
    }
    if (m.t === 'peer_trust') {
      if (typeof m.trust !== 'boolean') throw Error('无效的设置');
      if (m.sessionId) {
        if (m.trust) {
          // 选“这个事项里不用问”：只认自己的、借着这份授权的事项；没在跑也能选（等确认超时停下以后就是这时候来选的）
          const o = this.offers.find(x => x.id === m.id && x.member === acc && activeOffer(x));
          if (!o || !(this.d.owns ?? this.d.valid)(acc, m.sessionId, o.id)) throw Error('事项或授权已失效');
          this.allowed.set(m.sessionId, acc);
          this.release(t => t.session === m.sessionId && t.offer.member === acc);
          this.refresh(o);
          return {};
        }
        if (this.allowed.get(m.sessionId) === acc) { this.allowed.delete(m.sessionId); this.allowedFull.delete(m.sessionId); }
        this.d.change(acc, this.view(acc));
        return {};
      }
      const o = this.offers.find(x => x.id === m.id && x.member === acc && activeOffer(x));
      if (!o) throw Error('授权已失效');
      // 老网页发来的：它说的只是改文件、跑测试，放开时不带上命令和联网；收回时一起收回
      if (m.trust) o.trusted = true; else { delete o.trusted; if (o.scope) return this.setScope(acc, o.id, 'ask'), {}; }
      this.save([...this.offers]);
      if (m.trust) this.release(t => t.offer === o);
      this.refresh(o);
      return {};
    }
    if (typeof m.allow !== 'boolean' || !m.id) throw Error('无效的决定');
    for (const t of this.turns.values()) {
      if (!this.current(t)) continue;
      if (acc === t.offer.owner && t.id === m.id && t.phase !== 'preparing') {
        if (!m.allow) this.end(t, '对方拒绝或结束了本轮协作', true);
        else {
          if (t.phase !== 'waiting') throw Error('已处理');
          const full = this.d.full?.(t.offer.owner, t.offer.machine, t.offer.model);
          if (full) throw Error(full.replace(/^对方/, '你'));
          this.start(t);
        }
        return {};
      }
      if (acc !== t.offer.member) continue;
      for (const c of t.calls.values()) if (c.review === m.id) {
        delete c.review;
        const since = c.since;
        if (m.allow && m.scope === 'session') this.allowed.set(t.session, acc);
        if (m.allow && m.scope === 'always') { t.offer.trusted = true; this.save([...this.offers]); }
        if (m.allow) {
          this.forward(t, c.request, since);
          // 选了都允许：这一轮里还在等的也一起放行
          if (m.scope) this.release(x => x === t);
        }
        else {
          t.calls.delete(c.request.call);
          this.reply(t, { call: c.request.call, text: '项目主人拒绝了本次操作', error: true });
        }
        this.refresh(t.offer);
        return {};
      }
    }
    throw Error('请求已过期或无权处理');
  }
  /** 改成不用问以后：这些轮次里还在等确认、现在不用问了的工具调用一起放行 */
  private release(match: (t: Turn) => boolean) {
    for (const t of this.turns.values()) {
      if (!match(t)) continue;
      for (const c of t.calls.values()) if (c.review && this.free(t, c.request.tool)) { delete c.review; this.forward(t, c.request, c.since); }
    }
  }
  /** 发起人同意过全部工具都不用问（这个人的型号，或只这个事项） */
  private wide(t: Turn) {
    return t.offer.scope === 'full' || (this.allowed.get(t.session) === t.offer.member && this.allowedFull.has(t.session));
  }
  /** 这个工具不用问：以前选的“不用问”只管改文件、跑测试，看过新范围后按新选的来 */
  private free(t: Turn, tool: string) {
    return this.wide(t) || (OLD.has(tool) && !t.offer.scope && (t.offer.trusted === true || this.allowed.get(t.session) === t.offer.member));
  }
  private forward(t: Turn, request: ToolCall, since = Date.now()) {
    // scope 只由这里按发起人的选择加：模型端发来的不算
    sendIf(this.d, t.guest, t.scope ? { ...request, scope: this.wide(t) ? 'full' : 'ask', limit: Math.max(5, Math.round(PEER_CALL_MAX_S - 15 - (Date.now() - since) / 1000)) } : request);
  }
  /** 发起人给这个人的型号定范围（同一个人授权的几份一起） */
  setScope(member: string, id: string, scope: PeerScope) {
    const owner = this.offers.find(x => x.id === id && x.member === member && activeOffer(x))?.owner;
    if (!owner) return;
    const list = this.offers.filter(o => o.owner === owner && o.member === member);
    for (const o of list) { o.scope = scope; o.agreed = true; if (scope === 'full') o.trusted = true; else delete o.trusted; }
    // 改成每次问：以前单独放开过的事项一起收回
    if (scope === 'ask') for (const [sid, acc] of [...this.allowed]) if (acc === member && list.some(o => (this.d.owns ?? this.d.valid)(member, sid, o.id))) {
      this.allowed.delete(sid);
      this.allowedFull.delete(sid);
    }
    this.save([...this.offers]);
    this.release(t => list.includes(t.offer));
    this.refresh(list[0]);
  }
  /** switching：这个会话要换型号——它自己正占着对方电脑的那一轮不算；真开始时 prepare 再核对一次 */
  private resolve(member: string, guest: Link, id: string, switching?: string) {
    const offer = this.offers.find(o => o.id === id && o.member === member && activeOffer(o));
    if (!offer || !this.d.username(offer.owner) || !this.d.username(member)) throw Error('邀请失效，请重新发起协作');
    if (guest.accountId !== member || !online(guest)) throw Error('项目电脑离线或未升级协作功能');
    const host = this.d.machine(offer.owner, offer.machine);
    if (!host || !online(host)) throw Error('协作电脑离线或未升级协作功能');
    if (!sameDevice(offer, host)) throw Error('模型电脑已重新配对，请撤销旧授权后再授权');
    if ([...this.turns.values()].some(t => t.host.machine.key === host.key && t.offer.member === member && t.session !== switching))
      throw Error('该电脑正在处理你的另一轮协作，请稍后再试');
    if (switching && [...this.turns.values()].some(t => t.session === switching)) return { offer, host };
    const full = this.d.full?.(offer.owner, offer.machine, offer.model);
    if (full) throw Error(full);
    return { offer, host };
  }
  /** 别人正借着 owner 的哪些型号跑协作（不含 Awen 借的轮次） */
  lent(owner: string): { machineId: string; model: string }[] {
    return [...this.turns.values()].filter(t => t.offer.owner === owner && t.phase !== 'waiting').map(t => ({ machineId: t.offer.machine, model: t.offer.model }));
  }
  /** 这份授权现在为什么用不了（能用 = undefined） */
  private problemOf(o: Offer, awen = false): string | undefined {
    const host = this.d.machine(o.owner, o.machine);
    const listed = host?.ws ? this.d.models?.(o.owner, o.machine) ?? [] : [];
    return !host?.ws ? '对方电脑离线'
      : !online(host) ? '对方电脑端版本太旧，不支持协作'
      : !sameDevice(o, host) ? '对方电脑重新配对过，这份授权失效了，要对方撤销后重新授权'
      : !canRun(host, o.model) ? '对方电脑端版本太旧，不支持用 Gemini 协作'
      : listed.length && !/^(opus|sonnet|haiku)$/.test(o.model) && !listed.includes(o.model) ? '对方电脑现在没有这个型号（可能没登录对应的订阅）'
      : !awen && [...this.turns.values()].some(t => t.host.machine.key === host.key && t.offer.member === o.member) ? '对方电脑正在跑你的另一轮协作'
      : !awen ? this.fullWhy(o)
      : undefined;
  }
  /** 对方的 Claude 名额满了（只用来提示；真开始时 resolve 再核对） */
  private fullWhy(o: Offer) {
    return this.d.full?.(o.owner, o.machine, o.model)?.replace(/，过一会儿再试$/, '');
  }
  /** 对方电脑正被我的哪个会话占着，而且除此之外能用（不算别的原因） */
  private busyIn(o: Offer): string | undefined {
    if (this.problemOf(o) !== '对方电脑正在跑你的另一轮协作') return;
    const on = [...this.turns.values()].filter(t => t.host.machine.key === this.d.machine(o.owner, o.machine)?.key && t.offer.member === o.member);
    return on.length === 1 ? on[0].session : undefined;
  }
  private fulls = new Map<string, boolean>();
  /** 名额满了 / 空出来了：被授权方选型号时看到的跟着变 */
  private fullChanged() {
    const members = new Set<string>();
    for (const o of this.offers) {
      const now = activeOffer(o) && !!this.fullWhy(o);
      if (now !== (this.fulls.get(o.id) ?? false)) members.add(o.member);
      if (now) this.fulls.set(o.id, true); else this.fulls.delete(o.id);
    }
    for (const m of members) this.d.change(m, this.view(m));
  }
  private awenToday(o: Offer) {
    const c = this.awenCount.get(o.id);
    return c?.day === today() ? c.n : 0;
  }
  /**
   * 被授权方的 Awen 现在能不能借这份授权回话（能 = undefined）：授权方没关“也给对方的 Awen 用”、长期 / 当天的自动授权（逐轮确认的借不了）、
   * 对方电脑在线并且电脑端支持（peer_awen_v1）、今天没到上限。不看“正在跑你的另一轮协作”：Awen 的轮次单独计数。
   */
  private awenProblem(o: Offer): string | undefined {
    if (o.noAwen) return '对方没开放给你的 Awen 用';
    if (o.automatic !== true) return '这份授权要对方逐轮确认，Awen 借不了';
    const p = this.problemOf(o, true);
    if (p) return p;
    if (!this.d.machine(o.owner, o.machine)?.features?.includes(PEER_AWEN_FEATURE)) return '对方电脑端版本太旧，不支持借给 Awen';
    if (this.awenToday(o) >= AWEN_PEER.perDay) return `今天借用已经 ${AWEN_PEER.perDay} 轮，到上限了`;
    return undefined;
  }
  /**
   * 被授权方的 Awen 借一份授权跑一轮（server.ts 接线）。只发给授权方的电脑（peer_awen），没有项目电脑、不发 peer_prepare；
   * 这一轮的工具调用只按 member 账号执行（call 由 server.ts 绑在被授权方的这一轮上），授权方账号永远不是执行账号。
   */
  awenStart(member: string, offerId: string, o: { trigger: SupTrigger; prompt: string; nonce: string; remember?: boolean; call: AwenTurn['call']; end: AwenTurn['end'] }): { turn: string; owner: string; model: string } {
    const offer = this.offers.find(x => x.id === offerId && x.member === member && activeOffer(x));
    const owner = offer && this.d.username(offer.owner);
    if (!offer || !owner || !this.d.username(member)) throw Error('授权已失效');
    const why = this.awenProblem(offer);
    if (why) throw Error(why);
    if ([...this.awenTurns.values()].filter(t => t.offer.member === member).length >= AWEN_PEER.concurrent) throw Error('你的 Awen 同时借的轮次到上限了');
    const host = this.d.machine(offer.owner, offer.machine)!;
    const t: AwenTurn = { id: randomUUID(), offer, host: { machine: host, socket: host.ws! }, trigger: o.trigger, deadline: minutes(AWEN_PEER.minutes),
      seen: new Set(), pending: 0, call: o.call, end: o.end };
    this.awenTurns.set(t.id, t);
    const day = today(), c = this.awenCount.get(offer.id);
    this.awenCount.set(offer.id, { day, n: (c?.day === day ? c.n : 0) + 1 });
    this.d.send(host, { t: 'peer_awen', turn: t.id, model: offer.model, prompt: o.prompt, trigger: o.trigger, nonce: o.nonce, ...(o.remember ? { remember: true } : {}) });
    return { turn: t.id, owner, model: offer.model };
  }
  /** 借给 Awen 的那台电脑报的功能（server.ts 按它拼 Awen 的输入，像本机的电脑一样） */
  awenFeatures(member: string, offerId: string): string[] {
    const o = this.offers.find(x => x.id === offerId && x.member === member);
    return (o && this.d.machine(o.owner, o.machine)?.features) ?? [];
  }
  /** member 的 Awen 现在借着几轮 */
  awenBusy(member: string) {
    return [...this.awenTurns.values()].filter(t => t.offer.member === member).length;
  }
  /** 停掉 Awen 借来的一轮（超时、被新的一轮顶掉）：不再回调 end */
  awenStop(turn: string) {
    const t = this.awenTurns.get(turn);
    if (!t) return;
    this.awenTurns.delete(turn);
    sendIf(this.d, t.host, { t: 'peer_cancel', turn });
  }
  private awenEnd(t: AwenTurn, r: { ok: boolean; text?: string; error?: string }) {
    if (!this.awenTurns.delete(t.id)) return;
    sendIf(this.d, t.host, { t: 'peer_cancel', turn: t.id });
    this.d.change(t.offer.owner, this.view(t.offer.owner));
    t.end({ ...r, model: t.offer.model });
  }
  private awenCurrent(t: AwenTurn) {
    if (t.deadline > Date.now() && this.offers.includes(t.offer) && activeOffer(t.offer) && !t.offer.noAwen && connected(t.host) &&
        this.d.machine(t.offer.owner, t.offer.machine) === t.host.machine && sameDevice(t.offer, t.host.machine) &&
        this.d.username(t.offer.owner) && this.d.username(t.offer.member)) return true;
    const why = !this.offers.includes(t.offer) || !activeOffer(t.offer) ? '授权已撤销或到期'
      : t.offer.noAwen ? '对方关了“也给你的 Awen 用”'
      : t.deadline <= Date.now() ? '借来的这一轮超时了' : this.problemOf(t.offer, true) ?? '对方电脑断开了';
    this.awenEnd(t, { ok: false, error: why });
    return false;
  }
  private awenReceive(machine: Link, t: AwenTurn, msg: PeerAgentMessage) {
    if (machine !== t.host.machine || !this.awenCurrent(t)) return;
    if (msg.t === 'peer_call') {
      const tool = msg.tool as SupTool;
      if (typeof msg.call !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(msg.call) || typeof msg.tool !== 'string' || !supToolAllowed(tool, t.trigger) ||
          !msg.args || typeof msg.args !== 'object' || Array.isArray(msg.args) || JSON.stringify(msg.args).length > 70000 ||
          t.seen.has(msg.call) || t.pending >= 8 || t.seen.size >= AWEN_PEER.calls) return this.awenEnd(t, { ok: false, error: 'Awen 借来的这一轮工具调用无效或超出限制' });
      t.seen.add(msg.call);
      t.pending++;
      const reply = (text: string, error: boolean) => {
        t.pending--;
        if (this.awenTurns.get(t.id) !== t) return;
        sendIf(this.d, t.host, { t: 'peer_reply', turn: t.id, call: msg.call, text: text.slice(0, 32000), ...(error ? { error: true } : {}) });
      };
      t.call(tool, msg.args).then(data => reply(JSON.stringify(data ?? { ok: true }), false), err => reply(`失败：${(err as Error)?.message ?? String(err)}`, true));
    } else if (msg.t === 'peer_end' && typeof msg.text === 'string') {
      this.awenEnd(t, msg.error ? { ok: false, error: msg.text.slice(0, 2000) } : { ok: true, text: msg.text.slice(0, 32000) });
    }
  }
  /** 授权方的电脑上下线、型号列表变了：被授权方看到的“能不能用”跟着变 */
  ownerChanged(owner: string) {
    for (const member of new Set(this.offers.filter(o => o.owner === owner && activeOffer(o)).map(o => o.member))) this.d.change(member, this.view(member));
  }
  /** 被授权方同意过共享（网页勾了“同意”开出协作事项） */
  agree(member: string, id: string) {
    const o = this.offers.find(x => x.id === id && x.member === member && activeOffer(x));
    if (!o || o.agreed) return;
    o.agreed = true;
    this.save([...this.offers]);
    this.d.change(member, this.view(member));
  }
  private nudged = new Map<string, number>();
  /** 别人授权给 member 的型号，带“现在能不能用、不能用为什么”（给 Awen 开事项用，见 peerpick.ts） */
  borrowable(member: string): Borrowable[] {
    const out: Borrowable[] = [];
    for (const o of this.offers) {
      if (o.member !== member || !activeOffer(o)) continue;
      const owner = this.d.username(o.owner);
      if (!owner) continue;
      const host = this.d.machine(o.owner, o.machine);
      const problem = this.problemOf(o);
      const awen = this.awenProblem(o);
      out.push({ id: o.id, owner, model: o.model, machine: host?.name ?? '', expires: o.expires, automatic: o.automatic === true, ...(o.trusted ? { trusted: true } : {}), ...(o.scope ? { scope: o.scope } : {}), ...(problem ? { problem } : {}), ...(awen ? { awenProblem: awen } : {}) });
    }
    return out;
  }
  choice(member: string, guest: Link, id: string): PeerChoice {
    const { offer } = this.resolve(member, guest, id);
    return choiceFor(offer, this.d.username(offer.owner)!);
  }
  /** 断线打断的一轮现在能不能接着跑：gone 授权没了 / 要对方逐轮确认，wait 等电脑连上或空出来 */
  /** 这台电脑正在借出 / 借用型号跑着 */
  using(machine: Link) { return [...this.turns.values()].some(t => t.host.machine === machine || t.guest.machine === machine); }
  resumable(member: string, guest: Link | undefined, id: string): 'ok' | 'wait' | 'gone' {
    const o = this.offers.find(x => x.id === id && x.member === member && activeOffer(x));
    if (!o || o.automatic !== true) return 'gone';
    const host = this.d.machine(o.owner, o.machine);
    if (host?.ws && !sameDevice(o, host)) return 'gone'; // 没连上时（服务器刚重启）还不知道是不是同一台
    if (!guest?.ws || this.problemOf(o)) return 'wait';
    try { this.resolve(member, guest, id); return 'ok'; } catch { return 'wait'; }
  }
  /** 事项换成这份授权（peerswitch.ts）：核对归属、期限、在线、型号、名额 */
  switchTo(member: string, guest: Link, id: string, session: string): PeerChoice {
    const { offer } = this.resolve(member, guest, id, session);
    const why = this.busyIn(offer) === session ? undefined : this.problemOf(offer);
    if (why) throw Error(why);
    return choiceFor(offer, this.d.username(offer.owner)!);
  }
  /** 换了授权人：“这个事项里都允许”不跟过去 */
  forget(session: string, member: string) {
    this.allowedFull.delete(session);
    if (this.allowed.delete(session)) this.d.change(member, this.view(member));
  }
  prepare(member: string, guest: Link, id: string, session: string, projectId: string, project: string, prompt: string, workspace?: WorkspaceSpec, refs?: PeerRef[]) {
    const { offer, host } = this.resolve(member, guest, id);
    const turn: Turn = {
      id: randomUUID(), offer, session, guest: { machine: guest, socket: guest.ws!, tokenId: guest.tokenId }, host: { machine: host, socket: host.ws!, tokenId: host.tokenId },
      replies: new PeerReplies(), project, prompt, phase: 'preparing', deadline: minutes(10), seen: new Set(), calls: new Map(),
    };
    this.turns.set(turn.id, turn);
    this.d.send(guest, { t: 'peer_prepare', turn: turn.id, sessionId: session, projectId, workspace, ...(refs ? { refs } : {}) });
    return offer.automatic === true;
  }
  private start(t: Turn) {
    if (!connected(t.host)) { t.ready = true; return; } // 模型电脑正好断着：连回来再开始（back）
    t.phase = 'running';
    const able = (m: Link) => !!m.features?.includes(PEER_TOOLS_FEATURE);
    // 新工具要两边电脑都认得、发起人同意过；少一样就还是老的项目工具
    if (able(t.host.machine) && able(t.guest.machine)) t.scope = this.wide(t) ? 'full' : t.offer.scope;
    if (able(t.host.machine)) { t.deadline = minutes(PEER_TURN.total); t.wrap = minutes(PEER_TURN.total - PEER_TURN.wrap); t.active = Date.now(); }
    else t.deadline = minutes(PEER_TURN.old);
    sendIf(this.d, t.host, { t: 'peer_model', turn: t.id, model: t.offer.model, prompt: (t.scope && t.env ? t.env + '\n\n' : '') + t.prompt, ...(t.scope ? { scope: t.scope } : {}) });
    t.prompt = '';
    this.refresh(t.offer);
  }
  private current(t: Turn) {
    if (t.active && Date.now() - t.active > PEER_TURN.idle * 60000) t.deadline = 0;
    if (t.deadline > Date.now() && activeOffer(t.offer) && sameDevice(t.offer, t.host.machine) && this.offers.includes(t.offer) &&
        (held(t.host) || (connected(t.host) && online(t.host.machine))) && (held(t.guest) || (connected(t.guest) && online(t.guest.machine))) &&
        this.d.machine(t.offer.owner, t.offer.machine) === t.host.machine && this.d.username(t.offer.owner) && this.d.username(t.offer.member) &&
        this.d.valid(t.offer.member, t.session, t.offer.id)) return true;
    // 单纯断线（授权还在、没超时）：连回来能自动接着跑（peerresume.ts）
    if (this.offers.includes(t.offer) && activeOffer(t.offer) && t.deadline > Date.now() && (!connected(t.host) || !connected(t.guest))) {
      this.end(t, `${connected(t.guest) ? PEER_CUT.host : PEER_CUT.guest}。已经改的文件都在你项目里，不会丢；${t.offer.automatic ? '连上后会自动接着做，也可以换个型号接着跑。' : '等连上了再发一句“继续”接着做。'}`, true, true);
      return false;
    }
    const why = !this.offers.includes(t.offer) || !activeOffer(t.offer) ? '授权已撤销或到期'
      : t.deadline <= Date.now() ? '这一轮超时了'
      : !connected(t.host) || !online(t.host.machine) || this.d.machine(t.offer.owner, t.offer.machine) !== t.host.machine ? this.problemOf(t.offer) ?? '对方电脑断开了'
      : !sameDevice(t.offer, t.host.machine) ? '对方电脑重新配对过，要对方重新授权'
      : !connected(t.guest) || !online(t.guest.machine) ? '你的电脑断开了' : '';
    this.end(t, `协作停下了${why ? '：' + why : ''}。已经改的文件都在你项目里，不会丢；可以等对方好了再发一句接着做，或用自己的型号另开事项。`, true);
    return false;
  }
  receive(machine: Link, msg: PeerAgentMessage) {
    const a = this.awenTurns.get(msg.turn);
    if (a) return this.awenReceive(machine, a, msg);
    const t = this.turns.get(msg.turn);
    if (!t || !this.current(t)) return;
    const host = machine === t.host.machine, guest = machine === t.guest.machine;
    if (t.active && (host || guest)) t.active = Date.now();
    if (guest && msg.t === 'peer_ready' && t.phase === 'preparing') {
      if (typeof msg.env === 'string') t.env = msg.env.slice(0, 800);
      if (t.offer.automatic === true) return this.start(t);
      t.phase = 'waiting';
      t.deadline = minutes(10);
      this.refresh(t.offer);
      this.d.notify(t.offer.owner, '/#/settings/peer', '收到项目协作请求，请查看后决定');
      return;
    }
    if (t.phase !== 'running') return;
    if (host && msg.t === 'peer_call') {
      // 没更新的电脑端还会让型号报“要改哪些”：已经不用报了，回一句接着干，不当成坏调用掐掉
      if (msg.tool === 'declare_changes' && typeof msg.call === 'string') return this.reply(t, { call: msg.call, text: '不用报了，直接动手', error: false });
      // 断线后模型电脑把没等到结果的重发一遍：在执行的接着等，有结果的补发，不重新执行
      if (canHold(machine) && t.seen.has(msg.call)) {
        const again = t.calls.has(msg.call) ? undefined : t.replies.again(t.id, msg.call);
        return again && sendIf(this.d, t.host, again);
      }
      if (!TOOLS.has(msg.tool) || typeof msg.call !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(msg.call)
          || !msg.args || typeof msg.args !== 'object' || Array.isArray(msg.args) || t.seen.has(msg.call)) return this.end(t, '协作工具调用无效', true);
      const max = this.limit(t).calls;
      if (t.seen.size >= max + PEER_LIMIT.grace) return this.end(t, `这一轮工具调用超过 ${max} 次，先停了。已经改好的都还在，发一句“继续”可以接着做`, true);
      t.seen.add(msg.call);
      const over = this.overLimit(t, msg);
      if (over) return this.reply(t, { call: msg.call, text: over, error: true });
      const request: ToolCall = { t: 'peer_call', turn: t.id, call: msg.call, tool: msg.tool, args: msg.args };
      const review = peerNeedsReview(msg.tool, msg.args) && !this.free(t, msg.tool) ? randomUUID() : undefined;
      t.calls.set(msg.call, { request, review, at: Date.now(), ...(review ? { since: Date.now() } : {}) });
      if (!review) return this.forward(t, request);
      this.refresh(t.offer);
      this.d.notify(t.offer.member, '/#/s/' + t.session, `借来的型号要${WANTS[msg.tool] ?? '改文件'}，10 分钟内点一下允许`);
    } else if (guest && msg.t === 'peer_reply') {
      const c = t.calls.get(msg.call);
      if (!c || c.review || typeof msg.text !== 'string') return;
      t.calls.delete(msg.call);
      this.reply(t, { call: msg.call, text: msg.text.slice(0, 32000), error: !!msg.error, ...(t.scope && goodImage(msg.image) ? { image: { data: msg.image.data, mediaType: msg.image.mediaType } } : {}) });
    } else if (host && msg.t === 'peer_end' && typeof msg.text === 'string') {
      // 还有等了快 10 分钟的确认时停下：就是没等到确认（老电脑端的说法指的按钮不存在，统一换成现在的）
      const late = !!msg.error && [...t.calls.values()].some(c => c.review && Date.now() - (c.since ?? Infinity) > REVIEW_LATE_MS);
      this.end(t, late ? PEER_REVIEW_LATE : msg.text.slice(0, 32000), !!msg.error, false, true);
    }
  }
  private limit(t: Turn) { return t.scope ? PEER_LIMIT.full : PEER_LIMIT; }
  /** 这次调用超了限额：退回给模型的话（没超 = undefined） */
  private overLimit(t: Turn, msg: ToolCall): string | undefined {
    if (!OLD.has(msg.tool) && !t.scope) return '项目主人还没同意让借来的型号跑命令、联网，这次没有执行。用现有的项目工具接着做。';
    if (t.wrap && Date.now() > t.wrap && !['report_status', 'command_output', 'command_stop'].includes(msg.tool)) return '这一轮快到时间上限了，这次没有执行。不要再调用工具，现在就收尾：写清做完了什么、还剩什么、下一轮从哪里接着做。';
    if (t.seen.size > this.limit(t).calls) return `这一轮的工具调用已经到 ${this.limit(t).calls} 次上限，这次没有执行。不要再调用工具，现在就收尾：写清做完了什么、还剩什么、下一轮从哪里接着做。`;
    if (JSON.stringify(msg.args).length > this.limit(t).args) return '这次调用的内容太大，没有执行。拆成几次小的再调用。';
    if (t.calls.size >= PEER_LIMIT.pending) return `同时在跑的工具调用超过 ${PEER_LIMIT.pending} 个，这次没有执行。等前面的返回后再调用。`;
    if (peerNeedsReview(msg.tool, msg.args) && !this.free(t, msg.tool) && [...t.calls.values()].filter(c => c.review).length >= PEER_LIMIT.reviews)
      return `已经有 ${PEER_LIMIT.reviews} 个操作在等项目主人确认，这次没有执行。等前面的有结果后再调用。`;
  }
  /** 工具结果发给模型电脑，留一份等断线时补发 */
  private reply(t: Turn, r: { call: string; text: string; error?: boolean; image?: PeerImage }) {
    const msg = { t: 'peer_reply' as const, turn: t.id, ...r };
    if (canHold(t.host.machine)) t.replies.add(msg);
    sendIf(this.d, t.host, msg);
  }
  /** 刚结束的轮次的结果：项目电脑正好断着（或断开前没收到），连回来补给它，不当成断线重跑一遍 */
  private ended = new Map<string, { session: string; guest: Endpoint; msg: Extract<PeerCommand, { t: 'peer_end' }>; at: number }>();
  /** 电脑端说了要走（更新、退出）：不等它，马上算断线 */
  leaving(machine: Link) {
    for (const t of this.turns.values()) for (const e of [t.host, t.guest]) if (e.machine === machine && connected(e)) e.left = true;
  }
  /** 电脑连回来了（server.ts onHello），listed：它那边还在跑的轮次。对得上的接上新连接、补发断线时丢的，对不上的照断线处理 */
  back(machine: Link, listed: unknown) {
    const has = new Set(Array.isArray(listed) ? listed.slice(0, 256).map(String) : []);
    if (!canHold(machine)) has.clear();
    const same = (e: Endpoint) => e.machine === machine && e.tokenId === machine.tokenId;
    const mine = [...this.turns.values()].filter(t => t.host.machine === machine || t.guest.machine === machine);
    const keep = new Set<Turn>();
    for (const t of mine) for (const e of [t.host, t.guest]) {
      // 模型还没开始跑的，模型电脑那边本来就不知道有这一轮
      if (!same(e) || e.left || !canHold(machine) || !(has.has(t.id) || (e === t.host && t.phase !== 'running'))) continue;
      e.socket = machine.ws!;
      delete e.lostAt;
      keep.add(t);
    }
    const done = [...this.ended].filter(([id, x]) => has.has(id) && same(x.guest));
    if (canHold(machine)) this.d.send(machine, { t: 'peer_held', turns: [...[...keep].map(t => t.id), ...done.map(([id]) => id)] });
    for (const [id, x] of done) {
      this.ended.delete(id);
      this.d.send(machine, x.msg);
    }
    for (const t of mine) {
      if (!this.current(t)) continue;
      if (t.ready && connected(t.host)) { delete t.ready; this.start(t); }
      if (t.guest.machine === machine) for (const c of t.calls.values()) if (!c.review) this.forward(t, c.request, c.since ?? c.at);
    }
  }
  /** 这个会话有没有还算数的一轮：还在跑，或者跑完了、结果等着补给它（listed：电脑连回来报的） */
  holding(session: string, listed?: unknown) {
    return [...this.turns.values()].some(t => t.session === session) ||
      (Array.isArray(listed) && [...this.ended].some(([id, x]) => x.session === session && listed.includes(id) && x.guest.tokenId === x.guest.machine.tokenId));
  }
  /** cut：断线打断的。还在准备时对方断了，也要留下原因，不能悄悄停住。natural：模型那边自己跑完的 */
  private end(t: Turn, text: string, error: boolean, cut = false, natural = false) {
    this.turns.delete(t.id);
    sendIf(this.d, t.host, { t: 'peer_cancel', turn: t.id });
    const wait = natural && held(t.guest);
    if (!cut && t.phase !== 'preparing' && canHold(t.guest.machine) && (wait || connected(t.guest))) this.ended.set(t.id, { session: t.session, guest: t.guest, msg: { t: 'peer_end', turn: t.id, text, error }, at: Date.now() });
    if (wait) { /* 连回来再给（back） */ }
    else if (!connected(t.guest)) {
      if (error) this.d.guestLost?.(t.session, text, error);
    } else if (t.phase === 'preparing') {
      if (cut) this.d.guestLost?.(t.session, text, error);
      sendIf(this.d, t.guest, { t: 'stop', sessionId: t.session });
    }
    else sendIf(this.d, t.guest, { t: 'peer_end', turn: t.id, text, error });
    this.refresh(t.offer);
  }
  stop(session: string) {
    for (const t of this.turns.values()) if (t.session === session) this.end(t, '本轮协作已停止', true);
  }
  /** 模型那边已经不等了的确认：收掉，免得过后点了允许又执行一遍 */
  private lateReviews(t: Turn) {
    let gone = false;
    for (const [id, c] of t.calls) if (c.review && Date.now() - (c.since ?? 0) > (PEER_CALL_MAX_S + 20) * 1000) {
      gone = true;
      t.calls.delete(id);
      this.reply(t, { call: id, text: '项目主人没有在 10 分钟内确认，这次没有执行', error: true });
    }
    if (gone) this.refresh(t.offer);
  }
  sweep() {
    for (const t of this.turns.values()) if (this.current(t) && t.scope) this.lateReviews(t);
    for (const t of this.awenTurns.values()) this.awenCurrent(t);
    for (const [id, x] of this.ended) if (Date.now() - x.at > 3 * 60000) this.ended.delete(id);
    this.fullChanged();
    const expired = this.offers.filter(o => !activeOffer(o));
    if (!expired.length) return;
    this.offers = this.offers.filter(activeOffer);
    for (const acc of new Set(expired.flatMap(o => [o.owner, o.member]))) this.d.change(acc, this.view(acc));
  }
}
