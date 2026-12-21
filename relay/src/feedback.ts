// 反馈给 Awen开发者：Awen 本身出的毛病（不是用户项目的问题）有地方去，不再被当成用户的事项。
// 三个入口：设置 → 反馈问题（用户自己写）；交互稿预览器判定“预览器出错”时的【反馈给 Awen】；秘书 / 负责 AI 的 report_errand_issue 工具。
// 规则（docs/hardcoded-assumptions-audit.md 第三节）：
// - 只生成草稿，用户看到将发送的全部内容、自己点【发送】才发；卡片上显示的就是发出去的全部内容，没有藏着的字段；
// - 默认不带代码、对话原文、密钥、本机路径：发之前在服务器上统一脱敏（scrub），堆栈只留 Awen 自己文件的行；
// - 同一个问题（出错环节 + 错误类型）当天已经发过的只累加次数；每个账号每天最多发 FEEDBACK.perDay 条；
// - 发到哪里：存在这台服务器上，管理员在秘书聊天里看到（不带发送者的账号名）；服务器配了 FEEDBACK_URL 才另外转发过去（默认没配）。
// 开发 Awen 的账号（ownrepo.ts 的 isAwenDev）不用反馈：AI 照旧当大事告诉用户、开事项到 Awen 的项目里修。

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
  /** 存多少条（全服务器） */
  keep: 500,
};

export type FbWhere = 'secretary' | 'lead' | 'worker' | 'artifact' | 'agent' | 'app' | 'web' | 'other';
export const FB_WHERE: Record<FbWhere, string> = {
  secretary: 'Awen',
  lead: '事项负责 AI',
  worker: '工人',
  artifact: '交互稿预览',
  agent: '电脑端',
  app: '手机 App',
  web: '网页',
  other: '其他',
};
export const isFbWhere = (x: unknown): x is FbWhere => typeof x === 'string' && x in FB_WHERE;

/** 谁起草的：用户自己（设置页）/ 预览器 / 秘书 / 负责 AI */
export type FbSource = 'user' | 'viewer' | 'secretary' | 'lead';

export interface FbEnv {
  /** 服务器（网页）版本号 */
  server?: string;
  /** 这个账号的电脑端：版本 + 安装方式 + 系统，例如“2026.1209.3（安装包，Windows）” */
  agents?: string[];
  /** 用户这台设备：App 版本 / 浏览器 / 桌面版，系统类型 */
  client?: string;
}

export interface FbRec {
  id: string;
  acc: string;
  source: FbSource;
  where: FbWhere;
  summary: string;
  error?: string;
  env: FbEnv;
  fp: string;
  at: number;
  status: 'draft' | 'sent' | 'skipped';
  /** 发出后的编号，例如 FB-1209-3fa2 */
  code?: string;
  sentAt?: number;
  /** 同一个问题出现了几次（当天重复的只累加） */
  count: number;
  lastAt?: number;
  /** 转发到 FEEDBACK_URL 的结果 */
  forwarded?: 'ok' | 'failed';
}

/** 脱敏用到的、这个账号自己的名字（项目名、电脑名、账号名…）：出现就换成占位 */
export interface ScrubCtx {
  projects?: string[];
  machines?: string[];
  accounts?: string[];
}

const ERRAND_FILE = /(?:^|[\\/])((?:relay|agent|shared|desktop-app|android-app)[\\/](?:src|public|test)?[\\/]?[\w./\\-]+\.(?:ts|js|mjs|kt)|(?:artifact[\\/])?(?:guard|bridge|artifact|app|settings|feedback|native|board|rules|imgviewer)\.js)(?::(\d+))?/;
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

/** 堆栈：只留 Awen 自己文件的那几行（变成“at 文件:行”），别的帧整行删掉；不是堆栈的行原样留 */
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

/** 指纹：出错环节 + 错误类型（同一个问题当天发过的只累加次数） */
export const fbFingerprint = (where: FbWhere, error: string | undefined, summary: string) =>
  crypto.createHash('sha1').update(`${where}|${errKind(error, summary)}`).digest('hex').slice(0, 12);

const utc = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/** 卡片上显示、也就是发出去的全部内容（一字不差） */
export function fbText(r: Pick<FbRec, 'where' | 'summary' | 'error' | 'env' | 'at' | 'count'>, serverId: string): string {
  const env = r.env;
  const lines = [
    `现象：${r.summary}`,
    `环节：${FB_WHERE[r.where]}`,
    ...(r.error ? [`报错：${r.error}`] : []),
    `版本：${[env.server ? `服务器 ${env.server}` : '服务器 本地开发版', ...(env.agents?.length ? [`电脑端 ${env.agents.join('；')}`] : [])].join('；')}`,
    ...(env.client ? [`设备：${env.client}`] : []),
    `时间：${utc(r.at)}${r.count > 1 ? ` · 出现 ${r.count} 次` : ''}`,
    `服务器编号：${serverId}`,
  ];
  return lines.join('\n');
}

/** 检查、脱敏用户 / AI 给的内容，拼成一条草稿的字段 */
export function fbInput(a: Record<string, unknown>, ctx: ScrubCtx): { where: FbWhere; summary: string; error?: string } {
  const where: FbWhere = isFbWhere(a.where) ? a.where : 'other';
  const summary = scrub(String(a.summary ?? '').replace(/\s+/g, ' ').trim(), ctx).slice(0, FEEDBACK.summaryMax);
  if (!summary) throw new Error('summary 不能为空：一句话说出了什么毛病（不写用户项目的内容）');
  const rawErr = String(a.error ?? '').trim();
  const error = rawErr ? scrub(keepAwenFrames(rawErr), ctx).slice(0, FEEDBACK.errorMax).trim() : '';
  return { where, summary, ...(error ? { error } : {}) };
}

const sameDay = (a: number, b: number) => Math.abs(a - b) < 86400_000;

/** 反馈记录（全服务器一份，按账号区分；存盘） */
export class FeedbackStore {
  private file: string;
  private data: { serverId: string; items: FbRec[] };
  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'feedback.json');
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
  /** 这个账号的（新的在前） */
  list(acc: string, limit = 30): FbRec[] {
    return this.data.items.filter((x) => x.acc === acc && x.status !== 'skipped').slice(-limit).reverse();
  }
  /**
   * 起草：同一个问题当天已经发过的，不再起草，只给那条累加次数（dup）；同一个问题还有没处理的草稿，就用那份（刷新内容）。
   * 每天起草数有上限
   */
  draft(acc: string, src: FbSource, inp: { where: FbWhere; summary: string; error?: string }, env: FbEnv, now = Date.now()): { rec: FbRec; dup?: boolean } {
    const fp = fbFingerprint(inp.where, inp.error, inp.summary);
    const mine = this.data.items.filter((x) => x.acc === acc);
    const sent = mine.find((x) => x.fp === fp && x.status === 'sent' && sameDay(now, x.sentAt ?? x.at));
    if (sent) {
      sent.count++;
      sent.lastAt = now;
      this.save();
      return { rec: sent, dup: true };
    }
    const open = mine.find((x) => x.fp === fp && x.status === 'draft' && now - x.at < FEEDBACK.draftTtlMs);
    if (open) {
      Object.assign(open, { ...inp, env, at: now, source: src });
      if (!inp.error) delete open.error;
      this.save();
      return { rec: open };
    }
    if (mine.filter((x) => now - x.at < 86400_000).length >= FEEDBACK.draftsPerDay) throw new Error('今天起草的反馈太多了，明天再说');
    const rec: FbRec = { id: crypto.randomUUID(), acc, source: src, ...inp, env, fp, at: now, status: 'draft', count: 1 };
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
  mark(id: string, patch: Partial<Pick<FbRec, 'forwarded'>>) {
    const r = this.data.items.find((x) => x.id === id);
    if (!r) return;
    Object.assign(r, patch);
    this.save();
  }
}

/** 网页 / 秘书看到的一条（不带账号 id） */
export const fbView = (r: FbRec, serverId: string) => ({
  id: r.id,
  status: r.status,
  where: r.where,
  whereText: FB_WHERE[r.where],
  summary: r.summary,
  ...(r.code ? { code: r.code } : {}),
  at: r.at,
  ...(r.sentAt ? { sentAt: r.sentAt } : {}),
  count: r.count,
  text: fbText(r, serverId),
});

/** 转发到服务器配置的 FEEDBACK_URL（没配就不转）：只发卡片上那些内容 */
export async function fbForward(url: string, r: FbRec, serverId: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (!url) return false;
  const body = { code: r.code, where: r.where, summary: r.summary, error: r.error, env: r.env, at: new Date(r.at).toISOString(), count: r.count, serverId, text: fbText(r, serverId) };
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
