// 项目的 git 远程地址（上报给 relay，用来认出几台电脑上项目名不同的同一个仓库：项目规则共用一份）。
// 先 origin，没有就取第一个远程；归一化后只留“主机/路径”（用户名、token 不出电脑），本地路径的远程不报。
import { execFile } from 'node:child_process';
import { normRemote } from '../../shared/gitremote';
import { withLongPaths } from './longpath';

const run = (cwd: string, args: string[]) =>
  new Promise<string>((resolve) => {
    execFile('git', withLongPaths(args), { cwd, timeout: 5000, windowsHide: true }, (err, out) => resolve(err ? '' : String(out).trim()));
  });

export async function gitRemote(dir: string): Promise<string | undefined> {
  try {
    let url = await run(dir, ['config', '--get', 'remote.origin.url']);
    if (!url) {
      const first = (await run(dir, ['remote'])).split('\n').filter(Boolean)[0];
      if (first) url = await run(dir, ['config', '--get', `remote.${first}.url`]);
    }
    return normRemote(url);
  } catch {
    return undefined;
  }
}
