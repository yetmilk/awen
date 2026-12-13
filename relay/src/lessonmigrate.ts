// 规则数据的一次性迁移：relay 每次启动都跑一遍，做过的再跑不改任何东西（可重复执行）。
// 1.（已停用）以前在这里删掉重复的秘书规则“求助时写清要什么……”：那是按我们自己账号的情况做的清理，
//    对所有账号每次启动都跑，会把别人自己记下的同一句规则悄悄删掉。我们的数据早就清过（删掉的记在“用户删过的”里，不会再加回来），所以停掉。
// 2. “Remote Claude”（家里台式机上的仓库）和“errand”（MacBook Pro 上的仓库）是同一个产品：项目规则关联成一份（正名 errand）。
//    老版电脑端不上报 git 远程地址，没法自动认出来，所以这里手动关联一次；新版电脑端上报后按远程地址自动关联。
// 3. 合并后重叠的两条（versionCode）并成一条，两条的意思都留着。
import { LESSONS, LessonStore, SECRETARY_SCOPE, projectScope } from './lessons';
import { similarity } from './friction';

export const DUP_SECRETARY_RULE = '求助时写清要什么、给谁、做完怎么回报；秘书及时把求助分派给能办的事项或开新事项';

/** 手动关联的项目（别名 → 正名）：只有两份规则都在（或者已经关联过）才动，别的账号没有这两个项目名的不受影响 */
export const PROJECT_LINKS: { from: string; to: string }[] = [{ from: 'Remote Claude', to: 'errand' }];

/** 合并后要并成一条的（按 id 前缀认；两条都还在才并） */
export const RULE_MERGES: { scope: string; ids: string[]; rule: string; problem: string }[] = [
  {
    scope: 'errand',
    ids: ['fd8a311b', '8f1d6ce8'],
    rule: '改安卓原生代码时同时把 versionCode 加 1；部署被 versionCode 拦住而改动不是本事项的，用 --skip-apk 只部署服务器，并在 mark_done 的 leftover 里说明安装包未重打。',
    problem: '部署被拒：旧提交改了安卓原生代码但 versionCode 没加，只能 --skip-apk',
  },
];

/**
 * 4. 用户纠正过秘书的理解（2026-12），作为初始秘书规则写进去。只写进我们自己的账号（errand 和 Remote Claude 关联成一份的）：
 *    这是我们自己的用户纠正出来的，别的账号不加（通用的做法已经写进秘书的输入，见 secunderstand.ts）。
 *    已经有差不多的（含用户改写过的）、或用户删过的，不再加；每次启动都跑也不会重复计数。
 */
export const SECRETARY_SEEDS: { rule: string; problem: string }[] = [
  {
    rule: '用户说过“不需要用户确认的停住一律自动继续、不设额度 / 轮数上限”：事项停着而不需要用户拍板时，主动用 relay_to_task 让负责 AI 直接接着做，不要让它停着或汇报成等用户。',
    problem: '用户要求自动推进不设上限，秘书仍让事项停着、没有主动推进',
  },
  {
    rule: '“选模型”这类功能词指产品里所有出现它的地方（秘书、负责 AI、工人等），开事项 / 转话时按全产品范围写，不窄化成其中一处。',
    problem: '用户说“选模型”指所有选模型的地方，秘书只理解成其中一处',
  },
  {
    rule: '用户说“之前那个……事项里提到的……”时，先 list_tasks（filter all）找候选、read_task 读聊天记录，确认内容真在那个事项里再办，不能凭事项名对号入座。',
    problem: '用户指代“查台式机掉线的事项里提到的内存保护”，秘书按事项名去查，查错了对象',
  },
  {
    rule: '“统一 / 所有 / 全部”这类范围词按最宽的合理范围理解（如“统一内存保护”指所有场景，不只 Unity）；先一两句说清理解的范围再办，有明显歧义才问。',
    problem: '用户交代的范围被窄化理解（统一内存保护被当成只管 Unity）',
  },
];

export function seedSecretaryRules(lessons: LessonStore, acc: string): number {
  // 我们自己的账号：Remote Claude 和 errand 两份项目规则关联成了一份（见上面的 PROJECT_LINKS）
  const errand = lessons.resolve(acc, projectScope('errand'));
  const own = lessons.resolve(acc, projectScope('Remote Claude')) === errand && lessons.scopes(acc).some((s) => s.key === errand);
  if (!own) return 0;
  let n = 0;
  for (const seed of SECRETARY_SEEDS) {
    if (lessons.wasRemoved(acc, seed.rule)) continue;
    const have = lessons.scope(acc, SECRETARY_SCOPE)?.rules ?? [];
    if (have.some((r) => r.rule === seed.rule || similarity(r.rule, seed.rule) >= LESSONS.similar)) continue;
    if (lessons.add(acc, SECRETARY_SCOPE, '秘书', { ...seed, by: 'user' }).result === 'added') n++;
  }
  return n;
}

export function migrateLessons(lessons: LessonStore, accs = lessons.accounts()): string[] {
  const log: string[] = [];
  for (const acc of accs) {
    try {
      // 2. 同一个产品的几个仓库
      for (const l of PROJECT_LINKS) {
        const from = projectScope(l.from);
        const to = projectScope(l.to);
        if (lessons.resolve(acc, from) === lessons.resolve(acc, to)) continue;
        if (lessons.isUnlinked(acc, from, to)) continue; // 用户在界面上解除过：不再并回去
        const has = (k: string) => lessons.scopes(acc).some((s) => s.key === lessons.resolve(acc, k));
        if (!has(from) || !has(to)) continue;
        const r = lessons.link(acc, { key: from, name: l.from }, { key: to, name: l.to }, 'migrate');
        if (r.linked) log.push(`${acc}：项目规则「${l.from}」并进「${l.to}」（搬了 ${r.moved} 条）`);
      }
      // 3. 重叠的并成一条
      for (const m of RULE_MERGES) {
        const s = lessons.scope(acc, projectScope(m.scope));
        if (!s) continue;
        const parts = m.ids.map((id) => s.rules.find((r) => r.id.startsWith(id)));
        if (parts.some((p) => !p)) continue;
        const [keep, ...rest] = parts as NonNullable<(typeof parts)[number]>[];
        lessons.update(acc, keep.id, { rule: m.rule, problem: m.problem }, keep.at);
        keep.hits += rest.reduce((n, r) => n + r.hits, 0);
        keep.by = 'lead';
        for (const r of rest) lessons.remove(acc, s.key, r.id);
        log.push(`${acc}：「${m.scope}」的 ${m.ids.length} 条并成一条`);
      }
      // 4. 用户纠正过的理解，作为初始秘书规则（放在关联之后：关联完才认得出 errand）
      const seeded = seedSecretaryRules(lessons, acc);
      if (seeded) log.push(`${acc}：加了 ${seeded} 条初始秘书规则`);
    } catch (err) {
      log.push(`${acc}：迁移出错 ${(err as Error).message}`);
    }
  }
  return log;
}
