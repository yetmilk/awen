// 收尾核对（git info 的 ahead / dirty）：事项做完时 relay 拿它判断“还留着没合并 / 没提交的改动”，有就挂收尾确认卡。
// 12-21 #358 #359：执行 AI 按项目规矩 `git push origin HEAD:main` 直接推远端，本地 main 没动，
// 以前只比本地 main，推上去的提交全被算成“没合并”；测试截图、编辑器临时文件这类没跟踪的文件也被算成没提交的改动，
// 结果用户验收通过后又弹一次“收尾前请你看一眼：有未合并的改动”。
// 现在：已经在本地 base 或远端 base（<remote>/<base>）里的提交都不算没合并；没跟踪的临时文件不算没提交的改动。
// 只影响收尾核对的计数：回收工作树前照旧把所有改动（含临时文件）存快照（workspace.ts 的 cleanup），不丢东西。

/** 没跟踪的临时文件（编辑器 / 系统 / 编译 / 测试产物）：收尾核对不算“没提交的改动” */
const TEMP_FILE = [
  /(^|\/)\.DS_Store$/, /(^|\/)Thumbs\.db$/, /(^|\/)desktop\.ini$/i,
  /\.sw[a-p]$/, /~$/, /(^|\/)\.#[^/]*$/, /(^|\/)#[^/]*#$/,
  /\.(tmp|temp|log|orig|rej|bak|pyc|tsbuildinfo)$/i,
];
/** 临时目录（测试截图 / 录屏 / 报告、编译缓存）：目录里的未跟踪文件都不算 */
const TEMP_DIR = /(^|\/)(out|tmp|temp|\.tmp|screenshots|test-results|playwright-report|coverage|__pycache__|\.pytest_cache|\.cache|node_modules)(\/|$)/i;

/** 一个没跟踪的路径（git status 里的 ??，目录以 / 结尾）是不是临时文件 */
export function isTempUntracked(p: string): boolean {
  const s = unquote(p).replace(/\\/g, '/');
  if (TEMP_DIR.test(s)) return true;
  const f = s.replace(/\/$/, '');
  return TEMP_FILE.some((re) => re.test(f));
}

/** git status --porcelain 里的引号路径（有空格 / 中文时）去掉引号 */
function unquote(p: string): string {
  const t = p.trim();
  return t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

/** git status --porcelain 的输出里，收尾核对要算的改动数：跟踪文件的改动都算，没跟踪的临时文件不算 */
export function pendingChanges(porcelain: string): number {
  return porcelain.split('\n').filter(Boolean).filter((line) => !(line.startsWith('?? ') && isTempUntracked(line.slice(3)))).length;
}

/** rev-list 要排除的基准：本地 base、远端 base（存在的才排；都不存在返回空，调用方当 0 处理） */
export function aheadExcludes(base: string, localExists: boolean, remote: string | undefined, remoteExists: boolean): string[] {
  return [localExists ? `refs/heads/${base}` : '', remote && remoteExists ? `refs/remotes/${remote}/${base}` : ''].filter(Boolean);
}

/**
 * 分支自己动过没有（git reflog 的记录）：提交、合并、cherry-pick、rebase、pull、am、revert 都算动过；
 * 只有建分支 / 改名 / reset 的是没动过（只读查询那种）。relay 据此判断“分支上一个改动都没有”（closeask.ts 的 readOnly）
 */
export function touchedByReflog(subjects: string): boolean {
  return subjects.split('\n').some((l) => /^(commit|merge|cherry-pick|rebase|pull|am|revert)\b/i.test(l.trim()));
}
