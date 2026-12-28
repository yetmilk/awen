// 电脑端入口：先做更新保护（一键更新后新版本起不来就退回，见 updateguard.ts），再加载真正的程序（main.ts）。
// 这里要尽量小、少改：main.ts 那边坏了（语法错、启动就崩）也要能跑到更新保护。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isUnbound } from './binding';
import { movedToApp } from './handover';
import { installLogStamp } from './logstamp';
import { updateGuard } from './updateguard';

installLogStamp(); // agent.log 每行带时间（到毫秒）

async function start() {
  if (process.argv[3] === '--session-host') {
    const { serve } = await import('./sessionhost');
    return serve(process.argv[4]);
  }
  const config = path.resolve(process.argv[2] ?? 'config.json');
  const agentDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (process.env.ERRAND_PACKAGED !== '1' && config === path.join(agentDir, 'config.json') && movedToApp(path.join(agentDir, '.local'))) {
    console.log('[agent] 这台电脑已经改用 Awen App，源码版不再当电脑端跑（要恢复就删掉 agent/.local/moved-to-app）');
    return;
  }
  updateGuard();
  if (isUnbound(config)) await (await import('./unbound')).waitForBinding(config); // 断开了账号：等接上再往下走
  await import('./main');
}

start().catch((err) => {
  console.error('[agent] 启动失败', err);
  process.exit(1);
});
