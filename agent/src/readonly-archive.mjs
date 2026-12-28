// 只读查询里读压缩包（12-23）：分享进来的聊天记录常是压缩包，读不了就得转成事项。
// 只放行“列清单、把内容打到屏幕上”的固定写法，解到磁盘上的一律拦。参数逐个对着允许的来，不认识的就拦（不是挑出坏的来拦）。
// python 只放行标准库自带的列清单：任意脚本光看文字判断不出会不会改东西。

/** 归这里管的命令 */
export const ARCHIVE_CMDS = new Set(['unzip', 'zipinfo', 'tar', 'bsdtar', 'zcat', 'gzcat', 'bzcat', 'xzcat']);

/** 写给查询 AI 看的用法 */
export const ARCHIVE_HOWTO =
  '压缩包不用解压：列清单用 python3 -I -m zipfile -l 包.zip（中文文件名看得清）、unzip -l 包.zip 或 tar -tf 包，读里面的文件用 unzip -p 包.zip "文件名" 或 tar -xOf 包 "文件名"（只打到屏幕，不落盘；文件名对不上时不写文件名，全部读出来），内容是 GBK 的接 | iconv -f GBK -t UTF-8';

const flag = (a) => a.startsWith('-');

function unzipReason(args) {
  // 包名后面的选项它不认，当成文件名：unzip 包 -l '*' 是真解压
  const first = args.findIndex((a) => !flag(a));
  if (first < 0 || args.slice(first).some(flag)) return 'unzip 的选项要写在包名前面（unzip -l 包、unzip -p 包 文件名）';
  const flags = args.filter(flag);
  const zi = flags.length > 0 && /^-Z[12smlvhtzTC]*$/.test(flags[0]);
  const ok = zi ? flags.slice(1).every((f) => /^-[12smlvhtzTC]+$/.test(f)) : flags.every((f) => /^-[lvpctzqaC]+$/.test(f)) && flags.some((f) => /[lvpctz]/.test(f));
  return ok ? undefined : 'unzip 只放行 -l 列清单、-p 读内容（不能解压到磁盘）';
}

const TAR_LONG = new Set(['--list', '--extract', '--get', '--to-stdout', '--verbose', '--gzip', '--bzip2', '--xz', '--zstd', '--wildcards']);
function tarReason(args) {
  const bad = 'tar 只放行 -tf 列清单、-xOf 读内容（不能解压到磁盘、不能打包）';
  let list = false, extract = false, stdout = false, file;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      if (a.startsWith('--file=')) { file = a.slice(7); continue; }
      if (!TAR_LONG.has(a)) return bad;
      list ||= a === '--list';
      extract ||= a === '--extract' || a === '--get';
      stdout ||= a === '--to-stdout';
    } else if (flag(a) || i === 0) {
      // f 后面紧跟的会被当成文件名（-xfO 是解压文件 O），所以 f 只能在最后
      if (!/^-?[txOvzjJ]*f?$/.test(a)) return bad;
      list ||= a.includes('t');
      extract ||= a.includes('x');
      stdout ||= a.includes('O');
      if (a.endsWith('f')) file = args[++i];
    }
  }
  if (!file || (flag(file) && file !== '-')) return bad;
  // GNU tar 把 “主机:路径” 当远程机器去连
  if (/^[^/\\]*:/.test(file) && !/^[A-Za-z]:[\\/]/.test(file)) return 'tar 不能读远程机器上的包';
  return (list && !extract) || (extract && !list && stdout) ? undefined : bad;
}

/** 读压缩包的命令不是只读的原因（只读就返回 undefined）；args 是 readonly-core.mjs 按 shell 规则拆好的参数（环境变量前缀、同名程序、xargs 那边已经管了） */
export function archiveReason(cmd, args) {
  // 变量执行时可能变出别的参数来
  if (args.some((a) => a.includes('$'))) return `${cmd} 的参数直接写值，不能用变量`;
  if (cmd === 'unzip') return unzipReason(args);
  if (cmd === 'zipinfo') return args.filter(flag).every((f) => /^-[12smlvhtzTC]+$/.test(f)) ? undefined : 'zipinfo 只放行列清单的参数';
  if (cmd === 'tar' || cmd === 'bsdtar') return args.some((a) => /^[*?[]/.test(a)) ? '通配符前面写上目录（./*）' : tarReason(args);
  return args.some(flag) ? `${cmd} 不能带参数` : undefined;
}

/** python 自带的列清单：python3 -I -m zipfile -l 包（-I：不加载当前目录里的同名文件） */
export function pythonLists(a) {
  return a.length === 5 && a[0] === '-I' && a[1] === '-m' && (a[2] === 'zipfile' || a[2] === 'tarfile') && /^(-l|--list|-t|--test)$/.test(a[3]) && !flag(a[4]) && !/^[$*?[]/.test(a[4]);
}
