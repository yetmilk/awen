// 新用户第一次用 Awen（12-22 用户定的方案 A，说明见 docs/proposals/awen-felt/；以前的“先问称呼、再问上线前问不问”拿掉了）。
//
// Awen 跑在用户自己的电脑上，没接电脑、也没人共享型号时她回不了话。这段时间系统只做两件事，不猜用户的意思、不替他写规矩：
//   1. 开场：说清能替他干什么，带一张“把电脑接进来”卡片（网页 onboard.js 画，用现有的配对接口）；合并上线前先问他，是默认规矩
//   2. 他说了什么都留着，回一句“留着了”；电脑接上后真的 Awen 第一件先回这些
// 电脑接上（报上项目、接好了模型）：系统说一句“接上了，我先看一眼”，然后叫醒真的 Awen 跑带工具的一轮（wake），由她看过项目再开口。
// 她一直没说上话（这一轮出错、超时）才照模板发，见 tick。
// 模型三家平权 + 共享订阅（docs/onboard-models-plan.md 第二节）：自己一家都没接时照原话发——有人共享的给“开事项”按钮，
// 没有的带一张“接一家模型”卡（onboard.js 画），等他接好了再叫醒 Awen。
// 只有凭邀请新注册的账号（needsSetup）走这一遍。纯逻辑放这里（依赖从 server.ts 传进来，方便测试），server.ts 只做接线。
import fs from 'node:fs';
import path from 'node:path';
import { addLines, SHIP_ASK_RULE } from './awendefaults';

/** pair 等接电脑 / models 电脑接上了、还没接模型 / done 走完了（name、ship 是老版本存下的，当 pair） */
export type Step = 'pair' | 'models' | 'done';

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
  /** 已经接上过的电脑（在线的排前面）和它们的项目名 */
  machines(acc: string): { name: string; projects: string[] }[];
  memText(acc: string): string;
  memSet(acc: string, text: string): void;
  setShipAsk(acc: string, on: boolean): void;
  /** 照原话发进 Awen 聊天 */
  post(acc: string, body: SupMsg): void;
  /** 叫醒真的 Awen 跑带工具的一轮；note 是发生了什么 */
  wake(acc: string, note: string): void;
  /** 从 since 起 Awen 自己在聊天里说过话没有 */
  spoke(acc: string, since: number): boolean;
  /** 没接电脑也能回（借着别人共享的型号） */
  /** 她说完第一句，系统接着和他约怎么分工（together.ts）：第一句就别带要他选的 */
  agree?: (acc: string) => boolean;
  canReply?(acc: string): boolean;
  /** Awen 现在有型号能跑（登录状态一直查不出来、但没说用不了的也算）：别让她一直等着 */
  usable?(acc: string): boolean;
  /** 她正在跑一轮（看项目看得久）：先不照模板发 */
  busy?(acc: string): boolean;
  /** 引导走完：清掉 needsSetup */
  finish(acc: string): void;
  /** 自己电脑上接好了哪几家（标签，如 Claude、ChatGPT）；null = 电脑还没报上来（等一会儿再看）；'unknown' = 老电脑端不报，照以前交给 Awen */
  models?(acc: string): string[] | null | 'unknown';
  /** 别人共享给你的型号 */
  shared?(acc: string): SharedPick[];
  /** 电脑报上项目后等多久再交给 Awen（她要先在那台电脑上跑起来） */
  readyDelayMs?: number;
}

interface State {
  step: Step;
  at: number;
  /** 接电脑前他说过的话（留给 Awen 第一件回） */
  kept?: string[];
  /** 已经叫醒 Awen，等她开口：她一直没说上话就照模板发 */
  first?: { at: number; name: string; projects: string[] };
  machine?: { name: string; projects: string[] };
}

/** 叫醒 Awen 后最多等这么久，还没开口就照模板发 */
export const FIRST_WAIT_MS = Number(process.env.AWEN_FIRST_WAIT_MS) || 4 * 60_000;

export function openingMsg(hasMachine: boolean, shared: SharedPick[] = []): SupMsg {
  const share = shareLine(shared);
  return {
    kind: 'sup_msg',
    title: '你好，我是 Awen',
    text: [
      '你好，我是 Awen。',
      '你把事丢给我，我去办，办完给你看结果。哪些要先问你、哪些我自己定，接上后咱们约好。',
      '比如：改一改网站、把一张表算清楚、别人发来的消息先备好回复，或者随口丢一件怕忘的事。',
      ...(share ? [share] : []),
      hasMachine ? '你的电脑已经接进来了，我先去看一眼。' : '我在你自己的电脑上干活。先把它接上，两三分钟：',
    ].join('\n\n'),
    firstRun: hasMachine ? {} : { pair: true },
  };
}

/** 还没接电脑时他说的话：留着，不猜 */
export const keptMsg = (again: boolean): SupMsg => ({
  kind: 'sup_msg',
  title: again ? '也留着了' : '这句我留着了',
  text: again ? '也留着了。' : '这句我留着了，电脑一接上，第一件就回你。',
});

/** 叫醒 Awen 时交给她的：刚发生了什么 */
export function firstNote(machine: string, projects: string[], kept: string[], agree = false): string {
  return [
    `用户刚把第一台电脑「${machine}」接进来，他只看到过系统发的固定开场，这是你第一次真的跟他说话。`,
    projects.length
      ? `这台电脑上的项目：${projects.slice(0, 8).join('、')}。先只读看看里面现在的情况，再跟他说看到的一两件具体的事（用他看得懂的话）${agree ? '。你说完，系统接着问他三句怎么分工（带按钮），约好了会再叫你建议先办哪件，所以这一条先别问他要选的、别带按钮。' : '、你建议先办哪件，配上能直接点的按钮。'}`
      : '这台电脑上还没有项目。',
    kept.length ? `接电脑前他说过：${kept.map((x) => `「${x}」`).join('、')}，系统回他“接上后第一件就回你”。` : '',
    agree ? '' : '还不知道怎么称呼他。',
  ].filter(Boolean).join('');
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
  if (own.length > 1) return `电脑上 ${own.map((x) => `**${x}**`).join('、')} 都接好了，我聊起来和办事项就用这几家，一家额度用完换另一家，不用你管。`;
  return `电脑上 **${own[0]}** 接好了，我聊起来和办事项就用它。以后想多接一家（一家额度用完换另一家），在「设置 › AI 模型」里点一下就行。`;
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
      text: [base, ...ownText, `先来件最轻的：我看看 ${first} 现在缺什么、哪里能改进，只看不动。或者你直接说一件。`].join('\n\n'),
      options: [{ label: `看看 ${first} 哪里能改进` }],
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
        ...(ps.length ? [`先来件最轻的：让它看看 ${first} 哪里能改进，只看不动。点下面开个事项，型号已经选好了。`] : []),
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
      '还差一步：电脑上还没接任何一家模型，我暂时还动不了脑子。Claude、ChatGPT、Gemini 接任一家就行，ChatGPT 和 Gemini 在手机上就能登录完；没有会员，也可以找有会员的人共享给你。先不接也行，以后在「设置 › AI 模型」里接。',
    ].join('\n\n'),
    firstRun: { models: true },
    awen: false,
  };
}

const KEEP_MAX = 5;

export class FirstRun {
  private file: string;
  private st: Record<string, State>;
  constructor(private d: FirstRunDeps) {
    this.file = path.join(d.dataDir, 'firstrun.json');
    try { this.st = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.st = {}; }
    // 老版本停在“问称呼 / 问上线前问不问”的：当成等接电脑
    for (const s of Object.values(this.st)) if (!['pair', 'models', 'done'].includes(s.step)) s.step = 'pair';
  }
  private save() {
    try { fs.writeFileSync(this.file, JSON.stringify(this.st)); } catch (err) { console.warn('[firstrun] 存不上', err); }
  }
  step(acc: string): Step | undefined { return this.st[acc]?.step; }
  private set(acc: string, patch: Partial<State>) { this.st[acc] = { ...this.st[acc], at: Date.now(), ...patch } as State; this.save(); }

  /** 网页打开时调：新账号还没开始就发开场。返回这次有没有发 */
  start(acc: string): boolean {
    if (this.st[acc] || !this.d.isNew(acc)) return false;
    this.set(acc, { step: 'pair' });
    // 上线前先问，是默认：写进规矩看得见、能改，开关跟着开
    this.d.setShipAsk(acc, true);
    const cur = this.d.memText(acc), next = addLines(cur, [SHIP_ASK_RULE]);
    if (next !== cur) this.d.memSet(acc, next);
    const m = this.d.machines(acc)[0];
    this.d.post(acc, openingMsg(!!m, this.d.shared?.(acc) ?? []));
    if (m) this.ready(acc, m.name, m.projects);
    return true;
  }

  /**
   * 用户在 Awen 聊天里说了一句。keep：留给电脑接上后的 Awen（这里回了一句“留着了”）；pass：照常走
   */
  onUser(acc: string, text: string): 'keep' | 'pass' {
    const s = this.st[acc];
    if (!s || s.step === 'done' || this.d.canReply?.(acc)) return 'pass';
    const kept = s.kept ?? [];
    this.set(acc, { kept: [...kept, String(text).replace(/\s+/g, ' ').trim().slice(0, 200)].slice(-KEEP_MAX) });
    // 电脑已经连上、正在等它报模型：马上就轮到 Awen，不用再说
    if (s.step === 'models' || !this.d.machines(acc).length) this.d.post(acc, s.step === 'models'
      ? { kind: 'sup_msg', title: '留着了', text: '留着了。接好一家模型，我就来回你。' } : keptMsg(kept.length > 0));
    return 'keep';
  }

  /** 还在引导、或者叫醒了她还没开过口 */
  unsettled(acc: string): boolean {
    const s = this.st[acc];
    return !!s && (s.step !== 'done' || !!s.first);
  }

  /** 电脑还没接好、模型还没报上来：先不叫 Awen（不然用默认型号空跑一轮、报一句“首选不可用”），接好了 begin 一次叫醒 */
  holding(acc: string): boolean {
    const s = this.st[acc];
    return !!s && s.step !== 'done' && !this.d.canReply?.(acc);
  }

  private timers = new Map<string, NodeJS.Timeout>();

  /** 电脑连上并报了项目：还在引导里的，过一会儿叫醒 Awen */
  machineReady(acc: string, name: string, projects: { name?: string; chat?: boolean }[]) {
    if (this.st[acc]?.step !== 'pair') return;
    // “普通对话”是内置的，不是用户的项目
    const ps = (projects ?? []).filter((p) => !p?.chat).map((p) => String(p?.name ?? '')).filter(Boolean);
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
    // 报了接着哪家、但型号还没查完，这会儿叫醒她只会报一句“用不了”：一样再等等
    const loading = own === null || ((own === 'unknown' || own.length > 0) && this.d.usable?.(acc) === false);
    if (loading && Date.now() - this.waitFrom.get(acc)! < step * 8) {
      clearTimeout(this.timers.get(acc));
      this.timers.set(acc, setTimeout(() => {
        this.timers.delete(acc);
        if (this.st[acc]?.step === 'pair') this.ready(acc, name, projects);
      }, step));
      return;
    }
    this.waitFrom.delete(acc);
    this.d.finish(acc);
    if (own === 'unknown' || own?.length || this.d.usable?.(acc)) {
      this.d.post(acc, { kind: 'sup_msg', title: `${name} 接上了`, text: projects.length ? `${name} 接上了。我先看一眼上面的 ${projects.slice(0, 3).join('、')}${projects.length > 3 ? ` 等 ${projects.length} 个项目` : ''}。` : `${name} 接上了。` });
      return this.begin(acc, name, projects);
    }
    const { awen: _a, ...msg } = readyMsg(name, projects, [], this.d.shared?.(acc) ?? []);
    this.d.post(acc, msg);
    // 有人共享的已经能干活；一家都没有的，接好了再叫醒 Awen
    if (msg.firstRun?.models) this.set(acc, { step: 'models', machine: { name, projects } });
    else this.set(acc, { step: 'done' });
  }

  /** 叫醒真的 Awen */
  private begin(acc: string, name: string, projects: string[]) {
    const kept = this.st[acc]?.kept ?? [];
    this.set(acc, { step: 'done', first: { at: Date.now(), name, projects }, machine: undefined, kept: undefined });
    this.d.wake(acc, firstNote(name, projects, kept, this.d.agree?.(acc)));
  }

  /** 隔几秒走一次：模型接好了就叫醒 Awen；叫醒了却一直没开口的，照模板发 */
  tick(now = Date.now()) {
    for (const [acc, s] of Object.entries(this.st)) {
      if (s.step === 'models') {
        const own = this.d.models?.(acc);
        if (own === 'unknown' || own?.length || this.d.usable?.(acc)) this.begin(acc, s.machine?.name ?? this.d.machines(acc)[0]?.name ?? '电脑', s.machine?.projects ?? this.d.machines(acc)[0]?.projects ?? []);
      } else if (s.first) {
        const f = s.first;
        const spoke = this.d.spoke(acc, f.at);
        if (!spoke && (now - f.at < FIRST_WAIT_MS || (now - f.at < FIRST_WAIT_MS * 3 && this.d.busy?.(acc)))) continue;
        this.set(acc, { first: undefined });
        if (spoke) continue;
        const { awen: _a, ...msg } = readyMsg(f.name, f.projects, this.d.models?.(acc) ?? 'unknown', this.d.shared?.(acc) ?? []);
        this.d.post(acc, msg);
      }
    }
  }
}
