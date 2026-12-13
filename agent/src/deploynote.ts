// 工人系统提示里讲部署的那一段：只有 Awen自己的源码仓库才写 deploy/deploy.sh 那套规矩，
// 别的项目写通用的（按项目自己的方式，别猜）——不然“绝不要 scp / rsync / 登录服务器”会被套到别人的项目上。
import { isAwenRepo } from './workspace';

export const ERRAND_DEPLOY_NOTE = `- 部署 Awen（项目里有 deploy/deploy.sh 的那个仓库）只能运行 \`deploy/deploy.sh\`：它要求代码已经提交并推送到 origin/main，会拿部署锁、核对线上版本、失败自动回滚。
  绝不要用 scp、rsync、tar 之类往服务器拷文件，也不要登录服务器改代码；代码还没合进 origin/main 时不能部署，告诉用户先合并、推送。
`;

export const GENERIC_DEPLOY_NOTE = `- 部署按这个项目自己的方式做（项目规则、README / 部署文档、项目里的部署脚本或 CI 写的）；没写清楚怎么部署、要用到你没有的权限或密钥的，不要自己猜，用 report_status 说明缺什么。
`;

/** 这个工作目录（项目目录或它的 worktree）对应的部署说明 */
export function deployNote(cwd: string): string {
  let own = false;
  try {
    own = isAwenRepo(cwd);
  } catch {
    own = false;
  }
  return own ? ERRAND_DEPLOY_NOTE : GENERIC_DEPLOY_NOTE;
}
