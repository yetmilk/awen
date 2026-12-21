// 电脑端入口：先做更新保护（一键更新后新版本起不来就退回，见 updateguard.ts），再加载真正的程序（main.ts）。
// 这里要尽量小、少改：main.ts 那边坏了（语法错、启动就崩）也要能跑到更新保护。
import { installLogStamp } from './logstamp';
import { updateGuard } from './updateguard';

installLogStamp(); // agent.log 每行带时间（到毫秒）

updateGuard();
import('./main').catch((err) => {
  console.error('[agent] 启动失败', err);
  process.exit(1);
});
