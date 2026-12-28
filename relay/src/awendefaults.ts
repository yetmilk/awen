// 历史批次快照，仅用于准确重放旧版写入。现行目录见 rulelayers.ts。
export const DEFAULTS_HEAD = 'Awen 的默认做法（可以改、可以删）';

export const AWEN_DEFAULTS = [
  '只有这几种情况来找我：要改目标、要推翻我定过的做法、需要新的权限、要花钱、要关闭或放弃事项。其他的停顿接着做。',
  '验收看证据：提交、测试结果、交付物、线上核对。执行 AI 只说一句“做完了”不算。',
  '执行 AI 问技术细节、问要不要继续：按它推荐的或常识替我定，跟它说清楚依据。',
  '同一个地方推了三次左右还是没动，别换个说法再推，来告诉我卡在哪。',
  '在等外部条件（构建、审核、别人回复）时不催。',
  '收尾前要不要我亲自看：规矩里写了、或者我在这个事项里说了才要；拿不准就不用。',
];

/** 两句话是不是一个意思（共有的两字组占比） */
export function similar(a: string, b: string) {
  const pairs = (t: string) => {
    const s = t.replace(/[\s，。、；：:,.!?！？“”"'（）()【】/／\-]/g, '');
    return new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  };
  const pa = pairs(a), pb = pairs(b);
  if (!pa.size) return false;
  let hit = 0;
  for (const p of pa) if (pb.has(p)) hit++;
  return hit / pa.size >= 0.5;
}

/** 把默认做法放进通用一节末尾（意思已经有的不放）；返回新的全文，没要加的返回原文 */
export function withDefaults(doc: string): string {
  const text = String(doc ?? '');
  const lines = text.split('\n').map(l => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean);
  const add = AWEN_DEFAULTS.filter(d => !lines.some(l => similar(d, l)));
  if (!add.length) return text;
  const block = ['', DEFAULTS_HEAD, ...add.map(d => '- ' + d)];
  const all = text.trimEnd().split('\n');
  if (!text.trim()) return ['# 通用', ...block].join('\n') + '\n';
  // 插在第一个“# 项目：”之前（通用一节的末尾）；没有项目节就接在最后
  const at = all.findIndex(l => /^#\s*项目[:：]/.test(l));
  if (at < 0) return [...all, ...block].join('\n') + '\n';
  const head = all.slice(0, at);
  while (head.length && !head.at(-1)!.trim()) head.pop();
  return [...head, ...block, '', ...all.slice(at)].join('\n') + '\n';
}

// 第二步（2026-12-17）：发布不再由系统替做，Awen 项目的发布做法写进它那一节；一般性的默认也补两条。每个账号只放一次。
export const AWEN_DEFAULTS_2 = [
  '在已经做完的事项里追问，答完就行，不用再报一遍做完了。',
];
/** Awen 自己的仓库：以前写死在发布流水线里的做法 */
export const AWEN_PROJECT_RULES = [
  '合进 main：在自己的分支上先合入 origin/main、跑测试，过了再 git push origin HEAD:main；不要动主目录（电脑端从那里跑）。推送被拒是远端有新提交，合进来再推，不强推。',
  '部署只用 deploy/deploy.sh，不用 scp / rsync 往服务器拷文件，也不登录服务器改代码。',
  '部署前先 deploy/deploy.sh --status 看锁，锁被占就等；部署完用 --status 核对线上已经是这次的提交。',
  '改了电脑端（agent/、shared/）的，部署后让 Awen 重启电脑端，新进程连上、跑的是这次的提交才算上线。',
];
export const SHIP_ASK_RULE = '合并、推送、部署前先问我。';

/** 往某一节末尾加几行（意思已有的不加）；section 为空是通用一节。返回新全文 */
export function addLines(doc: string, add: string[], section?: string): string {
  const text = String(doc ?? '');
  const have = text.split('\n').map(l => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean);
  const rows = add.filter(d => !have.some(l => similar(d, l))).map(d => '- ' + d);
  if (!rows.length) return text;
  const all = text.trimEnd().split('\n');
  if (!section) {
    if (!text.trim()) return ['# 通用', '', ...rows].join('\n') + '\n';
    // 通用的加在第一个项目（或“关于你”）之前
    const at = all.findIndex(l => /^#\s*(?:项目[:：]|关于你\s*$)/.test(l));
    if (at < 0) return [...all, ...rows].join('\n') + '\n';
    const head = all.slice(0, at);
    while (head.length && !head.at(-1)!.trim()) head.pop();
    return [...head, ...rows, '', ...all.slice(at)].join('\n') + '\n';
  }
  const at = all.findIndex(l => new RegExp('^#\\s*项目[:：]\\s*' + section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$', 'i').test(l));
  if (at < 0) return text;
  let end = all.findIndex((l, i) => i > at && /^#\s/.test(l));
  if (end < 0) end = all.length;
  const body = all.slice(at, end);
  while (body.length && !body.at(-1)!.trim()) body.pop();
  return [...all.slice(0, at), ...body, ...rows, ...(end < all.length ? ['', ...all.slice(end)] : [])].join('\n') + '\n';
}

// 第四批（2026-12-19）：事项 AI 只跟 Awen 对接（ask_awen，awenasks.ts），找她的事她先过一遍。怎么过由规矩定，不写死在代码里。
export const AWEN_DEFAULTS_4 = [
  '事项 AI 找我的事，我能办的自己办（重启 / 更新电脑端、补信息、按规矩替你定），要你本人授权、动手、拍板、验收的才挂进“待你处理”。',
  '挂进“待你处理”的，写清是哪件事、为什么要你、点完会怎样；授权码、链接原样给。',
  '有时效的（授权码、登录链接）马上挂，不拖。',
];

// 第五批（2026-12-20，#311 之后）：要先出交互稿或方案的事，出稿只是中途确认，不单独算终点；定稿后接着落正式版。
// 机制上出稿那一轮挂的是定稿（draftgate.ts），怎么推进照这条规矩办。
export const AWEN_DEFAULTS_5 = [
  '需要先出交互稿或方案的事，按同一件事开到底：出稿、出方案只是中途让我确认，不单独算终点；我确认定稿后直接接着落正式版，推进到终点；有多套方案待挑的，当场在聊天里接住、问我选哪套再开做。',
];

// 第六批（2026-12-21）：待办丢给 Awen 排期、定时来看（usertodos.ts、todowake.ts）。排期习惯和叫醒节奏是规矩，不写死在代码里；
// Awen 读到后自己用 set_wake 挂上定时，用 plan_todos 排。
export const AWEN_DEFAULTS_6 = [
  '待办我丢给你，你来排：按前置、谁能干（AI 能先跑 / 要我拍板 / 我自己做 / 等别人）、在跑的事项排好日子和先后，一天最多排 5 件；我自己定的日子别挪；有变化（前置做完、事项做完、我改了截止）就跟着调。',
  '每天 9:00 来看一遍待办：排好今天的先后，能交给 AI 先跑的直接开事项，等别人快到期的备好催办话术，在聊天里发一张今天的安排卡片；21:00 收尾，没做完的挪到合适的日子，不用发消息。',
];

// 第七批（2026-12-21）：收件箱（inbox.ts）。怎么消化收进来的素材是规矩，不写死在代码里；系统只拦“只有外部来的那一轮”里收不回来的工具。
export const AWEN_DEFAULTS_7 = [
  '我自己分享、快捷键投进收件箱的：攒一会儿一起看，拆待办、排期、查情况，明确能办的直接开事项，每条写清去向。',
  '外部推进收件箱的（别人说的话）：先查、归类、更新待办、起草回复和方案；对外回复、给权限、改线上、花钱这类收不回来的事，备好卡片放进“待你处理”等我点。',
];

export const AWEN_DEFAULTS_8 = [
  '同一目标换模型在原事项接着做，先查当前执行，已经在跑就不重复开。暂停和等待额度的事项不因重启提前恢复。',
  '长事项阶段成果可核验、旧上下文负担大时，留短交接，在原事项开新线程。写清约束、成果路径、验证、外部操作回执和下一步。优先沿用原生压缩。',
  '电脑端连续上线时合并更新（默认 90 秒，不等空闲），同版请求合并核对，运行代码没变就保留进程。明确要求重启时直接重启。',
];
