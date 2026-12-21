import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PEER_AWEN_FEATURE, PEER_GEMINI_FEATURE, type PeerAgentMessage, type PeerChoice, type PeerCommand, type PeerRequest, type PeerView } from '../../shared/collaboration';
import { isGeminiId } from '../../shared/gemini';
import { supToolAllowed, type SupTool, type SupTrigger, type WorkspaceSpec } from '../../shared/protocol';

type Offer = { id: string; owner: string; member: string; machine: string; model: string; expires: number | null; automatic?: true; tokenId?: string; /** 被授权方：这个人的型号改文件、跑测试不用问我 */ trusted?: true; /** 被授权方同意过共享事项内容（之后用这个人的型号不再勾） */ agreed?: true;
  /** 授权方关了“也给对方的 Awen 用”（默认给） */ noAwen?: true };
type Link = { key: string; tokenId?: string; accountId: string; ws: object | null; features?: string[]; name: string };
type Endpoint = { machine: Link; socket: object };
/** 别人授权给我的一个型号（problem：现在用不了的原因） */
export type Borrowable = { id: string; owner: string; model: string; machine: string; expires: number | null; automatic: boolean; trusted?: boolean; problem?: string;
  /** Awen 借它回话现在用不了的原因（能借 = 没有） */ awenProblem?: string };
/** Awen 借来的一轮：只有模型电脑（授权方的），工具在 relay 上按被授权方账号执行（server.ts 的 call） */
type AwenTurn = {
  id: string; offer: Offer; host: Endpoint; trigger: SupTrigger; deadline: number; seen: Set<string>; pending: number;
  call(tool: SupTool, args: Record<string, unknown>): Promise<unknown>;
  end(r: { ok: boolean; text?: string; error?: string; model: string }): void;
};
/** Awen 借用的限额：被授权方同时几轮（聊天 1 + 后台判断 2）、单轮多久、一轮多少次工具调用、每份授权每天多少轮 */
export const AWEN_PEER = { concurrent: 3, minutes: 6, calls: 60, perDay: Number(process.env.AWEN_PEER_PER_DAY) || 200 };
type ToolCall = Extract<PeerAgentMessage, { t: 'peer_call' }>;
type Turn = {
  id: string; offer: Offer; session: string; guest: Endpoint; host: Endpoint; prompt: string; project: string;
  phase: 'preparing' | 'waiting' | 'running'; deadline: number; seen: Set<string>;
  calls: Map<string, { request: ToolCall; review?: string }>;
};
interface Deps {
  file: string;
  machine(acc: string, id: string): Link | undefined;
  username(acc: string): string | undefined;
  member(name: string): string | undefined;
  send(machine: Link, command: PeerCommand | { t: 'stop'; sessionId: string }): void;
  change(acc: string, view: PeerView): void;
  valid(acc: string, session: string, offerId: string): boolean;
  notify(acc: string, path: string, title: string): void;
  /** 授权了：告诉被授权方（推送 + Awen 聊天，见 server.ts） */
  granted?(member: string, owner: string, offers: { id: string; model: string; machine: string }[]): void;
  /** 这台电脑上报的文字型号（原始 ID）；老电脑端没报就是空 */
  models?(acc: string, machineId: string): string[];
}
const READ = new Set(['list_files', 'search_files', 'read_file', 'git_diff']);
const REVIEW = new Set(['apply_patch', 'run_test']);
const online = (m?: Link) => !!m?.ws && m.features?.includes('peer_tools_v1');
const connected = (e: Endpoint) => e.machine.ws === e.socket;
const sendIf = (d: Deps, e: Endpoint, cmd: PeerCommand | { t: 'stop'; sessionId: string }) => {
  if (connected(e)) d.send(e.machine, cmd);
};
const MODEL = /^(?:gpt-[a-z0-9.-]+|claude-[a-z0-9.-]+|opus|sonnet|haiku|(?:gemini|gemma)-[a-z0-9.-]+)$/i;
/** 这台电脑能不能把这个型号拿来协作：Gemini 要电脑端报了 peer_gemini_v1（老电脑端会把它当 Claude 跑） */
const canRun = (m: Link | undefined, model: string) => MODEL.test(model) && model.length <= 64 && (!isGeminiId(model) || !!m?.features?.includes(PEER_GEMINI_FEATURE));
const minutes = (n: number) => Date.now() + n * 60000;

// 旧邀请没有 automatic 字段，升级后仍需逐轮确认。长期授权必须显式指定。
const activeOffer = (o: Offer) => o.expires === null ? o.automatic === true : o.expires > Date.now();
const choiceFor = (o: Offer, owner: string, extra: { machine?: string; problem?: string } = {}): PeerChoice => ({
  id: o.id, owner, model: o.model, ...(o.automatic === true ? { automatic: true } : {}), ...(o.trusted ? { trusted: true } : {}),
  ...(o.agreed ? { agreed: true } : {}), ...(extra.machine ? { machine: extra.machine } : {}), ...(extra.problem ? { problem: extra.problem } : {}),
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
        v.incoming.push({ ...choiceFor(o, owner, { machine: this.d.machine(o.owner, o.machine)?.name, problem: this.problemOf(o) }), ...(awen ? { awenProblem: awen } : {}) });
      }
    }
    for (const t of this.turns.values()) {
      if (acc === t.offer.owner && t.phase !== 'preparing') v.turns.push({
        id: t.id, member: this.d.username(t.offer.member) ?? '已停用', model: t.offer.model,
        project: t.project, prompt: t.phase === 'waiting' ? t.prompt : undefined, running: t.phase === 'running',
      });
      if (acc === t.offer.member) for (const c of t.calls.values()) {
        if (c.review) v.reviews.push({ id: c.review, sessionId: t.session, tool: c.request.tool, args: c.request.args });
      }
    }
    const allowed = [...this.allowed].filter(([, a]) => a === acc).map(([sid]) => sid);
    if (allowed.length) v.allowed = allowed;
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
      if (typeof m.model !== 'string' || m.model.length > 512) throw Error('无效的模型列表');
      const models = [...new Set((automatic ? m.model.split(/[,，]/) : [m.model]).map(x => x.trim()))];
      if (models.some(model => !MODEL.test(model) || model.length > 64))
        throw Error('请指定 Codex、Claude Code 或 Gemini 的文字模型');
      if (models.some(model => !canRun(machine, model))) throw Error('这台电脑的电脑端版本太旧，更新后才能授权 Gemini 型号');
      const active = this.offers.filter(activeOffer);
      if (active.filter(o => o.owner === acc).length + models.length > 20) throw Error('请先撤销不用的邀请');
      const duplicate = active.find(o => o.owner === acc && o.member === member && models.includes(o.model));
      if (duplicate) throw Error(duplicate.model + ' 已有邀请，变更权限请先撤销原邀请');
      const expires = m.authorization === 'until_revoked' ? null : minutes(24 * 60);
      const offers: Offer[] = models.map(model => ({
        id: randomUUID(), owner: acc, member, machine: m.machineId, model, expires,
        ...(automatic ? { automatic: true, tokenId: machine.tokenId } : {}),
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
      if (typeof m.allow !== 'boolean' || !Array.isArray(m.ids) || !m.ids.length || m.ids.length > 20) throw Error('无效的设置');
      const list = this.offers.filter(o => m.ids.includes(o.id) && o.owner === acc && activeOffer(o));
      if (!list.length) throw Error('授权已失效');
      for (const o of list) if (m.allow) delete o.noAwen; else o.noAwen = true;
      this.save([...this.offers]);
      if (!m.allow) for (const t of this.awenTurns.values()) if (list.includes(t.offer)) this.awenEnd(t, { ok: false, error: '对方关了“也给你的 Awen 用”' });
      for (const o of list) this.refresh(o);
      return {};
    }
    if (m.t === 'peer_trust') {
      if (typeof m.trust !== 'boolean') throw Error('无效的设置');
      if (m.sessionId) {
        if (m.trust) {
          // 输入框里的权限按钮选“这个事项里不用问”：只认自己的、借着这份授权的事项
          const o = this.offers.find(x => x.id === m.id && x.member === acc && activeOffer(x));
          if (!o || !this.d.valid(acc, m.sessionId, o.id)) throw Error('事项或授权已失效');
          this.allowed.set(m.sessionId, acc);
          this.release(t => t.session === m.sessionId && t.offer.member === acc);
          this.refresh(o);
          return {};
        }
        if (this.allowed.get(m.sessionId) === acc) this.allowed.delete(m.sessionId);
        this.d.change(acc, this.view(acc));
        return {};
      }
      const o = this.offers.find(x => x.id === m.id && x.member === acc && activeOffer(x));
      if (!o) throw Error('授权已失效');
      if (m.trust) o.trusted = true; else delete o.trusted;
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
          this.start(t);
        }
        return {};
      }
      if (acc !== t.offer.member) continue;
      for (const c of t.calls.values()) if (c.review === m.id) {
        delete c.review;
        if (m.allow && m.scope === 'session') this.allowed.set(t.session, acc);
        if (m.allow && m.scope === 'always') { t.offer.trusted = true; this.save([...this.offers]); }
        if (m.allow) {
          sendIf(this.d, t.guest, c.request);
          // 选了都允许：这一轮里还在等的也一起放行
          if (m.scope) for (const o of t.calls.values()) if (o.review) { delete o.review; sendIf(this.d, t.guest, o.request); }
        }
        else {
          t.calls.delete(c.request.call);
          sendIf(this.d, t.host, { t: 'peer_reply', turn: t.id, call: c.request.call, text: '项目主人拒绝了本次操作', error: true });
        }
        this.refresh(t.offer);
        return {};
      }
    }
    throw Error('请求已过期或无权处理');
  }
  /** 改成不用问以后：这些轮次里还在等确认的工具调用一起放行 */
  private release(match: (t: Turn) => boolean) {
    for (const t of this.turns.values()) {
      if (!match(t)) continue;
      for (const c of t.calls.values()) if (c.review) { delete c.review; sendIf(this.d, t.guest, c.request); }
    }
  }
  private resolve(member: string, guest: Link, id: string) {
    const offer = this.offers.find(o => o.id === id && o.member === member && activeOffer(o));
    if (!offer || !this.d.username(offer.owner) || !this.d.username(member)) throw Error('邀请失效，请重新发起协作');
    if (guest.accountId !== member || !online(guest)) throw Error('项目电脑离线或未升级协作功能');
    const host = this.d.machine(offer.owner, offer.machine);
    if (!host || !online(host)) throw Error('协作电脑离线或未升级协作功能');
    if (!sameDevice(offer, host)) throw Error('模型电脑已重新配对，请撤销旧授权后再授权');
    if ([...this.turns.values()].some(t => t.host.machine.key === host.key && t.offer.member === member))
      throw Error('该电脑正在处理你的另一轮协作，请稍后再试');
    return { offer, host };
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
      : undefined;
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
      out.push({ id: o.id, owner, model: o.model, machine: host?.name ?? '', expires: o.expires, automatic: o.automatic === true, ...(o.trusted ? { trusted: true } : {}), ...(problem ? { problem } : {}), ...(awen ? { awenProblem: awen } : {}) });
    }
    return out;
  }
  choice(member: string, guest: Link, id: string): PeerChoice {
    const { offer } = this.resolve(member, guest, id);
    return choiceFor(offer, this.d.username(offer.owner)!);
  }
  prepare(member: string, guest: Link, id: string, session: string, projectId: string, project: string, prompt: string, workspace?: WorkspaceSpec) {
    const { offer, host } = this.resolve(member, guest, id);
    const turn: Turn = {
      id: randomUUID(), offer, session, guest: { machine: guest, socket: guest.ws! }, host: { machine: host, socket: host.ws! },
      project, prompt, phase: 'preparing', deadline: minutes(10), seen: new Set(), calls: new Map(),
    };
    this.turns.set(turn.id, turn);
    this.d.send(guest, { t: 'peer_prepare', turn: turn.id, sessionId: session, projectId, workspace });
    return offer.automatic === true;
  }
  private start(t: Turn) {
    t.phase = 'running';
    t.deadline = minutes(30);
    sendIf(this.d, t.host, { t: 'peer_model', turn: t.id, model: t.offer.model, prompt: t.prompt });
    t.prompt = '';
    this.refresh(t.offer);
  }
  private current(t: Turn) {
    if (t.deadline > Date.now() && activeOffer(t.offer) && sameDevice(t.offer, t.host.machine) && this.offers.includes(t.offer) &&
        connected(t.host) && connected(t.guest) && online(t.host.machine) && online(t.guest.machine) &&
        this.d.machine(t.offer.owner, t.offer.machine) === t.host.machine && this.d.username(t.offer.owner) && this.d.username(t.offer.member) &&
        this.d.valid(t.offer.member, t.session, t.offer.id)) return true;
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
    if (guest && msg.t === 'peer_ready' && t.phase === 'preparing') {
      if (t.offer.automatic === true) return this.start(t);
      t.phase = 'waiting';
      t.deadline = minutes(10);
      this.refresh(t.offer);
      this.d.notify(t.offer.owner, '/#/settings/peer', '收到项目协作请求，请查看后决定');
      return;
    }
    if (t.phase !== 'running') return;
    if (host && msg.t === 'peer_call') {
      if ((!READ.has(msg.tool) && !REVIEW.has(msg.tool)) || typeof msg.call !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(msg.call)
          || !msg.args || typeof msg.args !== 'object' || Array.isArray(msg.args) || JSON.stringify(msg.args).length > 70000 ||
          t.seen.has(msg.call) || t.calls.size >= 8 || t.seen.size >= 100) return this.end(t, '协作工具调用无效或超出限制', true);
      t.seen.add(msg.call);
      const request: ToolCall = { t: 'peer_call', turn: t.id, call: msg.call, tool: msg.tool, args: msg.args };
      const free = t.offer.trusted === true || this.allowed.get(t.session) === t.offer.member;
      const review = REVIEW.has(msg.tool) && !free ? randomUUID() : undefined;
      t.calls.set(msg.call, { request, review });
      if (!review) return sendIf(this.d, t.guest, request);
      this.refresh(t.offer);
      this.d.notify(t.offer.member, '/#/s/' + t.session, '协作工具等待你确认');
    } else if (guest && msg.t === 'peer_reply') {
      const c = t.calls.get(msg.call);
      if (!c || c.review || typeof msg.text !== 'string') return;
      t.calls.delete(msg.call);
      sendIf(this.d, t.host, { t: 'peer_reply', turn: t.id, call: msg.call, text: msg.text.slice(0, 32000), error: !!msg.error });
    } else if (host && msg.t === 'peer_end' && typeof msg.text === 'string') {
      this.end(t, msg.text.slice(0, 32000), !!msg.error);
    }
  }
  private end(t: Turn, text: string, error: boolean) {
    this.turns.delete(t.id);
    sendIf(this.d, t.host, { t: 'peer_cancel', turn: t.id });
    if (t.phase === 'preparing') sendIf(this.d, t.guest, { t: 'stop', sessionId: t.session });
    else sendIf(this.d, t.guest, { t: 'peer_end', turn: t.id, text, error });
    this.refresh(t.offer);
  }
  stop(session: string) {
    for (const t of this.turns.values()) if (t.session === session) this.end(t, '本轮协作已停止', true);
  }
  sweep() {
    for (const t of this.turns.values()) this.current(t);
    for (const t of this.awenTurns.values()) this.awenCurrent(t);
    const expired = this.offers.filter(o => !activeOffer(o));
    if (!expired.length) return;
    this.offers = this.offers.filter(activeOffer);
    for (const acc of new Set(expired.flatMap(o => [o.owner, o.member]))) this.d.change(acc, this.view(acc));
  }
}
