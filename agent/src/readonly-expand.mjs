// 只读校验看到的是展开前的词，shell 真正跑的是展开后的词。两者对不上就能绕过参数检查：
//   find . -name x$IFS-delete（变量拆成新参数）、find . -del${X}ete（空变量拼出参数）、
//   git -C $X log init y（空变量消失，后面的词前移）、uniq a{,b}（花括号多出一个词）。
// 这里统一管“一个词会不会变样”：只对带了参数就可能写文件 / 跑程序的命令严，cat、grep 这类随便什么参数都无害的照放。

/** 随便什么参数都不会写文件、跑别的程序的命令；xargs 后面也只能跟这些（参数从管道来，看不到内容） */
export const HARMLESS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'stat', 'du', 'basename', 'dirname', 'realpath', 'readlink', 'md5', 'md5sum', 'shasum', 'sha256sum', 'cksum', 'echo']);
const HARMLESS_VARS = new Set([...HARMLESS, 'pwd', 'printenv', 'df', 'diff', 'cmp', 'comm', 'cut', 'tr', 'nl', 'jq', 'which', 'type', 'seq']);

/** 一定有值、不会变出参数的变量 */
const SURE = /^(HOME|PWD|\?|\$)$/;
const SURE_PS = /^\$(\{(home|pwd)\}|home|pwd|env:(userprofile|appdata|localappdata|temp|username))(?=[\\/]|$)/i;

/** 花括号展开只会多出路径、不会错位的命令（开头就是花括号或横线的，拆词时已经拦了） */
const BRACE_OK = new Set(['find', 'fd', 'rg', 'ag', 'tree', 'sort', 'file', 'less', 'more']);

/** find 会改东西的参数：没加引号的通配符碰上同名文件，会展开成它 */
const FIND_BAD = ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls'];

/** git 真正的子命令在第几个词（跳过 -C 和它的值） */
function gitSub(words) {
  let i = 0;
  for (; i < words.length && words[i].v.startsWith('-'); i++) if (words[i].v === '-C') i++;
  return i;
}

function varReason(cmd, words, i, ps) {
  const w = words[i];
  const prev = words[i - 1]?.v ?? '';
  const no = (e) => `${cmd} 的参数里不能这样用变量 $${e.name}（展开后可能变成别的参数），直接写值；开头的 $HOME/、$PWD/ 可以用`;
  // 这几个的参数本身就是程序 / 会按内容判断，变量能把要拦的字拆开：sys${X}tem
  if ((cmd === 'awk' || cmd === 'sed') && w.vars.length) {
    const [e] = w.vars;
    const file = w.vars.length === 1 && e.at === 0 && SURE.test(e.name) && /^(\/|$)/.test(w.v.slice(e.end)) && words.slice(0, i).some((x) => !x.v.startsWith('-'));
    return file ? undefined : no(e);
  }
  if (cmd === 'curl' && w.vars.length && !(w.vars.every((e) => e.quoted) && ((/^https?:\/\//i.test(w.v) && !/^-[a-zA-Z]*w$|^--write-out$/.test(prev)) || (/^-[a-zA-Z]*[HAeu]$/.test(prev) && !/^[-$]/.test(w.v))))) return no(w.vars[0]);
  if ((cmd === 'test' || cmd === '[' || cmd === 'printf') && w.vars.length && /\[/.test(w.v)) return no(w.vars[0]);
  for (const e of w.vars) {
    const next = w.v[e.end] ?? '';
    // $HOME:s/a/b/ 在 zsh 里会改写值（冒号后面是数字的不会）
    const colon = next === ':' && !/\d/.test(w.v[e.end + 1] ?? '');
    if (ps ? SURE_PS.test(w.v.slice(e.at)) : SURE.test(e.name) && !colon) continue;
    if (e.quoted && !colon) {
      // 引号里的不会拆开；前面已经写明 --名字= 的变不成别的参数
      if (/^--[a-z][a-z-]*=/.test(w.v.slice(0, e.at))) continue;
      if (!w.v.startsWith('-')) {
        // 前面有普通字符、或者后面跟着 /，就算是空的也拼不成参数
        if (e.at > 0 || next === '/') continue;
        // printf 只有第一个参数会当成选项；test 没有会写的；xargs 后面跟的是无害命令；find -name、rg -e 后面一定是要找的字
        if (!ps && ((i > 0 && cmd === 'printf') || cmd === 'test' || cmd === '[' || cmd === 'xargs' || (next === '' && ((cmd === 'find' && /^-i?(name|path|regex)$/.test(prev)) || (cmd === 'rg' && prev === '-e'))))) continue;
      }
    }
    return no(e);
  }
  return undefined;
}

function braceOk(cmd, words, i) {
  if (BRACE_OK.has(cmd)) return true;
  if (cmd === 'printf') return i > 0;
  if (cmd === 'sed') return words.slice(0, i).some((w) => !w.multi && !w.v.startsWith('-')); // 脚本已经写在前面，后面的是文件
  return cmd === 'git' && i > gitSub(words);
}

/** 某条命令的参数展开后可能变样的原因（不会就返回 undefined）；words 是拆词时记下的每个参数的来历 */
export function expandReason(cmd, words, ps) {
  if (HARMLESS_VARS.has(cmd)) return undefined;
  const sub = cmd === 'git' ? gitSub(words) : -1;
  for (const [i, w] of words.entries()) {
    const r = varReason(cmd, words, i, ps);
    if (r) return r;
    if (w.multi && (ps || !braceOk(cmd, words, i))) return `${cmd} 的参数不能用${ps ? '逗号' : '花括号'}展开，分开写或加引号`;
    if (w.glob) {
      if (cmd === 'find' && FIND_BAD.some((b) => new RegExp(`^(?:${w.pattern})$`, 's').test(b))) return 'find 的通配符要加引号，路径写成 ./*';
      if (cmd === 'uniq') return 'uniq 不能用通配符（匹配到两个文件，第二个会被写），先 cat 再接 uniq';
      if (cmd === 'xargs' || i < sub) return `${cmd} 这里不能用通配符，直接写值`;
    }
    // reflog 的第一个词能是 expire / delete，不能让它变
    if (sub >= 0 && words[sub]?.v === 'reflog' && i > sub && (w.vars.length || w.multi || w.glob)) return 'git reflog 的参数直接写值';
    // bash / zsh 算数组下标时会执行里面的命令替换：test -v 'a[$(touch x)]'
    if ((cmd === 'test' || cmd === '[' || cmd === 'printf') && /\[.*(`|\$\()/s.test(w.v)) return `${cmd} 的参数里不能带命令替换`;
    // Windows PowerShell 传给外部程序时不转义双引号和结尾的反斜杠，程序会重新拆词
    if (ps && (w.v === '' || w.v.includes('"') || /\s.*\\$/s.test(w.v))) return `${cmd} 的参数不能是空的、带双引号或以反斜杠结尾`;
  }
  return undefined;
}

/** 回车符：只有换行前面的那个无害；别的位置 shell 当普通字符，检查时却当成换行 */
export const crReason = (cmd) => (/[\\ \t]\r|\r(?!\n)/.test(cmd) ? '命令里有多余的回车符，去掉再跑' : undefined);

/** PowerShell 自己的写法：弯引号也是引号、@' 是多行字符串，和这里拆词的规则对不上 */
export const psReason = (cmd) => (/[\u2018-\u201e]|@['"]|--%/.test(cmd) ? 'PowerShell 命令里不能有弯引号、@ 开头的多行字符串和 --%' : undefined);

/** xargs：选项按白名单认，认不准哪个词是要跑的命令就拦（macOS 的 -J 能替换命令名，不放行） */
export function xargsReason(args) {
  let i = 0;
  let repl;
  for (; i < args.length && args[i].startsWith('-'); i++) {
    if (/^-[0rtx]+$|^--(null|no-run-if-empty|verbose|(max-args|max-procs|max-lines|delimiter)=.*)$/s.test(args[i])) continue;
    const m = /^-[0rtx]*([InPLsd])(.*)$/s.exec(args[i]);
    if (!m) return `xargs ${args[i]} 不放行`;
    const v = m[2] || args[++i];
    if (m[1] === 'I') repl = v;
  }
  const c = args[i];
  if (c == null) return undefined;
  // -I 的替换串出现在命令名里，跑的就是管道里传来的命令
  return HARMLESS.has(c) && !(repl != null && c.includes(repl)) ? undefined : `xargs 后面不能跟“${c}”`;
}
