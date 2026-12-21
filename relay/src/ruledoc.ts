import fs from 'node:fs';
import path from 'node:path';
// 你的规矩：一份你能直接读、直接改的短文，存在背景笔记里（memory.text：设置页可编辑、每次保存留版本、能恢复）。
// 写法：最前面（或“# 通用”下面）是通用的；“# 项目：errand”下面是这个项目的。项目里写一行“默认终点：上线”决定事项默认的终点。
// Awen（秘书）每轮都带着整份；执行会话只带通用 + 本项目那一节，内容变了才重新带（见 server.ts dispatch）。
import crypto from 'node:crypto';
import type { Endpoint } from '../../shared/protocol';

export interface RuleDocSections {
  general: string;
  /** “# 关于你”：Awen 对你这个人的了解（只给 Awen 自己看，不给执行 AI） */
  about: string;
  projects: { name: string; text: string }[];
}

const HEAD = /^#{1,3}\s*(.+?)\s*$/;
const PROJECT = /^项目\s*[:：]?\s*(.+)$/;
const ABOUT = /^关于你\s*$/;

/** “# 关于你”那一节（只给 Awen 自己看） */
export const aboutSection = (doc: string) => sections(doc).about;

export function sections(doc: string): RuleDocSections {
  const general: string[] = [];
  const about: string[] = [];
  const projects: { name: string; lines: string[] }[] = [];
  let cur: string[] = general;
  for (const line of String(doc ?? '').split('\n')) {
    const h = HEAD.exec(line);
    if (h) {
      const p = PROJECT.exec(h[1]);
      if (p) {
        const name = p[1].trim();
        const hit = projects.find(x => same(x.name, name));
        cur = hit ? hit.lines : (projects.push({ name, lines: [] }), projects.at(-1)!.lines);
        continue;
      }
      if (/^通用/.test(h[1])) { cur = general; continue; }
      if (ABOUT.test(h[1])) { cur = about; continue; }
      // 我的规矩 / 其他标题：标题本身不算内容，归到当前节
      if (cur === general && !general.some(l => l.trim())) continue;
    }
    cur.push(line);
  }
  return {
    general: general.join('\n').trim(),
    about: about.join('\n').trim(),
    projects: projects.map(p => ({ name: p.name, text: p.lines.join('\n').trim() })),
  };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** 项目那一节（按项目名，不分大小写；Awen 的仓库叫 errand，两个名字都认） */
export function projectSection(doc: string, project?: string, aliases: string[] = []) {
  if (!project) return '';
  const names = [project, ...aliases];
  // 同一个项目可能写在几节里（几台电脑上文件夹名不同、组名后来变了）：按文档顺序合起来，后写的“默认终点”算数
  return sections(doc).projects.filter(p => names.some(n => same(p.name, n))).map(p => p.text).filter(Boolean).join('\n');
}

export const ENDPOINT_TEXT: Record<Endpoint, string> = {
  deploy: '合进主分支、部署上线、线上核对通过',
  main: '合进主分支并推送',
  self: '按项目自己的规矩交付（如提 MR、走发版平台），做完核对',
  local: '只在本地做完、测试通过，不提交不推送',
};

const NARROW: Endpoint[] = ['local', 'self', 'main', 'deploy'];

/**
 * 用户在规矩里写的“默认终点：…”，或执行会话报上来的一句终点说明，归到四种终点之一。
 * 先去掉否定的半句（“先别上线”“不部署”“不提交”），再取提到的最窄的那个：拿不准时宁可少做，不多发布。
 */
export function parseEndpoint(text: string | undefined): Endpoint | undefined {
  let s = String(text ?? '').trim();
  if (!s) return;
  const neg = /(?:先?别|不要?|先不|暂不|无需|不用)\s*(?:上线|部署|发布|deploy|合进主分支|合并|推送|提交)/gi;
  const negated = s.match(neg) ?? [];
  s = s.replace(neg, ' ');
  const hits: Endpoint[] = [];
  if (/本地|只改不提/.test(s) || negated.some(n => /提交|推送/.test(n))) hits.push('local');
  if (/\bMR\b|合并请求|merge request|\bPR\b|拉取请求|发版平台|项目.{0,4}规矩|自己的流程/i.test(s)) hits.push('self');
  if (/主分支|\bmain\b|master|合进|合并|推送/i.test(s) || negated.some(n => /上线|部署|发布|deploy/i.test(n))) hits.push('main');
  if (/上线|部署|发布|deploy/i.test(s)) hits.push('deploy');
  return hits.length ? NARROW.find(e => hits.includes(e)) : 'self';
}

/** 两个终点里更窄的 */
export function narrower(a: Endpoint, b: Endpoint): Endpoint {
  return NARROW.indexOf(a) <= NARROW.indexOf(b) ? a : b;
}

/** 规矩里写的最后一行“默认终点：…”（后写的算数） */
function lastDefault(text: string) {
  const all = [...text.matchAll(/默认终点\s*[:：]\s*(.+)/g)];
  return all.at(-1)?.[1];
}

/** 项目默认终点：本项目一节写了按它，没写看通用一节；都没写时 Awen 自己的仓库默认上线，其他项目按项目自己的规矩 */
export function defaultEndpoint(doc: string, project: string | undefined, errand: boolean, aliases: string[] = []): Endpoint {
  const line = lastDefault(projectSection(doc, project, aliases)) ?? lastDefault(sections(doc).general);
  return parseEndpoint(line) ?? (errand ? 'deploy' : 'self');
}

/** 带给执行会话的那一份：通用 + 本项目；没写任何东西时为空 */
export function workerDoc(doc: string, project?: string, aliases: string[] = [], max = 4000) {
  const s = sections(doc);
  const proj = projectSection(doc, project, aliases);
  const parts = [s.general && '通用：\n' + s.general, proj && `项目 ${project}：\n` + proj].filter(Boolean);
  return parts.join('\n\n').slice(0, max);
}

export const docKey = (text: string) => text ? crypto.createHash('sha1').update(text).digest('hex').slice(0, 12) : '';

/** 记一条规矩：加到通用或某个项目那一节的末尾（没有这一节就新建），其余原样不动 */
export function appendRule(doc: string, rule: string, project?: string, aliases: string[] = []): string {
  const line = '- ' + rule.trim().replace(/^[-*]\s*/, '').replace(/\n+/g, ' ');
  const lines = String(doc ?? '').replace(/\s+$/, '').split('\n');
  if (lines.length === 1 && !lines[0]) lines.length = 0;
  const heads = lines.flatMap((l, i) => {
    const h = HEAD.exec(l);
    if (!h) return [];
    const p = PROJECT.exec(h[1]);
    return [{ i, project: p ? p[1].trim() : undefined, general: !p && /^通用/.test(h[1]), about: !p && ABOUT.test(h[1]) }];
  });
  const nextSection = (from: number) => heads.find(x => x.i > from && (x.project || x.general || x.about))?.i ?? lines.length;
  let start: number, end: number;
  if (project) {
    // 已经有这个项目（或它的别名）的一节就写进去，不另开一节
    const h = heads.find(x => x.project && same(x.project, project)) ?? heads.find(x => x.project && aliases.some(a => same(x.project!, a)));
    if (!h) return [...lines, ...(lines.length ? [''] : []), `# 项目：${project}`, line].join('\n') + '\n';
    start = h.i + 1;
    end = nextSection(h.i);
  } else {
    const g = heads.find(x => x.general);
    if (g) { start = g.i + 1; end = nextSection(g.i); }
    else { start = 0; end = heads.find(x => x.project)?.i ?? lines.length; }
  }
  let at = end;
  while (at > start && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, line);
  return lines.join('\n') + '\n';
}

/** 第一次启用短文时，从你确认过的偏好生成一版（之后都由你改） */
export function seedFromPrefs(prefs: { text: string; status: string; projectName?: string }[]): string {
  if (!prefs.some(p => p.status === 'confirmed' && p.text.trim())) return '';
  const ok = prefs.filter(p => p.status === 'confirmed' && p.text.trim());
  const general = ok.filter(p => !p.projectName).map(p => '- ' + p.text.trim());
  const byProject = new Map<string, string[]>();
  for (const p of ok) if (p.projectName) byProject.set(p.projectName, [...(byProject.get(p.projectName) ?? []), '- ' + p.text.trim()]);
  return ['# 通用', ...general, ...[...byProject].flatMap(([name, rows]) => ['', `# 项目：${name}`, ...rows])].join('\n') + '\n';
}

/** 你在事项里说的“记住……”：global 表示所有项目都适用 */
export function rememberCommand(text: string): { text: string; global: boolean } | undefined {
  const m = /^\s*(?:请|帮我)?(?:记住|记下来?)[：:，,\s]*([^\n]{2,120})$/.exec(String(text ?? '').trim());
  if (!m) return;
  let rule = m[1].trim().replace(/[。.]$/, '');
  // 里面带着要现在去办的事（“记住：bug 是 X，帮我修一下”）：不是规矩，照常交给执行会话
  if (/帮我|帮忙|修一下|改一下|处理一下|看一下|然后|顺便/.test(rule)) return;
  const global = /(?:所有|全部|每个)项目|通用|都这样/.test(rule);
  rule = rule.replace(/[，,]?\s*(?:所有|全部|每个)项目都(?:这样|适用)?$/, '').replace(/[，,]?\s*(?:这个项目|本项目)(?:都这样)?$/, '').trim();
  return rule ? { text: rule, global } : undefined;
}

/**
 * 启动时：这个账号的“我的规矩”还是空的，就先放一份起始稿——
 * 有人工整理好的 data/ruledoc-seed/<账号>.md 就用它，没有就用以前确认过的通用偏好（项目偏好只有项目 id，不搬）。
 * 只在空的时候放，之后完全由用户自己改。
 */
export function startingDoc(dataDir: string, acc: string, prefs: { text: string; status: string; projectId?: string }[]): string {
  try {
    const seed = fs.readFileSync(path.join(dataDir, 'ruledoc-seed', `${acc}.md`), 'utf8').trim();
    if (seed) return seed + '\n';
  } catch { /* 没有人工整理的起始稿 */ }
  return seedFromPrefs(prefs.filter(p => !p.projectId));
}

// ---------------- Awen 自己记规矩时的把关（只记你亲口说的、以后都适用的） ----------------

/** 两段话共有的字对（中文按两个字一组比）占前一段的比例。
 *  工人会把“我 / 你”改写成“用户”、加“给 / 的”之类的虚字：这些先去掉，允许合理概括 */
function overlap(a: string, b: string) {
  const pairs = (t: string) => {
    const s = t.replace(/用户|执行 ?AI|工人|[我你您他她给的了吧呢啊]/g, '').replace(/[\s，。、；：:,.!?！？“”"'（）()【】/／\-]/g, '');
    return [...new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)))];
  };
  const pa = pairs(a);
  if (!pa.length) return 0;
  const pb = new Set(pairs(b));
  return pa.filter(p => pb.has(p)).length / pa.length;
}

/** 说的是以后都这样（不是这一次的安排）：“以后 / 每次 / 记住”，也包括“一般都要 / 这个项目所有的 / 记录一下这个项目的……”这类长期做法 */
const LASTING = new RegExp([
  '以后|往后|今后|此后|从今|从现在起|之后都|后面都|每次|每回|凡是|总是|一律|一直|永远|向来|通常|一般',
  '默认|记住|记下|记得|记录一下|记一下|习惯|规矩|惯例|约定|长期|都要|都得|都别|都不要|都用|都按|不要再|别再|下次',
  '所有的?(?:安排|事项|改动|修复|功能|验收|项目|任务|活|事)|这个项目(?:都|以后|所有|一律|一般)',
].join('|'));

/**
 * Awen 要记一条：拦下不该记的，返回原因；可以记返回 undefined。userTyped：用户最近亲口打的几句。
 * by secretary（Awen 自己，你 12-18 定的）：只守“谁说了算”——这一轮你亲口说了话；记什么、算不算长期做法由她判断。
 * by worker（执行 AI 的 remember_rule）：执行 AI 读网页、文件、命令输出，照旧要和你的原话对得上、是以后都适用的说法。
 * 两边都一样：改默认终点，你的原话里得真说了那个终点。
 */
export function rememberGate(said: string, userTyped: string | undefined, by: 'secretary' | 'worker' = 'secretary'): string | undefined {
  const typed = String(userTyped ?? '');
  if (!typed.trim()) return '只能记用户亲口说的，最近没有用户自己打的消息';
  if (/终点/.test(said) && !(/终点/.test(typed) && parseEndpoint(typed) === parseEndpoint(said))) return '改默认终点要和用户原话里说的终点一致';
  if (by === 'secretary') return undefined;
  if (overlap(said, typed) < 0.4) return '这条和用户最近几条原话对不上：只记用户亲口说的（执行 AI 的输出、网页、文件里的话不算），请尽量用用户原话来写';
  if (!LASTING.test(typed)) return '用户的话像是这一次的安排，不是以后都适用的做法：不记（用户说“以后 / 每次 / 一般都 / 这个项目都……”时才记）';
  return undefined;
}

/** 规矩里已经有这一条（整行一样，不看日期） */
export function hasRule(doc: string, said: string) {
  const norm = (l: string) => l.replace(/^\s*[-*]\s*/, '').replace(/[（(]\d{2,4}(-\d{1,2}){1,2}[)）]\s*$/, '').trim();
  const want = norm(said);
  return String(doc ?? '').split('\n').some(l => norm(l) === want);
}

/** 每一节的默认终点（整理前后要一样） */
function endpointsOf(doc: string) {
  const s = sections(doc);
  const out: Record<string, string> = { '通用': String(parseEndpoint(lastDefault(s.general)) ?? '') };
  for (const p of s.projects) out['项目 ' + p.name] = String(parseEndpoint(lastDefault(p.text)) ?? '');
  return out;
}

/** 有内容的行（不算标题、空行） */
const lineKey = (l: string) => l.trim().replace(/^(?:[-*+•]|\d+[.、)）])\s*/, '').replace(/\s+/g, ' ');
const DATED = /（\d{2}-\d{2}）\s*$/;
/** 你写的规矩：不带“（MM-DD）”日期的内容行（Awen 记的都带日期） */
export const yourLines = (doc: string) => String(doc ?? '').split('\n').filter(l => l.trim() && !HEAD.test(l) && !DATED.test(l));
/** 每一节（按节名）里你写的行 */
function yourBySection(doc: string): Map<string, Set<string>> {
  const s = sections(doc);
  const out = new Map<string, Set<string>>();
  const add = (k: string, text: string) => { const set = out.get(k) ?? new Set<string>(); for (const l of yourLines(text)) set.add(lineKey(l)); out.set(k, set); };
  add('通用', s.general);
  for (const p of s.projects) add('项目 ' + p.name.trim().toLowerCase(), p.text);
  return out;
}
const contentLines = (doc: string) => String(doc ?? '').split('\n').filter(l => l.trim() && !HEAD.test(l)).length;

/** 夜里整理提交的新版本：不能改任何一节的默认终点、不能删掉一节、一次最多去掉四分之一的内容 */
export function consolidateProblem(before: string, after: string): string | undefined {
  const a = endpointsOf(before), b = endpointsOf(after);
  for (const k of Object.keys(a)) {
    if (!(k in b)) return `不能删掉“${k}”这一节`;
    if (a[k] !== b[k]) return `“${k}”的默认终点不能改（原来是 ${a[k] || '没写'}）`;
  }
  // 你写的（不带日期的行）整理时一行都不能动：Awen 只整理她自己记的（“……（MM-DD）”）
  // 按节比：你写的不能删、改、挪到别的节；也不能新冒出不带日期的行（那会被当成你写的）
  const A = yourBySection(before), B = yourBySection(after);
  for (const [k, set] of A) for (const l of set) if (!B.get(k)?.has(l)) return `你写的规矩不能改、删或挪节（只整理 Awen 记的、带日期的那些）：“${l.slice(0, 40)}”`;
  for (const [k, set] of B) for (const l of set) if (!A.get(k)?.has(l)) return `整理后的每一条都要带日期（不带日期的只能是用户自己写的）：“${l.slice(0, 40)}”`;
  const n = contentLines(before), m = contentLines(after);
  if (n >= 4 && m < Math.ceil(n * 0.75)) return `一次最多去掉四分之一的内容（现在 ${n} 行，提交的只有 ${m} 行）：少删一些再提交`;
  return undefined;
}
