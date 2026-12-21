// 新用户第一次用 Awen：聊天式报到（用户 12-20 选的方案 A，交互稿 docs/mockups/first-run-*.html，清单 docs/first-run-onboarding-cleanup.md）。
//
// Awen 跑在用户自己的电脑上，没接电脑时它回不了话，所以接电脑之前这几句由 relay 按固定的话发：
//   1. 报到 + 问怎么称呼 → 回答写进「我的规矩」
//   2. 合并上线前要不要先问 → 设 shipAsk（系统按它决定要不要自动推进）+ 写规矩
//   3. 带一张“把电脑接进来”卡片（网页 onboard.js 画，用现有的配对接口）
// 电脑接上（第一台电脑报上项目）以后交给真 Awen：系统把“接上了、有哪些项目”交给她用自己的话说（sayAsAwen），
// 附一个只看不改的小事按钮；之后怎么带、怎么交差都按规矩由她自己判断，这里不写死。
// 模型三家平权 + 共享订阅（用户 12-20 选的方案 A，交互稿 docs/mockups/onboard-models-mobile.html，清单 docs/onboard-models-plan.md 第二节）：
//   “记下了”那句里提一下有没有人共享给你；电脑接上后按“自己接好了 / 只有别人共享的 / 还没有”三种说：
//   自己接好了交给 Awen 说；另外两种 Awen 自己的模型用不了、回不了话，照原话发（共享的直接给“开事项”按钮，还没有的带一张“接一家模型”卡，onboard.js 画）。
// 只有凭邀请新注册的账号（needsSetup）走这一遍；走到电脑接上就清掉标记。答非所问（长句、像在交代事情）就不再追问，直接引到接电脑。
// 纯逻辑放这里（依赖从 server.ts 传进来，方便测试），server.ts 只做接线。
import fs from 'node:fs';
import path from 'node:path';
import { addLines, SHIP_ASK_RULE } from './awendefaults';

export type Step = 'name' | 'ship' | 'pair' | 'done';

export interface SupMsg {
  kind: 'sup_msg';
  title?: string;
  text: string;
  options?: { label: string; text?: string; href?: string }[];
  /** models：带一张“接一家模型”卡（还没接模型时，onboard.js 画） */
  firstRun?: { rule?: string; pair?: boolean; models?: boolean };
}

/** 别人共享给你的一个型号（collaboration.ts 的 borrowable 精简） */
export interface SharedPick { id: string; owner: string; model: string; machine: string; problem?: string }

export interface FirstRunDeps {
  dataDir: string;
  /** 账号是不是还没走过第一次引导（accounts 的 needsSetup） */
  isNew(acc: string): boolean;
  username(acc: string): string;
  /** 已经接上过的电脑（在线的排前面）和它们的项目名 */
  machines(acc: string): { name: string; projects: string[] }[];
  memText(acc: string): string;
  memSet(acc: string, text: string): void;
  setShipAsk(acc: string, on: boolean): void;
  /** 照原话发进 Awen 聊天 */
  post(acc: string, body: SupMsg): void;
  /** 交给 Awen 用自己的话说（她不在就照原话发） */
  voice(acc: string, body: SupMsg): void;
  /** 引导走完：清掉 needsSetup */
  finish(acc: string): void;
  /** 自己电脑上接好了哪几家（标签，如 Claude、ChatGPT）；null = 电脑还没报上来（等一会儿再看）；'unknown' = 老电脑端不报，照以前交给 Awen */
  models?(acc: string): string[] | null | 'unknown';
  /** 别人共享给你的型号 */
  shared?(acc: string): SharedPick[];
  /** 电脑报上项目后等多久再交给 Awen（她要先在那台电脑上跑起来） */
  readyDelayMs?: number;
}

interface State { step: Step; at: number }

export const SHIP_AUTO_RULE = '测试过了就直接合并、推送、部署，结果告诉我。';
export const OPT_SHIP_ASK = '先问我';
export const OPT_SHIP_AUTO = '测试过了直接上';
export const OPT_ANY_NAME = '随便叫';

/** 称呼：只认短短一句（“叫我在成”“老刘”“随便”）；长句、像在交代事情的返回 null */
export function parseName(text: string): { name: string } | null {
  const t = String(text ?? '').trim().replace(/[。.!！~～]+$/, '');
  if (!t || t.length > 16 || /\n/.test(t)) return null;
  if (/^(随便|都行|无所谓|不用|随你)/.test(t)) return { name: '' };
  const n = t.replace(/^(你)?(就)?(叫|喊|称呼)我/, '').replace(/(就)?(行|好|可以)(了|吧)?$/, '').replace(/吧$/, '').trim();
  if (!n || n.length > 8 || /[，,；;：:？?]/.test(n)) return null;
  if (/(帮|给我|开个|事项|改一下|查一下|看看|怎么|什么|为什么|能不能|可以吗)/.test(n)) return null;
  return { name: n };
}

/** 合并上线前问不问：'ask' / 'auto'；认不出（长句、在说别的）返回 null */
export function parseShip(text: string): 'ask' | 'auto' | null {
  const t = String(text ?? '').trim();
  if (t === OPT_SHIP_ASK) return 'ask';
  if (t === OPT_SHIP_AUTO) return 'auto';
  if (!t || t.length > 24) return null;
  if (/(不用问|别问|不用先问|直接(上|合|部署|发)|自动|测试过了?就?(直接|上)|不用管)/.test(t)) return 'auto';
  if (/(问|确认|先说|看看再|我定|我点)/.test(t) || /^(要|好|嗯|行|对|是的?|可以)$/.test(t)) return 'ask';
  return null;
}

export function nameRule(name: string) {
  return name ? `叫我${name}就行。` : '不用特意称呼我。';
}

export function openingMsg(username: string): SupMsg {
  const u = String(username || '').trim();
  return {
    kind: 'sup_msg',
    title: '你好，我是 Awen',
    text: [
      '你好，我是 Awen，以后就跟着你了。',
      '平时有事就在这儿跟我说，打字、语音都行。真要动手的活，我开个**事项**交给执行 AI 在你电脑上做，我在前面盯着、替你把关。',
      '常规的事我自己定；要你授权、拍板或者验收的，我才放进**「待你处理」**，不会老来烦你。',
      '先认识一下：我怎么称呼你？',
    ].join('\n\n'),
    options: [...(u && u.length <= 8 ? [{ label: `叫我${u}` }] : []), { label: OPT_ANY_NAME }],
    firstRun: {},
  };
}

export function nameMsg(name: string, rule: string): SupMsg {
  return {
    kind: 'sup_msg',
    title: name ? `好嘞，${name}` : '好嘞',
    text: [
      name ? `好嘞，${name}。` : '好嘞。',
      '你刚才这句我记进「我的规矩」了（就是下面那条）。以后你跟我说的做法、纠正我的地方，我都这么记，越用越顺手。哪条不对，点进去改，或者直接跟我说“那条不对”。',
      '再问一个：以后改完东西要合并、上线，要不要先问你一声？',
    ].join('\n\n'),
    options: [{ label: OPT_SHIP_ASK }, { label: OPT_SHIP_AUTO }],
    firstRun: { rule },
  };
}

/** 有人共享给你：说一句谁、哪台电脑、哪些型号 */
export function shareLine(shared: SharedPick[]): string {
  const ok = shared.filter((x) => !x.problem);
  if (!ok.length) return '';
  const first = ok[0];
  const models = ok.filter((x) => x.owner === first.owner).map((x) => x.model);
  const others = new Set(ok.map((x) => x.owner)).size - 1;
  return `对了，**${first.owner}**${others > 0 ? ` 等 ${others + 1} 个人` : ''}已经把${first.machine ? `他 ${first.machine} 上的 ` : ''}${models.slice(0, 3).join('、')}${models.length > 3 ? ` 等 ${models.length} 个型号` : ''} 共享给你了。所以就算你自己没有会员，电脑接上也能开工。`;
}

export function shipMsg(rule: string, hasMachine: boolean, shared: SharedPick[] = []): SupMsg {
  const share = shareLine(shared);
  return {
    kind: 'sup_msg',
    title: '记下了',
    text: [
      '记下了。「我的规矩」就是一份短文，在「设置 › 我的规矩」里，你自己也能改；新账号还自带几条默认做法，也都能改、能删。',
      ...(share ? [share] : []),
      hasMachine
        ? '你的电脑已经接进来了，我这就去看看上面有哪些项目。'
        : '接下来要真干活，得把你的电脑接进来：活都在你自己电脑上跑，代码不出你的电脑。照下面三步来，两三分钟的事。',
    ].join('\n\n'),
    firstRun: { rule, ...(hasMachine ? {} : { pair: true }) },
  };
}

/** 答非所问（在交代事情）：不再追问，引到接电脑；这句话留着，电脑接上后 Awen 会接着办 */
export function skipMsg(hasMachine: boolean): SupMsg {
  return {
    kind: 'sup_msg',
    title: '这件事我先记着',
    text: hasMachine
      ? '这件事我先记着，电脑上的 Awen 一跑起来就去办。'
      : '这件事我先记着。要真动手，得先把你的电脑接进来：活都在你自己电脑上跑。照下面三步来，接上我就去办。',
    ...(hasMachine ? {} : { firstRun: { pair: true } }),
  };
}

export const OPT_OWN_MODEL = '接我自己的会员';

export interface OwnMachine {
  /** 电脑端会报 providers（老电脑端不报） */
  providers: boolean;
  reported?: { id: string; label: string; ready: boolean }[];
  claude?: { profiles: { auth?: string }[] };
}

/**
 * 自己在线的电脑上接好了哪几家。Claude 要有登录好的账号才算（电脑端 providers 里的 ready 对还没查过登录的账号是乐观的，
 * 和桌面 App 本机窗口 local-models.js 的 claudeOk 一个口径）；ChatGPT、Gemini 看 ready。
 * null：还没报全（没有在线电脑、或 Claude 账号状态还没报上来），等一会儿再看；'unknown'：在线的全是不报的老电脑端。
 */
export function ownModelsOf(ms: OwnMachine[]): string[] | null | 'unknown' {
  if (!ms.length) return null;
  const news = ms.filter((m) => m.providers);
  if (!news.length) return 'unknown';
  const out = new Set<string>();
  let pending = false;
  for (const m of news) {
    if (!m.reported) { pending = true; continue; }
    for (const p of m.reported) {
      if (!p.ready) continue;
      if (p.id === 'claude') {
        if (!m.claude) pending = true;
        else if (m.claude.profiles.some((x) => x.auth === 'signed_in')) out.add('Claude');
      } else out.add(p.id === 'openai' ? 'ChatGPT' : p.id === 'google' ? 'Gemini' : p.label);
    }
  }
  if (out.size) return [...out];
  if (pending) return null;
  return news.length < ms.length ? 'unknown' : [];
}

/** 自己接好的几家怎么说 */
function ownLine(own: string[]): string {
  if (own.length > 1) return `电脑上 ${own.map((x) => `**${x}**`).join('、')} 都接好了，我和执行 AI 就用这几家，一家额度用完换另一家，不用你管。`;
  return `电脑上 **${own[0]}** 接好了，我和执行 AI 就用它干活。以后想多接一家（一家额度用完换另一家），在「设置 › AI 模型」里点一下就行。`;
}

/**
 * 电脑接上了。own：自己电脑上接好的几家（没报上来当没有）；shared：别人共享给你的。
 * awen：要不要交给 Awen 用自己的话说（自己没接模型时她回不了话，照原话发）
 */
export function readyMsg(machine: string, projects: string[], own: string[] | 'unknown' = [], shared: SharedPick[] = []): SupMsg & { awen: boolean } {
  const ps = projects.filter(Boolean);
  const ok = shared.filter((x) => !x.problem);
  const has = own === 'unknown' || own.length > 0;
  const ownText = own === 'unknown' ? [] : [ownLine(own)];
  const base = ps.length
    ? `${machine} 接上了，我看到这些项目：${ps.slice(0, 6).join('、')}${ps.length > 6 ? ` 等 ${ps.length} 个` : ''}。`
    : `${machine} 接上了，不过上面还没有项目。在电脑上的 Awen 窗口里加一个项目文件夹（最好是 git 仓库），或者直接跟我说要用哪个文件夹，加好就能开始干活。`;
  const title = `${machine} 接上了`;
  const first = ps[0];
  if (has) {
    if (!ps.length) return { kind: 'sup_msg', title, text: [base, ...ownText].join('\n\n'), awen: true };
    return {
      kind: 'sup_msg',
      title,
      text: [base, ...ownText, `来试件最轻的：只看不改，跑一圈你就知道平时怎么交代事了。比如让我看看 ${first} 这周都改了啥，或者你自己说一件。`].join('\n\n'),
      options: [{ label: `看看 ${first} 这周都改了啥` }],
      firstRun: {},
      awen: true,
    };
  }
  if (ok.length) {
    const s = ok[0];
    return {
      kind: 'sup_msg',
      title,
      text: [
        base,
        `你这台电脑上还没接模型，先用 **${s.owner} 共享的 ${s.model}** 干活：它在${s.machine ? `他的 ${s.machine} ` : '他电脑'}上想，改文件、跑测试都在你这台电脑上，每次写入先问你。想接自己的会员，在「设置 › AI 模型」里点一下就行。`,
        ...(ps.length ? [`来试件最轻的：只看不改，比如让它看看 ${first} 这周都改了啥。点下面开个事项，型号已经选好了。`] : []),
      ].join('\n\n'),
      options: [{ label: `用 ${s.owner} 的 ${s.model} 开个事项`, href: '#/t/new/peer/' + encodeURIComponent(s.id) }, { label: OPT_OWN_MODEL, href: '#/settings/models' }],
      firstRun: {},
      awen: false,
    };
  }
  return {
    kind: 'sup_msg',
    title,
    text: [
      base,
      '还差一步：电脑上还没接任何一家模型，我和执行 AI 暂时都动不了脑子。Claude、ChatGPT、Gemini 接任一家就行，ChatGPT 和 Gemini 在手机上就能登录完；没有会员，也可以找有会员的人共享给你。先不接也行，以后在「设置 › AI 模型」里接。',
    ].join('\n\n'),
    firstRun: { models: true },
    awen: false,
  };
}

export class FirstRun {
  private file: string;
  private st: Record<string, State>;
  constructor(private d: FirstRunDeps) {
    this.file = path.join(d.dataDir, 'firstrun.json');
    try { this.st = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.st = {}; }
  }
  private save() {
    try { fs.writeFileSync(this.file, JSON.stringify(this.st)); } catch (err) { console.warn('[firstrun] 存不上', err); }
  }
  step(acc: string): Step | undefined { return this.st[acc]?.step; }
  private set(acc: string, step: Step) { this.st[acc] = { ...this.st[acc], step, at: Date.now() }; this.save(); }

  /** 网页打开时调：新账号还没开始就发报到消息。返回这次有没有发 */
  start(acc: string): boolean {
    if (this.st[acc] || !this.d.isNew(acc)) return false;
    this.set(acc, 'name');
    this.d.post(acc, openingMsg(this.d.username(acc)));
    return true;
  }

  private addRule(acc: string, line: string) {
    const cur = this.d.memText(acc);
    const next = addLines(cur, [line]);
    if (next !== cur) this.d.memSet(acc, next);
  }

  /** 引导到接电脑这一步（已经有电脑就直接交给 Awen） */
  private toPair(acc: string) {
    this.set(acc, 'pair');
    const m = this.d.machines(acc)[0];
    if (m) this.ready(acc, m.name, m.projects);
  }

  /**
   * 用户在 Awen 聊天里说了一句（自己打的或点的按钮）。
   * handled：引导接住了这句（是对问题的回答），不用再交给 Awen；keep：引导回了话，这句留给电脑接上后的 Awen；pass：照常走
   */
  onUser(acc: string, text: string): 'handled' | 'keep' | 'pass' {
    const s = this.st[acc];
    if (!s || s.step === 'done' || s.step === 'pair') return 'pass';
    const has = this.d.machines(acc).length > 0;
    if (s.step === 'name') {
      const n = parseName(text);
      if (!n) {
        this.d.post(acc, skipMsg(has));
        this.toPair(acc);
        return has ? 'pass' : 'keep';
      }
      const rule = nameRule(n.name);
      this.addRule(acc, rule);
      this.set(acc, 'ship');
      this.d.post(acc, nameMsg(n.name, rule));
      return 'handled';
    }
    // ship
    const v = parseShip(text);
    if (!v) {
      this.d.post(acc, skipMsg(has));
      this.toPair(acc);
      return has ? 'pass' : 'keep';
    }
    const rule = v === 'ask' ? SHIP_ASK_RULE : SHIP_AUTO_RULE;
    this.d.setShipAsk(acc, v === 'ask');
    this.addRule(acc, rule);
    this.d.post(acc, shipMsg(rule, has, this.d.shared?.(acc) ?? []));
    this.toPair(acc);
    return 'handled';
  }

  private timers = new Map<string, NodeJS.Timeout>();

  /** 电脑连上并报了项目：还在引导里的，过一会儿交给 Awen 说“接上了” */
  machineReady(acc: string, name: string, projects: { name?: string }[]) {
    const s = this.st[acc];
    if (!s || s.step === 'done') return;
    // 还在回答问题（先在电脑上配好才打开网页的）：答完问题走到接电脑那步时再说（toPair）
    if (s.step !== 'pair') return;
    const ps = (projects ?? []).map((p) => String(p?.name ?? '')).filter(Boolean);
    clearTimeout(this.timers.get(acc));
    this.timers.set(acc, setTimeout(() => {
      this.timers.delete(acc);
      if (this.st[acc]?.step === 'pair') this.ready(acc, name, ps);
    }, this.d.readyDelayMs ?? 2500));
  }

  /** 第一次想说“接上了”的时间：接了哪几家还没报上来时最多等 8 轮，项目反复上报也不往后推 */
  private waitFrom = new Map<string, number>();

  private ready(acc: string, name: string, projects: string[]) {
    // 电脑刚连上，接了哪几家还没报上来：再等一会儿（最多 8 轮 ~20 秒，之后按没有算）
    const own = this.d.models ? this.d.models(acc) : [];
    const step = this.d.readyDelayMs ?? 2500;
    if (!this.waitFrom.has(acc)) this.waitFrom.set(acc, Date.now());
    if (own === null && Date.now() - this.waitFrom.get(acc)! < step * 8) {
      clearTimeout(this.timers.get(acc));
      this.timers.set(acc, setTimeout(() => {
        this.timers.delete(acc);
        if (this.st[acc]?.step !== 'done') this.ready(acc, name, projects);
      }, step));
      return;
    }
    this.waitFrom.delete(acc);
    this.st[acc] = { step: 'done', at: Date.now() };
    this.save();
    this.d.finish(acc);
    const { awen, ...msg } = readyMsg(name, projects, own ?? [], this.d.shared?.(acc) ?? []);
    if (awen) this.d.voice(acc, msg);
    else this.d.post(acc, msg);
  }
}
