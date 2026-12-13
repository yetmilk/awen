// 只读工人（秘书的快速查询 quick_query 派的）：不能改任何东西。
// - 写文件的工具（Write / Edit / MultiEdit / NotebookEdit）、开子代理（Task / Agent）一律拦；
// - Bash 只放行白名单里的只读命令（ls / cat / grep / git log …），管道、&&、; 拆开逐段判断；
//   写重定向（> 文件）、命令替换（$(…)、反引号）、sudo、带写参数的（sed -i、find -delete、curl -d …）都拦。
// 拦下时告诉工人：这件事要改东西 / 要跑别的命令，停下来、在回答开头写【需要开事项】说明原因（relay 据此在秘书聊天里问用户开不开事项）。

/** 工人回答里表示“要改东西 / 只读办不了”的标记（relay 的 quickquery.ts 认同一个） */
export const NEED_TASK_MARK = '【需要开事项】';

/** 只读工人不能用的工具 */
export const READONLY_DENY_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent'];

/** 追加到只读工人系统提示里的说明 */
export const READONLY_NOTE = `

## 只读快速查询（最重要）
这是用户在秘书聊天里提的一个只读小问题（看文件、查状态、数一数），不是事项。规则：
- 只能读，不能改：不写文件、不提交、不安装、不删除、不发消息、不调用会改远端数据的接口。写文件的工具已经关掉，Bash 只放行只读命令（ls、cat、grep、find、wc、git log/status/diff/show 之类），别的会被拦下。
- 几分钟内答完：用最少的命令查到答案就停，不要展开调研。
- 最后一条回复就是给用户的答案：中文，先说结论，简短（几行以内），不要写过程，不要问用户问题。
- 查的过程中发现要改东西才能办成（改代码、修 bug、改配置），或者必须跑被拦下的命令、几分钟内查不完：立刻停下，最后一条回复以“${NEED_TASK_MARK}”开头，接着一句说为什么要开事项，再写已经查到的线索。不要自己想办法绕过限制。
- 这一轮照常调用 report_status：查到了写 done（message 写一句结论），要开事项写 blocked（message 写原因）。`;

/** 只读命令白名单（第一个词） */
const SAFE_CMDS = new Set([
  'ls', 'dir', 'cat', 'head', 'tail', 'less', 'more', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'find', 'fd', 'tree', 'pwd', 'echo', 'printf',
  'stat', 'file', 'du', 'df', 'which', 'where', 'whereis', 'type', 'sort', 'uniq', 'cut', 'tr', 'nl', 'column', 'jq', 'yq', 'date', 'cal',
  'uname', 'hostname', 'whoami', 'id', 'uptime', 'ps', 'top', 'free', 'vm_stat', 'sysctl', 'lsof', 'netstat', 'ss', 'basename', 'dirname',
  'realpath', 'readlink', 'md5sum', 'md5', 'shasum', 'sha256sum', 'cksum', 'diff', 'cmp', 'comm', 'true', 'false', 'test', '[', 'sed', 'awk',
  'xargs', 'env', 'printenv', 'git', 'gh', 'curl', 'node', 'npm', 'pnpm', 'yarn', 'python', 'python3', 'tasklist', 'sw_vers', 'nproc', 'seq',
]);

/** 带这些参数的 find 会改东西 / 跑别的命令 */
const FIND_BAD = /(^|\s)-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)\b/;
/** git 的只读子命令 */
const GIT_SAFE = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'ls-remote', 'describe', 'shortlog', 'grep', 'cat-file',
  'for-each-ref', 'merge-base', 'name-rev', 'reflog', 'whatchanged', 'count-objects', 'version', 'help', 'show-ref', 'cherry', 'range-diff',
]);
/** gh 的只读子命令（第二、三个词） */
const GH_SAFE = /^(issue|pr|run|repo|release|workflow|label|search)\s+(list|view|status|checks|diff)\b|^(search)\s+\w+|^(auth)\s+status\b|^(api)\s+(?!(.*\s)?-(X|-method|f|F|-field|-raw-field|-input)\b)/;

/** 拆成一段一段（管道、&&、||、;、换行） */
function segments(cmd: string): string[] {
  return cmd
    .split(/\|\||&&|[|;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 去掉 2>&1、>/dev/null、2>/dev/null 这类无害的重定向后，还有没有写文件的重定向 */
function writesFile(cmd: string): boolean {
  const s = cmd.replace(/\d*>&\d+/g, ' ').replace(/&?\d*>>?\s*\/dev\/null\b/g, ' ').replace(/\d*>>?\s*(nul|NUL)\b/g, ' ');
  // 引号里的 > 不算（grep "a>b"）
  const unq = s.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""');
  return />/.test(unq);
}

/** 一段命令的第一个词（跳过 VAR=1 这种环境变量前缀） */
function words(seg: string): string[] {
  const w = seg.match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
  while (w.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]!)) w.shift();
  return w;
}

function segReason(seg: string): string | undefined {
  const w = words(seg);
  if (!w.length) return undefined;
  const cmd0 = w[0].replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
  const rest = w.slice(1).join(' ');
  if (cmd0 === 'xargs') {
    const i = w.findIndex((x, k) => k > 0 && !x.startsWith('-'));
    return i < 0 ? undefined : segReason(w.slice(i).join(' '));
  }
  if (cmd0 === 'env' && w.length > 1 && !w[1].startsWith('-')) return segReason(w.slice(1).join(' '));
  if (!SAFE_CMDS.has(cmd0)) return `“${cmd0}”不在只读命令里`;
  switch (cmd0) {
    case 'find':
      if (FIND_BAD.test(rest)) return 'find 带了会改东西 / 跑别的命令的参数';
      return undefined;
    case 'sed':
      if (/(^|\s)(--in-place|-[a-zA-Z]*i)/.test(rest)) return 'sed -i 会改文件';
      if (/(^|[;{}'"\s])[wWe](\s|$)|\/[gpIiMm0-9]*w\s/.test(rest)) return 'sed 的 w / e 命令会写文件 / 跑命令';
      return undefined;
    case 'awk':
      if (/system\s*\(|\|\s*"|>\s*"|getline/.test(rest)) return 'awk 里跑命令 / 写文件';
      return undefined;
    case 'git': {
      const sub = w.slice(1).find((x) => !x.startsWith('-'));
      if (!sub) return undefined;
      if (sub === 'branch' || sub === 'tag' || sub === 'remote' || sub === 'stash' || sub === 'config' || sub === 'worktree') {
        const args = w.slice(w.indexOf(sub) + 1);
        if (sub === 'stash' && !args.length) return 'git stash 会改工作区';
        const listOnly = args.every((x) => /^-(v|vv|a|r|l|-list|-all|-remotes|-show-current|-contains|-merged|-no-merged|-get|-get-all|-get-regexp|-show-origin)$|^--format=|^--sort=/.test(x)) ||
          (sub === 'stash' && args[0] === 'list') || (sub === 'worktree' && args[0] === 'list') || (sub === 'remote' && (args[0] === 'show' || args[0] === 'get-url'));
        return listOnly ? undefined : `git ${sub} 带参数会改东西`;
      }
      if (!GIT_SAFE.has(sub)) return `git ${sub} 不是只读操作`;
      if (/(^|\s)--output(=|\s)/.test(rest)) return 'git --output 会写文件';
      return undefined;
    }
    case 'gh':
      return GH_SAFE.test(w.slice(1).join(' ')) ? undefined : 'gh 只放行 list / view / status 这类只读子命令';
    case 'curl':
      if (/(^|\s)(-X|--request|-d|--data\S*|-F|--form\S*|-T|--upload-file|-o|--output|-O|--remote-name\S*|-K|--config)(\s|=|$)/.test(rest)) return 'curl 只放行 GET 读取（不能发数据、写文件）';
      return undefined;
    case 'node':
    case 'python':
    case 'python3':
      return /^(-v|--version|-V)$/.test(rest.trim()) ? undefined : `${cmd0} 只放行看版本（跑脚本可能改东西）`;
    case 'npm':
    case 'pnpm':
    case 'yarn':
      return /^(-v|--version|ls|list|view|info|outdated|why|config\s+get|root|prefix|bin)\b/.test(rest.trim()) ? undefined : `${cmd0} 只放行 ls / view / outdated 这类只读子命令`;
    case 'sysctl':
      return /(^|\s)-w\b|=/.test(rest) ? 'sysctl 写参数会改系统设置' : undefined;
    case 'top':
      return undefined;
  }
  return undefined;
}

/** Bash 命令不是只读的原因（只读就返回 undefined） */
export function readOnlyBashReason(command: string): string | undefined {
  const cmd = String(command ?? '');
  if (/\$\(|`|<\(|>\(/.test(cmd.replace(/'[^']*'/g, "''"))) return '不能用命令替换（$(…)、反引号）';
  if (/(^|[\s;&|])(sudo|su|doas)\s/.test(cmd)) return '不能用 sudo';
  if (writesFile(cmd)) return '不能用 > 写文件（只读）';
  for (const seg of segments(cmd)) {
    const r = segReason(seg);
    if (r) return r;
  }
  return undefined;
}

/** 只读工人调这个工具要不要拦：返回原因（放行返回 undefined） */
export function readOnlyToolReason(tool: string, input: Record<string, unknown> | undefined): string | undefined {
  if (READONLY_DENY_TOOLS.includes(tool)) return `只读查询不能用 ${tool}`;
  if (tool === 'Bash') {
    const r = readOnlyBashReason(String(input?.command ?? ''));
    return r && `只读查询：${r}`;
  }
  // 用户自己配的 MCP 工具可能会改东西（发消息、改工单）：只读查询一律不用，只留 Awen 自己的 report_status
  if (tool.startsWith('mcp__') && tool !== 'mcp__errand__report_status') return `只读查询不能用 MCP 工具 ${tool}`;
  return undefined;
}

/** 拦下时给工人的话 */
export function readOnlyDenyText(reason: string): string {
  return `${reason}。这是只读快速查询：只用只读命令查；必须改东西或跑这个命令才能办成的，停下来，最后一条回复以“${NEED_TASK_MARK}”开头说明原因和已查到的线索。`;
}
