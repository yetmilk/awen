// git 远程地址归一化：同一个仓库在几台电脑上的 clone（ssh / https、带不带 .git、大小写不同）得到同一个字符串。
// 只留“主机/路径”：去掉协议、用户名、密码 / token、端口、.git 和多余的斜杠（电脑端上报前就归一化，token 不出电脑）。
// 本地路径（file://、C:\…、/srv/repo.git）不算：几台电脑上的本地路径对不上，也可能撞上无关的仓库。

export function normRemote(url: unknown): string | undefined {
  const s = String(url ?? '').trim();
  if (!s || s.length > 500 || /\s/.test(s)) return undefined;
  let host = '';
  let p = '';
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(s);
  if (m) {
    const scheme = m[1].toLowerCase();
    if (scheme === 'file') return undefined;
    const rest = m[2];
    const slash = rest.indexOf('/');
    if (slash < 0) return undefined;
    host = rest.slice(0, slash).replace(/^.*@/, '').replace(/:\d*$/, '');
    p = rest.slice(slash + 1);
  } else if (/^[a-z0-9-]+(\.[a-z0-9-]+)+\/[^:]+$/i.test(s)) {
    // 已经归一化过的“主机/路径”（电脑端上报的就是这个）
    host = s.slice(0, s.indexOf('/'));
    p = s.slice(s.indexOf('/') + 1);
  } else {
    // scp 风格：[user@]host:path（Windows 盘符 C:\… 的“主机”只有一个字母，不算）
    const scp = /^(?:[^@/]+@)?([^:/\\]+):(?!\/\/)(.+)$/.exec(s);
    if (!scp || scp[1].length < 2) return undefined;
    host = scp[1];
    p = scp[2];
  }
  host = host.toLowerCase();
  p = p
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .replace(/\/+/g, '/')
    .toLowerCase();
  if (!host || !p || !/^[a-z0-9.-]+$/.test(host)) return undefined;
  return `${host}/${p}`;
}
