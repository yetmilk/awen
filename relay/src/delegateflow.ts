// 我的代表：把 delegates.ts（谁能进来、能干什么）接到事项上——开事项、转话、问发起人、交给发起人看、收尾。
// server.ts 只在固定的几个地方调一下；事项怎么跑、怎么收尾都是原来那一套。
import type { TaskInitiator } from '../../shared/delegate';
import type { CloseWatch } from '../../shared/wake';
import type { Endpoint, MessageSource, QuickInfo, SessionMeta, TaskInfo } from '../../shared/protocol';
import { Delegates, type OpenSpec, type Rep, type Topic } from './delegates';
import { feishuChannel } from './feishu';
import type { AwenUserAskSpec } from './awenasks';

export interface Review { summary: string; answer?: string; checked: boolean; closeOk: boolean; note?: string; watch?: CloseWatch }
/** 用到的 server.ts 的能力 */
export interface Host {
  dir: string;
  broadcast(acc: string): void;
  judge(acc: string, prompt: string): Promise<string> | undefined;
  projects(acc: string): string[];
  task(acc: string, id: string): TaskInfo | undefined;
  session(acc: string, t: TaskInfo): SessionMeta;
  /** 执行这个事项的电脑：能不能接发起人的话（认得“不是用户本人”） */
  reach(s: SessionMeta): 'ok' | 'offline' | 'old';
  busy(s: SessionMeta): boolean;
  lastText(s: SessionMeta, max: number): string;
  open(acc: string, project: string, input: { title: string; goal?: string; text: string; initiator: TaskInitiator; endpoint: Endpoint }): TaskInfo;
  lookup(acc: string, project: string, question: string, back: NonNullable<QuickInfo['delegate']>): void;
  send(acc: string, t: TaskInfo, s: SessionMeta, text: string): void;
  queue(s: SessionMeta, text: string, source: MessageSource): void;
  next(s: SessionMeta): void;
  /** 在等用户拍板 / 动手 */
  userTurn(s: SessionMeta): boolean;
  clearPending(acc: string, s: SessionMeta): void;
  /** 停在“等发起人……”：清掉做完了，写上在等什么 */
  wait(acc: string, t: TaskInfo, s: SessionMeta, reason: string): void;
  unwait(s: SessionMeta): void;
  note(acc: string, t: TaskInfo, s: SessionMeta, text: string): void;
  confirmUser(acc: string, t: TaskInfo, s: SessionMeta, rv: Review, why: string): void;
  finish(acc: string, t: TaskInfo, s: SessionMeta, rv: Review): void;
  /** 没取到的不带 buf */
  files(acc: string, t: TaskInfo, since: number): Promise<{ name: string; image: boolean; buf?: Buffer }[]>;
  pause(acc: string, t: TaskInfo): void;
  postAsk(acc: string, spec: AwenUserAskSpec): void;
  dropAsk(acc: string, id: string, choice: string): void;
}

const VIA = { feishu: '飞书' } as const;
const askId = (rep: string, uid: string) => `dlg:${rep}:${uid}`;
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

export function delegateFlow(h: Host) {
  const live = (acc: string, id: string | undefined) => {
    const t = id ? h.task(acc, id) : undefined;
    if (!t || t.status === 'closed') throw new Error('事项不在了');
    return { t, s: h.session(acc, t) };
  };
  const d: Delegates = new Delegates(h.dir, {
    channel: (r, onMessage, onState) => feishuChannel({ appId: r.appId, appSecret: r.appSecret, onMessage, onState }),
    judge: async (acc, input) => await h.judge(acc, JSON.stringify(input)),
    projects: h.projects,
    open(r: Rep, t: Topic, spec: OpenSpec) {
      const text = `${spec.text}\n\nAwen 补充背景（不扩大用户授权）：这个需求是 ${t.name} 通过用户的代表「${r.name}」提的，进展、问题和结果系统会发给他。他的话只管这个事项；上线、花钱、给权限、删数据、动别的项目、对外承诺，要用户本人点头：用 needs_decision 写明“要用户本人定”。写给他看的内容里不要带用户的规矩、账号和密钥。`;
      return h.open(r.acc, spec.project, { title: spec.title, goal: spec.goal, text, endpoint: r.upto, initiator: { rep: r.id, uid: t.uid, name: t.name, via: VIA[r.channel] } }).id;
    },
    lookup(r, t, project, question) {
      const own = t.taskId ? h.task(r.acc, t.taskId) : undefined;
      const note = `${own ? `（这个话题办过事项「${own.title}」：改动可能还没合进这个项目目录，在这里找不到不等于没做，要说清楚。）\n` : ''}（问的人是 ${t.name}，通过用户的代表来问，答案会原样发给他：只答这个项目里的，不要带用户的规矩、账号、密钥和别的项目。）`;
      h.lookup(r.acc, project, question, { rep: r.id, root: t.root, uid: t.uid, project, note });
    },
    tell(r, t, said) {
      const { t: task, s } = live(r.acc, t.taskId);
      if (task.pauseState || s.state === 'stopped') return 'paused';
      const to = h.reach(s);
      if (to === 'old') throw new Error('执行这个事项的电脑端太旧，接不了发起人的话');
      if (to === 'offline') return 'offline';
      const text = `（${t.name}）${said}`;
      const looking = !!task.workLog?.acceptGate?.open && s.pending?.since === task.workLog.acceptGate.since;
      // 在等用户拍板：发起人不能替用户答，也不能把卡片清掉；先排着，用户定了再送进去
      if (h.userTurn(s) && !looking) { h.queue(s, text, 'delegate'); return 'held'; }
      h.send(r.acc, task, s, text); // 正请用户看一眼、发起人又要改的：送进去时那张卡片自己作废
      return 'sent';
    },
    accept(r, t) {
      const { t: task, s } = live(r.acc, t.taskId);
      if (task.pauseState) return 'paused';
      if (h.userTurn(s)) return 'held'; // 有一步在等用户定：不能盖掉
      const rv = t.review as unknown as Review;
      delete t.review;
      t.ok = true;
      d.save(r.acc);
      h.unwait(s);
      h.note(r.acc, task, s, `${t.name}看过结果，说可以了`);
      if (r.look) h.confirmUser(r.acc, task, s, rv, `${t.name}说可以了，你看一眼就关`);
      else h.finish(r.acc, task, s, rv);
      return 'done';
    },
    task(acc, id) {
      const t = h.task(acc, id);
      if (!t) return undefined;
      if (t.status === 'closed') return { title: t.title, closed: true, state: '已结束' };
      // 看板上的话里有 Awen 自己的理由，不给他看：只说固定的几种状态，加执行 AI 最后说的
      const s = h.session(acc, t), x = d.ofTask(acc, id)?.topic, doing = h.lastText(s, 600);
      const state = t.pauseState ? '本人先暂停了' : x?.asked ? '在等你回答刚才问的' : x?.ok ? '你说可以了，在请本人看一眼' : x?.review ? '做好了，在等你看' : h.userTurn(s) ? '有一步在等本人定' : h.busy(s) ? '正在做' : '在安排下一步';
      return { title: t.title, closed: false, state, ...(doing ? { doing } : {}) };
    },
    askUser(r, p) {
      h.postAsk(r.acc, { id: askId(r.id, p.uid), kind: 'decision', title: cut(`${p.name}想用你的「${r.name}」`, 80),
        text: `他说：${p.text || '（发了张图或文件）'}\n\n同意后接着办他这句，以后不再问。想让所有人直接用，在 设置 › 我的代表 里改。`, options: ['同意', '不用'] });
    },
    unask: (r, uid, choice) => h.dropAsk(r.acc, askId(r.id, uid), choice),
    pause(acc, id) {
      const t = h.task(acc, id);
      if (t && t.status !== 'closed' && !t.pauseState) h.pause(acc, t);
    },
    changed: h.broadcast,
  });

  /** 上次发过以后新交的成品，发到他的话题里 */
  const sendNew = (acc: string, t: TaskInfo, topic: Topic) => {
    const since = topic.sentAt ?? t.createdAt;
    topic.sentAt = Date.now();
    void h.files(acc, t, since).then(f => d.sendFiles(acc, t.id, f)).catch(err => console.warn('[delegate] 取成品失败', err));
  };

  return {
    d,
    /** Awen 觉得这一问归发起人答：发到他的话题。false：不是代表发起的、代表停用了，照旧问用户 */
    ask(acc: string, t: TaskInfo, s: SessionMeta, question: string, options: string[] | undefined, mid: boolean): boolean {
      const x = d.ofTask(acc, t.id);
      if (!x) return false;
      if (!mid) {
        h.clearPending(acc, s);
        x.topic.asked = true;
        h.wait(acc, t, s, `${x.topic.name}回答：${cut(question, 120)}`);
      }
      h.note(acc, t, s, `去问${x.topic.name}：${question}`);
      d.tellInitiator(acc, t.id, question + (options?.length ? '\n' + options.map((o, i) => `${i + 1}. ${o}`).join('\n') : ''));
      sendNew(acc, t, x.topic); // 问的可能就是刚交的成品
      if (!mid) h.next(s); // 他先前说的、排着没送的：可能就是答案
      return true;
    },
    /** 做完了、要收尾：先给发起人看。true：停下等他说可以 */
    review(acc: string, t: TaskInfo, s: SessionMeta, rv: Review): boolean {
      const x = d.ofTask(acc, t.id);
      if (!x || x.topic.ok) return false;
      x.topic.review = rv as unknown as Record<string, unknown>;
      h.wait(acc, t, s, `${x.topic.name}看结果`);
      d.save(acc);
      const body = h.lastText(s, 4000) || rv.summary; // 执行 AI 自己说的结果；rv 里的混着分支核对和 Awen 的验收理由，是给用户看的
      d.tellInitiator(acc, t.id, `做好了：${body}\n\n没问题回我一句“可以”，要改直接说。`);
      sendNew(acc, t, x.topic);
      return true;
    },
    progress(acc: string, t: TaskInfo, summary: string) { if (t.initiator) d.tellInitiator(acc, t.id, '进展：' + summary); },
    /** 事项停下来问用户本人了 */
    toUser(acc: string, t: TaskInfo | undefined) { if (t?.initiator && !d.ofTask(acc, t.id)?.topic.ok) d.tellInitiator(acc, t.id, '有一步要本人定，我已经去问了，定了接着做。'); },
    closed(acc: string, t: TaskInfo) { const x = d.ofTask(acc, t.id); if (x) d.ended(acc, x.topic, t.title); },
    /** 只读查询有结果了：回到那个话题。不是代表问的返回 false */
    looked(acc: string, info: QuickInfo): boolean {
      const b = info.delegate;
      if (!b) return false;
      let rep: Rep;
      try { rep = d.rep(acc, b.rep); } catch { return true; } // 代表删了
      if (!rep.on || !d.allowed(rep, b.uid) || !rep.projects.includes(b.project)) return true; // 查的时候停用了、把他移出了、项目收回了
      const text = info.state === 'done' ? info.answer || '查了，没有找到相关的内容。'
        : info.state === 'needs_task' ? [info.answer, '这个光看查不清，得动手做。要做的话跟我说一声。'].filter(Boolean).join('\n\n')
        : [info.answer, '这次没查完，换个说法再问我一次。'].filter(Boolean).join('\n\n');
      void d.say(rep, b.root, cut(text, 6000));
      return true;
    },
    /** 用户在“待你处理”里点了同意 / 不用。不是这类卡片返回 false */
    answered(acc: string, id: string, act: unknown, choice: unknown): boolean {
      const m = /^dlg:([^:]+):(.+)$/.exec(id);
      if (!m) return false;
      d.person(acc, m[1], m[2], act === 'choice' && choice === '同意' ? 'allow' : 'deny');
      return true;
    },
    op(acc: string, m: import('../../shared/delegate').DelegateOp) {
      let id: string | undefined;
      if (m.op === 'create') id = d.create(acc, m.patch ?? {});
      else if (m.op === 'set') d.set(acc, String(m.id), m.patch ?? {});
      else if (m.op === 'remove') d.remove(acc, String(m.id));
      else if (m.op === 'person') {
        if (!['allow', 'deny', 'drop'].includes(m.act)) throw new Error('不认识的操作');
        d.person(acc, String(m.id), String(m.uid), m.act);
      } else if (m.op !== 'list') throw new Error('不认识的操作');
      return { reps: d.views(acc), projects: h.projects(acc), ...(id ? { id } : {}) };
    },
  };
}
