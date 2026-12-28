// 秘书规则 / 项目规则的接线（server.ts 里只留几行调用）：秘书输入里带的规则（带 id 的那一轮能删改）、
// 秘书工具 list_rules / forget_rule / update_rule、电脑上报项目时按 git 远程地址自动关联同一个产品的几个仓库。
import { type FoundRule, LessonStore, SECRETARY_SCOPE, projectScope, shortId } from './lessons';

export const RULE_TOOLS = ['list_rules', 'forget_rule', 'update_rule'] as const;
export type RuleTool = (typeof RULE_TOOLS)[number];

/** 一份规则给人看的名字：关联过的带上别名（“errand（另一台电脑上叫 Remote Claude）”） */
export function scopeLabel(lessons: LessonStore, acc: string, key: string, name: string): string {
  if (key === SECRETARY_SCOPE) return 'Awen 规则';
  const al = lessons.aliasNames(acc, key).filter((x) => x.toLowerCase() !== name.toLowerCase());
  return al.length ? `${name}（另一台电脑上叫 ${al.join('、')}）` : name;
}

/** 秘书的输入里带的规则：秘书规则全文 + 各项目规则（每个项目最多几条，开事项时参考）。ids：带 [r:短 id]（能删改的那一轮） */
export function secretaryRules(lessons: LessonStore, acc: string, opts: { ids?: boolean } = {}): { secretary: string; projects: { project: string; text: string }[] } {
  return {
    secretary: lessons.text(acc, SECRETARY_SCOPE, undefined, opts),
    projects: lessons
      .scopes(acc)
      .filter((s) => s.key !== SECRETARY_SCOPE && s.rules.length)
      .slice(0, 12)
      .map((s) => ({ project: scopeLabel(lessons, acc, s.key, s.name), text: lessons.text(acc, s.key, opts.ids ? 700 : 400, opts) })),
  };
}

/**
 * 秘书的规则工具。Awen 自己的规则，哪一轮都能删改；改完把改了什么告诉用户（changed）。只有外部内容的那一轮由 EXT_BLOCKED_TOOLS 拦。
 */
export function ruleTool(lessons: LessonStore, acc: string, tool: RuleTool, a: Record<string, unknown>, changed: (text: string) => void): unknown {
  if (tool === 'list_rules') {
    const q = String(a.project ?? '').trim().toLowerCase();
    const scopes = lessons
      .scopes(acc)
      .filter((s) => s.rules.length)
      .map((s) => ({ key: s.key, label: scopeLabel(lessons, acc, s.key, s.name), rules: s.rules }))
      .filter((s) => !q || (q === 'awen' || q === '秘书' ? s.key === SECRETARY_SCOPE : s.label.toLowerCase().includes(q)));
    return {
      scopes: scopes.map((s) => ({
        scope: s.label,
        rules: s.rules.map((r) => ({ id: shortId(r), rule: r.rule, ...(r.problem ? { problem: r.problem } : {}), hits: r.hits, by: r.by })),
      })),
    };
  }
  if (tool === 'forget_rule') {
    const f = lessons.removeById(acc, String(a.id ?? ''));
    changed(`Awen 删了一条规则（${scopeLabel(lessons, acc, f.key, f.name)}）：“${f.rule.rule}”`);
    return { ok: true, note: `已删掉（${scopeLabel(lessons, acc, f.key, f.name)}）：“${f.rule.rule}”` };
  }
  const was = lessons.scopes(acc).flatMap((s) => s.rules).find((r) => shortId(r) === String(a.id ?? '').trim() || r.id === String(a.id ?? '').trim())?.rule;
  const f = lessons.update(acc, String(a.id ?? ''), { rule: a.rule, ...(a.problem != null ? { problem: a.problem } : {}) });
  changed(`Awen 改了一条规则（${scopeLabel(lessons, acc, f.key, f.name)}）：${was ? `“${was}” → ` : ''}“${f.rule.rule}”`);
  return { ok: true, note: `已改成（${scopeLabel(lessons, acc, f.key, f.name)}）：“${f.rule.rule}”` };
}

/** 电脑上报了项目列表：按 git 远程地址自动关联（出错只记日志，不影响连接） */
export function noteMachineProjects(lessons: LessonStore, acc: string, machineName: string, projects: unknown) {
  if (!Array.isArray(projects)) return;
  try {
    for (const l of lessons.noteProjects(acc, projects as { name: string; remote?: unknown; chat?: boolean }[]))
      console.log(`[lessons] ${acc} 电脑 ${machineName} 上报的项目远程地址一样：项目规则「${l.from}」并进「${l.to}」（搬了 ${l.moved} 条）`);
  } catch (err) {
    console.warn('[lessons] 关联项目失败', err);
  }
}

// ---------- 手机界面：设置 → 规则（#/settings/rules，relay/public/rules.js） ----------

/** 界面上的规则请求（都是用户本人在界面上点的，走登录过的连接） */
export const RULE_UI_REQUESTS = ['rules_get', 'rule_delete', 'rule_restore', 'rule_update', 'rule_link', 'rule_unlink'] as const;

/** 刚删掉的（撤销用）：每个账号按 id 记着，10 分钟内能撤销；relay 重启就撤销不了了 */
const UNDO_MS = 10 * 60_000;
const recentlyDeleted = new Map<string, Map<string, { f: FoundRule; at: number }>>();

/** 规则页要的数据：秘书规则 + 各项目规则（带别名、怎么关联的、远程地址） */
export function rulesView(lessons: LessonStore, acc: string) {
  return {
    scopes: lessons
      .scopes(acc)
      .filter((s) => s.rules.length)
      .map((s) => ({
        key: s.key,
        name: s.key === SECRETARY_SCOPE ? 'Awen 规则' : s.name,
        secretary: s.key === SECRETARY_SCOPE,
        aliases: s.key === SECRETARY_SCOPE ? [] : lessons.aliasInfo(acc, s.key),
        remotes: s.key === SECRETARY_SCOPE ? [] : lessons.remotesOf(acc, s.key),
        rules: s.rules,
      })),
  };
}

/** 没有规则、但关联了别的项目的那些正名（规则被删空了也要能看到、能解除关联） */
function emptyLinked(lessons: LessonStore, acc: string, have: Set<string>, names: string[]) {
  const out = new Map<string, { key: string; name: string }>();
  for (const n of names) {
    const k = lessons.resolve(acc, projectScope(n));
    if (!have.has(k) && lessons.aliasInfo(acc, k).length) out.set(k, { key: k, name: lessons.nameOf(acc, k) ?? n });
  }
  return [...out.values()];
}

export function rulesRequest(lessons: LessonStore, acc: string, msg: Record<string, unknown>, projectNames: string[] = []): unknown {
  const str = (v: unknown) => String(v ?? '').trim();
  switch (msg.t) {
    case 'rules_get': {
      const v = rulesView(lessons, acc);
      const have = new Set(v.scopes.map((s) => s.key));
      const extra = emptyLinked(lessons, acc, have, projectNames).map((e) => ({
        key: e.key,
        name: e.name,
        secretary: false,
        aliases: lessons.aliasInfo(acc, e.key),
        remotes: lessons.remotesOf(acc, e.key),
        rules: [],
      }));
      // 每个在线项目名现在读哪一份（关联项目的选择框用）
      const projects = [...new Set(projectNames.map((n) => n.trim()).filter(Boolean))].map((n) => ({ name: n, key: projectScope(n), scope: lessons.resolve(acc, projectScope(n)) }));
      return { scopes: [...v.scopes, ...extra], projects };
    }
    case 'rule_delete': {
      const f = lessons.removeById(acc, str(msg.id));
      let m = recentlyDeleted.get(acc);
      if (!m) recentlyDeleted.set(acc, (m = new Map()));
      const now = Date.now();
      for (const [k, x] of m) if (now - x.at > UNDO_MS) m.delete(k);
      m.set(f.rule.id, { f, at: now });
      return { ok: true, id: f.rule.id, scope: f.key };
    }
    case 'rule_restore': {
      const id = str(msg.id);
      const x = recentlyDeleted.get(acc)?.get(id);
      if (!x || Date.now() - x.at > UNDO_MS) throw new Error('太久了，撤销不了（删掉超过 10 分钟或服务器重启过）');
      recentlyDeleted.get(acc)!.delete(id);
      const f = lessons.restore(acc, x.f);
      return { ok: true, id: f.rule.id, scope: f.key };
    }
    case 'rule_update': {
      const f = lessons.update(acc, str(msg.id), { rule: msg.rule, ...(msg.problem != null ? { problem: msg.problem } : {}) });
      return { ok: true, rule: f.rule, scope: f.key };
    }
    case 'rule_link': {
      // from 的规则并进 to（两边以后读写同一份）
      const from = str(msg.from);
      const to = str(msg.to);
      if (!from || !to) throw new Error('要写两个项目名');
      const fk = projectScope(from);
      const tk = projectScope(to);
      if (lessons.resolve(acc, fk) === lessons.resolve(acc, tk)) throw new Error('这两个项目已经共用一份规则了');
      const r = lessons.link(acc, { key: fk, name: from }, { key: tk, name: to }, 'manual');
      console.log(`[lessons] ${acc} 手动关联：项目规则「${from}」并进「${to}」（搬了 ${r.moved} 条）`);
      return { ok: true, moved: r.moved };
    }
    case 'rule_unlink': {
      const key = str(msg.key);
      if (!key.startsWith('project:')) throw new Error('只能解除项目的关联');
      const r = lessons.unlink(acc, key);
      console.log(`[lessons] ${acc} 解除关联：「${r.from}」不再和「${r.to}」共用规则`);
      return { ok: true, ...r };
    }
  }
  throw new Error('不认识的请求');
}
