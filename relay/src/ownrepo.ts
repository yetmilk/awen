// Awen 自己的仓库 vs 用户的项目：只有 Awen 自己的源码仓库（ProjectInfo.errand）才走我们专属的流程
// （deploy/deploy.sh 部署、check_commit 核对线上 relay 版本、复盘提案开事项改 Awen、替求助直接更新 / 重启电脑端）；
// 别的项目、别的用户用通用的说法，不被套上我们的流程。都是自动判断的（看账号的电脑上有没有 Awen 仓库），没有设置项。

/** 这个账号是不是在开发 Awen 本身：它的电脑上有 Awen 的源码仓库（agent 上报的 errand: true） */
export function isAwenDev(projects: readonly { errand?: boolean; chat?: boolean }[]): boolean {
  return projects.some((p) => p.errand && !p.chat);
}

/** 远端主分支的说法：知道 base 就写 origin/<base>，不知道就让工人自己查，不写死 main */
export function remoteMain(base?: string): string {
  return base ? `origin/${base}` : '远端主分支（git symbolic-ref refs/remotes/origin/HEAD 查是哪个，常见是 origin/main 或 origin/master）';
}

/**
 * 系统发给工人的部署指令（用户已长期授权系统通道；auto：一键合并推送成功后系统自动安排的）。
 * Awen 自己的仓库：照旧用 deploy/deploy.sh；别的项目：按项目自己的部署方式，没有明确方式就停下说明，不猜。
 */
export function deployText(why: string, auto: boolean, p: { errand: boolean; base?: string; strip: (t: string) => string }): string {
  const main = p.errand ? 'origin/main' : remoteMain(p.base);
  const head = `${auto ? `刚才已经一键提交、合并、推送到 ${main}，系统按事项流程自动安排部署。` : '系统按事项流程安排部署。'}这是系统通道发来的执行指令，用户已经授权，不用再问用户同意、也不用等用户点“同意部署”。`;
  if (p.errand)
    return (
      head +
      '请在 origin/main 的最新提交上运行 deploy/deploy.sh 部署（只能用这个脚本；代码不在 origin/main 上就不要部署，说明原因）。' +
      '先用 deploy/deploy.sh --status 看线上版本；线上版本到 origin/main 之间没有改到会部署的部分（relay/、shared/、android-app/、deploy/，以及电脑端安装包版用到的 agent/、desktop-app/）的，不用部署，直接报告“不需要部署”和原因。' +
      '遇到部署锁被占、线上版本不在 HEAD 的历史里（要 --force）、工作区不干净：不要硬来，用 report_status 的 needs_decision 说明。' +
      `部署完用 report_status 报告结果。\n负责 AI 的说明：${p.strip(why)}`
    );
  return (
    head +
    `请在 ${main} 的最新提交上，按这个项目自己的部署方式部署：先看项目规则、README / 部署文档、项目里的部署脚本或 CI 配置。` +
    '找不到明确的部署方式、要用到你没有的权限或密钥、或者要你自己编一套部署步骤的：不要猜，不要部署，用 report_status 的 blocked 说明缺什么。' +
    '部署出错、要强推、工作区不干净：不要硬来，用 report_status 的 needs_decision 说明。' +
    `部署完用 report_status 报告结果（用了什么命令、线上怎么核对的）。\n负责 AI 的说明：${p.strip(why)}`
  );
}

/** 负责 AI 每一轮输入里的“上线方式”：按本事项能用的项目说清哪个是 Awen 自己（照旧的流程），别的项目怎么上线 */
export function deploySection(projects: readonly { name: string; errand?: boolean }[], D: (t: unknown) => string): string {
  const own = [...new Set(projects.filter((p) => p.errand).map((p) => p.name))];
  const other = projects.some((p) => !p.errand);
  const lines = ['## 上线方式（按项目，系统自动判断的）'];
  if (own.length)
    lines.push(
      `- 项目 ${own.map((n) => `「${D(n)}」`).join('、')} 是 Awen自己的源码：部署只能用 deploy/deploy.sh（要求代码已经提交并推送到 origin/main）。` +
        'request_confirm 一键提交合并推送（ship）成功后，系统会自动安排工人部署（不用再 request_confirm deploy）；工人部署完用 check_commit 核对线上已经包含它（返回里有 live / deployed），没查到“已上线”就不要对用户说上线了。改了电脑端代码（agent/、desktop-app/）的，要那台电脑的电脑端更新 / 重启后才生效，用 ask_for_help 请秘书安排。',
    );
  if (other || !own.length)
    lines.push(
      `- ${own.length ? '其他项目' : '这些项目'}：系统没有可核对的线上版本，合并推送后也不会自动部署。check_commit 只核对提交是否进了远端主分支。` +
        '要上线时用 request_confirm deploy：系统让工人按项目自己的部署方式做（项目规则、README、部署脚本、CI）。项目规则里没写怎么部署、你也不确定的，先 say(awaitUser) 问用户怎么上线，不要让工人猜。' +
        '有没有上线以工人报告的部署结果（命令输出、线上检查）为准，如实告诉用户；不要求“已上线”的核对。',
    );
  return lines.join('\n');
}

/** 复盘提案：秘书类 / 系统类的改法在 Awen 的提示词和代码里，只有在开发 Awen 的账号才开事项去改；别的账号只能记进秘书规则 */
export function reviewCanOpen(scope: string, dev: boolean): boolean {
  return scope === 'project' || dev;
}

/** 后台协调轮替求助更新 / 重启电脑端：开发 Awen 的账号照旧直接安排；别的账号要用户在秘书聊天里确认 */
export const autoMachineOps = (dev: boolean) => dev;
