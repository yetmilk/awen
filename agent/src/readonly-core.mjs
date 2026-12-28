// 只读快速查询的共用校验核心（纯 ESM，Claude PreToolUse 经 readonly.ts 调用，Gemini PreToolUse 经 readonly-hook.mjs 直接用 node 调用）。
// 两家共享同一套工具禁用清单与 Bash 只读白名单，避免规则漂移。
import { ARCHIVE_CMDS, ARCHIVE_HOWTO, archiveReason, pythonLists } from './readonly-archive.mjs';
import { crReason, expandReason, psReason, xargsReason } from './readonly-expand.mjs';

/** 工人回答里表示“要改东西 / 只读办不了”的标记（relay 的 quickquery.ts 认同一个） */
export const NEED_TASK_MARK = '【需要开事项】';

/** Claude 只读工人不能用的工具 */
export const READONLY_DENY_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent'];

/** Gemini（agy）只读工人不能用的写文件、子代理/编排、定时和提问工具 */
export const GEMINI_READONLY_DENY_TOOLS = [
  // 写文件 / 改代码
  'write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'multi_replace_file_content',
  'delete_file', 'replace', 'edit', 'create_script', 'delete_script', 'apply_text_edits', 'script_apply_edits',
  // 子代理 / 编排 / 定时 / 提问（防止快速查询派后台 subagent 后直接结束 turn 空转烧额度）
  'invoke_subagent', 'define_subagent', 'manage_subagents', 'send_message',
  'run_workflow', 'swarm', 'schedule', 'ask_question',
  // MCP 外部工具（可能改远端数据）
  'call_mcp_tool', 'list_resources', 'read_resource',
];

const ALL_DENY_TOOLS = new Set([...READONLY_DENY_TOOLS, ...GEMINI_READONLY_DENY_TOOLS]);

/** 追加到只读工人系统提示里的说明 */
export const READONLY_NOTE = `

## 只读快速查询（最重要）
这是用户在聊天里提的一个只读小问题，不是事项：
- 你跑在用户的电脑上，能读文件、跑只读命令，也能上网：搜索、打开网页、curl 取内容。
- 要把网上的图片、文件带回来，或者要交一份文字文件：用 errand 的 save_file，存进这次查询自己的临时目录（只有这个目录能写）。它返回电脑上的完整路径，把路径写进最后的回复，Awen 能照路径把文件直接发进用户的聊天。图片存下后打开看一眼内容对不对。
- 只能读，不能改：不写文件、不提交、不安装、不删除、不发消息、不调用会改远端数据的接口。写文件的工具已经关掉，命令只放行只读命令（ls、cat、grep、find、wc、git log/status/diff/show 之类），别的会被拦下。${ARCHIVE_HOWTO}。
- 不要派子代理、不要开后台编排或定时任务（禁止 Task、Agent、invoke_subagent、swarm、run_workflow、schedule），直接自己用只读工具查完回复。
- 最后一条回复就是给用户的答案。
- 查的过程中发现要改东西才能办成（改代码、修 bug、改配置），或者必须跑被拦下的命令、几分钟内查不完：最后一条回复以“${NEED_TASK_MARK}”开头，接着一句说为什么要开事项，再写已经查到的线索，最后单独一行写“【事项标题】xxx”（转成的事项标题：精炼好记、抓住核心，≤20 字），系统会转成事项。
- 这一轮照常调用 report_status（若有该工具）：查到了写 done（message 写一句结论），要开事项写 blocked（message 写原因）。`;

/** 只读命令白名单（第一个词） */
const SAFE_CMDS = new Set([
  'ls', 'dir', 'cat', 'head', 'tail', 'less', 'more', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'find', 'fd', 'tree', 'pwd', 'echo', 'printf',
  'stat', 'file', 'du', 'df', 'which', 'where', 'whereis', 'type', 'sort', 'uniq', 'cut', 'tr', 'nl', 'column', 'jq', 'yq', 'date', 'cal',
  'uname', 'hostname', 'whoami', 'id', 'uptime', 'ps', 'top', 'free', 'vm_stat', 'sysctl', 'lsof', 'netstat', 'ss', 'basename', 'dirname',
  'realpath', 'readlink', 'md5sum', 'md5', 'shasum', 'sha256sum', 'cksum', 'diff', 'cmp', 'comm', 'true', 'false', 'test', '[', 'sed', 'awk',
  'xargs', 'env', 'printenv', 'git', 'gh', 'curl', 'node', 'npm', 'pnpm', 'yarn', 'python', 'python3', 'tasklist', 'sw_vers', 'nproc', 'seq', 'iconv',
  ...ARCHIVE_CMDS,
]);
/** 命令前面能带的环境变量：别的（PATH、GIT_EXTERNAL_DIFF、LD_PRELOAD……）能让只读命令去跑别的程序 */
const SAFE_ENV = /^(LC_[A-Z]+|LANG|LANGUAGE|TZ|NO_COLOR|FORCE_COLOR|CLICOLOR|COLUMNS|TERM|GIT_OPTIONAL_LOCKS)=[\w.:/+-]*$|^((GIT_|GH_)?PAGER)=(cat)?$/;

/** less 存日志、读按键配置、跑命令的参数；长参数能缩写（--lo） */
const LESS_BAD = /^(-(?!-).*[oOkT]|--(?!line-|LINE-)[lLtT]|\+)/;

/** 某个命令带了这些参数就会写文件 / 跑别的命令 */
const BAD_ARGS = {
  find: /^-(delete|exec|ok|fprint|fls)/,
  sort: /^(-[a-zA-Z0-9]*o|--o|--co|--files0)/,
  fd: /^(-[^-teEdcjSCo]*[xX]|--exec)/,
  rg: /^--(pre(=|$)|hostname-bin)/,
  ag: /^--pa/,
  less: LESS_BAD,
  more: LESS_BAD, // macOS 的 more 就是 less
  tree: /^(-[a-zA-Z0-9]*[oR]|--output)/,
  yq: /^(-[^-op]*[is]|--(in-?place|split))/,
  file: /^(-[a-zA-Z0-9]*C|--co)/,
  date: /^(-(?!I)[a-zA-Z]*s|--s)/,
  ss: /^(-[a-zA-Z0-9]*[DK]|--(di|k))/,
  lsof: /^-[a-zA-Z]*D/,
  printf: /^-v/,
  iconv: /^(-[a-zA-Z]*o|--o)/,
};

/** git 的只读子命令 */
const GIT_SAFE = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'ls-remote', 'describe', 'shortlog', 'grep', 'cat-file',
  'for-each-ref', 'merge-base', 'name-rev', 'reflog', 'whatchanged', 'count-objects', 'version', 'help', 'show-ref', 'cherry', 'range-diff',
]);
/** gh 的只读子命令（第二、三个词） */
const GH_SAFE = /^(issue|pr|run|repo|release|workflow|label|search)\s+(list|view|status|checks|diff)\b|^search\s+\w+|^auth\s+status\b|^api\s/;

/** curl 只放行这些参数（只取内容、不写文件、不发数据、不读别的配置） */
const CURL_FLAGS = 'sSLfkIivgG46N#';
const CURL_VALUES = 'AbeHmruxwyYo';
const CURL_LONG = new Set(['silent', 'show-error', 'location', 'location-trusted', 'fail', 'fail-with-body', 'insecure', 'include', 'head', 'verbose', 'globoff', 'get', 'compressed', 'no-buffer',
  'http1.1', 'http2', 'ipv4', 'ipv6', 'progress-bar', 'no-progress-meter', 'path-as-is']);
const CURL_LONG_VALUES = new Set(['max-time', 'connect-timeout', 'max-redirs', 'max-filesize', 'user-agent', 'header', 'referer', 'cookie', 'user', 'proxy', 'noproxy', 'retry', 'retry-delay', 'range',
  'url', 'write-out', 'resolve', 'output']);

/**
 * 按 shell 的规则把命令拆成一段段、一个个词（引号去掉后的真实内容）。看不准的一律当不是只读，返回 { why }。
 * bash 和 zsh 都可能跑它：两边理解不一样的写法（$'…'、行首花括号、没加引号的圆括号、带符号的注释）直接拒绝。
 * ps：PowerShell 里反斜杠不是转义。
 */
function lex(cmd, ps) {
  const segs = [];
  const infos = []; // 和 segs 一一对应：每个词的来历（readonly-expand.mjs 用）
  let seg = [];
  let info = [];
  let cur = null; // 正在读的词
  let redir = ''; // 下一个词是重定向的目标
  let why = '';
  const vars = new Set();
  const endWord = () => {
    if (cur == null) return;
    const w = cur;
    cur = null;
    if (redir) {
      if (redir === '>' && !/^(\/dev\/null|nul)$/i.test(w.v)) why ||= '不能用 > 写文件（只读）';
      redir = '';
    } else {
      seg.push(w.v);
      info.push(w);
    }
  };
  const endSeg = () => {
    endWord();
    if (redir) why ||= '重定向没写完整';
    if (seg.length) {
      segs.push(seg);
      infos.push(info);
    }
    seg = [];
    info = [];
  };
  // quoted：有引号 / 转义；vars：用到的变量；multi：会展开成几个词；glob / pattern：没加引号的通配符和它能匹配的样子
  const word = () => (cur ??= { v: '', brace: false, quoted: false, vars: [], open: false, multi: false, glob: false, pattern: '' });
  const add = (c, quoted = true) => {
    const w = word();
    w.v += c;
    w.quoted ||= quoted;
    w.pattern += c.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  };
  /** $ 后面：普通变量放行（值不知道，但名字记下来，命令里自己赋过值的不行），别的展开都不行；返回吃掉的长度 */
  const dollar = (i, quoted) => {
    const rest = cmd.slice(i + 1);
    const m = /^(\{[A-Za-z][A-Za-z0-9_]*\}|[A-Za-z][A-Za-z0-9_]*(?![A-Za-z0-9_[])|[?$](?!\[))/.exec(rest);
    if (m) {
      vars.add(m[0].replace(/[{}]/g, ''));
      const at = word().v.length;
      add('$' + m[0], quoted);
      cur.vars.push({ name: m[0].replace(/[{}]/g, ''), quoted, at, end: cur.v.length });
      return m[0].length;
    }
    if (/^\(/.test(rest)) why ||= '不能用命令替换（$(…)、反引号）';
    else if (/^([A-Za-z0-9_{[@*#!-]|[=~^+]+[A-Za-z_{(]|[?$]\[)/.test(rest) || (!quoted && /^['"]/.test(rest))) why ||= '不能用这种 $ 展开，直接写值';
    add('$', quoted);
    return 0;
  };
  for (let i = 0; i < cmd.length && !why; i++) {
    const c = cmd[i];
    const n = cmd[i + 1];
    if (c === '`') why = '不能用命令替换（$(…)、反引号）';
    else if (c === '\\' && !ps) {
      i++;
      if (n !== '\n') add(n ?? '');
      // 续行会先被 shell 删掉再认变量、花括号：只认空格或 | & ; 后面的续行
      else if (i > 1 && !/[\s|&;]/.test(cmd[i - 2])) why = '续行的反斜杠前面要有空格';
    } else if (c === "'") {
      const e = cmd.indexOf("'", i + 1);
      if (e < 0) why = '引号没配对';
      else {
        add(cmd.slice(i + 1, e));
        i = e;
      }
    } else if (c === '"') {
      add('');
      for (i++; i < cmd.length && (cmd[i] !== '"' || (ps && cmd[i + 1] === '"')) && !why; i++) {
        const q = cmd[i];
        if (q === '"') add(cmd[++i]); // PowerShell 里引号中的 "" 是一个双引号
        else if (q === '`') why = '不能用命令替换（$(…)、反引号）';
        else if (q === '\\' && !ps && /["\\$`\n]/.test(cmd[i + 1] ?? '')) {
          if (cmd[++i] !== '\n') add(cmd[i]);
          else if (/\$\S*$/.test(cmd.slice(0, i - 1))) why = '变量中间不能换行';
        } else if (q === '$') i += dollar(i, true);
        else add(q);
      }
      if (i >= cmd.length) why ||= '引号没配对';
    } else if (c === '$') i += dollar(i, false);
    else if (c === '\n' || c === ';' || c === '|') {
      endSeg();
      if (c === '|' && (n === '|' || n === '&')) i++;
    } else if (/\s/.test(c)) {
      // bash / zsh 只按空格、制表符分词：别的空白（全角空格……）是普通字符，后面的 # 也就不是注释
      if (!ps && c !== ' ' && c !== '\t') why = '命令里有特殊的空白字符，换成普通空格';
      else endWord();
    }
    else if (c === '&') {
      if (n === '>') {
        endWord(); // &>：后面照 > 处理
        continue;
      }
      endSeg();
      if (n === '&') i++;
    } else if (c === '>') {
      if (cur && !cur.quoted && /^\d+$/.test(cur.v)) cur = null; // 2>
      endWord();
      if (redir) why ||= '重定向没写完整';
      if (n === '(') why = '不能用命令替换（>(…)）';
      const dup = /^>&(\d+|-)(?=[\s;|&)]|$)/.exec(cmd.slice(i));
      if (dup) {
        i += dup[0].length - 1;
        continue;
      }
      redir = '>';
      if (n === '>') i++;
    } else if (c === '<') {
      if (cur && !cur.quoted && /^\d+$/.test(cur.v)) cur = null;
      endWord();
      if (redir) why ||= '重定向没写完整';
      if (n === '(') why = '不能用命令替换（<(…)）';
      else if (n === '<') {
        if (cmd[i + 2] === '<') i += 2;
        else why = '不能用 << 多行输入';
      } else if (n === '>' || n === '&') why = '不能用这种重定向';
      redir = '<';
    } else if (c === '#' && cur == null) {
      const e = cmd.indexOf('\n', i);
      const note = cmd.slice(i, e < 0 ? undefined : e);
      if (/['"`$\\;&|<>()]/.test(note)) why = '命令里不要带有符号的注释';
      i += note.length - 1;
    } else if (c === '(' || c === ')') why = '圆括号要加引号，不能用子 shell';
    else {
      // 花括号展开：前面有普通字符的（src/{a,b}）展开后还是普通词，别的可能展开出参数
      if (c === '{' && (cur == null || cur.v === '' || cur.v.startsWith('-') || cur.v.startsWith('$'))) {
        word().brace = true;
      }
      if (cur?.brace && (c === ',' || (c === '.' && n === '.'))) why = '不能用这种花括号展开';
      if (c === '{') {
        if (ps) why = 'PowerShell 里不能用 { } 脚本块';
        word().open = true;
      }
      if (c === ',' ? ps || cur?.open : cur?.open && c === '.' && n === '.') word().multi = true;
      add(c, false);
      // 通配符：[…] 按能匹配任意一个字符算
      const set = c === '[' ? /^\[[!^]?\]?[^\]\s'"\\$`;|&<>(){}]*\]/.exec(cmd.slice(i))?.[0] : undefined;
      if (c === '*' || c === '?' || set) {
        cur.glob = true;
        cur.pattern = cur.pattern.slice(0, -2) + (c === '*' ? '.*' : '.');
      }
      if (set) {
        cur.v += set.slice(1);
        i += set.length - 1;
      }
    }
  }
  if (!why) endSeg();
  return { segs, infos, vars, why };
}

function curlReason(args) {
  const no = 'curl 只放行 GET 读取（不能发数据、写文件；要存文件用 save_file）';
  const value = (name, v) => {
    if (v == null) return no;
    if (name === 'o' || name === 'output') return v === '/dev/null' ? undefined : no;
    if ((name === 'w' || name === 'write-out') && (/%output/i.test(v) || v.startsWith('@'))) return no;
    return undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const n = a.slice(2);
      if (CURL_LONG.has(n)) continue;
      if (!CURL_LONG_VALUES.has(n) || value(n, args[++i])) return no;
      if (n === 'url' && badUrl(args[i])) return no;
    } else if (a.startsWith('-')) {
      if (a === '-') return no;
      for (let k = 1; k < a.length; k++) {
        if (CURL_FLAGS.includes(a[k])) continue;
        if (!CURL_VALUES.includes(a[k])) return no;
        if (value(a[k], a.slice(k + 1) || args[++i])) return no;
        break;
      }
    } else if (badUrl(a)) return no;
  }
  return undefined;
}
/** curl 自己也会展开 {} []，所以只认字面写着 http(s):// 的，或者普通的 域名[:端口]/路径 */
const badUrl = (u) => !/^https?:\/\/|^[\w.-]+(:\d+)?([/?#]|$)/i.test(u);

/** sed 只放行按行打印 / 删 / 退出和 s 替换（w、e、r、-i、-f 都不行） */
function sedReason(args) {
  const scripts = [];
  let positional = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--quiet' || a === '--silent' || a === '--regexp-extended') continue;
    if (/^-[nEru]*e$/.test(a)) scripts.push(args[++i] ?? '');
    else if (/^-[nEru]+$/.test(a)) continue;
    else if (a.startsWith('-')) return 'sed 只放行 -n / -E / -e（-i 会改文件）';
    else positional ??= a;
  }
  if (!scripts.length && positional != null) scripts.push(positional);
  // 方括号里的分隔符，macOS 和 GNU 断句不一样，不认
  const re = (d) => String.raw`(?:\\.|(?!${d})[^\\\n[]|\[(?:\^(?:\]|(?!\]))|\]|(?![\^\]]))(?:\[:[a-z]+:\]|(?!${d}|\[[:.=])[^\]\\\n]|\\(?!${d}|\]).)*\])*`;
  const addr = String.raw`(?:\d+|\$|/${re('/')}/)`;
  const one = new RegExp(String.raw`^\s*(?:${addr}(?:\s*,\s*(?:${addr}|\+\d+))?\s*!?)?\s*(?:[pdqnPDl=]|s([/|#,@:!])${re('\\1')}\1(?:\\.|(?!\1)[^\\\n])*\1[gpIi0-9]*)\s*(?:[;\n]|$)`);
  for (let s of scripts) {
    while (s.trim()) {
      const m = one.exec(s);
      if (!m) return 'sed 只放行按行打印和 s 替换（方括号里有 / 时换个分隔符：s|[^/]*$||）';
      s = s.slice(m[0].length);
    }
  }
  return undefined;
}

/** uniq 输入文件后面再有词就是输出文件（macOS 上选项写在文件后面也算） */
function uniqReason(args) {
  let i = 0;
  for (; i < args.length && /^-./.test(args[i]); i++) if (args[i] === '--') {
    i++;
    break;
  } else if (/^-[a-zA-Z]*[fsw]$|^--(skip-fields|skip-chars|check-chars)$/.test(args[i])) i++;
  return args.length - i > 1 ? 'uniq 第二个文件会被写（选项写在文件名前面）' : undefined;
}

function awkReason(args) {
  let prog;
  for (let i = 0; i < args.length && prog == null; i++) {
    const a = args[i];
    if (a === '-F' || a === '-v') i++;
    else if (/^-[Fv]/.test(a)) continue;
    else if (a.startsWith('-')) return 'awk 只放行 -F / -v';
    else prog = a;
  }
  // 续行先接上（反斜杠、逗号、&& 这些后面能换行），不然能把管道藏到下一行
  const p = (prog ?? '').replace(/\\\r?\n/g, '').replace(/(,|&&|\|\||\?|:)[ \t\r]*(#[^\n]*)?\n(\s*#[^\n]*\n)*\s*/g, '$1 ');
  // 正则里的 ,# 会被上面当成注释删掉，所以原文也查一遍
  if (/system|getline|@|\|\s*"|>\s*"/.test(prog ?? '') || (/#/.test(prog ?? '') && /print[^]*(>|[^|]\|(?!\|))/.test(prog))) return 'awk 里跑命令 / 写文件';
  // 注释里落单的引号会把下面的字符串配对打乱
  if (p.replace(/\\./g, '').split('\n').some((l) => l.split('"').length % 2 === 0)) return 'awk 里每行的双引号要配对';
  const bare = p.replace(/"(\\.|[^"\\])*"/g, '""');
  if (/system|getline|@|\|\s*"|>\s*"|\/[^/\n]*"[^/\n]*\//.test(p) || /printf?\b[^;}\n]*(>|\|(?!\|))/.test(bare) || /printf?\b[^;}\n"]*(>|\|(?!\|))/.test(p)) return 'awk 里跑命令 / 写文件';
  // 正则里的 ; 和 } 会把上面按语句找 > 的截断：有这种正则时，print 后面一律不能有 > 和管道
  if (/\/[^/\n]*[;}][^/\n]*\//.test(bare) && /print[^]*(>|[^|]\|(?!\|))/.test(bare)) return 'awk 里跑命令 / 写文件';
  return undefined;
}

function gitReason(args) {
  let i = 0;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    if (args[i] === '-C') i++;
    else if (!/^(--no-pager|-P|--no-optional-locks|--version|--help|--git-dir=.*|--work-tree=.*)$/.test(args[i])) return `git ${args[i]} 不放行`;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub) return undefined;
  if (rest.some((x) => /^--ou/.test(x))) return 'git --output 会写文件';
  if (['branch', 'tag', 'remote', 'stash', 'config', 'worktree'].includes(sub)) {
    if (sub === 'stash' && !rest.length) return 'git stash 会改工作区';
    const listOnly = rest.every((x) => /^-(v|vv|a|r|l|-list|-all|-remotes|-show-current|-contains|-merged|-no-merged|-get|-get-all|-get-regexp|-show-origin)$|^--format=|^--sort=/.test(x)) ||
      (sub === 'stash' && rest[0] === 'list') || (sub === 'worktree' && rest[0] === 'list') || (sub === 'remote' && (rest[0] === 'show' || rest[0] === 'get-url'));
    return listOnly ? undefined : `git ${sub} 带参数会改东西`;
  }
  if (!GIT_SAFE.has(sub)) return `git ${sub} 不是只读操作`;
  if (sub === 'grep' && rest.some((x) => /^(-[a-zA-Z0-9]*O|--op)/.test(x))) return 'git grep -O 会跑别的命令';
  if (sub === 'reflog' && /^(expire|delete|drop|write)$/.test(rest[0] ?? '')) return `git reflog ${rest[0]} 会改东西`;
  if (sub === 'ls-remote' && rest.some((x) => /^--(u|ex)/.test(x) || x.includes('::'))) return 'git ls-remote 不能指定别的程序';
  if (rest.some((x) => /^--ext/.test(x))) return 'git --ext-diff 会跑别的命令';
  return undefined;
}

/** 命令名：去掉路径和 .exe */
const cmdName = (w) => w.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();

function segReason(words) {
  let w = words;
  while (w.length && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w[0])) {
    if (!SAFE_ENV.test(w[0])) return `不能设环境变量 ${w[0].split('=')[0]}`;
    w = w.slice(1);
  }
  if (!w.length) return undefined;
  const cmd0 = cmdName(w[0]);
  // 带路径的只认系统目录里的（./ls 可能是项目里的脚本）
  if (/[\\/]/.test(w[0]) && !/^(\/usr)?(\/local)?\/s?bin\/[^/]+$|^\/opt\/homebrew\/bin\/[^/]+$|^[A-Za-z]:\\(Windows|Program Files)[^"]*$/i.test(w[0])) return `“${w[0]}”不在只读命令里`;
  const args = w.slice(1);
  if (cmd0 === 'sudo' || cmd0 === 'su' || cmd0 === 'doas') return '不能用 sudo';
  if (cmd0 === 'xargs') return xargsReason(args);
  if (cmd0 === 'env') return args[0]?.startsWith('-') ? 'env 不能带参数' : segReason(args);
  if (!SAFE_CMDS.has(cmd0)) return `“${cmd0}”不在只读命令里`;
  const badArg = BAD_ARGS[cmd0] && args.find((x) => BAD_ARGS[cmd0].test(x));
  if (badArg) return `${cmd0} ${badArg} 会改东西 / 跑别的命令`;
  if (ARCHIVE_CMDS.has(cmd0)) return archiveReason(cmd0, args);
  const rest = args.join(' ');
  switch (cmd0) {
    case 'sed':
      return sedReason(args);
    case 'awk':
      return awkReason(args);
    case 'uniq':
      return uniqReason(args);
    case 'git':
      return gitReason(args);
    case 'gh':
      if (!GH_SAFE.test(rest)) return 'gh 只放行 list / view / status 这类只读子命令';
      return args[0] === 'api' && args.some((x) => /^(-[a-zA-Z]*[XfF]|--(m|f|r|in))/.test(x)) ? 'gh api 只放行 GET' : undefined;
    case 'curl':
      return curlReason(args);
    case 'node':
    case 'python':
    case 'python3':
      return /^(-v|--version|-V)$/.test(rest) || (cmd0 !== 'node' && pythonLists(args)) ? undefined : `${cmd0} 只放行看版本${cmd0 === 'node' ? '' : '和 -I -m zipfile -l 列清单'}（跑脚本可能改东西）`;
    case 'npm':
    case 'pnpm':
    case 'yarn':
      return /^(-v|--version|ls|list|view|info|outdated|why|config\s+get|root|prefix|bin)(\s|$)/.test(rest) ? undefined : `${cmd0} 只放行 ls / view / outdated 这类只读子命令`;
    case 'sysctl':
      return /(^|\s)-w\b|=/.test(rest) ? 'sysctl 写参数会改系统设置' : undefined;
  }
  return undefined;
}

/** 按 shell 的规则拆好的一段段命令、一个个词（引号去掉后的真实内容）；看不准的返回空，由 readOnlyBashReason 拦 */
export function shellWords(command) {
  const { segs, why } = lex(String(command ?? '').replace(/\r\n?/g, '\n'), false);
  return why ? [] : segs;
}

/** Bash 命令不是只读的原因（只读就返回 undefined） */
export function readOnlyBashReason(command, ps = false) {
  const { segs, infos, vars, why } = lex(String(command ?? '').replace(/\r\n?/g, '\n'), ps);
  const bad = why || (ps ? psReason(String(command ?? '')) : crReason(String(command ?? '')));
  if (bad) return bad;
  for (const [k, seg] of segs.entries()) {
    for (const x of seg) if (/^[A-Za-z_]\w*\+?=/.test(x) && vars.has(x.split(/\+?=/)[0])) return '不能用自己赋值的变量，直接写值';
    const at = seg.findIndex((x) => !/^[A-Za-z_]\w*\+?=/.test(x) && cmdName(x) !== 'env');
    const r = segReason(seg) ?? (at < 0 ? undefined : expandReason(cmdName(seg[at]), infos[k].slice(at + 1), ps));
    if (r) return r;
  }
  return undefined;
}

/** 只读工人能用的 errand 工具：声明状态、把文件存进这次查询的临时目录（savefile.ts） */
const ERRAND_OK = new Set(['report_status', 'save_file']);

/** 讨论方案阶段允许的 errand 工具：保留正常事项协调与记规矩能力，仍拦写项目文件与外部写操作 */
const PLAN_ERRAND_OK = new Set(['report_status', 'ask_awen', 'withdraw_ask', 'remember_rule']);

/** 追加到讨论方案阶段事项提示里的说明 */
export const PLAN_ONLY_NOTE = `

## 讨论方案阶段（重要）
当前事项处于讨论方案阶段，用户尚未拍板开做：
- 可以读项目代码、查文件、跑只读命令、联网调研和输出方案，陪用户单线深聊并打磨方案。
- 禁止修改项目文件、安装软件、提交代码或执行任何写操作（写工具与非只读命令已被系统拦截）。
- 聊完本轮后正常回复并回报状态（done 且 goal_done: false，或需要用户选择时用 needs_decision），不要报整件事完成；等用户在事项里拍板开做后再实施。`;

/** 只读工人调这个工具要不要拦：返回原因（放行返回 undefined） */
export function readOnlyToolReason(tool, input) {
  // Gemini 的 MCP 工具都从 call_mcp_tool 走：只放行 errand 的 save_file
  if (tool === 'call_mcp_tool' && (input?.ServerName ?? input?.serverName) === 'errand' && ERRAND_OK.has(input?.ToolName ?? input?.toolName)) return undefined;
  if (ALL_DENY_TOOLS.has(tool)) return `只读查询不能用 ${tool}`;
  if (tool === 'Bash' || tool === 'PowerShell' || tool === 'run_command' || tool === 'run_shell_command') {
    const cmd = input?.command ?? input?.CommandLine ?? input?.Command ?? '';
    const ps = tool === 'PowerShell' || (tool !== 'Bash' && process.platform === 'win32');
    const r = readOnlyBashReason(String(cmd), ps);
    return r && `只读查询：${r}`;
  }
  // 用户自己配的 MCP 工具可能会改东西（发消息、改工单）：只读查询一律不用，只留 Awen 自己的 report_status、save_file
  if ((tool.startsWith('mcp__') || tool.startsWith('mcp_')) && !ERRAND_OK.has(tool.replace(/^mcp_{1,2}errand_{1,2}/, ''))) return `只读查询不能用 MCP 工具 ${tool}`;
  return undefined;
}

/** 讨论方案阶段调这个工具要不要拦：返回原因（放行返回 undefined） */
export function planToolReason(tool, input) {
  if (tool === 'call_mcp_tool' && (input?.ServerName ?? input?.serverName) === 'errand' && PLAN_ERRAND_OK.has(input?.ToolName ?? input?.toolName)) return undefined;
  if (ALL_DENY_TOOLS.has(tool)) return `讨论方案阶段不能用 ${tool}`;
  if (tool === 'Bash' || tool === 'PowerShell' || tool === 'run_command' || tool === 'run_shell_command') {
    const cmd = input?.command ?? input?.CommandLine ?? input?.Command ?? '';
    const ps = tool === 'PowerShell' || (tool !== 'Bash' && process.platform === 'win32');
    const r = readOnlyBashReason(String(cmd), ps);
    return r && `讨论方案阶段：${r}`;
  }
  if ((tool.startsWith('mcp__') || tool.startsWith('mcp_')) && !PLAN_ERRAND_OK.has(tool.replace(/^mcp_{1,2}errand_{1,2}/, ''))) return `讨论方案阶段不能用 MCP 工具 ${tool}`;
  return undefined;
}

/** 拦下时给工人的话 */
export function readOnlyDenyText(reason) {
  return `${reason}。这是只读快速查询：只用只读工具/只读命令查，不要派子代理；必须改东西或跑这个命令才能办成的，停下来，最后一条回复以“${NEED_TASK_MARK}”开头说明原因和已查到的线索。`;
}

/** 讨论方案阶段拦下时的提示 */
export function planDenyText(reason) {
  return `${reason}。当前事项处于讨论方案阶段，用户尚未拍板，禁止修改项目文件、安装软件或执行写操作。请只做只读查证与方案讨论，等用户在事项里明确拍板开做后再动手。`;
}
