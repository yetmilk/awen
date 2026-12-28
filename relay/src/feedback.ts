// 反馈给 Awen 开发者：Awen 本身出的毛病（不是用户项目的问题）有地方去，不再被当成用户的事项。
// 入口：聊天消息操作栏【反馈】、报错卡片【一键反馈】、事项页/会话页 ⋯ 菜单、设置 › 更新与反馈、交互稿预览器、AI report_errand_issue。
// 规则（docs/hardcoded-assumptions-audit.md 第三节）：
// - 先起草脱敏预览，用户看到将发送的全部内容、自己点【发送】才发；没有藏着的字段；
// - 默认不带代码、密钥、本机路径、账号名、项目名、电脑名：发之前在服务器上统一脱敏（scrub），堆栈只留 Awen 自己文件的行；
// - 体验类就近反馈（带 kind / context）按具体现场区分，避免过粗去重吞掉不同问题；报错类自动反馈同天累加次数；
// - 发出后带编号落入管理员专属「反馈池」，支持一键转事项、修好后按编号匿名回告原反馈用户；配了 FEEDBACK_URL 才另外转发。
// 开发 Awen 的账号（ownrepo.ts 的 isAwenDev）不用 AI 起草反馈：AI 照旧当大事告诉用户、开事项到 Awen 的项目里修。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const FEEDBACK = {
  /** 每个账号每天最多发几条 */
  perDay: 5,
  /** 每个账号每天最多起草几条（AI 起草的也算，防止刷屏） */
  draftsPerDay: 12,
  /** 草稿多久不点就过期 */
  draftTtlMs: 7 * 86400_000,
  summaryMax: 300,
  errorMax: 800,
  /** 单条上下文消息最大长度 */
  ctxMsgMax: 240,
  /** 最近对话最多附几条 */
  ctxRecentMax: 5,
  /** 最多附几张截图 */
  imagesMax: 3,
  /** 单张截图上限（5MB） */
  imageBytesMax: 5 * 1024 * 1024,
  /** 回告说明最大字数 */
  replyMax: 300,
  /** 存多少条（全服务器） */
  keep: 500,
};

export type FbWhere = 'secretary' | 'lead' | 'worker' | 'artifact' | 'agent' | 'app' | 'web' | 'other';
export const FB_WHERE: Record<FbWhere, string> = {
  secretary: 'Awen',
  lead: '事项',
  worker: '事项处理',
  artifact: '交互稿预览',
  agent: '电脑端',
  app: '手机 App',
  web: '网页',
  other: '其他',
};
export const isFbWhere = (x: unknown): x is FbWhere => typeof x === 'string' && x in FB_WHERE;

export type FbKind = 'unsolved' | 'misunderstood' | 'stuck' | 'wrong' | 'ui' | 'bug';
export const FB_KIND: Record<FbKind, string> = {
  unsolved: '没解决',
  misunderstood: '没听懂',
  stuck: '报错卡住',
  wrong: '答偏了',
  ui: '界面不好用',
  bug: '功能异常',
};
export const isFbKind = (x: unknown): x is FbKind => typeof x === 'string' && x in FB_KIND;

export type FbPoolStatus = 'open' | 'triaged' | 'resolved';

/** 谁起草的：用户自己（设置页/就近一键反馈）/ 预览器 / 秘书 / 负责 AI */
export type FbSource = 'user' | 'quick' | 'viewer' | 'secretary' | 'lead';

export interface FbEnv {
  /** 服务器（网页）版本号 */
  server?: string;
  /** 这个账号的电脑端：版本 + 安装方式 + 系统，例如“2026.1209.3（安装包，Windows）” */
  agents?: string[];
  /** 用户这台设备：App 版本 / 浏览器 / 桌面版，系统类型 */
  client?: string;
}

export interface FbContext {
  targetSeq?: number;
  targetRole?: string;
  targetText?: string;
  recent?: { role: string; text: string }[];
  taskNo?: number;
  taskStatus?: string;
  toolError?: string;
  route?: string;
}

export interface FbImage {
  name: string;
  mime: string;
  size: number;
  blob: string;
}

export interface FbRec {
  id: string;
  acc: string;
  source: FbSource;
  where: FbWhere;
  kind?: FbKind;
  summary: string;
  error?: string;
  context?: FbContext;
  images?: FbImage[];
  env: FbEnv;
  fp: string;
  at: number;
  status: 'draft' | 'sent' | 'skipped';
  /** 发出后的编号，例如 FB-1209-3fa2 */
  code?: string;
  sentAt?: number;
  /** 管理员反馈池处理状态 */
  poolStatus?: FbPoolStatus;
  linkedTaskId?: string;
  linkedTaskNo?: number;
  linkedTaskTitle?: string;
  resolvedAt?: number;
  replyNote?: string;
  /** 同一个问题出现了几次（当天重复的只累加） */
  count: number;
  lastAt?: number;
  /** 转发到 FEEDBACK_URL 的结果 */
  forwarded?: 'ok' | 'failed';
  /** 管理员点头过的回告（feedbackreply.ts）：哪个账号、什么时候、点的那张卡上写的话 */
  replyOk?: { acc: string; at: number; card: string };
}

/** 脱敏用到的、这个账号自己的名字（项目名、电脑名、账号名…）：出现就换成占位 */
export interface ScrubCtx {
  projects?: string[];
  machines?: string[];
  accounts?: string[];
}

const ERRAND_FILE = /(?:^|[\\/])((?:relay|agent|shared|desktop-app|android-app)[\\/](?:src|public|test)?[\\/]?[\w./\\-]+\.(?:ts|js|mjs|kt)|(?:artifact[\\/])?(?:guard|bridge|artifact|app|settings|feedback|feedback-quick|native|board|rules|imgviewer|quote|inbox)\.js)(?::(\d+))?/;
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 统一脱敏（发出去之前在服务器上过一遍；用户在卡片上看到的就是脱敏后的）：
 * 本机路径（Awen 自己的文件只留相对路径）、网址、邮箱、IP、密钥 / token / 长串十六进制和 Base64、项目名 / 电脑名 / 账号名
 */
export function scrub(text: string, ctx: ScrubCtx = {}): string {
  let s = String(text ?? '');
  // 密钥：常见前缀、Bearer、key=value
  s = s.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '<已隐藏>');
  s = s.replace(/\b(?:ghp|gho|ghs|ghu|github_pat|xox[abpr]|glpat)[-_][A-Za-z0-9_-]{8,}/g, '<已隐藏>');
  s = s.replace(/\bAKIA[0-9A-Z]{12,}/g, '<已隐藏>');
  s = s.replace(/\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <已隐藏>');
  s = s.replace(/\b([\w-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|auth|cookie|session)[\w-]*)\s*[=:]\s*("[^"]*"|'[^']*'|[^\s,;&]+)/gi, '$1=<已隐藏>');
  // 网址：只留 Awen 自己的路径（/api/…、/artifact/…），不留主机
  s = s.replace(/\b(?:https?|wss?):\/\/[^\s"'<>）)]+/gi, (u) => {
    const m = /^(?:https?|wss?):\/\/[^/\s]+(\/(?:api|artifact|a|apk|desktop)\/[^\s?#]*)?/i.exec(u);
    return m?.[1] ? `<服务器>${m[1].replace(/[0-9a-f]{16,}/gi, '<id>')}` : '<网址>';
  });
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<邮箱>');
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<IP>');
  // 本机路径：Awen 自己的文件留相对路径（relay/src/server.ts:123），别的整段换掉
  s = s.replace(/(?<![\w>.])(?:[A-Za-z]:\\|\\\\|~[\\/]|\/)(?:[^\s"'`<>|:*?()（）]+[\\/])+[^\s"'`<>|:*?()（）,，;；]*(?::\d+(?::\d+)?)?/g, (p) => {
    const m = ERRAND_FILE.exec(p);
    return m ? `${m[1].replace(/\\/g, '/')}${m[2] ? `:${m[2]}` : ''}` : '<路径>';
  });
  // 长串十六进制（提交号、哈希、id）和 Base64
  s = s.replace(/\b[0-9a-f]{24,}\b/gi, '<已隐藏>');
  s = s.replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, (x) => (/[0-9]/.test(x) && /[A-Za-z]/.test(x) ? '<已隐藏>' : x));
  // 这个账号自己的名字
  const names: [string[] | undefined, string][] = [
    [ctx.projects, '<项目>'],
    [ctx.machines, '<电脑>'],
    [ctx.accounts, '<账号>'],
  ];
  for (const [list, ph] of names)
    for (const n of [...new Set((list ?? []).map((x) => String(x ?? '').trim()).filter((x) => x.length >= 2))].sort((a, b) => b.length - a.length))
      s = s.replace(new RegExp(escRe(n), 'gi'), ph);
  return s;
}

/** 堆栈：只留 Awen 自己文件的帧（变成“at 文件:行”），别的帧整行删掉；不是堆栈的行原样留 */
export function keepAwenFrames(err: string): string {
  const out: string[] = [];
  for (const line of String(err ?? '').split(/\r?\n/)) {
    const frame = /^\s*at\s|^\s*[\w$.<>]*@\S+:\d+/.test(line);
    if (!frame) {
      out.push(line);
      continue;
    }
    const m = ERRAND_FILE.exec(line);
    if (m) out.push(`  at ${m[1].replace(/\\/g, '/')}${m[2] ? `:${m[2]}` : ''}`);
  }
  return out.join('\n').trim();
}

/** 错误类型：报错文字开头的 XxxError / 关键词；没有就用现象的前几个字（去掉数字） */
export function errKind(error: string | undefined, summary: string): string {
  const m = /\b([A-Z][A-Za-z]*(?:Error|Exception))\b/.exec(error ?? '');
  if (m) return m[1];
  const base = (error || summary).replace(/<[^>]+>/g, '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  return base.slice(0, 24);
}

/**
 * 指纹：
 * - 自动报错 / 传统路径（无 kind 且无 context）：沿用“出错环节 + 错误类型”做当天去重累加；
 * - 就近一键反馈（带 kind 或 context）：加入分类 + 目标消息序号 + 完整现象摘要，避免不同体验问题被过粗去重吞掉。
 */
export function fbFingerprint(where: FbWhere, error: string | undefined, summary: string, opts?: { kind?: FbKind; context?: FbContext; source?: FbSource }): string {
  if (opts?.kind || opts?.context || opts?.source === 'quick') {
    const key = [
      'q',
      where,
      opts?.kind ?? '',
      opts?.context?.targetSeq != null ? `#${opts.context.targetSeq}` : '',
      opts?.context?.taskNo != null ? `t${opts.context.taskNo}` : '',
      summary.trim().toLowerCase(),
      (error ?? opts?.context?.toolError ?? '').slice(0, 120),
    ].join('|');
    return crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
  }
  return crypto.createHash('sha1').update(`${where}|${errKind(error, summary)}`).digest('hex').slice(0, 12);
}

const utc = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const ROLE_LABEL: Record<string, string> = { user: '用户', awen: 'Awen', worker: 'Awen', system: '系统' };
const cleanRole = (r: unknown) => ROLE_LABEL[String(r ?? '').trim()] ?? '消息';

/** 脱敏路由：只保留页面类型，去掉会话/事项原始 UUID */
function scrubRoute(raw: unknown): string {
  const s = String(raw ?? '').trim().slice(0, 80);
  if (!s) return '';
  return s.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, '<id>').replace(/\/[0-9a-f]{12,}/gi, '/<id>');
}

/** 卡片上显示、也就是发出去的全部内容（一字不差） */
export function fbText(r: Pick<FbRec, 'where' | 'kind' | 'summary' | 'error' | 'context' | 'images' | 'env' | 'at' | 'count'>, serverId: string): string {
  const env = r.env;
  const ctx = r.context;
  const lines = [
    `现象：${r.summary}`,
    ...(r.kind ? [`分类：${FB_KIND[r.kind]}`] : []),
    `环节：${FB_WHERE[r.where]}`,
  ];
  if (ctx?.targetText) {
    lines.push(`当前消息（${ctx.targetRole || '消息'}${ctx.targetSeq ? ` #${ctx.targetSeq}` : ''}）：${ctx.targetText}`);
  }
  if (ctx?.recent?.length) {
    lines.push(`最近对话（${ctx.recent.length} 条已脱敏）：\n${ctx.recent.map((m) => `  ${m.role}：${m.text}`).join('\n')}`);
  }
  if (ctx?.taskNo) {
    lines.push(`关联事项：#${ctx.taskNo}${ctx.taskStatus ? `（状态：${ctx.taskStatus}）` : ''}`);
  }
  const errOut = r.error || ctx?.toolError;
  if (errOut) lines.push(`报错：${errOut}`);
  if (ctx?.route) lines.push(`页面：${ctx.route}`);
  if (r.images?.length) lines.push(`附件截图：${r.images.length} 张`);
  lines.push(`版本：${[env.server ? `服务器 ${env.server}` : '服务器 本地开发版', ...(env.agents?.length ? [`电脑端 ${env.agents.join('；')}`] : [])].join('；')}`);
  if (env.client) lines.push(`设备：${env.client}`);
  lines.push(`时间：${utc(r.at)}${r.count > 1 ? ` · 出现 ${r.count} 次` : ''}`);
  lines.push(`服务器编号：${serverId}`);
  return lines.join('\n');
}

export interface FbParsedInput {
  where: FbWhere;
  kind?: FbKind;
  summary: string;
  error?: string;
  context?: FbContext;
}

/** 检查、脱敏用户 / AI 给的内容，拼成一条草稿的字段 */
export function fbInput(a: Record<string, unknown>, ctx: ScrubCtx): FbParsedInput {
  const where: FbWhere = isFbWhere(a.where) ? a.where : 'other';
  const kind: FbKind | undefined = isFbKind(a.kind) ? a.kind : undefined;
  let context: FbContext | undefined;
  if (a.context && typeof a.context === 'object') {
    const raw = a.context as Record<string, unknown>;
    const c: FbContext = {};
    if (typeof raw.targetSeq === 'number' && Number.isFinite(raw.targetSeq) && raw.targetSeq > 0) c.targetSeq = Math.floor(raw.targetSeq);
    if (raw.targetRole) c.targetRole = cleanRole(raw.targetRole);
    if (typeof raw.targetText === 'string' && raw.targetText.trim()) {
      c.targetText = scrub(raw.targetText.replace(/\s+/g, ' ').trim(), ctx).slice(0, FEEDBACK.ctxMsgMax);
    }
    if (Array.isArray(raw.recent)) {
      const recent = raw.recent
        .slice(-FEEDBACK.ctxRecentMax)
        .map((m) => {
          const item = (m ?? {}) as Record<string, unknown>;
          const text = scrub(String(item.text ?? '').replace(/\s+/g, ' ').trim(), ctx).slice(0, FEEDBACK.ctxMsgMax);
          return text ? { role: cleanRole(item.role), text } : null;
        })
        .filter((x): x is { role: string; text: string } => !!x);
      if (recent.length) c.recent = recent;
    }
    if (typeof raw.taskNo === 'number' && Number.isFinite(raw.taskNo) && raw.taskNo > 0) c.taskNo = Math.floor(raw.taskNo);
    if (typeof raw.taskStatus === 'string' && raw.taskStatus.trim()) {
      c.taskStatus = scrub(raw.taskStatus.replace(/\s+/g, ' ').trim(), ctx).slice(0, 40);
    }
    if (typeof raw.toolError === 'string' && raw.toolError.trim()) {
      const te = scrub(keepAwenFrames(raw.toolError.trim()), ctx).slice(0, FEEDBACK.errorMax).trim();
      if (te) c.toolError = te;
    }
    const rt = scrubRoute(raw.route);
    if (rt) c.route = rt;
    if (Object.keys(c).length) context = c;
  }

  let summary = scrub(String(a.summary ?? '').replace(/\s+/g, ' ').trim(), ctx).slice(0, FEEDBACK.summaryMax);
  // 一键反馈：选了分类或带了现场时，不强迫用户必须手打说明
  if (!summary && (kind || context?.targetText || context?.toolError)) {
    const label = kind ? FB_KIND[kind] : '问题反馈';
    const hint = context?.targetText ? `（${context.targetText.slice(0, 40)}）` : context?.toolError ? `（${context.toolError.split('\n')[0].slice(0, 40)}）` : '';
    summary = `${label}${hint}`.slice(0, FEEDBACK.summaryMax);
  }
  if (!summary) throw new Error('summary 不能为空：一句话说出了什么毛病（不写用户项目的内容）');

  const rawErr = String(a.error ?? '').trim();
  const error = rawErr ? scrub(keepAwenFrames(rawErr), ctx).slice(0, FEEDBACK.errorMax).trim() : '';
  return {
    where,
    ...(kind ? { kind } : {}),
    summary,
    ...(error ? { error } : {}),
    ...(context ? { context } : {}),
  };
}

const sameDay = (a: number, b: number) => Math.abs(a - b) < 86400_000;
const safeImgName = (name: string) => (String(name ?? '').split(/[\\/]/).pop() || 'shot.png').replace(/[^\w.-]+/g, '_').slice(-60) || 'shot.png';

/** 反馈记录（全服务器一份，按账号区分；存盘） */
export class FeedbackStore {
  private file: string;
  private imgDir: string;
  private data: { serverId: string; items: FbRec[] };
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'feedback.json');
    this.imgDir = path.join(dataDir, 'feedback-files');
    let d: { serverId?: string; items?: FbRec[] } = {};
    try {
      d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {}
    // 匿名的服务器编号：随机生成，不含域名
    this.data = { serverId: typeof d.serverId === 'string' && d.serverId ? d.serverId : `srv-${crypto.randomBytes(4).toString('hex')}`, items: Array.isArray(d.items) ? d.items : [] };
    if (!d.serverId) this.save();
  }
  get serverId() {
    return this.data.serverId;
  }
  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      this.data.items = this.data.items.slice(-FEEDBACK.keep);
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 1), { mode: 0o600 });
      fs.renameSync(this.file + '.tmp', this.file);
    } catch (err) {
      console.error('[feedback] 保存失败', err);
    }
  }
  get(acc: string, id: string): FbRec | undefined {
    return this.data.items.find((x) => x.acc === acc && x.id === id);
  }
  getById(id: string): FbRec | undefined {
    return this.data.items.find((x) => x.id === id);
  }
  /** 这个账号的（新的在前） */
  list(acc: string, limit = 30): FbRec[] {
    return this.data.items.filter((x) => x.acc === acc && x.status !== 'skipped').slice(-limit).reverse();
  }
  /** 管理员反馈池：全服务器已发出的（新的在前） */
  listSent(status?: string, limit = 100): FbRec[] {
    const sent = this.data.items.filter((x) => x.status === 'sent');
    const filtered = status && status !== 'all' ? sent.filter((x) => (x.poolStatus ?? 'open') === status) : sent;
    return filtered.slice(-limit).reverse();
  }
  counts(): { all: number; open: number; triaged: number; resolved: number } {
    const sent = this.data.items.filter((x) => x.status === 'sent');
    let open = 0, triaged = 0, resolved = 0;
    for (const x of sent) {
      const st = x.poolStatus ?? 'open';
      if (st === 'triaged') triaged++;
      else if (st === 'resolved') resolved++;
      else open++;
    }
    return { all: sent.length, open, triaged, resolved };
  }
  /** 按编号找已发出的（不分大小写） */
  byCode(code: string): FbRec[] {
    const c = code.trim().toLowerCase();
    return this.data.items.filter((x) => x.status === 'sent' && x.code?.toLowerCase() === c);
  }
  /** 点过头、还没回告的 */
  replyOks(acc: string): FbRec[] {
    return this.data.items.filter((x) => x.status === 'sent' && x.poolStatus !== 'resolved' && x.replyOk?.acc === acc);
  }
  byLinkedTask(taskId: string): FbRec[] {
    return this.data.items.filter((x) => x.status === 'sent' && x.linkedTaskId === taskId);
  }
  /** 保存草稿附带的截图（只接受 image/*） */
  saveImages(recId: string, files: { name: string; mime: string; data: Buffer }[]): FbImage[] {
    if (!files.length) return [];
    if (files.length > FEEDBACK.imagesMax) throw new Error(`最多附 ${FEEDBACK.imagesMax} 张截图`);
    fs.mkdirSync(this.imgDir, { recursive: true, mode: 0o700 });
    const out: FbImage[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (!/^image\/(png|jpeg|jpg|webp|gif)$/i.test(f.mime)) throw new Error('只支持 PNG / JPG / WebP / GIF 图片');
      if (!f.data.length || f.data.length > FEEDBACK.imageBytesMax) throw new Error('单张截图不能超过 5MB');
      const name = safeImgName(f.name);
      const blob = `${recId}-${i}-${crypto.randomBytes(4).toString('hex')}-${name}`;
      fs.writeFileSync(path.join(this.imgDir, blob), f.data, { mode: 0o600 });
      out.push({ name, mime: f.mime, size: f.data.length, blob });
    }
    return out;
  }
  imagePath(blob: string): string {
    return path.join(this.imgDir, path.basename(blob));
  }
  /**
   * 起草：同一个问题当天已经发过的，不再起草，只给那条累加次数（dup）；同一个问题还有没处理的草稿，就用那份（刷新内容）。
   * 每天起草数有上限
   */
  draft(
    acc: string,
    src: FbSource,
    inp: FbParsedInput,
    env: FbEnv,
    now = Date.now(),
    images?: { name: string; mime: string; data: Buffer }[],
    reuseDraftId?: string,
  ): { rec: FbRec; dup?: boolean } {
    const fp = fbFingerprint(inp.where, inp.error, inp.summary, { kind: inp.kind, context: inp.context, source: src });
    const mine = this.data.items.filter((x) => x.acc === acc);
    // 传统/报错类去重；用户主动编辑已有草稿时直接刷新那条草稿
    const sent = src === 'quick' ? undefined : mine.find((x) => x.fp === fp && x.status === 'sent' && sameDay(now, x.sentAt ?? x.at));
    if (sent) {
      sent.count++;
      sent.lastAt = now;
      this.save();
      return { rec: sent, dup: true };
    }
    const open =
      (reuseDraftId ? mine.find((x) => x.id === reuseDraftId && x.status === 'draft') : undefined) ??
      mine.find((x) => x.fp === fp && x.status === 'draft' && now - x.at < FEEDBACK.draftTtlMs);
    if (open) {
      Object.assign(open, { ...inp, env, at: now, source: src, fp });
      if (!inp.error) delete open.error;
      if (!inp.kind) delete open.kind;
      if (!inp.context) delete open.context;
      if (images) {
        if (images.length) open.images = this.saveImages(open.id, images);
        else delete open.images;
      }
      this.save();
      return { rec: open };
    }
    if (mine.filter((x) => now - x.at < 86400_000).length >= FEEDBACK.draftsPerDay) throw new Error('今天起草的反馈太多了，明天再说');
    const id = crypto.randomUUID();
    const savedImgs = images?.length ? this.saveImages(id, images) : undefined;
    const rec: FbRec = {
      id,
      acc,
      source: src,
      ...inp,
      ...(savedImgs ? { images: savedImgs } : {}),
      env,
      fp,
      at: now,
      status: 'draft',
      count: 1,
    };
    this.data.items.push(rec);
    this.save();
    return { rec };
  }
  /** 今天已经发了几条（每天上限用） */
  sentToday(acc: string, now = Date.now()): number {
    return this.data.items.filter((x) => x.acc === acc && x.status === 'sent' && now - (x.sentAt ?? 0) < 86400_000).length;
  }
  /** 发送（用户点了【发送】）：编号；超上限、草稿过期、已经处理过的报错 */
  send(acc: string, id: string, now = Date.now()): FbRec {
    const r = this.get(acc, id);
    if (!r) throw new Error('这份反馈找不到了');
    if (r.status === 'sent') throw new Error(`已经发过了（编号 ${r.code}）`);
    if (r.status === 'skipped') throw new Error('这份反馈已经选了不发');
    if (now - r.at > FEEDBACK.draftTtlMs) throw new Error('这份草稿已过期（超过 7 天），需要的话重新写一份');
    if (this.sentToday(acc, now) >= FEEDBACK.perDay) throw new Error(`今天已经发了 ${FEEDBACK.perDay} 条反馈（每天上限），明天再发`);
    r.status = 'sent';
    r.poolStatus = 'open';
    r.sentAt = now;
    const d = new Date(now);
    r.code = `FB-${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}-${crypto.randomBytes(2).toString('hex')}`;
    this.save();
    return r;
  }
  skip(acc: string, id: string): FbRec {
    const r = this.get(acc, id);
    if (!r) throw new Error('这份反馈找不到了');
    if (r.status === 'sent') throw new Error(`已经发过了（编号 ${r.code}）`);
    r.status = 'skipped';
    this.save();
    return r;
  }
  triage(id: string, task: { id: string; no?: number; title: string }): FbRec {
    const r = this.getById(id);
    if (!r || r.status !== 'sent') throw new Error('这条反馈不存在或尚未发出');
    r.linkedTaskId = task.id;
    if (task.no != null) r.linkedTaskNo = task.no;
    r.linkedTaskTitle = task.title;
    if ((r.poolStatus ?? 'open') === 'open') r.poolStatus = 'triaged';
    this.save();
    return r;
  }
  resolve(id: string, replyNote: string, now = Date.now()): FbRec {
    const r = this.getById(id);
    if (!r || r.status !== 'sent') throw new Error('这条反馈不存在或尚未发出');
    r.poolStatus = 'resolved';
    r.resolvedAt = now;
    r.replyNote = String(replyNote ?? '').replace(/\s+/g, ' ').trim().slice(0, FEEDBACK.replyMax) || '已根据你附带的脱敏现场完成修复。';
    this.save();
    return r;
  }
  mark(id: string, patch: Partial<Pick<FbRec, 'forwarded' | 'replyOk'>>) {
    const r = this.data.items.find((x) => x.id === id);
    if (!r) return;
    Object.assign(r, patch);
    this.save();
  }
}

const imgViews = (r: FbRec) => (r.images ?? []).map((img, idx) => ({ idx, name: img.name, mime: img.mime, size: img.size }));

/** 网页 / 秘书看到的一条（不带账号 id） */
export const fbView = (r: FbRec, serverId: string) => ({
  id: r.id,
  status: r.status,
  poolStatus: r.status === 'sent' ? (r.poolStatus ?? 'open') : undefined,
  where: r.where,
  whereText: FB_WHERE[r.where],
  ...(r.kind ? { kind: r.kind, kindText: FB_KIND[r.kind] } : {}),
  summary: r.summary,
  ...(r.code ? { code: r.code } : {}),
  at: r.at,
  ...(r.sentAt ? { sentAt: r.sentAt } : {}),
  ...(r.linkedTaskId ? { linkedTaskId: r.linkedTaskId } : {}),
  ...(r.linkedTaskNo != null ? { linkedTaskNo: r.linkedTaskNo } : {}),
  ...(r.linkedTaskTitle ? { linkedTaskTitle: r.linkedTaskTitle } : {}),
  ...(r.resolvedAt ? { resolvedAt: r.resolvedAt } : {}),
  ...(r.replyNote ? { replyNote: r.replyNote } : {}),
  ...(r.images?.length ? { images: imgViews(r) } : {}),
  count: r.count,
  text: fbText(r, serverId),
});

/** 转发到服务器配置的 FEEDBACK_URL（没配就不转）：只发卡片上那些内容 */
export async function fbForward(url: string, r: FbRec, serverId: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!url) return false;
  const body = { code: r.code, where: r.where, kind: r.kind, summary: r.summary, error: r.error, context: r.context, env: r.env, at: new Date(r.at).toISOString(), count: r.count, serverId, text: fbText(r, serverId) };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 机器的安装方式 + 系统 → 一行（不带电脑名） */
export function agentLine(m: { version?: { pkg?: string; commit?: string }; release?: string; managed?: string }): string {
  const os = m.managed === 'launchd' ? 'macOS' : m.managed === 'windows' || m.managed === 'windows-old' ? 'Windows' : '';
  const v = m.version?.pkg ? `${m.version.pkg}（安装包${os ? `，${os}` : ''}）` : `${m.release ?? (m.version?.commit ? `源码 ${m.version.commit.slice(0, 7)}` : '版本未知')}（源码${os ? `，${os}` : ''}）`;
  return v;
}

/** 网页报上来的设备信息：只留短的、白名单字符（不信任内容） */
export const clientLine = (x: unknown) => String(x ?? '').replace(/[^\w .()（）/\-·，,:一-龥]/g, '').slice(0, 80).trim();
