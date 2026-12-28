// 我的代表（12-22 用户定的，方案见 docs/proposals/awen-delegate/README.md）：别人直接找用户的 Awen 说需求 → 她开事项 → 干活 → 发起人来回聊 → 交付给发起人。
// 这里是权限和流程；收发消息在通道里（feishu.ts），开事项、转话、收尾由 server.ts 接线。
//
// 权限都在这里由代码拦，不靠模型判断：谁能进来、能开哪些项目、能不能开事项、做到哪一步。
// 外部的人是使用方，不是学习方：他们的话用单独的来源（delegate），不进规矩、不算用户的决策；也不把用户的规矩给这一轮（她只看得到这个话题和放开的项目名）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DelegatePatch, DelegatePerson, DelegateView } from '../../shared/delegate';
import type { Channel, InMsg } from './feishu';

const LIMITS = { reps: 5, seen: 500, log: 24, nearMs: 30 * 60_000, topics: 500, textMax: 4000, asks: 50 };

export interface Rep extends Omit<DelegateView, 'link' | 'recent' | 'asks'> {
  acc: string;
  appSecret: string;
  asks: (DelegatePerson & { text: string; msg: InMsg; root: string })[];
  seen: string[];
  /** 收到了还没处理完的：relay 这时重启，起来后接着处理 */
  inbox?: { m: InMsg; root: string }[];
}
/** 一个话题：一个发起人、最多一个在办的事项 */
export interface Topic {
  root: string;
  rep: string;
  uid: string;
  name: string;
  at: number;
  log: { who: 'them' | 'awen'; text: string; at: number }[];
  taskId?: string;
  /** 单聊里起的：他不点进话题、直接在外面接着说，也算在这里说 */
  direct?: true;
  /** 在等发起人回答执行 AI 的问题 */
  asked?: true;
  /** 做好了、等发起人说可以；收尾时要用的原样存着 */
  review?: Record<string, unknown>;
  /** 发起人已经说过可以 */
  ok?: boolean;
  /** 暂停、电脑不在线时说的：能送了再送进事项 */
  held?: string[];
  /** 事项已经结束，并且跟他说过了 */
  over?: true;
  /** 成品发到哪个时间了 */
  sentAt?: number;
}
export interface OpenSpec { project: string; title: string; goal?: string; text: string }
export interface DelegateDeps {
  channel(rep: Rep, onMessage: (m: InMsg) => void, onState: () => void): Channel;
  /** 叫 Awen 听一句（不带工具）；没有能跑的电脑返回空 */
  judge(acc: string, input: unknown): Promise<string | undefined>;
  projects(acc: string): string[];
  open(rep: Rep, t: Topic, spec: OpenSpec): string;
  lookup(rep: Rep, t: Topic, project: string, question: string): void;
  /** 发起人的话进事项：sent 发了 / held 在等用户定，先排着 / paused 用户停了、offline 电脑不在线（这两种没送进去，由这里存着） */
  tell(rep: Rep, t: Topic, text: string): 'sent' | 'held' | 'paused' | 'offline';
  /** held：有一步正在等用户定；paused：用户停着。这两种先不收尾 */
  accept(rep: Rep, t: Topic): 'done' | 'held' | 'paused';
  task(acc: string, id: string): { title: string; closed: boolean; state: string; doing?: string } | undefined;
  askUser(rep: Rep, p: DelegatePerson & { text: string }): void;
  unask(rep: Rep, uid: string, choice: string): void;
  /** 这个人不让用了：他发起、还在做的事项先停下 */
  pause(acc: string, taskId: string): void;
  changed(acc: string): void;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export type Verdict = { action: 'reply' | 'open' | 'lookup' | 'tell' | 'accept'; reply: string; project: string; title: string; goal: string; text: string };
export function parseVerdict(raw: string | undefined): Verdict | undefined {
  try {
    const s = String(raw ?? '');
    const a = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1));
    if (!['reply', 'open', 'lookup', 'tell', 'accept'].includes(a.action)) return undefined;
    const v = { action: a.action, reply: str(a.reply, 1500), project: str(a.project, 80), title: str(a.title, 40), goal: str(a.goal, 600), text: str(a.text, 3000) };
    return v.action === 'reply' && !v.reply ? undefined : v;
  } catch { return undefined; }
}

export class Delegates {
  private data = new Map<string, { reps: Rep[]; topics: Topic[] }>();
  private links = new Map<string, Channel>();
  private chain = new Map<string, Promise<void>>();
  constructor(private dir: string, private d: DelegateDeps, private replayMs = 15_000) {}

  // ---------------- 存 ----------------
  private of(acc: string) {
    let x = this.data.get(acc);
    if (!x) {
      let raw: string | undefined;
      try { raw = fs.readFileSync(path.join(this.dir, acc + '.json'), 'utf8'); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
      x = raw ? JSON.parse(raw) as { reps: Rep[]; topics: Topic[] } : { reps: [], topics: [] };
      this.data.set(acc, x);
    }
    return x;
  }
  save(acc: string) {
    const x = this.of(acc);
    if (x.topics.length > LIMITS.topics) x.topics = [...x.topics].sort((a, b) => a.at - b.at).slice(-LIMITS.topics);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const f = path.join(this.dir, acc + '.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(x), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
    this.d.changed(acc);
  }
  /** 启动：把开着的都连上 */
  start() {
    let files: string[] = [];
    try { files = fs.readdirSync(this.dir).filter(f => f.endsWith('.json')); } catch {}
    for (const f of files) try {
      for (const r of this.of(f.slice(0, -5)).reps) {
        this.connect(r);
        // 上次没处理完的：等电脑连上来再接着处理
        const left = [...r.inbox ?? []]; // 只认重启前留下的，这之后新来的已经在处理了
        if (left.length) setTimeout(() => { for (const { m, root } of left) this.run(r, root, async () => { if (r.inbox?.some(x => x.m.id === m.id)) await this.gate(r, m, root); }, m.id); }, this.replayMs).unref();
      }
    } catch (err) { console.warn('[delegate] 读不了', f, err); }
  }
  private connect(r: Rep) {
    this.links.get(r.id)?.stop();
    this.links.delete(r.id);
    if (!r.on) return;
    this.links.set(r.id, this.d.channel(r, m => this.receive(r, m), () => this.d.changed(r.acc)));
  }

  // ---------------- 用户管 ----------------
  views(acc: string): DelegateView[] {
    const { reps, topics } = this.of(acc);
    return reps.map(({ appSecret: _s, seen: _n, acc: _a, asks, inbox: _i, ...r }) => ({ ...r, asks: asks.map(({ uid, name, at, text }) => ({ uid, name, at, text })),
      link: !r.on ? { state: 'off' } : this.links.get(r.id)?.state() ?? { state: 'connecting' },
      recent: topics.filter(t => t.rep === r.id).sort((a, b) => b.at - a.at).slice(0, 10)
        .map(t => ({ name: t.name, at: t.at, text: (t.taskId && this.d.task(acc, t.taskId)?.title) || t.log.find(l => l.who === 'them')?.text.slice(0, 60) || '', ...(t.taskId ? { taskId: t.taskId } : {}) })) }));
  }
  rep(acc: string, id: string): Rep {
    const r = this.of(acc).reps.find(x => x.id === id);
    if (!r) throw new Error('没有这个代表');
    return r;
  }
  private patch(r: Rep, p: DelegatePatch) {
    if (p.name !== undefined) { const n = str(p.name, 20); if (!n) throw new Error('给代表起个名字'); r.name = n; }
    if (p.appId !== undefined) { const v = str(p.appId, 80); if (!/^cli_[0-9a-fA-F]{16}$/.test(v)) throw new Error('App ID 不对：是 cli_ 开头、后面 16 位，在飞书开放平台的“凭证与基础信息”里'); r.appId = v; }
    if (p.appSecret !== undefined && p.appSecret !== '') r.appSecret = str(p.appSecret, 200);
    if (p.projects !== undefined) {
      const has = this.d.projects(r.acc);
      const v = [...new Set((Array.isArray(p.projects) ? p.projects : []).map(String))];
      const bad = v.find(x => !has.includes(x) && !r.projects.includes(x));
      if (bad) throw new Error(`没有项目「${bad}」`);
      r.projects = v;
    }
    if (p.mode === 'answer' || p.mode === 'work') r.mode = p.mode;
    if (p.upto === 'local' || p.upto === 'main') r.upto = p.upto;
    if (p.who === 'all' || p.who === 'ask') r.who = p.who;
    if (typeof p.look === 'boolean') r.look = p.look;
    if (typeof p.on === 'boolean') r.on = p.on;
  }
  create(acc: string, p: DelegatePatch): string {
    const x = this.of(acc);
    if (x.reps.length >= LIMITS.reps) throw new Error(`最多 ${LIMITS.reps} 个代表`);
    if (!p.appId || !p.appSecret) throw new Error('要填 App ID 和 App Secret');
    const r: Rep = { id: crypto.randomBytes(6).toString('hex'), acc, name: '飞书代表', channel: 'feishu', on: true, appId: '', appSecret: '', projects: [], mode: 'work', upto: 'local', who: 'ask',
      people: [], asks: [], blocked: [], look: true, seen: [] };
    this.patch(r, p);
    if (x.reps.some(o => o.appId === r.appId)) throw new Error('这个飞书应用已经是一个代表了');
    x.reps.push(r);
    this.save(acc);
    this.connect(r);
    return r.id;
  }
  set(acc: string, id: string, p: DelegatePatch) {
    const r = this.rep(acc, id);
    const next = { ...r };
    this.patch(next, p); // 有一项不对就都不改
    if (this.of(acc).reps.some(o => o.id !== id && o.appId === next.appId)) throw new Error('这个飞书应用已经是一个代表了');
    const relink = next.on !== r.on || next.appId !== r.appId || next.appSecret !== r.appSecret;
    if (next.who === 'ask' && r.who === 'all') next.people = next.people.filter(x => !x.auto); // 改回要同意的：没点过同意的不算
    Object.assign(r, next);
    this.save(acc);
    if (relink) this.connect(r);
    // 改成所有人都能用：正在等同意的一起放进来
    if (r.who === 'all') for (const a of [...r.asks]) this.person(acc, id, a.uid, 'allow');
  }
  remove(acc: string, id: string) {
    const x = this.of(acc), r = this.rep(acc, id);
    for (const a of r.asks) this.d.unask(r, a.uid, '不用');
    r.on = false;
    this.connect(r);
    x.reps = x.reps.filter(o => o !== r);
    x.topics = x.topics.filter(t => t.rep !== id);
    this.save(acc);
  }
  person(acc: string, id: string, uid: string, act: 'allow' | 'deny' | 'drop') {
    const r = this.rep(acc, id);
    const ask = r.asks.find(a => a.uid === uid);
    const who = ask ?? r.people.find(a => a.uid === uid) ?? r.blocked.find(a => a.uid === uid);
    if (!who) throw new Error('找不到这个人');
    const p = { uid, name: who.name, at: Date.now() };
    r.asks = r.asks.filter(a => a.uid !== uid);
    r.people = r.people.filter(a => a.uid !== uid);
    r.blocked = r.blocked.filter(a => a.uid !== uid);
    if (act === 'allow') r.people.push(p);
    // 所有人都能用时，光从名单里拿掉没用：记成不让用
    if (act === 'deny' || (act === 'drop' && r.who === 'all')) r.blocked.push(p);
    if (act !== 'allow') for (const t of this.of(acc).topics) if (t.rep === id && t.uid === uid && t.taskId) this.d.pause(acc, t.taskId);
    if (ask) this.d.unask(r, uid, act === 'allow' ? '同意' : '不用');
    if (ask && act === 'allow') r.inbox = [...r.inbox ?? [], { m: ask.msg, root: ask.root }];
    this.save(acc);
    if (ask && act === 'allow') this.run(r, ask.root, () => this.handle(r, ask.msg, ask.root, who.name), ask.msg.id); // 接着办他刚才那句
    if (ask && act === 'deny') void this.say(r, ask.root, '本人暂时没有开放给你用，有事请直接找本人。');
  }

  // ---------------- 收 ----------------
  private settle(r: Rep, id: string) {
    if (!r.inbox?.some(x => x.m.id === id)) return;
    r.inbox = r.inbox.filter(x => x.m.id !== id);
    if (this.of(r.acc).reps.includes(r)) this.save(r.acc);
  }
  private run(r: Rep, root: string, fn: () => Promise<void>, id: string) {
    const k = r.id + root;
    const p = (this.chain.get(k) ?? Promise.resolve()).then(fn).catch(err => console.warn('[delegate] 处理失败', err)).then(() => this.settle(r, id));
    this.chain.set(k, p);
    void p.finally(() => { if (this.chain.get(k) === p) this.chain.delete(k); });
  }
  /** 单聊里没点进话题的那句接着哪个话题说：最近的、事项还在做或刚聊过的 */
  private near(r: Rep, uid: string) {
    const t = this.of(r.acc).topics.filter(t => t.rep === r.id && t.uid === uid && t.direct).sort((a, b) => b.at - a.at)[0];
    const task = t?.taskId ? this.d.task(r.acc, t.taskId) : undefined;
    return t && (task && !task.closed || Date.now() - t.at < LIMITS.nearMs) ? t.root : undefined;
  }
  topic(r: Rep, root: string) { return this.of(r.acc).topics.find(t => t.rep === r.id && t.root === root); }
  private receive(r: Rep, m: InMsg) {
    if (!r.on || r.seen.includes(m.id)) return;
    const root = m.root ?? (m.direct ? this.near(r, m.uid) : undefined) ?? m.id;
    // 群里没 @ 它的：只认已经在聊的话题里发起人说的
    if (m.stray && this.topic(r, root)?.uid !== m.uid) return;
    r.seen = [...r.seen, m.id].slice(-LIMITS.seen);
    r.inbox = [...r.inbox ?? [], { m, root }];
    this.save(r.acc);
    this.run(r, root, () => this.gate(r, m, root), m.id);
  }
  allowed(r: Rep, uid: string) { return !r.blocked.some(p => p.uid === uid) && (r.who === 'all' || r.people.some(p => p.uid === uid)); }
  private async gate(r: Rep, m: InMsg, root: string) {
    const name = await this.links.get(r.id)?.nameOf(m.uid) ?? m.uid;
    if (this.allowed(r, m.uid)) return this.handle(r, m, root, name);
    if (r.blocked.some(p => p.uid === m.uid)) return void this.say(r, root, '本人暂时没有开放给你用，有事请直接找本人。');
    const had = r.asks.find(a => a.uid === m.uid);
    if (had) return void this.say(r, root, '还在等本人同意，同意后我就接着办你第一次说的那件。');
    if (r.asks.length >= LIMITS.asks) return void this.say(r, root, '现在排队等同意的人太多，过一阵再来。');
    const a = { uid: m.uid, name, at: Date.now(), text: m.text.slice(0, 300), msg: m, root };
    r.asks.push(a);
    this.save(r.acc);
    this.d.askUser(r, a);
    await this.say(r, root, '你第一次找我，我先去问一下本人。同意后我就接着办你这句。');
  }
  private async handle(r: Rep, m: InMsg, root: string, name: string) {
    const x = this.of(r.acc);
    if (r.who === 'all' && !r.people.some(p => p.uid === m.uid)) r.people.push({ uid: m.uid, name, at: Date.now(), auto: true });
    let t = this.topic(r, root);
    if (t && t.uid !== m.uid) return void this.say(r, root, `这个话题是${t.name}发起的，你要提需求请另起一条找我。`);
    if (!t) x.topics.push(t = { root, rep: r.id, uid: m.uid, name, at: Date.now(), log: [], ...(m.direct ? { direct: true as const } : {}) });
    if (m.unsupported || !m.text) { this.save(r.acc); return void this.say(r, root, '我现在只看得懂文字，图片、文件这些麻烦用文字说一下。'); }
    const said = m.text.slice(0, LIMITS.textMax);
    if (t.log.at(-1)?.who === 'them' && t.log.at(-1)!.text === said.slice(0, 1500)) t.log.pop(); // 重启后接着处理的那句：别记两遍
    const before = t.log.slice(-LIMITS.log);
    this.note(t, 'them', said);
    this.save(r.acc);
    const task = t.taskId ? this.d.task(r.acc, t.taskId) : undefined;
    const v = parseVerdict(await this.d.judge(r.acc, {
      from: name, said, projects: r.projects, canWork: r.mode === 'work', doesUpTo: r.upto === 'main' ? '合进主分支，不部署上线' : '本地或测试环境，不合并、不上线',
      ...(task ? { task: { title: task.title, state: task.closed ? '已结束' : task.state, ...(task.doing ? { doing: task.doing } : {}) } } : {}),
      ...(t.review ? { waitingForAccept: true } : {}), history: before.map(l => ({ who: l.who === 'them' ? name : '你', text: l.text.slice(0, 600) })),
    }).catch(() => undefined));
    if (!r.on || !this.allowed(r, m.uid)) return; // 等她听的时候用户停用了、把他移出了
    const now = t.taskId ? this.d.task(r.acc, t.taskId) : undefined; // 听的时候事项可能关了
    this.settle(r, m.id); // 下面马上动手：这时再重启不重做，免得开两个事项
    await this.act(r, t, m, said, v, !!now && !now.closed);
  }
  private async act(r: Rep, t: Topic, m: InMsg, said: string, v: Verdict | undefined, live: boolean) {
    const say = (text: string) => this.say(r, t.root, text); // t 可能换成新起的话题
    const tell = async (reply: string) => {
      const all = [...t.held ?? [], said].slice(-20); // 之前存着的一起按先后送
      const how = this.d.tell(r, t, all.join('\n'));
      if (how === 'paused' || how === 'offline') t.held = all; else delete t.held;
      this.save(r.acc);
      await say(how === 'paused' ? '记下了。这件事本人先停着，恢复了连你这句一起接着做。' : how === 'offline' ? '记下了。我这边的电脑现在没连上，连上就接着做。' : how === 'held' ? '记下了。这件事有一步在等本人定，定了以后连你这句一起处理。' : reply || '收到，转给正在做的了。');
    };
    try {
      // 没听成（电脑不在线、超时）：在办的事项照样把原话送进去，不丢
      // 正等他看结果、等用户看一眼的不送：一句“可以”“谢谢”会被当成返工
      if (!v) return live && !t.review && !t.ok ? await tell('') : await say('我这边的电脑现在连不上，过一会儿再跟我说一次。');
      if (v.action === 'reply') return await say(v.reply);
      if (v.action === 'accept') {
        if (!live) return await say('这件已经结束了。要接着改，直接说要做成什么样，我另开一件。');
        if (t.ok) return await say('好，已经请本人看了，看过就算交付完成。');
        if (!t.review) return await tell(v.reply);
        const how = this.d.accept(r, t);
        if (how !== 'done') return await say(how === 'paused' ? '收到。这件事本人先停着，恢复了再说一次“可以”，我就收尾。' : '收到。这件事还有一步在等本人定，定了你再说一次“可以”，我就收尾。');
        await say(r.look ? '好，我请本人也看一眼，看过就算交付完成。' : v.reply || '好，这件事就交付完成了。');
        return;
      }
      if (v.action === 'tell') return live ? await tell(v.reply) : await say('上一件已经结束了。要接着改，直接说要做成什么样，我另开一件。');
      if (v.action === 'open' && live) {
        if (m.root) return await say('这个话题只跟现在这件。另一件事请在外面另发一条找我，我分开做。');
        // 单聊里在外面说的另一件：从这句另起一个话题
        t.log = t.log.filter(l => !(l.who === 'them' && l.text === said.slice(0, 1500)));
        this.of(r.acc).topics.push(t = { root: m.id, rep: r.id, uid: t.uid, name: t.name, at: Date.now(), log: [], direct: true });
        this.note(t, 'them', said);
      }
      // 开事项 / 查一下：项目必须是用户给这个代表勾过的
      const project = r.projects.find(p => p.toLowerCase() === v.project.toLowerCase()) ?? (!v.project && r.projects.length === 1 ? r.projects[0] : undefined);
      if (!project) return await say(r.projects.length ? '这个项目我这边接不了，要做的话请直接找本人。' : '本人还没给我开放任何项目，我先接不了活。');
      if (v.action === 'lookup') {
        this.d.lookup(r, t, project, v.text || said);
        return await say(v.reply || '我去查一下，查到了在这里回你。');
      }
      if (r.mode !== 'work') return await say('我现在只能回答问题，还不能动手做。要做的话请直接找本人。');
      t.taskId = this.d.open(r, t, { project, title: v.title || said.slice(0, 30), ...(v.goal ? { goal: v.goal } : {}), text: said + (v.text ? `\n\n（Awen 整理：${v.text}）` : '') });
      delete t.over; delete t.review; delete t.ok; delete t.asked; delete t.held; delete t.sentAt; // 都是上一件的
      this.save(r.acc);
      await say((v.reply || `收到，已经开始做「${v.title || said.slice(0, 30)}」。`) + '\n进展和问题都发在这个话题里，随时可以补充。');
    } catch (err) {
      console.warn('[delegate] 没办成', err);
      await say('这次没弄成，我这边的电脑可能不在线。过一会儿再跟我说一次。');
    }
  }

  // ---------------- 回 ----------------
  private note(t: Topic, who: 'them' | 'awen', text: string) { t.at = Date.now(); t.log = [...t.log, { who, text: text.slice(0, 1500), at: t.at }].slice(-LIMITS.log); }
  async say(r: Rep, root: string, text: string) {
    const t = this.topic(r, root);
    if (t) { this.note(t, 'awen', text); this.save(r.acc); }
    try { await this.links.get(r.id)?.reply(root, text); } catch (err) { console.warn('[delegate] 飞书没发出去', (err as Error).message); }
  }
  /** 这个事项是哪个话题发起的（代表删了、停用了就没有） */
  ofTask(acc: string, taskId: string): { rep: Rep; topic: Topic } | undefined {
    const x = this.of(acc);
    const topic = x.topics.find(t => t.taskId === taskId);
    const rep = topic && x.reps.find(r => r.id === topic.rep && r.on);
    return rep && this.allowed(rep, topic.uid) ? { rep, topic } : undefined;
  }
  /** 在等发起人：回答问题 / 看结果。这时候不用叫醒执行 AI，也不用巡查 */
  waits(acc: string, taskId: string) { const x = this.ofTask(acc, taskId); return !!x && !!(x.topic.asked || x.topic.review); }
  /** 执行 AI 又开始干活了：之前等他答的、等他看的、他说过的可以都作废 */
  moved(acc: string, taskId: string) {
    const t = this.of(acc).topics.find(t => t.taskId === taskId);
    if (!t || !(t.asked || t.review || t.ok || t.over)) return;
    delete t.over; delete t.asked; delete t.review; delete t.ok;
    this.save(acc);
  }
  /** 事项关了（怎么关的都算）：跟发起人说一声，只说一次 */
  ended(acc: string, t: Topic, title: string) {
    if (t.over) return;
    const ok = t.ok;
    t.over = true;
    delete t.review; delete t.asked; delete t.ok; delete t.held;
    this.save(acc);
    const x = this.ofTask(acc, t.taskId!);
    if (!x || (ok && !x.rep.look)) return; // 他说可以就收尾的，当时已经回过他了
    void this.say(x.rep, t.root, ok ? `本人也看过了，「${title}」交付完成。` : `「${title}」本人这边已经结束了。还要改的话直接说要做成什么样，我另开一件。`);
  }
  /** 定时过一遍：事项关了的告诉他，存着没送的能送就送 */
  tick() {
    for (const [acc, x] of this.data) for (const t of x.topics) try {
      if (!t.taskId || (t.over && !t.held)) continue;
      const task = this.d.task(acc, t.taskId);
      if (!task || task.closed) { this.ended(acc, t, task?.title ?? '这件事'); continue; }
      const rep = t.held?.length ? this.ofTask(acc, t.taskId)?.rep : undefined;
      if (!rep) continue;
      const how = this.d.tell(rep, t, t.held!.join('\n'));
      if (how === 'sent' || how === 'held') { delete t.held; this.save(acc); }
    } catch (err) { console.warn('[delegate] 定时检查这个话题没成', t.root, (err as Error).message); }
  }
  /** 事项里的动静说给发起人听；不是代表发起的什么都不做 */
  tellInitiator(acc: string, taskId: string, text: string): boolean {
    const x = this.ofTask(acc, taskId);
    if (!x || !text.trim()) return false;
    if (x.topic.log.at(-1)?.text !== text.slice(0, 1500)) void this.say(x.rep, x.topic.root, text);
    return true;
  }
  async sendFiles(acc: string, taskId: string, files: { name: string; image: boolean; buf?: Buffer }[]) {
    const x = this.ofTask(acc, taskId), link = x && this.links.get(x.rep.id);
    if (!link) return;
    for (const f of files) try { if (!f.buf) throw new Error('没取到'); await (f.image ? link.image(x.topic.root, f.buf) : link.file(x.topic.root, f.name, f.buf)); }
    catch (err) { console.warn('[delegate] 成品没发出去', f.name, (err as Error).message); void this.say(x.rep, x.topic.root, `「${f.name}」没发出来，要看的话跟我说。`); }
  }
  stop() { for (const l of this.links.values()) l.stop(); }
}
