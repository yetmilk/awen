'use strict';

// ============ 状态 ============

const storage = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

const S = {
  token: window.AwenAuth ? AwenAuth.startToken(storage.get('rc_token')) : storage.get('rc_token'), // 分栏里跟外层同一个令牌（authsync.js）
  ws: null,
  connected: false,
  retry: 0,
  reconnectTimer: null,
  machines: [], // [{id, name, online}]
  projects: [], // id 为 "<电脑 id>/<项目 id>"
  sessions: new Map(),
  events: new Map(), // sessionId -> 事件数组（只缓存打开过的会话）
  pending: new Map(), // reqId -> {resolve, reject}
  drafts: {},
  supervisor: null, // 这个账号的总管（SupervisorInfo）；还没有支持总管的电脑时为 null
  tasks: [], // 事项（TaskInfo[]）
};

let swipe = null; // 正在左滑的会话行（见“手势”）

const $ = (sel, el = document) => el.querySelector(sel);
const view = $('#view');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const STATE_TEXT = { running: '运行中', idle: '完成', error: '出错', stopped: '已停止' };

// ============ 图标（线条风格，路径来自 Lucide，ISC 许可） ============
const FILE = '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>';
const FOLDER = '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>';
const ICONS = {
  users: '<circle cx="9" cy="7" r="4"/><path d="M2 21v-2a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v2M16 3a4 4 0 0 1 0 8m2 3a6 6 0 0 1 4 6v1"/>',
  key: '<circle cx="7" cy="17" r="4"/><path d="M10 14 21 3m-4 4 3 3m-6 0 2 2"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  more: '<circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/><circle cx="5" cy="12" r="1.2"/>',
  folder: FOLDER,
  folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  folderPlus: FOLDER + '<path d="M12 10v6"/><path d="M9 13h6"/>',
  chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  diff: FILE + '<path d="M9 12h6"/><path d="M12 9v6"/><path d="M9 17h6"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/>',
  up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
  clip: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  undo: '<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>',
  star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
  drive: '<path d="M22 12H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><path d="M6 16h.01"/><path d="M10 16h.01"/>',
  parent: '<path d="M14 9 9 4 4 9"/><path d="M20 20h-7a4 4 0 0 1-4-4V4"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  git: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  expand: '<path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/>',
  compose: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/>',
  read: FILE + '<path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
  write: FILE + '<path d="M9 15h6"/><path d="M12 18v-6"/>',
  edit: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  todo: '<rect x="3" y="5" width="6" height="6" rx="1"/><path d="m3 17 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>',
  bot: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  tool: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  ok: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  bell: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  install: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  list: '<path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/>',
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  // 品牌标记：Awen 头像（图画在 /awen.svg，由 style.css 的 svg.ic-mark 当背景显示）
  mark: '',
  menu: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/>',
  drawerclose: '<path d="M20 6H10"/><path d="M20 12H10"/><path d="M20 18H10"/><path d="m6 9-3 3 3 3"/>',
  // 负责 AI：一面小旗（牵头的那个）；工人用扳手（tool）
  lead: '<path d="M5 21V4"/><path d="M5 4h12l-2.5 4.5L17 13H5"/>',
};
/** 内联 SVG 图标，颜色跟随文字 */
const ic = (name, cls = '') =>
  `<svg class="ic${name === 'mark' ? ' ic-mark' : ''}${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ICONS.tool}</svg>`;

/**
 * 角色标签：“工人”（干活的 Claude Code 会话，扳手、青色）/“负责 AI”（替你管事项的 AI，小旗、紫色）。
 * 所有同时出现两类的地方（秘书聊天的卡片、事项聊天、需要你、工人会话里负责 AI 发的话）都用它，文字、图标、颜色一致；
 * 卡片 / 消息本身再加 role-worker / role-lead（左边框 + 底色，见 style.css）
 */
const ROLE = { worker: ['tool', '事项'], lead: ['lead', 'Awen'] };
const roleTag = (role) => `<span class="role-tag r-${role}">${ic(ROLE[role][0])}<span>${ROLE[role][1]}</span></span>`;

/** 任务结束了但用户还没打开看过 */
function isUnread(s) {
  return s.state !== 'running' && !!s.finishedAt && s.finishedAt > (s.readAt ?? 0);
}

/** 打开会话时清除“新完成”和“做完了”标记（服务器同步到其他设备）；待处理不清除 */
function markRead(id) {
  const s = S.sessions.get(id);
  if (!s || !(isUnread(s) || s.done) || document.visibilityState !== 'visible') return;
  s.readAt = Math.max(Date.now(), s.finishedAt ?? 0);
  s.done = undefined;
  wsSend({ t: 'mark_read', sessionId: id });
  window.AwenTaskRead?.sent(id, s.finishedAt); // 没送到的重连后补报（taskread.js）
  updateBadge();
}

/** 等你处理的会话 */
const pendingSessions = () =>
  [...S.sessions.values()].filter((s) => s.pending && !s.archivedAt && !window.AwenNeedsFilter?.hidden(s, S.tasks)).sort((a, b) => b.pending.since - a.pending.since);

const PENDING_TAG = {
  decision: ['需要你决定', 'decision'],
  blocked: ['要你动手', 'blocked'],
  failed: ['出问题', 'failed'],
  unreported: ['没说清楚', 'unreported'],
  review: ['要你看看', 'unreported'],
};

/** 待处理卡片：首页“等你”里和会话页顶部共用。inSession：会话页里不显示“打开会话” */
function pendingCard(s, inSession = false) {
  const p = s.pending;
  const [label, cls] = p.held ? ['Awen 先定', 'unreported'] : PENDING_TAG[p.kind] ?? ['需要你', 'unreported'];
  const opts = p.resume != null
    ? `<button class="small-btn" data-action="pending-resume" data-sid="${s.id}" data-do="resume">恢复并发送</button>
       <button class="small-btn ghost" data-action="pending-resume" data-sid="${s.id}" data-do="cancel">取消</button>`
    : (p.options ?? [])
        .map((o, i, all) => `<button class="small-btn${o === (all.includes(p.brief?.recommend) ? p.brief.recommend : all[0]) ? '' : ' ghost'}" data-action="pending-opt" data-sid="${s.id}" data-opt="${i}">${esc(AwenCardMd.plain(o))}</button>`)
        .join('') +
      // 出错 / 额度用完 / 电脑端重启中断：一个“继续”按钮（作为你的消息发给它，接着做）
      (window.AwenPeerNeeds?.cardBtn(s) ?? '') +
      (window.AwenPeerSwitch?.cardBtn(s) ?? '') +
      (p.kind === 'failed' ? `<button class="small-btn${s.peer ? ' ghost' : ''}" data-action="pending-continue" data-sid="${s.id}"${quotaWaiting(s) && !s.autoResume?.failover && !s.autoResume?.fallbackModel ? ' disabled title="额度还没恢复"' : ''}>${s.peer ? '再试一次' : '继续'}</button>` : '') +
      // 会自动继续的：可以取消（之后要你自己点“继续”）
      (autoScheduled(s) ? `<button class="small-btn ghost" data-action="auto-resume-cancel" data-sid="${s.id}">取消自动继续</button>` : '');
  const sys = sysText(s);
  return `<div class="pcard p-${cls} role-worker">
    <div class="pcard-head"><span class="ptag p-${cls}">${sys ? `⚠ ${esc(sys)}` : label}</span>
      ${inSession ? '' : `<span class="pcard-where">${esc(projectLabel(s.projectId))} · ${esc(shortTitle(s.title))}</span>`}
      ${p.by === 'supervisor' ? '<span class="pcard-by" title="Awen 复查或转达时提出的">Awen</span>' : ''}${window.AwenAskTab?.leftHtml(p) || `<span class="pcard-time">${timeAgo(p.since)}</span>`}</div>
    ${p.held || (p.kind === 'decision' && p.options?.length && p.resume == null) ? '' : `<div class="pcard-do"><b>要你做：</b>${esc(pendingTodo(s))}</div>`}
    ${inSession && window.AwenTaskDetail?.dupPendingText?.(p.text) ? '' : AwenCardMd.html(p.text)}${window.awenAccept?.html(p) ?? ''}${window.AwenMine?.cardHtml(s) ?? ''}
    <div class="pcard-actions">${opts}</div>
    <div class="pcard-more">${inSession ? '' : `<a href="#/s/${s.id}">看过程</a>`}<button type="button" data-action="pending-dismiss" data-sid="${s.id}">不用管了</button></div>
  </div>`;
}

/**
 * 系统状态（relay 按报错判断的 pending.sys）：额度用完（几点恢复）/ 电脑端重启，已中断；工人所在的电脑离线也算。
 * 这些显示成会话 / 事项上的状态，不是聊天消息
 */
function quotaUntil(s) {
  if (s.pending?.until) return s.pending.until;
  // 没记下恢复时间：看那台电脑上报的账号状态（账号都被限住时取最早恢复的）
  const ps = machineOf(s.projectId)?.claudeAccounts?.profiles ?? [];
  const lim = ps.map((p) => p.limitedUntil ?? 0).filter((u) => u > Date.now());
  return ps.length && lim.length === ps.length ? Math.min(...lim) : undefined;
}
function sysText(s) {
  const p = s?.pending;
  const ar = autoResumeText(s);
  if (p?.sys === 'quota') {
    const u = quotaUntil(s);
    return (u && u > Date.now() && !ar ? `额度用完 · ${fmtClock(u)} 恢复` : '额度用完') + ar;
  }
  if (p?.sys === 'restart') return '电脑端重启，已中断' + ar;
  if (p?.sys === 'api') return '网络或 API 出错' + ar;
  if (s && !s.archivedAt && (s.pending || s.state === 'running') && machineOf(s.projectId) && !machineOf(s.projectId).online) return '电脑离线';
  if (p?.kind === 'failed' && ar) return (s.peer ? '连接断了' : '出错') + ar;
  return '';
}
/** 安排了自动继续（还没取消、没用完次数）：不用你管 */
const autoScheduled = (s) => !!s?.pending && s.pending.kind === 'failed' && !!s.autoResume && !s.autoResume.off;
/** 自动继续的说明（接在系统状态后面）：· 19:21 自动继续 / · 5 分钟后重试（2/3）/ · 换个账号自动继续 / · 自动重试 3 次都没成功 */
function autoResumeText(s) {
  const ar = s?.autoResume;
  if (!ar || !s.pending || s.pending.kind !== 'failed') return '';
  if (ar.off === 'cancelled') return ' · 已取消自动继续';
  if (ar.off === 'exhausted') return ` · 自动继续了 ${ar.attempt} 次都没成功`;
  if (s.peer && ar.at) { // 借来的型号断线了：两边电脑都连上才接着跑
    if (machineOf(s.projectId)?.online === false) return ' · 你的电脑连上后自动继续';
    if (S.peer?.incoming.find((x) => x.id === s.peer.id)?.problem) return ' · 对方电脑能用了就自动继续';
  }
  const n = ar.max > 1 ? `（${ar.attempt}/${ar.max}）` : '';
  if (!ar.at) return machineOf(s.projectId)?.online === false ? ' · 电脑连上后自动继续' : ' · 正在自动继续';
  if (ar.reason === 'quota' && ar.fallbackModel) return ` · 即将用 ${ar.fallbackModel} 继续`;
  if (ar.reason === 'quota') return ar.failover ? ' · 换个 Claude 账号马上继续' : ` · ${fmtClock(ar.at)} 自动继续`;
  const sec = Math.max(0, Math.round((ar.at - Date.now()) / 1000));
  if (ar.reason === 'restart' || sec < 60) return ` · ${sec <= 5 ? '马上' : `${sec} 秒后`}自动继续${ar.reason === 'api' ? n : ''}`;
  return ` · ${Math.round(sec / 60)} 分钟后重试${n}`;
}
/** 额度用完、还没到恢复时间 */
function quotaWaiting(s) {
  if (s?.pending?.sys !== 'quota') return false;
  const u = quotaUntil(s);
  return !!u && u > Date.now();
}
/** 现在没什么要你做的，只是状态（不算“需要你”）：额度还没恢复、或者会自动继续 */
function sysWaiting(s) {
  return quotaWaiting(s) || autoScheduled(s);
}

/** 待处理的“要你做什么”（一句话） */
function pendingTodo(s) {
  const p = s.pending;
  if (p.resume != null) return '它被你停了：点“恢复并发送”把 Awen 转达的话发出去，或者取消';
  if (window.AwenPeerNeeds?.cardBtn(s)) return '点“不用问我，接着做”就继续；想每次确认就点“再试一次”';
  if (autoScheduled(s)) return '不用管：到时间会自动继续。要马上继续就点“继续”，不想让它自动继续就点“取消自动继续”';
  if (s.autoResume?.off === 'exhausted') return '自动继续了几次都没成功：看看是怎么回事，要接着做就点“继续”';
  if (p.sys === 'quota' && s.autoResume?.fallbackModel && !s.autoResume.off) return `将用 ${s.autoResume.fallbackModel} 接着做`;
  if (p.sys === 'quota') return sysWaiting(s) ? `等额度恢复（${fmtClock(quotaUntil(s))}）后点“继续”接着做` : '额度恢复了就点“继续”接着做';
  if (p.sys === 'restart') return '电脑端重启，任务中断了：点“继续”接着做';
  if (p.sys === 'api') return '网络或 API 出错（403、5xx……），任务中断了：点“继续”接着做';
  switch (p.kind) {
    case 'decision':
      return p.options?.length ? '选一个（拿不准就和它聊）' : '回复它你的决定';
    case 'blocked':
      // 要你本人动手（解锁手机、插线、登录）：弄好了点卡上的按钮（“我已解锁”），会发给它接着做
      return p.options?.length ? `弄好了点“${p.options[0]}”，它就接着做` : '照它说的弄好，回复它一声';
    case 'failed':
      return s.peer ? '换个型号接着跑；或者过一会儿点“再试一次”' : '看看出了什么错；要接着做就点“继续”';
    case 'review':
      return 'Awen 复查后觉得要你看看：看完回复它，或点“不用管了”';
    default:
      return '它没说清楚结果：打开看看，没事就点“不用管了”';
  }
}

const CONFIRM_OPTION = /^(没问题|不用管了?|知道了|可以了?|确认|好的?|没事|ok)$/i;

/** 点了待处理卡片上的选项：把选项文字作为你的消息发给工人 */
function sendPendingOption(sid, i) {
  const s = S.sessions.get(sid);
  const text = i === 'continue' ? (s?.pending ? '继续' : '') : s?.pending?.options?.[i];
  // 点了却发不出去时要说一声，不能静默没反应
  if (!text) return toast(s?.pending ? '没找到这个选项，刷新一下再点' : '这件事已经不在等你选了，刷新一下看看', 'err');
  // 总管升级的待处理点了“没问题 / 不用管了”这类确认：这一步算做完，不发给工人（和服务器上的 CONFIRM_OPTION 一致）
  if (s.pending.by === 'supervisor' && s.pending.resume == null && CONFIRM_OPTION.test(text.trim())) {
    if (!wsSend({ t: 'send', sessionId: sid, text })) return toast('未连接到服务器', 'err');
    s.pending = undefined;
    updateBadge();
    route().name === 'session' ? updateSessionHeader() : render();
    return toast('已确认（前提满足的话这一步会标成做完）');
  }
  const m = machineOf(s.projectId);
  if (!m?.online) return toast(`${m?.name ?? '电脑'} 离线，无法发送`, 'err');
  for (const b of document.querySelectorAll(`[data-action="pending-opt"][data-sid="${sid}"]`)) b.disabled = true;
  if (!wsSend({ t: 'send', sessionId: sid, text })) {
    for (const b of document.querySelectorAll(`[data-action="pending-opt"][data-sid="${sid}"]`)) b.disabled = false;
    return toast('未连接到服务器', 'err');
  }
  // 服务器收到后也会清除；先在本地清掉，连点两下不会发两次
  s.pending = undefined;
  updateBadge();
  route().name === 'session' ? updateSessionHeader() : render();
  toast(`已发送：${text}`);
}

/** 网页标题和桌面图标上显示等你处理的件数 */
function updateBadge() {
  // 角标和首页“N 件事需要你”是同一个数（needsItems）；脚本还没加载完时退回等你处理的会话数
  let n;
  try {
    n = needsCount();
  } catch {
    n = pendingSessions().length;
  }
  // 图标 / 标题上的数字再加上秘书的未读消息数（supread.js）
  const supUnread = window.awenSupRead?.count() ?? 0;
  const all = n + supUnread;
  document.title = all ? `(${all}) Awen` : 'Awen';
  if (!EMBED) try { // 分栏里那份不写角标：两份各写一次会来回跳
    if (all) navigator.setAppBadge?.(all);
    else navigator.clearAppBadge?.();
  } catch {}
  // [native-hook] 状态变了：通知 native.js（桌面角标 / 系统通知等）
  window.dispatchEvent(new CustomEvent('errand-state', { detail: { pendingCount: n, supUnread, sessions: [...S.sessions.values()] } }));
  clearHandledPushesSoon();
}

/**
 * 你已经处理过的事（回答 / 确认 / 事项关闭 / 工人不再等你）：清掉这台设备通知栏里它的网页推送。
 * 网页推送没法由服务器悄悄撤回，所以由打开着的网页来清（手机 App 的推送由服务器通知 App 清）
 */
let clearPushTimer = null;
function clearHandledPushesSoon() {
  if (clearPushTimer || !navigator.serviceWorker?.getRegistration) return;
  clearPushTimer = setTimeout(async () => {
    clearPushTimer = null;
    if (!S.connected || !S.gotState) return; // 数据还没到：先不判断
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      for (const n of (await reg?.getNotifications?.()) ?? []) if (pushHandled(n.tag || n.data?.url || '')) n.close();
    } catch {}
  }, 500);
}
/** 推送的 tag（新：t:<事项> / s:<工人> / sup-confirm:<id>；旧：点开的地址）对应的事已经不等你了 */
function pushHandled(tag) {
  const m = /^(?:t:|\/?#\/t\/)([^/]+)/.exec(tag);
  if (m) {
    const t = S.tasks.find((x) => x.id === decodeURIComponent(m[1]));
    return !t || t.status === 'closed' || !(t.awaiting || t.confirm || t.leadHold);
  }
  const w = /^(?:s:|\/?#\/s\/)([^/]+)/.exec(tag);
  if (w) {
    const x = S.sessions.get(decodeURIComponent(w[1]));
    return !x || !!x.archivedAt || !x.pending;
  }
  const c = /^sup-confirm:(.+)$/.exec(tag);
  if (c) return S.supervisor?.confirm?.id !== c[1];
  // 秘书的紧急提醒：秘书消息都读过了（哪台设备上读的都算）
  if (/^alert:/.test(tag)) return S.supervisor?.readSeq != null && !S.supervisor.unread;
  if (tag === 'unread') return S.supervisor?.readSeq != null && !S.supervisor.unread; // “你有 N 条未读消息”：读完了就清
  return false;
}

/** 列表里的标题：只取第一行，去掉 Markdown 符号 */
function shortTitle(t) {
  const line = String(t ?? '').split('\n').find((l) => l.trim()) ?? '';
  return line.replace(/[`*#>_~]/g, '').trim() || '新会话';
}

/** 事项编号：标题前的小灰字“#12”（用户跟秘书说编号指代事项；旧版 relay 发的事项没有编号就不显示） */
const tnoHtml = (t) => (t?.no ? `<span class="tno">#${Number(t.no)}</span>` : '');
/** 纯文字处（下拉框、弹层标题、提示）：“#12 ” */
const tnoText = (t) => (t?.no ? `#${Number(t.no)} ` : '');

/** 有实体键盘的设备（电脑）上 Enter 直接发送；手机上 Enter 换行 */
const ENTER_SENDS = matchMedia('(hover: hover) and (pointer: fine)').matches;

/** 轻提示；action = { label, fn } 时带一个按钮（比如“撤销”），显示得久一点 */
function toast(text, type = '', action = null) {
  const box = $('#toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.className = 'toast-act';
    b.textContent = action.label;
    b.onclick = () => {
      el.remove();
      action.fn();
    };
    el.append(b);
  }
  box.appendChild(el);
  const ms = action ? 4500 : 2600;
  setTimeout(() => el.classList.add('out'), ms);
  setTimeout(() => el.remove(), ms + 400);
}

/** 底部弹出的操作菜单（像手机 App 的 action sheet） */
function sheet(title, items, cancelText = '取消') {
  const d = document.createElement('dialog');
  d.className = 'sheet';
  d.innerHTML = `<div class="sheet-in">${title ? `<div class="sheet-title">${esc(title)}</div>` : ''}
    <div class="sheet-group">${items
      .map((it, i) => `<button class="sheet-item${it.danger ? ' danger' : ''}${it.info ? ' info' : ''}" data-i="${i}"${it.disabled ? ' disabled' : ''}>
        ${esc(it.label)}${it.bar != null ? meter(it.bar) : ''}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`)
      .join('')}</div>
    <button class="sheet-item cancel" data-i="-1">${esc(cancelText)}</button></div>`;
  document.body.append(d);
  const openedAt = Date.now();
  const close = () => {
    d.classList.add('closing');
    setTimeout(() => d.close(), 160);
  };
  d.addEventListener('click', (e) => {
    if (Date.now() - openedAt < 400) return; // 长按松手时的那次点击不算
    if (e.target === d) return close(); // 点空白处关闭
    const b = e.target.closest('.sheet-item');
    if (!b) return;
    close();
    items[+b.dataset.i]?.fn?.();
  });
  d.addEventListener('close', () => d.remove());
  d.showModal();
}

// ============ 用量：上下文和额度 ============

/** 用量的颜色等级 */
const level = (p) => (p >= 90 ? 'lv-hi' : p >= 70 ? 'lv-mid' : 'lv-ok');

function meter(p) {
  return `<span class="meter ${level(p)}"><i style="width:${Math.min(100, Math.max(0, p))}%"></i></span>`;
}

function fmtTokens(n) {
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(n);
}

function fmtReset(ts) {
  if (!ts) return '';
  const d = ts - Date.now();
  if (d <= 0) return '即将重置';
  const h = Math.floor(d / 3600e3);
  const m = Math.round((d % 3600e3) / 60e3);
  if (d < 86400e3) return h ? `${h} 小时 ${m} 分钟后重置` : `${m} 分钟后重置`;
  const t = new Date(ts);
  return `${t.getMonth() + 1}/${t.getDate()} 周${'日一二三四五六'[t.getDay()]} ${t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} 重置`;
}

/** 首页电脑名旁边的额度简写：5h 72% · 周 7% */
function quotaBadge(m) {
  if (window.AwenQuota) return AwenQuota.chip(m); // 三家里用得最多的那家，点开同一个额度浮层（quota.js）
  const ws = m.usage?.windows ?? [];
  const pick = ['five_hour', 'seven_day'].map((k) => ws.find((w) => w.key === k)).filter(Boolean);
  if (!pick.length && !m.claudeAccounts) return '';
  const top = Math.max(0, ...ws.map((w) => w.percent));
  const active = activeClaudeAccount(m);
  const text = [active?.label, ...pick.map((w) => `${w.key === 'five_hour' ? '5h' : '周'} ${w.percent}%`)].filter(Boolean).join(' · ');
  return `<button class="quota ${level(top)}" data-action="usage" data-machine="${esc(m.id)}" title="Claude 账号与额度">${esc(text)}</button>`;
}

function activeClaudeAccount(machine) {
  const accounts = machine.claudeAccounts;
  return accounts?.profiles.find((profile) => profile.id === accounts.active);
}

const CLAUDE_LOGIN_STATUS = {
  signed_in: '已登录', signed_out: '未登录', signing_in: '请在该电脑的浏览器完成登录', login_failed: '登录未完成，可重试',
};

/** 跑活时报登录失效（loginFailedAt）和登录流程没走完分开说 */
const claudeLoginText = (p) => (p.auth === 'login_failed' && p.loginFailedAt ? '登录已失效，请重新登录' : CLAUDE_LOGIN_STATUS[p.auth]);

function claudeLoginPending(profile) {
  return ['signed_out', 'signing_in', 'login_failed'].includes(profile.auth);
}

/** 用量详情：会话的上下文（在会话页时）+ 这台电脑 Claude 账号的额度 */
function usageSheet(machine, session) {
  const items = [];
  const c = session?.context;
  if (c) {
    items.push({
      info: true,
      label: `上下文 ${c.percent}%`,
      bar: c.percent,
      sub: `已用 ${fmtTokens(c.tokens)} / ${fmtTokens(c.max)} tokens${
        c.percent >= 80 ? '。快满了，Claude 会自动压缩早期对话；换个话题建议新开会话' : ''
      }`,
    });
  } else if (session) items.push({ info: true, label: '上下文', sub: '任务完成一次后显示' });
  if (machine?.claudeAccounts) {
    const { active, profiles } = machine.claudeAccounts;
    for (const p of profiles) {
      const nowActive = p.id === active;
      const limited = p.limitedUntil > Date.now();
      items.push({
        label: nowActive ? `新会话默认 · ${p.label}` : `设为新会话默认 · ${p.label}`,
        sub: claudeLoginPending(p) ? claudeLoginText(p)
          : limited ? `暂不可用 · ${fmtReset(p.limitedUntil).replace('重置', '可重试')}` : nowActive ? '会话实际使用的账号可能不同' : '更改这台电脑的新会话默认账号',
        info: nowActive && !limited,
        disabled: !machine.online || claudeLoginPending(p),
        fn: nowActive && !limited ? undefined : async () => {
          try {
            await request({ t: 'select_claude_account', machineId: machine.id, accountId: p.id });
            toast(`新会话默认使用「${p.label}」`);
          } catch (err) {
            toast(err.message, 'err');
          }
        },
      });
    }
  }
  const u = machine?.usage;
  if (u?.windows.length) {
    for (const w of u.windows) items.push({ info: true, label: `${w.label}已用 ${w.percent}%`, bar: w.percent, sub: fmtReset(w.resetsAt) });
  } else items.push({ info: true, label: 'Claude 额度', sub: machine?.online ? '还没有查到（需要更新电脑端程序，或者是 API key 登录）' : '电脑离线，查不到' });
  const foot = [machine?.name, u?.plan && `${u.plan[0].toUpperCase()}${u.plan.slice(1)} 版`, u && `${timeAgo(u.at)}更新`].filter(Boolean).join(' · ');
  const title = machine?.claudeAccounts ? 'Claude 账号与额度' : '用量';
  sheet(foot ? `${title} · ${foot}` : title, items, '关闭');
}

// ============ 归档 ============

/** 归档 / 取消归档，先在本地生效，再同步到服务器和其他设备 */
function archive(ids, archived, { undo = true } = {}) {
  ids = ids.filter((id) => {
    const s = S.sessions.get(id);
    return s && !!s.archivedAt !== archived && (!archived || s.state !== 'running');
  });
  if (!ids.length) return archived ? toast('运行中的会话不能归档', 'err') : undefined;
  if (!wsSend({ t: 'archive', sessionIds: ids, archived })) return toast('未连接到服务器', 'err');
  for (const id of ids) {
    const s = S.sessions.get(id);
    s.archivedAt = archived ? Date.now() : undefined;
    if (archived) s.readAt = Math.max(s.readAt ?? 0, s.finishedAt ?? 0);
  }
  updateBadge();
  const r = route();
  if (r.name === 'home' || r.name === 'project') render();
  else updateSessionHeader();
  const n = ids.length > 1 ? ` ${ids.length} 个会话` : '';
  toast(archived ? `已归档${n}` : `已取消归档${n}`, '', undo ? { label: '撤销', fn: () => archive(ids, !archived, { undo: false }) } : null);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 非 HTTPS 时 clipboard API 不可用，退回老办法
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('已复制');
}

function fmtClock(ts) {
  const d = new Date(ts);
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

// ============ 路由 ============

function route() {
  const parts = (hashBase(location.hash).slice(1) || '/').split('/').filter(Boolean); // ~ 后面是右侧分栏（panel.js）
  if (parts[0] === 'p') return { name: 'project', id: decodeURIComponent(parts[1] ?? '') };
  if (parts[0] === 'new') return { name: 'new', id: decodeURIComponent(parts[1] ?? '') };
  if (parts[0] === 's') return { name: parts[2] === 'diff' ? 'diff' : parts[2] === 'files' ? 'files' : parts[2] === 'term' ? 'term' : 'session', id: parts[1] };
  if (parts[0] === 'add') return { name: 'add', id: decodeURIComponent(parts[1] ?? '') };
  if (parts[0] === 'settings') return parts[1] === 'memory' || parts[1] === 'prefs' || parts[1] === 'rules' ? { name: 'memory' } : { name: 'settings', sub: parts[1] ?? '', id: decodeURIComponent(parts[2] ?? '') };
  // #/t/<id>/ask：打开事项并滚到在等你的那个问题 / 确认（秘书聊天里的事项卡片）
  if (parts[0] === 't') {
    const id = decodeURIComponent(parts[1] ?? '');
    const t = S.tasks.find(x => x.id === id);
    if (t?.direct && t.sessionIds[0] && S.taskEdit !== id) return { name: 'session', id: t.sessionIds[0], taskId: id };
    return { name: 'task', id, focus: parts[2] === 'ask' };
  }
  if (parts[0] === 'w') return { name: 'workers' };
  if (parts[0] === 'needs') return { name: 'needs', id: parts[1] };
  if (parts[0] === 'todo') return { name: 'todo' }; // 待办（todos.js）
  if (parts[0] === 'inbox') return parts[1] ? { name: 'ibx', id: decodeURIComponent(parts[1]) } : { name: 'inbox' }; // 收件箱（inbox.js）
  if (parts[0] === 'feedback-pool') return parts[1] ? { name: 'fbpool_item', id: decodeURIComponent(parts[1]) } : { name: 'fbpool' }; // 管理员反馈池（feedback-quick.js）
  if (parts[0] === 'sup') return { name: 'sup', source: parts[1] === 'ask' ? parts[2] : undefined };
  if (parts[0] === 'tasks') return { name: 'tasks' };
  if (parts[0] === 'pg') return { name: 'pg', id: decodeURIComponent(parts[1] ?? '') }; // 项目页（projpage.js）
  if (parts[0] === 'invite') return { name: 'invite', id: parts[1] ?? '' };
  return { name: 'home' };
}

// ---- 像 App 一样的页面切换 ----
// 页面层级：越深越“靠右”。前进时新页面从右边滑进来，返回时当前页面向右滑走。
const DEPTH = { home: 0, sup: 0, tasks: 0, pg: 1, needs: 1, todo: 1, inbox: 1, ibx: 2, fbpool: 1, fbpool_item: 2, workers: 1, project: 1, settings: 1, task: 1, new: 2, session: 2, memory: 2, prefs: 2, diff: 3, files: 3, term: 3, add: 3 };
const curHash = () => location.hash || '#/';

/** 每个页面的“上一级”，用于从通知 / 链接直接打开时也能正常返回 */
function parentOf(r) {
  if (r.name === 'diff' || r.name === 'files' || r.name === 'term') return `#/s/${r.id}`;
  if (r.name === 'memory' || r.name === 'prefs') return settingsParent(r.name);
  if (r.name === 'settings' && r.sub) return settingsParent(r.sub, r.id);
  if (r.name === 'ibx') return '#/inbox';
  if (r.name === 'fbpool_item') return '#/feedback-pool';
  if (r.name === 'task' || r.taskId) return '#/'; // 事项关掉就回首页（Awen），不回事项列表
  if (r.name === 'session') {
    const tk = taskOfSession(r.id);
    if (tk?.direct) return '#/';
    if (tk) return `#/t/${encodeURIComponent(tk.id)}`; // 事项的执行 AI：上一级是事项页
    const pid = S.sessions.get(r.id)?.projectId;
    return S.sessions.get(r.id)?.archivedAt && pid ? `#/p/${encodeURIComponent(pid)}` : '#/';
  }
  return '#/';
}

/** 记住每个列表页的滚动位置，返回时恢复 */
const scrollMem = new Map();
function saveScroll() {
  const page = $('.page');
  if (page && S.shownHash) scrollMem.set(S.shownHash, page.scrollTop);
  saveTimelineScroll();
}

/** 只记住 Awen 主聊天的位置；事项会话每次进入都看最新消息 */
const tlScroll = new Map();
function saveTimelineScroll() {
  const tl = $('#timeline');
  const id = tl?.closest('#sup-chat') ? S.supervisor?.id : null;
  if (!tl || !id) return;
  if (isNearBottom(tl)) tlScroll.delete(id);
  else tlScroll.set(id, tl.scrollTop);
}
function restoreScroll() {
  return S.sameView ? ($('.page')?.scrollTop ?? 0) : (scrollMem.get(curHash()) ?? 0);
}

const REDUCE_MOTION = matchMedia('(prefers-reduced-motion: reduce)');

function navRender(dir) {
  saveScroll();
  dir = navFlat(dir); // 电脑上一律不滑（navanim.js）
  if (dir === 'none' || REDUCE_MOTION.matches || !S.token || EMBED) return render();
  if (dir === 'swap') return void (render(), navSwapFade()); // 同级切换：只淡入内容（navanim.js）
  const root = document.documentElement;
  if (document.startViewTransition) {
    root.dataset.nav = dir;
    navTagBar(true); // 顶栏原地淡入淡出，不跟着整页滑（navanim.js）
    const t = navBarOwn(document.startViewTransition(() => (render(), navTagBar(true))));
    t.ready.catch(() => {}); // 被下一次切换打断时不算错误
    t.finished.finally(() => (delete root.dataset.nav, navBarDone(t))).catch(() => {});
    return;
  }
  // 不支持 View Transitions 的浏览器：只给新页面一个滑入动画
  render();
  view.animate(
    dir === 'fade' ? [{ opacity: 0 }, { opacity: 1 }] : dir === 'back'
      ? [{ transform: 'translateX(-24%)', opacity: 0.4 }, { transform: 'none', opacity: 1 }]
      : [{ transform: 'translateX(36%)', opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' },
  );
}

/** 地址变了（返回键、手势、通知跳转）就切换页面 */
function onLocation(forced) {
  // popstate 和 hashchange 常常一起来；页面切换是异步的，用 navHash 防止切两次
  if (navResetPending()) return; // navReset 正在退回第一条记录（navplan.js）
  panelNormalize(); // #/t/<id>、#/s/<id> 换成“主区 ~ 分栏”（panel.js）
  if (curHash() === (S.navHash ?? S.shownHash)) return;
  window.AwenSplit?.leave(); // 全屏 ⇄ 分屏：记下看到哪，另一边接着看（splitview.js）
  if (panelOnlyChange()) return; // 只是右侧分栏变了：主区不重画
  S.prevHash = S.shownHash;
  S.navHash = curHash();
  const dir = navDir(S.shownRoute, route()); // 前进还是返回、从抽屉点进来的淡入（navanim.js）
  // 从侧边栏或返回键切换秘书和全部事项时，不滑动（手机上淡入）
  if (isMainPage(S.shownRoute) && isMainPage(route())) forced = isDesk() ? 'none' : 'fade';
  else if (forced !== 'none' && navSibling(S.shownRoute, route())) forced = 'swap'; // 同级切换不整页滑（navanim.js）
  navRender(dir === 'fade' && (!forced || forced === 'forward') ? 'fade' : forced ?? dir);
}
/** 侧边栏里的两个主入口（秘书 / 事项） */
function isMainPage(r) {
  return !!r && ['home', 'sup', 'tasks'].includes(r.name);
}
window.addEventListener('popstate', () => onLocation());
window.addEventListener('hashchange', () => onLocation());

/** 前进到新页面（replace：替换当前页面，比如新建会话完成后进入会话；anim: 'none' 不要切换动画） */
/**
 * 历史记录里的 n（在应用内往前走了几步）。只认这次加载的页面自己加的记录（d === PAGE_DOC）：
 * 刷新（或别的整页加载）之前的记录属于旧页面，history.back() 回到那里会再整页加载一次（又一次刷新），所以当 0 处理。
 */
const PAGE_DOC = Math.random().toString(36).slice(2);
function histN() {
  const st = history.state;
  return st && st.d === PAGE_DOC ? (st.n ?? 0) : 0;
}
function histState(n) {
  return { n, d: PAGE_DOC };
}

function go(hash, { replace = false, anim = 'forward' } = {}) {
  if (EMBED) return void (hash !== curHash() && embedGo(hash, replace)); // 分栏里那份：交给外面记历史（panel.js）
  hash = panelTarget(hash); // 事项 / 事项的执行 AI：在右侧分栏打开（panel.js）
  const keep = !replace && panelKeepChain(hash); // 分栏开着时左栏切同级主区：分栏留着（panel.js）
  if (keep) return navReset(keep, anim);
  if (hash === curHash()) return;
  if (!replace) {
    const plan = navPlan(hash); // 平级跳转（事项到事项、事项到设置……）：不在历史里叠页面（navplan.js）
    if (plan.replace) replace = true;
    else if (plan.chain) return navReset(plan.chain, anim);
  }
  const n = histN() + (replace ? 0 : 1);
  saveScroll();
  const st = { ...histState(n), ps: panelStart(hash, n) }; // ps：右侧分栏从哪条记录开始开着（panel.js）
  replace ? history.replaceState(st, '', hash) : history.pushState(st, '', hash);
  onLocation(anim);
}

/** 顶栏的返回：有上一页就真的后退（和手机返回键一致），没有就换成上一级页面 */
function goBack() {
  if (EMBED) return window.parent.awenPanelBack?.();
  if (panelCur() && histN() === 0) return panelClose();
  if (histN() > 0) return history.back();
  saveScroll();
  history.replaceState(histState(0), '', parentOf(route()));
  onLocation('back');
}

// 从通知或收藏直接打开某个会话时，这一页是浏览器历史里的第一页，按返回键本来会直接退出。
// 新版 Chrome：用 CloseWatcher 接住安卓返回键，改为回到上一级页面（见 syncBackGuard）。
// 其他浏览器：在它下面垫一个上一级页面。（Chrome 会跳过这种没有点击就加的记录，所以 Chrome 不用这个办法）
// [native-hook] 安卓 App 的 WebView 里返回键不会触发 CloseWatcher，改用垫页面的办法（返回键另见 native.js 的 errandHandleBack）
const HAS_CLOSE_WATCHER = typeof window.CloseWatcher === 'function' && !/ErrandAndroid\//.test(navigator.userAgent);
(function initHistory() {
  if (EMBED) return history.replaceState(histState(0), '');
  panelBoot();
  // 刷新过（历史里已经有旧页面的记录）：不再垫页面，当作第一页；返回键回上一级（goBack），不会退回旧页面再整页加载
  // panelInitState：开着分栏刷新的，记下分栏从这一条开始（panel.js）
  if (history.state?.n != null) return history.replaceState(panelInitState(histState(0)), '');
  const r = route();
  if ((r.name === 'home' && !location.hash.includes('~')) || HAS_CLOSE_WATCHER) return history.replaceState(panelInitState(histState(0)), '');
  const cur = curHash();
  history.replaceState(histState(0), '', parentOf(r));
  history.pushState(panelInitState(histState(1)), '', cur);
})();

/** 当前页面是历史里的第一页、又不是首页时，接住返回键，回到上一级而不是退出 */
let backGuard = null;
function syncBackGuard() {
  // 只在手机上用（电脑上 CloseWatcher 会接管 Esc 键，打字时容易误触）
  const need = HAS_CLOSE_WATCHER && !ENTER_SENDS && !!S.token && histN() === 0 && (route().name !== 'home' || !!panelCur());
  if (need && !backGuard) {
    try {
      backGuard = new CloseWatcher();
      backGuard.onclose = () => {
        backGuard = null;
        goBack();
      };
    } catch {}
  } else if (!need && backGuard) {
    backGuard.destroy();
    backGuard = null;
  }
}

// 应用已经开着时点通知：Service Worker 发消息过来，在应用内跳转（返回键能回到原来的页面）
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.t !== 'open' || EMBED) return;
  errandOpenUrl(e.data.url);
});
/**
 * 在应用内打开一个同源地址（只换 #/… 页面，不整页加载）。安卓 App 点通知时原生层先调它（MainActivity.openPushUrl），
 * 返回 false（不是本页面能处理的地址）才整页加载。
 */
function errandOpenUrl(url) {
  if (EMBED) return window.parent.errandOpenUrl(url);
  try {
    const u = new URL(url, location.href);
    if (u.origin !== location.origin || u.pathname !== location.pathname) return false;
    if (u.hash) go(u.hash);
    return true;
  } catch {
    return false;
  }
}
window.errandOpenUrl = errandOpenUrl;

// ============ 网络 ============

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${S.token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') {
    logout();
    throw new Error('登录已过期');
  }
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function wsSend(msg) {
  if (S.ws?.readyState === WebSocket.OPEN) {
    S.ws.send(JSON.stringify(msg));
    return true;
  }
  return false;
}

function request(msg, timeoutMs) {
  return new Promise((resolve, reject) => {
    const reqId = Math.random().toString(36).slice(2);
    if (!wsSend({ ...msg, reqId })) return reject(new Error('未连接到服务器'));
    if (!timeoutMs) return S.pending.set(reqId, { resolve, reject });
    const timer = setTimeout(() => {
      S.pending.delete(reqId);
      reject(new Error('服务器未回复，请重试'));
    }, timeoutMs);
    S.pending.set(reqId, {
      resolve: value => { clearTimeout(timer); resolve(value); },
      reject: error => { clearTimeout(timer); reject(error); },
    });
  });
}

let deployUntil = 0;
let quietSwitchUntil = 0;

function connect() {
  if (!S.token || S.ws) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws?role=client&token=${encodeURIComponent(S.token)}${PAGE_BUILD ? `&build=${PAGE_BUILD}` : ''}`);
  S.ws = ws;
  ws.onopen = () => {
    S.connected = true;
    deployUntil = 0;
    S.retry = 0;
    const r = route();
    if (r.name === 'session' || r.name === 'diff') subscribe(r.id);
    S.supPresent = undefined; // 新连接：重新上报是否开着总管聊天
    sendBeat();
    renderBanner();
    termReconnected(); // 终端重新接上
  };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = (e) => {
    if (S.ws !== ws) return;
    if (e.code === 1012) {
      deployUntil = Date.now() + 15000;
      quietSwitchUntil = Date.now() + 2500;
      setTimeout(renderBanner, 2550);
    }
    S.ws = null;
    S.connected = false;
    renderBanner();
    for (const p of S.pending.values()) p.reject(new Error('连接断开'));
    S.pending.clear();
    // 服务器主动断开（账号停用、密码在别处改了）：立刻检查令牌，失效就退出登录
    if (e.code === 4001 && !S.changingPw) api('/api/me').catch(() => {});
    scheduleReconnect();
  };
}

function scheduleReconnect() {
  clearTimeout(S.reconnectTimer);
  const delay = Date.now() < deployUntil ? 350 + Math.random() * 400 : Math.min(15000, 500 * 2 ** S.retry++);
  S.reconnectTimer = setTimeout(async () => {
    // 连续失败几次后检查一下令牌是否过期（过期会自动退出登录）
    if (S.retry > 3) await api('/api/push/key').catch(() => {});
    connect();
  }, delay);
}

/** 心跳：告诉服务器页面在不在前台（你在不在软件里）。秘书只在你在的时候定时汇报 */
function sendBeat() {
  if (S.token) wsSend({ t: 'heartbeat', visible: document.visibilityState === 'visible' });
}
setInterval(() => document.visibilityState === 'visible' && sendBeat(), 60000);

// 手机切回前台时立刻重连，不等退避计时
document.addEventListener('visibilitychange', () => {
  sendBeat();
  supPresenceSync();
  const r = route();
  if (document.visibilityState === 'visible' && r.name === 'session') markRead(r.id);
  if (document.visibilityState === 'visible' && S.token && !S.ws) {
    clearTimeout(S.reconnectTimer);
    S.retry = 0;
    connect();
  }
});
setInterval(() => wsSend({ t: 'ping' }), 25000);

/** 第一次打开会话时只拉最近这么多条，更早的点“显示更早的消息”再加载 */
const HISTORY_TAIL = 150;

/** 这个页面是哪个版本（服务器在首页里写的 app.js?v=<commit 前 12 位>；本地开发没有） */
const PAGE_BUILD = (() => {
  try {
    return new URL(document.currentScript.src).searchParams.get('v') || '';
  } catch {
    return '';
  }
})();

/**
 * 这个页面和服务器之间的协议版本。服务器在 state.relay.minClientProto 里写它最少要多少（relay/src/clientcompat.ts）。
 * 只在做了老页面确实用不了的改动时，两边一起加 1：老页面会提示“必须刷新”（仍然要用户点，不会自己刷新）。
 */
const CLIENT_PROTO = 1;

/**
 * 服务器部署了新版本：页面（包括安卓 App、桌面端里的）还在跑旧代码。
 * 任何情况都不自动刷新（会打断正在看的会话、滚动位置、输入框里没发的字），只在底部提示“Awen 有更新”，用户点了才刷新；
 * 不点就继续用旧页面。服务器说这个页面太旧、协议对不上时，提示改成“必须刷新”，也不能关掉，但还是要用户自己点。
 */
function pageOutdated(build, minProto = 0) {
  // 右侧分栏里那份（EMBED，panel.js）：提示条只在最外层挂一条，交给外面（外面刷新时分栏一起重新加载）。
  // 以前两份各挂一条，电脑布局底部左右各一条一样的提示（2026-12-13）
  if (EMBED) {
    try {
      window.parent.pageOutdated?.(build, minProto);
    } catch {}
    return;
  }
  const must = minProto > CLIENT_PROTO;
  window.AwenBoot?.prefetch(build); // 后台先把新版本的脚本样式下载进缓存，点“刷新”时就快了（boot.js）
  const key = `rc_update_later_${build}`;
  let later = false;
  try {
    later = sessionStorage.getItem(key) === '1';
  } catch {}
  let bar = document.getElementById('reload-bar');
  if (bar && bar.dataset.must === String(must)) return;
  if (!must && later) return;
  bar?.remove();
  bar = document.createElement('div');
  bar.id = 'reload-bar';
  bar.className = `reload-bar${must ? ' must' : ''}`;
  bar.dataset.must = String(must);
  bar.innerHTML = must
    ? '<span>网页有更新：这个页面版本太旧，部分功能已经用不了，请刷新</span><button class="small-btn" type="button" data-reload>刷新</button>'
    : `<span>网页有新内容${/Errand(Android|IOS)\//.test(navigator.userAgent) || window.ErrandAndroid?.isApp ? '（手机 App 不变）' : ''}，刷新就能用上</span><button class="small-btn" type="button" data-reload>刷新</button><button class="small-btn ghost" type="button" data-later aria-label="稍后">稍后</button>`;
  bar.querySelector('[data-reload]').addEventListener('click', reloadKeepingPlace);
  bar.querySelector('[data-later]')?.addEventListener('click', () => {
    try {
      sessionStorage.setItem(key, '1');
    } catch {}
    bar.remove();
  });
  document.body.appendChild(bar);
}

/**
 * 用户点了“刷新”：先把没发的字、滚动位置存起来，刷新后放回去（回到同一页、同一位置）。
 * 分栏里那份（同源 iframe，和外面共用 sessionStorage）用自己的键；外面刷新时也替它存一份（分栏跟着重新加载）。
 */
const CARRY_KEY = EMBED ? 'rc_reload_carry_embed' : 'rc_reload_carry';
function saveCarry() {
  try {
    saveScroll();
    sessionStorage.setItem(
      CARRY_KEY,
      JSON.stringify({ at: Date.now(), drafts: S.drafts, scroll: [...scrollMem], tl: [...tlScroll] }),
    );
  } catch {}
}
function reloadKeepingPlace() {
  saveCarry();
  try {
    document.querySelector('#tpanel iframe')?.contentWindow?.saveCarry?.();
  } catch {}
  location.reload();
}
(function restoreCarry() {
  try {
    const raw = sessionStorage.getItem(CARRY_KEY);
    if (!raw) return;
    sessionStorage.removeItem(CARRY_KEY);
    const c = JSON.parse(raw);
    if (!c || Date.now() - c.at > 5 * 60_000) return;
    Object.assign(S.drafts, c.drafts || {});
    for (const [k, v] of c.scroll || []) scrollMem.set(k, v);
    for (const [k, v] of c.tl || []) tlScroll.set(k, v);
  } catch {}
})();

function subscribe(sessionId) {
  if (!S.events.has(sessionId)) S.events.set(sessionId, []);
  const list = S.events.get(sessionId);
  // 实时推送可能比首屏先到。首屏没确认前，重连和重试都要拉完整的最近一页。
  if (!list.length && !list.loaded) list.loaded = false;
  // 重连后还没补齐时（synced === false），从断线前收全的那条往后要：中间插进来的实时消息不能当成“前面都有了”
  const afterSeq = list.loaded === false ? 0 : list.synced === false ? list.solid : (list.at(-1)?.seq ?? 0);
  wsSend({ t: 'subscribe', sessionId, afterSeq, tail: HISTORY_TAIL });
}

// 每次打开只自动补发一次。绑定当前时间线，切页、换账号或收到历史后旧定时器失效。
function watchSessionHistory(id, tl) {
  const list = S.events.get(id);
  if (list.loaded !== false) return;
  const waiting = () => tl.isConnected && S.events.get(id) === list && !list.loaded;
  const retry = () => {
    if (!waiting()) return;
    if (!S.ws) {
      clearTimeout(S.reconnectTimer);
      connect(); // onopen 会订阅当前会话
    } else if (S.ws.readyState === WebSocket.OPEN) subscribe(id);
  };
  setTimeout(() => {
    if (!waiting()) return;
    retry();
    const loading = tl.querySelector('.tl-loading');
    if (loading) loading.innerHTML = '<span class="spinner"></span>正在重新加载对话…';
    setTimeout(() => {
      if (!waiting()) return;
      // 实时消息可能已经移除了原来的加载行。
      if (!tl.querySelector('.tl-loading')) tl.insertAdjacentHTML('afterbegin', '<div class="tl-loading"></div>');
      const row = tl.querySelector('.tl-loading');
      row.innerHTML = '对话加载超时<button class="link" type="button">重试</button>';
      row.querySelector('button').onclick = () => {
        row.innerHTML = '<span class="spinner"></span>正在加载对话…';
        retry();
        watchSessionHistory(id, tl);
      };
    }, 6000);
  }, 5000);
}

/** 加载更早的消息，插到前面，保持当前看到的位置不动 */
async function loadEarlier(btn) {
  const id = route().id;
  const list = S.events.get(id);
  if (!list?.length) return;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>正在加载…';
  try {
    const { events, more } = await request({ t: 'history', sessionId: id, beforeSeq: list[0].seq, limit: 300 });
    if (!btn.isConnected || S.events.get(id) !== list) return;
    const have = new Set(list.map((e) => e.seq));
    list.unshift(...events.filter((e) => !have.has(e.seq)));
    list.sort((a, b) => a.seq - b.seq);
    list.more = more;
    if (route().id !== id) return;
    const tl = $('#timeline');
    const top = tl.getBoundingClientRect().top;
    const row = [...tl.querySelectorAll(':scope > [data-seq]')].find(el => el.getBoundingClientRect().bottom > top);
    const offset = row && row.getBoundingClientRect().top - top;
    const fromBottom = tl.scrollHeight - tl.scrollTop;
    tl.__stick = false;
    tl.innerHTML = '';
    appendToTimeline(list, false, true);
    const anchor = row && tl.querySelector(`:scope > [data-seq="${row.dataset.seq}"]`);
    if (anchor) tl.__align(anchor, offset);
    else tl.scrollTop = tl.scrollHeight - fromBottom;
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
    btn.textContent = '显示更早的消息';
  }
}

function onMessage(m) {
  if (m.t === 'terms' || m.t.startsWith('term_')) return termOnMessage(m); // 终端
  if (m.t === 'datadir_progress') return ddOnProgress(m); // 数据目录迁移进度（datadir.js）
  switch (m.t) {
    case 'peer_view': return peerChanged(m.peer);
    case 'state': {
      S.peer = m.peer;
      S.machines = m.machines ?? [];
      S.projects = m.projects;
      S.projGroups = m.projGroups ?? []; // 生效的项目，含没有位置的（projloc.js）
      S.sessions = new Map(m.sessions.map((s) => [s.id, s]));
      S.tasks = m.tasks ?? [];
      S.classes = m.classes ?? []; // 各类事归谁定（together.js）
      window.AwenMine?.onMarks(m.mineMarks);
      S.needsOrder = m.needsOrder; // 待你处理按哪几档排（needsorder.js）
      S.uasks = m.uasks ?? []; // 待你处理里执行中途登记的（asktab.js）
      S.todos = m.todos ?? []; // 待办（todos.js）
      S.todoMeta = m.todoMeta ?? {}; // 待办的排期信息（todos.js）
      S.inbox = m.inbox ?? []; // 收件箱（inbox.js）
      S.gotState = true; // 收到过完整状态（清已处理的推送前要有）
      // 服务器换了版本（部署过）：这个页面的代码是旧的（WebSocket 重连不会重新加载网页），提示用户刷新（不自动刷新）。
      // 页面知道自己的版本（app.js?v=）就直接比；不知道（本地开发、没有 VERSION）就看服务器版本有没有变
      const prevCommit = S.relay?.commit;
      S.relay = m.relay ?? {};
      const now = S.relay.commit?.slice(0, 12);
      const minProto = Number(S.relay.minClientProto) || 0;
      if (now && (PAGE_BUILD ? PAGE_BUILD !== now : prevCommit && prevCommit.slice(0, 12) !== now)) pageOutdated(now, minProto);
      else if (minProto > CLIENT_PROTO) pageOutdated(now || '?', minProto);
      S.latest = m.latest;
      const wasSup = isSupView();
      S.supervisor = m.supervisor ?? null; noteDefaults();
      window.AwenTaskRead?.resend();
      awenSupRead.onInfo(true); // 断线 / 重启时没送到的已读先补上，再算数字（supread.js）
      renderBanner();
      scheduleShell();
      updateBadge();
      const r = route();
      if (isSupView()) {
        if (!wasSup || !$('#sup-chat')) render();
        else {
          supChrome();
          subscribe(S.supervisor.id); // 重连后补上断线期间的消息
          // 电脑上下线后附件条要跟着变（电脑回来时显示离线期间失败的附件和重试按钮）
          renderTray();
        }
        supPresenceSync(true);
      } else if (['home', 'tasks', 'project', 'workers', 'sup', 'needs', 'pg', 'todo', 'inbox', 'ibx'].includes(r.name)) render();
      else if (r.name === 'new') {
        updateNewForm(true);
        updateTaskChip();
      } else if (r.name === 'settings') loadSettings();
      else if (r.name === 'task') renderTask(r.id);
      else if (r.name === 'memory') loadMemory();
      else if (r.name === 'prefs') loadPrefs();
      else if (r.name === 'add') addpRefresh(r.id); // 添加项目页：电脑掉线 / 连上、项目列表变了要跟着变（addproj.js）
      else if (r.name === 'session' && r.taskId && !$('#s-title')) render();
      else if (r.name !== 'invite') {
        // 直接打开会话链接时，初次 render 还没有会话的已读时间。
        if (r.name === 'session' && $('#timeline .tl-loading')) AwenTaskRead.open(S.sessions.get(r.id));
        updateSessionHeader();
        markRead(r.id);
      }
      break;
    }
    case 'session': {
      S.sessions.set(m.session.id, m.session);
      document.querySelectorAll('#timeline .habit-line').forEach(box => syncHabit(box, m.session));
      scheduleShell();
      updateBadge();
      const r = route();
      if (isSupView()) supChrome();
      else if (r.name === 'home' || r.name === 'tasks' || r.name === 'workers' || (r.name === 'project' && r.id === m.session.projectId)) render();
      else if (r.name === 'task') renderTask(r.id);
      else if (r.name === 'needs') renderNeeds();
      else if (r.id === m.session.id) {
        updateSessionHeader();
        markRead(r.id); // 正在看着它完成的，不算未读
      }
      break;
    }
    case 'supervisor': {
      const wasSup = isSupView();
      S.supervisor = m.supervisor; noteDefaults();
      awenSupRead.onInfo();
      scheduleShell();
      // 手机上总管上线 / 离线：首页在聊天和工人列表之间切换
      if (isSupView() !== wasSup && (route().name === 'home' || route().name === 'sup')) render();
      else if (isSupView()) supChrome();
      else if (route().name === 'tasks') render();
      else if (route().name === 'task') renderTask(route().id);
      else if (route().name === 'settings') renderSettings();
      else if (route().name === 'memory') renderMemory();
      else if (route().name === 'needs') renderNeeds();
      updateBadge(); // 秘书请你确认的操作也算“需要你”
      supPresenceSync();
      break;
    }
    case 'tasks': {
      S.tasks = m.tasks ?? [];
      onTasksChanged();
      break;
    }
    case 'todos': {
      window.AwenTodo?.onList(m);
      break;
    }
    case 'delegates': {
      window.AwenDelegates?.onList(m);
      break;
    }
    case 'inbox': {
      window.AwenInbox?.onList(m);
      break;
    }
    case 'mine_marks': {
      window.AwenMine?.onMarks(m.marks);
      break;
    }
    case 'classes': {
      S.classes = m.classes ?? [];
      onTasksChanged();
      break;
    }
    case 'needs_order': {
      S.needsOrder = m.order;
      onTasksChanged();
      break;
    }
    case 'uasks': {
      S.uasks = m.asks ?? [];
      onTasksChanged();
      updateBadge();
      break;
    }
    case 'task_board': {
      // 看板状态变了（relay 按工人事件实时算的）：原地更新，不用整个事项列表重发
      for (const [id, b] of Object.entries(m.states ?? {})) {
        const t = S.tasks.find((x) => x.id === id);
        if (!t) continue;
        if (b) t.board = b;
        else delete t.board;
      }
      if (isSupView()) boardPaint();
      break;
    }
    case 'memory': {
      if (route().name === 'memory') loadMemory();
      break;
    }
    case 'prefs': {
      if (route().name === 'prefs') loadPrefs();
      break;
    }
    case 'machine': {
      const i = S.machines.findIndex((x) => x.id === m.machine.id);
      if (i < 0) break;
      const accountsChanged = !!S.machines[i].claudeAccounts !== !!m.machine.claudeAccounts;
      S.machines[i] = m.machine;
      window.AwenQuota?.sync();
      if (accountsChanged) scheduleShell();
      if ($('#nt-project')) lmNewSync();
      if ($('#peer-form')) peerRefresh();
      updateBadge();
      const r = route();
      if (isSupView()) supChrome();
      else if (r.name === 'home' || r.name === 'tasks' || r.name === 'workers') render();
      else if (r.name === 'needs') renderNeeds();
      else if (r.name === 'session') updateSessionHeader();
      else if (r.name === 'settings') settingsMachineChanged(m.machine.id); // 电脑的版本、更新进度、内存、Claude 账号
      break;
    }
    case 'events': {
      const list = S.events.get(m.sessionId);
      // 带 more 的只有第一次打开时的回复（实时推送不带），记下“更早还有没有”
      if (list && m.more != null && !list.loaded) {
        list.more = m.more;
        list.loaded = true;
      }
      if (list && m.sub) list.synced = true; // 断线期间的补齐了（supread.js 据此才敢算“前面都看过”）
      addEvents(m.sessionId, m.events);
      // 空历史或整页都已由实时推送送达时，addEvents 不会触发渲染。
      if (m.more != null && route().name === 'session' && route().id === m.sessionId && $('#timeline .tl-loading')) {
        appendToTimeline([]);
      }
      onWorkspaceEvents(m.sessionId, m.events);
      // 实时推来的秘书消息（不是打开时拉的历史）：不在秘书聊天时电脑上右下角弹一条（未读数由 relay 的 supervisor 带来，supread.js）
      if (m.more == null && m.sessionId === S.supervisor?.id) for (const ev of m.events) awenSupRead.onLive(ev);
      if (m.more == null) window.AwenVoice?.onLive(m.sessionId, m.events); // 自动播报、通话里等回复（voice.js）
      break;
    }
    case 'voice_stream': {
      window.AwenVoice?.onStream?.(m);
      break;
    }
    case 'reply': {
      const p = S.pending.get(m.reqId);
      if (!p) return;
      S.pending.delete(m.reqId);
      m.ok ? p.resolve(m.data) : p.reject(new Error(m.error));
      break;
    }
  }
}

function addEvents(sessionId, events) {
  const list = S.events.get(sessionId);
  if (!list) {
    // 没打开过的会话不缓存，进入时再完整拉取。
    // 例外：正在新建会话时，服务器先推第一条消息再回复——先存下来，进入会话页时直接显示，不用等加载
    if (S.creating && S.earlyEvents) S.earlyEvents.set(sessionId, [...(S.earlyEvents.get(sessionId) ?? []), ...events]);
    return;
  }
  // 刚打开会话时，实时推送的新事件可能比历史记录先到（新建会话时最常见，第一句话会丢）。
  // 所以按 seq 去重合并，发现插到了前面就整段重画。
  const have = new Set(list.map((e) => e.seq));
  const fresh = events.filter((e) => !have.has(e.seq));
  if (sessionId === S.supervisor?.id) {
    // 总管聊天：第一次加载（可能是空的）也要把“正在加载”换掉
    const first = !list.shown;
    const last = list.length ? list[list.length - 1].seq : 0;
    list.shown = true;
    list.push(...fresh);
    list.sort((a, b) => a.seq - b.seq);
    // 总管带按钮问的事也算“需要你”：首页横幅、需要你页、角标跟着变
    if (fresh.length) {
      // 总管问你的事（问题卡片、按钮）也算件数：角标、左栏、聊天顶部“还有 N 件等你”一起更新
      updateBadge();
      scheduleShell();
      if (isSupView()) setTimeout(supChrome);
      if (route().name === 'tasks') render();
      if (route().name === 'needs') renderNeeds();
    }
    if (route().name === 'task' && fresh.some((e) => e.taskId === route().id || e.kind === 'sup_choice')) renderTask(route().id);
    const tl = $('#timeline');
    if (!isSupView() || !tl) return;
    if (first || !fresh.every((e) => e.seq > last)) {
      const atBottom = first || isNearBottom(tl);
      tl.innerHTML = '';
      return supAppend(list, atBottom, first);
    }
    return supAppend(fresh);
  }
  if (fresh.some((e) => e.kind === 'deliver')) window.artBarRefresh?.();
  const leadTask = S.tasks.find((t) => t.leadId === sessionId);
  if (leadTask) {
    // 事项负责 AI 的聊天：第一次加载（可能是空的）也要把“正在加载”换掉
    const first = !list.shown;
    list.shown = true;
    // 负责 AI 没等你回答又问了一次：原来那条问题原地改了（同一个 seq，带 editedAt）
    let edited = false;
    for (const e of events) {
      if (!have.has(e.seq) || !e.editedAt) continue;
      const i = list.findIndex((x) => x.seq === e.seq);
      if (i >= 0 && list[i].editedAt !== e.editedAt) (list[i] = e), (edited = true);
    }
    list.push(...fresh);
    list.sort((a, b) => a.seq - b.seq);
    if ((fresh.length || first || edited) && route().name === 'task' && route().id === leadTask.id) renderTask(leadTask.id);
    return;
  }
  if (!fresh.length) return;
  queueSeen(sessionId, fresh); // 发出的消息出现在对话里了：拿掉“发送中 / 没发出去”气泡（queue.js）
  const last = list.length ? list[list.length - 1].seq : 0;
  const inOrder = fresh.every((e) => e.seq > last);
  list.push(...fresh);
  if (!inOrder) list.sort((a, b) => a.seq - b.seq);
  if (S.chatOpen === sessionId) {
    // “和它聊”展开着：只换掉对话那一块
    const box = document.querySelector(`[data-ichat="${CSS.escape(sessionId)}"] .ichat-log`);
    const s = S.sessions.get(sessionId);
    if (box && s) {
      const tmp = document.createElement('div');
      tmp.innerHTML = inlineChatHtml(s);
      box.innerHTML = tmp.querySelector('.ichat-log').innerHTML;
      box.scrollTop = box.scrollHeight;
    }
  }
  const r = route();
  if (r.name !== 'session' || r.id !== sessionId) return;
  if (inOrder) return appendToTimeline(fresh);
  const tl = $('#timeline');
  if (!tl) return;
  const reading = !tl.__stick;
  const pos = reading && AwenScroll.save(tl);
  tl.innerHTML = '';
  appendToTimeline(list, !reading);
  if (reading) AwenScroll.restore(pos, tl);
}

// ============ 渲染：通用 ============

/** 项目所在的电脑（项目 id 形如 "<电脑 id>/<项目 id>"） */
function machineOf(projectId) {
  const p = S.projects.find((x) => x.id === projectId);
  const id = p?.machineId ?? String(projectId ?? '').split('/')[0];
  return S.machines.find((m) => m.id === id);
}

/** 当前页面对应的电脑；首页返回 null */
function currentMachine() {
  const r = route();
  if (r.name === 'project' || (r.name === 'new' && r.id)) return machineOf(r.id);
  if (r.name === 'add') return S.machines.find((m) => m.id === r.id);
  if (r.name === 'session' || r.name === 'diff') return machineOf(S.sessions.get(r.id)?.projectId);
  return null;
}

function renderBanner() {
  const b = $('#banner');
  if (!S.token) return (b.innerHTML = '');
  const m = currentMachine();
  const anyOnline = S.machines.some((x) => x.online);
  if (Date.now() < quietSwitchUntil && (!S.connected || (m && !m.online) || !anyOnline)) return;
  if (!S.connected) b.innerHTML = '<div class="banner warn">连接中断，正在重连…</div>';
  else if (m && !m.online) b.innerHTML = `<div class="banner warn">${esc(m.name)} 离线：可以查看历史，但无法启动任务</div>`;
  else if (m && netBad(m)) b.innerHTML = `<div class="banner warn">${esc(m.name)} ${esc(netBadText(m))}：新任务先排队，恢复后自动开始</div>`;
  else if (m && netPartial(m).length) b.innerHTML = `<div class="banner warn">${esc(m.name)} ${esc(netPartial(m).map((p) => p.text).join('；'))}：用这个引擎的任务先排队，其他照常</div>`;
  else if (route().name === 'home' && S.machines.length && !anyOnline)
    b.innerHTML = '<div class="banner warn">电脑都不在线：可以查看历史，但无法启动任务</div>';
  else b.innerHTML = '';
}

function timeAgo(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return new Date(ts).toLocaleDateString();
}

function pill(state, unread = false) {
  return `<span class="pill s-${state}${unread ? ' unread' : ''}">${unread && state === 'idle' ? '新完成' : STATE_TEXT[state] ?? state}</span>`;
}

/** 列表里的状态：普通“完成”不显示，只标出需要注意的 */
function rowStatus(state, unread) {
  if (state === 'idle' && !unread) return '';
  return pill(state, unread);
}

/** 项目名；有多台电脑时前面加上电脑名 */
function projectLabel(projectId) {
  const project = S.projects.find((p) => p.id === projectId);
  const name = project?.name ?? projectId;
  const m = machineOf(projectId);
  return S.machines.length > 1 && m ? `${m.name} · ${name}` : name;
}

function sessionRow(s, showProject) {
  const unread = isUnread(s);
  const preview = s.state === 'running' ? '' : s.preview;
  const arch = !!s.archivedAt;
  // 外层 .swipe 用来左滑归档：滑开后露出底下的 .swipe-bg
  return `<div class="swipe${arch ? ' archived' : ''}" data-sid="${s.id}">
    <div class="swipe-bg"><span>${arch ? '取消归档' : s.state === 'running' ? '运行中' : '归档'}</span></div>
    <div class="row s-row${unread ? ' unread' : ''}${s.state === 'running' ? ' running' : ''}" data-href="#/s/${s.id}" role="link" tabindex="0">
    <span class="row-dot"></span>
    <div class="row-main">
      <div class="row-top"><span class="row-title">${esc(shortTitle(s.title))}</span><span class="row-time">${timeAgo(s.updatedAt)}</span></div>
      ${preview ? `<div class="row-preview">${esc(preview)}</div>` : ''}
      ${showProject || s.state !== 'idle' || unread
        ? `<div class="row-meta">${rowStatus(s.state, unread)}${showProject ? `<span>${esc(projectLabel(s.projectId))}</span>` : ''}</div>`
        : ''}
    </div>
    ${s.state === 'running' ? '' : `<button class="row-arch" data-action="archive" data-sid="${s.id}" title="${arch ? '取消归档' : '归档'}">${ic(arch ? 'undo' : 'archive')}</button>`}
    </div></div>`;
}

/** 列表页用：内容没变就不重画（运行中的会话每条事件都会触发刷新，重画会打断点击和滚动） */
function setView(html) {
  if (view.__html === html) return false;
  // 同一页数据变了重画（不是换页）：按视野里的锚点保持位置（scrollkeep.js）。调用方会先把 scrollTop 设回原值，锚点补偿放到之后（同一帧里，不闪）
  const tok = S.sameView ? AwenScroll.save($('.page')) : null;
  view.innerHTML = html;
  view.__html = html;
  // 调用方特意滚到别处（回到顶、贴到底）的不动：只在它把位置设回原值时补偿
  if (tok?.key) queueMicrotask(() => { const pg = $('.page'); if (S.sameView && pg && Math.abs(pg.scrollTop - tok.top) < 2) AwenScroll.restore(tok, pg); });
  return true;
}

function render() {
  // 正在左滑某一行时先不重绘，松手后再补上
  if (swipe?.lock === 'x') return void (S.renderPending = true);
  saveTimelineScroll();
  // 宽屏上改动和文件在右栏：直接打开会话，右栏展开到对应标签
  const r0 = route();
  if (isDesk() && S.token && (r0.name === 'diff' || r0.name === 'files' || r0.name === 'term')) {
    railOpen(r0.name);
    history.replaceState(history.state, '', `#/s/${r0.id}`);
  }
  // 从事项卡片点进来（#/t/<id>/ask）：记下要定位到问题，地址换回 #/t/<id>（再点同一张卡片也能定位）
  if (r0.name === 'task' && r0.focus) {
    S.focusAsk = { id: r0.id, at: Date.now() };
    history.replaceState(history.state, '', `#/t/${encodeURIComponent(r0.id)}`);
  }
  window.AwenSplit?.seed();
  S.sameView = S.shownHash === curHash();
  S.shownHash = S.navHash = curHash();
  S.shownRoute = route();
  if (EMBED) document.documentElement.dataset.eroute = S.shownRoute.name; // 分栏里：事项 / 会话页不要“返回”（style.css）
  syncBackGuard();
  renderBanner();
  queueMicrotask(renderShell); // 宽屏的左栏和右栏，等中栏画完再画
  if (!S.sameView) view.__html = null; // 换了页面：下次 setView 一定重画
  const r = route();
  // 只有首页和项目页用 setView；其他页面（登录、邀请、设置……）直接改 innerHTML，之后回到列表页必须重画
  if (!S.token || !['home', 'project', 'workers', 'tasks'].includes(r.name) || isSupView()) view.__html = null;
  queueMicrotask(supPresenceSync);
  // 登录 / 申请使用 / 注册链接页是静态表单：同一页再次 render（如浏览器的“安装到桌面”事件）不重画，免得清掉已经填的内容
  if (S.sameView && (r.name === 'invite' || !S.token) && view.querySelector('#login-form, #invite-form, .apply-page')) return;
  if (r.name === 'invite') return renderInvite(r.id);
  if (!S.token && /^#\/apply\b/.test(location.hash) && window.AwenApply) return window.AwenApply.render(view); // 申请使用（apply.js）
  if (!S.token) return renderLogin();
  if (r.name === 'settings') {
    if (!S.sameView || !S.settings) loadSettings();
    return renderSettings();
  }
  if ((r.name === 'memory' || r.name === 'prefs') && !S.me && !S.sameView) loadSettings();
  if (r.name === 'memory') {
    if (!S.sameView || !S.mem.info) loadMemory();
    return renderMemory();
  }
  if (r.name === 'prefs') {
    if (!S.sameView || !S.prefs.info) loadPrefs();
    return renderPrefs();
  }
  if (r.name === 'task') return renderTask(r.id, !S.sameView);
  if (r.name === 'needs') return renderNeeds();
  if (r.name === 'todo' && window.AwenTodo) return AwenTodo.render();
  if ((r.name === 'inbox' || r.name === 'ibx') && window.AwenInbox) return AwenInbox.render();
  if ((r.name === 'fbpool' || r.name === 'fbpool_item') && window.AwenQuickFeedback) return AwenQuickFeedback.render();
  if (r.name === 'pg') return renderProjGroup(r.id);
  if (r.name === 'project') return renderProject(r.id);
  if (r.name === 'new') return renderNew(r.id);
  if (r.name === 'session') return renderSession(r.id);
  if (r.name === 'diff') return renderDiff(r.id);
  if (r.name === 'files') return renderFilesPage(r.id);
  if (r.name === 'term') return renderTermPage(r.id);
  if (r.name === 'add') return renderAdd(r.id);
  if (isSupView()) return renderSup();
  if (r.name === 'tasks' && S.supervisor) return renderTaskHome();
  return renderHome(r.name === 'workers' || r.name === 'sup' || r.name === 'tasks');
}

// ============ 登录 ============

function renderLogin() {
  view.innerHTML = `<div class="login">
    <div class="login-mark"><img class="brand-ic" src="/icon.svg" alt=""></div>
    <h1>Awen</h1><p class="muted small">话不多，交给它就稳了</p>
    <form id="login-form">
      <input id="username" placeholder="用户名" autocomplete="username" autocapitalize="off" required />
      <input type="password" id="password" placeholder="密码" autocomplete="current-password" required />
      <button type="submit">登录</button><p id="login-err" class="err-text"></p></form>
    <p class="apply-foot" id="apply-entry"></p></div>`;
  window.AwenApply?.mountLogin(); // 没有账号？申请使用（apply.js）
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const { token, account } = await api('/api/login', { username: $('#username').value, password: $('#password').value });
      signedIn(token, account);
    } catch (err) {
      $('#login-err').textContent = err.message;
    }
  };
}

/** 登录 / 注册成功：换上新令牌重新连接 */
function signedIn(token, account) {
  S.token = token;
  S.me = account;
  storage.set('rc_token', token);
  const old = S.ws;
  S.ws = null;
  old?.close();
  S.sessions = new Map();
  S.events = new Map();
  S.settings = null; // 上一个账号的设置页数据（包括只显示一次的令牌）不能留给新账号
  connect();
  render();
  window.AwenOnboard?.check(account); // 新账号第一次使用的配置（onboard.js）
}

/** manual：你点了“退出登录”（会把这台手机的 App 推送一起关掉）；登录过期等自动退出不动推送 */
function logout(manual) {
  if (EMBED && window.AwenAuth?.embedLost(S.token)) return; // 分栏里那份：交给外层判断（authsync.js）
  S.peer = undefined;
  if (S.token) window.dispatchEvent(new CustomEvent('errand-logout', { detail: { token: S.token, manual: manual === true } })); // [native-hook]
  const token = S.token;
  S.token = null;
  S.me = null;
  if (window.AwenAuth?.mayClear(token) ?? true) storage.set('rc_token', null); // 只清自己那个，别清掉别处刚登的新令牌
  S.ws?.close();
  S.ws = null;
  S.settings = null;
  render();
}

// ============ 邀请注册 ============

function renderInvite(token) {
  view.innerHTML = `<div class="login">
    <div class="login-mark"><img class="brand-ic" src="/icon.svg" alt=""></div>
    <h1>Awen</h1>
    <p class="muted small" id="invite-info">正在检查邀请链接…</p>
    <form id="invite-form" hidden>
      <input id="username" placeholder="用户名（登录时用）" autocomplete="username" autocapitalize="off" required />
      <input type="password" id="password" placeholder="密码（至少 8 位）" autocomplete="new-password" minlength="8" required />
      <input type="password" id="password2" placeholder="再输一次密码" autocomplete="new-password" required />
      <button type="submit">创建账号</button><p id="login-err" class="err-text"></p></form></div>`;
  fetch(`/api/invite?token=${encodeURIComponent(token)}`)
    .then((r) => r.json().then((d) => (r.ok ? d : Promise.reject(new Error(d.error || r.statusText)))))
    .then((d) => {
      if (route().name !== 'invite') return;
      $('#invite-info').textContent = `你收到了 Awen 的邀请，设置用户名和密码就能开始用。邀请 ${fmtClock(d.expiresAt)} 前有效。${
        S.token ? '（注册后会退出当前登录的账号）' : ''}`;
      $('#invite-form').hidden = false;
    })
    .catch((err) => {
      if (route().name !== 'invite') return;
      $('#invite-info').innerHTML = `${esc(err.message)}<br><a class="link" href="#/">${S.token ? '回到首页' : '去登录'}</a>`;
    });
  $('#invite-form').onsubmit = async (e) => {
    e.preventDefault();
    if ($('#password').value !== $('#password2').value) return void ($('#login-err').textContent = '两次输入的密码不一样');
    try {
      const { token: t, account } = await api('/api/signup', {
        invite: token,
        username: $('#username').value,
        password: $('#password').value,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      history.replaceState(histState(0), '', '#/');
      signedIn(t, account);
      toast('账号建好了，Awen 在聊天里等你');
    } catch (err) {
      $('#login-err').textContent = err.message;
    }
  };
}

// ============ 设置 ============

/** 设置页的数据：{ me, tokens, others, members }；新生成的电脑配置和邀请链接只显示这一次 */
async function loadSettings() {
  try {
    const { account } = await api('/api/me');
    S.me = account;
    const [mach, mem] = await Promise.all([
      api('/api/machines'),
      account.role === 'admin' ? api('/api/admin/members') : null,
    ]);
    S.settings = { ...S.settings, me: account, tokens: mach.tokens, others: mach.others, members: mem?.members ?? [] };
    S.settings.error = '';
  } catch (err) {
    S.settings = { ...S.settings, error: err.message };
  }
  // 直达表单时可能先画页面再拿到账号。只补左栏，保留正在输入的内容。
  const nav = $('.sg-nav');
  if (nav && nav.childElementCount !== settingsCategories().length) nav.outerHTML = settingsNav(nav.dataset.category);
  if (route().name === 'settings') renderSettings();
}

function agentConfig(token, machineId, machineName) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return JSON.stringify({ relayUrl: `${proto}://${location.host}/ws`, agentToken: token, machineId, machineName }, null, 2);
}

function claudeLabelDialog(machine, profile) {
  const d = document.createElement('dialog');
  d.className = 'sheet';
  const title = profile ? '重命名 Claude 账号' : '添加 Claude 账号';
  d.setAttribute('aria-label', title);
  d.innerHTML = `<form class="sheet-in claude-form"><div class="sheet-title">${title} · ${esc(machine.name)}</div>
    <label class="set-form">显示名称<input name="label" value="${esc(profile?.label ?? '')}" maxlength="40" placeholder="例如 工作账号" required></label>
    ${profile ? '' : '<p class="muted small">填写名称后，在这台电脑的浏览器里完成 Claude 登录。</p>'}
    <p class="err-text small" role="alert" hidden></p>
    <div class="set-actions"><button class="small-btn" type="submit">${profile ? '保存' : '打开 Claude 登录'}</button>
      <button class="small-btn ghost" type="button">取消</button></div></form>`;
  const form = d.querySelector('form');
  const submit = form.querySelector('[type="submit"]');
  const error = form.querySelector('[role="alert"]');
  form.querySelector('[type="button"]').onclick = () => d.close();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const label = form.elements.label.value.trim();
    if (!label) {
      error.textContent = '请输入账号名称';
      error.hidden = false;
      return;
    }
    submit.disabled = true;
    error.hidden = true;
    try {
      const cmd = profile ? { action: 'rename', accountId: profile.id, label } : { action: 'add', label };
      await request({ t: 'manage_claude_account', machineId: machine.id, ...cmd });
      d.close();
      toast(profile ? '已保存账号名称' : `请在「${machine.name}」的浏览器完成登录`);
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      submit.disabled = false;
    }
  };
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}

function claudeProfileSheet(machine, profile) {
  const manage = async (action, message) => {
    try {
      await request({ t: 'manage_claude_account', machineId: machine.id, accountId: profile.id, action });
      toast(message);
    } catch (err) {
      toast(err.message, 'err');
    }
  };
  const items = swProfileActions(machine, profile);
  if (machine.claudeAccounts.active !== profile.id && !claudeLoginPending(profile)) {
    items.push({ label: '设为新会话默认账号', fn: async () => {
      try {
        await request({ t: 'select_claude_account', machineId: machine.id, accountId: profile.id });
        toast(`新会话默认使用「${profile.label}」`);
      } catch (err) { toast(err.message, 'err'); }
    } });
  }
  if (profile.auth === 'signing_in') items.push({ label: '取消登录', fn: () => manage('cancel_login', '正在取消登录') });
  else items.push({ label: profile.auth === 'signed_in' ? '重新登录' : '登录',
    sub: profile.id === 'default' ? '用于该电脑的默认 Claude Code 登录' : `在「${machine.name}」的浏览器授权`,
    fn: () => manage('login', `请在「${machine.name}」的浏览器完成登录`) });
  items.push({ label: '刷新登录状态', fn: () => manage('refresh', '正在检查 Claude 登录状态') });
  if (profile.id !== 'default') {
    items.push({ label: '重命名', fn: () => claudeLabelDialog(machine, profile) });
    items.push({ label: '从 Awen 移除', danger: true, fn: () => {
      sheet(`移除「${profile.label}」？`, [{ label: '移除账号', sub: '该账号会退出 Awen 的候选列表，本机登录仍可使用。', danger: true,
        fn: () => manage('remove', '已从 Awen 移除该账号') }]);
    } });
  }
  sheet(`${machine.name} · ${profile.label}`, items);
}

// 设置页的界面在 settings.js（分组列表 + 子页）

async function createMachine(machineId, machineName) {
  try {
    const r = await api('/api/machines', { machineId, machineName });
    S.settings.adding = null;
    S.settings.newMachine = { machineName: r.machineName, config: agentConfig(r.token, r.machineId, r.machineName) };
    await loadSettings();
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function settingsAction(action, el) {
  const st = S.settings;
  try {
    if (action === 'add-machine') {
      st.adding = { machineId: el.dataset.mid ?? '', machineName: el.dataset.name ?? '' };
      st.newMachine = null;
      return go('#/settings/add');
    } else if (action === 'cancel-add-machine') st.adding = null;
    else if (action === 'dismiss-new') {
      st.newMachine = null;
      st.adding = null;
      return goBack();
    }
    else if (action === 'copy-cfg') return copyText(st.newMachine?.config ?? '');
    else if (action === 'copy-invite') return copyText(st.invite?.url ?? '');
    else if (action === 'revoke-token') {
      return setConfirm(`吊销「${el.dataset.name}」的令牌？`, '吊销', '这台电脑会立即断开，要重新生成令牌才能再接入。', async () => {
        try {
          await api('/api/machines/revoke', { id: el.dataset.id });
          toast('已吊销');
        } catch (err) {
          toast(err.message, 'err');
        }
        loadSettings();
      });
    } else if (action === 'legacy-token') {
      const enable = !!el.dataset.enabled;
      const run = async () => {
        try {
          const { account } = await api('/api/admin/legacy-token', { enabled: enable });
          st.me = S.me = account;
          toast(enable ? '已重新启用' : '已停用');
        } catch (err) {
          toast(err.message, 'err');
        }
        loadSettings();
      };
      return enable ? run() : setConfirm('停用旧版共享令牌？', '停用', '还在用它的电脑会立即断开，要换成专属令牌才能再接入。', run);
    } else if (action === 'invite') {
      const { token, expiresAt } = await api('/api/admin/invites', {});
      st.invite = { url: `${location.origin}/#/invite/${token}`, expiresAt };
    } else if (action === 'member-disable') {
      const disabled = !!el.dataset.disabled;
      const run = async () => {
        try {
          st.members = (await api('/api/admin/members/disable', { id: el.dataset.id, disabled })).members;
        } catch (err) {
          toast(err.message, 'err');
        }
        if (route().name === 'settings') renderSettings();
      };
      return disabled ? setConfirm(`停用「${el.dataset.name}」？`, '停用', '它会立即退出登录，所有电脑断开。之后可以重新启用。', run) : run();
    } else if (action === 'set-tz') {
      const { account } = await api('/api/me/settings', { timezone: el.dataset.tz });
      st.me = S.me = account;
    }
  } catch (err) {
    toast(err.message, 'err');
  }
  if (route().name === 'settings') renderSettings();
}

// ============ 首页 ============

const PROJECT_PREVIEW = 5; // 首页每个项目最多直接列出几个会话

/** 用户手动展开 / 收起过的项目：{ 项目 id: true/false } */
function projOpenMap() {
  try {
    return JSON.parse(storage.get('rc_proj_open') || '{}');
  } catch {
    return {};
  }
}

function setProjOpen(pid, open) {
  const m = projOpenMap();
  m[pid] = open;
  storage.set('rc_proj_open', JSON.stringify(m));
}

/** 工人列表：电脑 → 项目（可展开）→ 会话。没有总管（或手机上总管离线）时它就是首页；asPage：#/w 页面 */
function renderHome(asPage = false) {
  updateBadge();
  const prevScroll = restoreScroll();
  const all = [...S.sessions.values()].filter((s) => !s.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt);
  const openMap = projOpenMap();
  const nUnread = all.filter(isUnread).length;
  const waiting = pendingSessions();
  const finished = all.filter((s) => s.done && !s.pending).sort((a, b) => b.done.at - a.done.at);
  const waitBlock = waiting.length
    ? `<section class="wait"><div class="wait-head">等你 (${waiting.length})</div>${waiting.map((s) => decisionCard(s)).join('')}</section>`
    : '';
  const doneOpen = S.sameView ? !!$('.done-sec')?.open : false;
  const doneBlock = finished.length
    ? `<details class="done-sec"${doneOpen ? ' open' : ''}><summary><span class="chev">${ic('right')}</span>做完了 (${finished.length})
        <button class="link small" data-action="ack-done">全部知道了</button></summary>
        <div class="list">${finished
          .map(
            (s) => `<a class="done-row" href="#/s/${s.id}"><div class="done-title">${esc(projectLabel(s.projectId))} · ${esc(shortTitle(s.title))}</div>
              <div class="done-sum">${esc(s.done.summary)}</div><div class="row-meta"><span>${timeAgo(s.done.at)}</span></div></a>`,
          )
          .join('')}</div></details>`
    : '';

  const projBlock = (p) => {
    const own = all.filter((s) => s.projectId === p.id);
    const nArch = [...S.sessions.values()].filter((s) => s.archivedAt && s.projectId === p.id).length;
    const href = `#/p/${encodeURIComponent(p.id)}`;
    const more =
      own.length > PROJECT_PREVIEW
        ? `<a class="proj-more" href="${href}">查看全部 ${own.length} 个会话${nArch ? ` · 已归档 ${nArch}` : ''}${ic('right')}</a>`
        : nArch
          ? `<a class="proj-more muted-more" href="${href}">已归档 ${nArch} 个${ic('right')}</a>`
          : '';
    const nRun = own.filter((s) => s.state === 'running').length;
    const nNew = own.filter(isUnread).length;
    // 没手动设置过时：有运行中 / 新完成 / 一天内有动静的项目默认展开
    const open = openMap[p.id] ?? (nRun > 0 || nNew > 0 || (own[0] && Date.now() - own[0].updatedAt < 86400e3));
    return `<details class="proj" data-pid="${esc(p.id)}"${open ? ' open' : ''}>
      <summary class="proj-sum">
        <span class="proj-icon${p.chat ? ' chat' : ''}">${ic(p.chat ? 'chat' : 'folder')}</span>
        <span class="proj-name">${esc(p.name)}${p.isGit || p.chat ? '' : ' <span class="nogit" title="非 git 仓库，无法回滚">无快照</span>'}</span>
        ${nRun ? `<span class="tag run">${nRun} 运行中</span>` : ''}${nNew ? `<span class="tag new">${nNew} 新</span>` : ''}
        ${!nRun && !nNew && own.length ? `<span class="proj-count">${own.length}</span>` : ''}
        <span class="chev">${ic('right')}</span>
        <button class="proj-add" data-action="new-in" data-project="${esc(p.id)}" aria-label="在这里新建会话" title="新建会话">${ic('plus')}</button>
      </summary>
      <div class="proj-body">
        ${own.slice(0, PROJECT_PREVIEW).map((s) => sessionRow(s, false)).join('') ||
          `<div class="proj-empty">${p.chat ? '不需要项目，直接和 Claude 聊' : '还没有会话'} · <a href="#/new/${encodeURIComponent(p.id)}">开始</a></div>`}
        ${more}
      </div>
    </details>`;
  };

  // 在线的电脑排前面
  const machines = [...S.machines].sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
  const tree = machines
    .map((m) => {
      const projects = S.projects.filter((p) => p.machineId === m.id);
      return `<section class="msec${m.online ? '' : ' offline'}">
        <div class="mhead"><span class="m-icon">${ic('monitor')}<span class="online-dot ${m.online && !netBad(m) ? 'on' : ''}"></span></span>
          <span class="mname">${esc(m.name)}</span>${netBadTag(m)}
          ${m.online ? '' : `<span class="muted small">离线</span><button class="link small" data-action="forget-machine" data-machine="${esc(m.id)}">移除</button>`}
          <span class="mspace"></span>
          ${quotaBadge(m)}
          ${addpMachineBtn(m)}</div>
        <div class="list tree">${projects.map(projBlock).join('') ||
          `<div class="proj-empty">这台电脑还没有项目${m.manageProjects ? `，<button class="link small" data-action="addp-machine" data-machine="${esc(m.id)}">选一个文件夹添加</button>` : ''}</div>`}</div>
      </section>`;
    })
    .join('');

  const nRunAll = all.filter((s) => s.state === 'running').length;
  // 有总管时这一页是“工人”（从总管聊天进来）；手机上总管离线时首页退回这里，顶上说一声
  const supOff = S.supervisor && !S.supervisor.online && !asPage;
  const head = asPage && S.supervisor
    ? `<header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
        <div class="title">全部会话<small>${nRunAll ? `${nRunAll} 个运行中` : `${all.length} 个会话`}</small></div>
        <button class="icon-btn" data-action="settings" aria-label="设置">${ic('settings')}</button></header>`
    : `<header class="bar big"><div class="title"><span class="brand"><img class="brand-ic" src="/icon.svg" alt=""></span>Awen
      <small>${nRunAll ? `${nRunAll} 个任务运行中` : S.machines.some((m) => m.online) ? '电脑在线，随时可以开始' : ''}</small></div>
      <button class="icon-btn" data-action="settings" aria-label="设置">${ic('settings')}</button></header>`;
  const changed = setView(`
    ${head}
    <main class="page home">
      ${supOff ? `<a class="sup-off-row" href="#/">${ic('chat')}<span>Awen 不在线（${esc(supMachineName() || '电脑离线')}），先显示会话列表</span><b>聊天记录${ic('right')}</b></a>` : ''}
      ${S.installEvt && !storage.get('rc_install_dismiss') ? `<div class="install-card">${ic('install')}<span>安装到桌面，全屏打开，用起来像 App</span>
        <button class="small-btn" data-action="install">安装</button><button class="link small" data-action="install-dismiss">不用了</button></div>` : ''}
      ${isDesk() || S.supervisor ? '' : tasksBlock()}
      ${waitBlock}${doneBlock}
      ${nUnread ? `<div class="unread-bar">${ic('bell')}<span>${nUnread} 个会话新完成</span>
        <button class="link small" data-action="read-all">全部标为已读</button></div>` : ''}
      ${tree || `<div class="empty-state">电脑连上后，这里会列出它的项目和会话。${
        S.machines.length ? '' : '<br>还没有电脑？到 <a class="link" href="#/settings/add">设置 → 电脑 → 添加电脑</a> 装 Awen 电脑端，接到这个账号。'}</div>`}
    </main>
    <a class="fab" href="#/new">${ic('compose')}<span>新会话</span></a>`);
  if (changed) $('.page').scrollTop = prevScroll;
}

// 只记录用户亲手展开 / 收起的项目
document.addEventListener('click', (e) => {
  const sum = e.target.closest('.proj-sum');
  if (!sum || e.target.closest('[data-action]')) return;
  const d = sum.parentElement;
  setProjOpen(d.dataset.pid, !d.open); // click 时 open 还是旧值
});

// ============ 项目页（全部会话） ============

function renderProject(projectId) {
  const p = S.projects.find((x) => x.id === projectId);
  const prevScroll = restoreScroll();
  const archOpen = S.sameView ? !!$('.arch-sec')?.open : false;
  const sessions = [...S.sessions.values()]
    .filter((s) => s.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const active = sessions.filter((s) => !s.archivedAt);
  const archived = sessions.filter((s) => s.archivedAt);
  const changed = setView(`
    <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
      <div class="title">${esc(p?.name ?? projectId)}<small>${esc([machineOf(projectId)?.name, p?.chat ? '' : p?.path].filter(Boolean).join(' · '))}</small></div>
      <button class="icon-btn" data-action="tidy" aria-label="整理">${ic('more')}</button></header>
    <main class="page home">
      ${active.length > 2 ? `<p class="hint">${ENTER_SENDS ? '鼠标移到会话上可以归档' : '左滑会话可以归档'}；右上角 ⋯ 可以批量整理</p>` : ''}
      <div class="list">${active.map((s) => sessionRow(s, false)).join('') || '<div class="proj-empty">没有进行中的会话</div>'}</div>
      ${archived.length ? `<details class="arch-sec"${archOpen ? ' open' : ''}>
        <summary><span class="chev">${ic('right')}</span>已归档 ${archived.length} 个会话</summary>
        <div class="list">${archived.map((s) => sessionRow(s, false)).join('')}</div></details>` : ''}
    </main>
    <a class="fab" href="#/new/${encodeURIComponent(projectId)}">${ic('compose')}<span>新会话</span></a>`);
  if (changed) $('.page').scrollTop = prevScroll;
}

/** 项目页右上角“⋯”：批量归档、移除项目 */
function tidyProject(projectId) {
  const DAY = 86400e3;
  const done = [...S.sessions.values()].filter((s) => s.projectId === projectId && !s.archivedAt && s.state !== 'running');
  const old = done.filter((s) => Date.now() - s.updatedAt > 3 * DAY && !isUnread(s));
  const p = S.projects.find((x) => x.id === projectId);
  const m = machineOf(projectId);
  const items = [
    { label: `归档 3 天没动静的会话（${old.length}）`, sub: '已读、未在运行的', disabled: !old.length, fn: () => archive(old.map((s) => s.id), true) },
    { label: `归档全部已结束的会话（${done.length}）`, sub: '运行中的会保留', disabled: !done.length, fn: () => archive(done.map((s) => s.id), true) },
  ];
  if (p && !p.chat)
    items.push({
      label: '从列表移除这个项目',
      sub: m?.manageProjects ? '不会删除电脑上的任何文件；会话历史保留，重新添加这个文件夹就能看到' : `${m?.name ?? '电脑'} 不在线或程序是旧版本`,
      danger: true,
      disabled: !m?.manageProjects,
      fn: () => removeProject(projectId),
    });
  sheet(p?.name ?? '整理会话', items);
}

async function removeProject(projectId) {
  const p = S.projects.find((x) => x.id === projectId);
  if (!p || !confirm(`从列表移除「${p.name}」？\n${p.path}\n\n不会删除任何文件，之后可以重新添加。`)) return;
  try {
    await request({ t: 'remove_project', projectId });
    toast(`已移除「${p.name}」`);
    if (route().name === 'project' || (route().name === 'settings' && route().sub === 'p' && route().id === projectId)) goBack();
  } catch (err) {
    toast(err.message, 'err');
  }
}

// ============ 添加项目：浏览电脑上的文件夹 ============

/** 打开“添加项目”页；from 记录从哪来，添加后回到那里 */
function openAdd(machineId) {
  S.addFrom = route().name;
  go(`#/add/${encodeURIComponent(machineId)}`);
}

function renderAdd(machineId) {
  const m = S.machines.find((x) => x.id === machineId);
  // 换了电脑或第一次打开：从上次浏览的位置开始
  if (S.browse?.machineId !== machineId) {
    S.browse = { machineId, listing: null, loading: false, error: '' };
    browseTo(storage.get('rc_browse_' + machineId) || '');
  }
  const b = S.browse;
  const L = b.listing;
  const isProject = (dir) => S.projects.find((p) => p.machineId === machineId && samePath(p.path, dir));
  const row = (d, icon) => {
    const proj = isProject(d.path);
    return `<button class="dir-row" data-action="browse" data-path="${esc(d.path)}">
      <span class="dir-icon">${icon}</span><span class="dir-name">${esc(d.name)}</span>
      ${proj ? '<span class="tag new">已是项目</span>' : d.isGit ? `<span class="tag git">${ic('git')}git</span>` : ''}<span class="chev">${ic('right')}</span></button>`;
  };
  let body = '';
  if (b.error) body = addpErrHtml(b.error, m); // addproj.js
  if (L) {
    if (L.path === null) {
      if (L.shortcuts?.length)
        body += `<div class="dir-sec">常用位置</div><div class="list">${L.shortcuts.map((s, i) => row({ ...s, isGit: false }, ic(i === 0 ? 'home' : 'star'))).join('')}</div>`;
      body += `<div class="dir-sec">磁盘</div><div class="list">${L.dirs.map((d) => row(d, ic('drive'))).join('')}</div>`;
    } else {
      body += `<div class="list">
        ${L.parent !== null ? `<button class="dir-row up" data-action="browse" data-path="${esc(L.parent)}"><span class="dir-icon">${ic('parent')}</span><span class="dir-name">上一级</span></button>` : ''}
        ${L.dirs.map((d) => row(d, ic('folder'))).join('') || '<div class="proj-empty">没有子文件夹</div>'}
      </div>`;
    }
  }
  const curProj = L?.path ? isProject(L.path) : null;
  const curName = L?.path ? L.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || L.path : '';
  const nameFocus = document.activeElement?.id === 'addp-name';
  const pathTyping = document.activeElement?.id === 'browse-input' ? document.activeElement.value : null; // 正在填路径时重画（电脑上下线）：保住填的字
  view.innerHTML = `
    <div class="session">
      <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
        <div class="title">添加项目<small>${esc(m?.name ?? machineId)} · 选择一个文件夹</small></div>
        ${L ? `<button class="icon-btn" data-action="browse" data-path="" aria-label="磁盘列表" title="磁盘和常用位置">${ic('drive')}</button>` : ''}</header>
      <form class="browse-path" id="browse-form">${b.loading ? '<span class="spinner"></span>' : ic('folderOpen')}
        <input id="browse-input" value="${esc(b.error && b.typed != null ? b.typed : L?.path ?? '')}" placeholder="${L ? '此电脑 · 可以直接输入或粘贴路径，回车打开' : '加载中…'}"
          autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go" />
        <button type="submit" class="small-btn ghost">打开</button></form>
      ${addpOfflineNote(m)}
      <main class="page home browse">${body}</main>
      ${L?.path && !b.error ? `<footer class="browse-foot addp-foot">${addpFootTop(curProj, curName, L.path)}
        <button class="small-btn ghost" data-action="mkdir"${m?.online ? '' : ' disabled'}>${ic('folderPlus')}新建文件夹</button>
        ${curProj
          ? addpOpenBtn(curProj)
          : `<button class="small-btn primary" data-action="add-project"${m?.online ? '' : ' disabled'}>${esc(addpAddLabel(curName))}</button>`}
      </footer>` : ''}
    </div>`;
  addpAfterRender(m, nameFocus, pathTyping);
  $('#browse-form').onsubmit = (e) => {
    e.preventDefault();
    const p = $('#browse-input').value.trim().replace(/^["'](.*)["']$/, '$1'); // 资源管理器“复制路径”会带引号
    $('#browse-input').blur();
    const bad = addpPathError(b, p); // 格式不对：先在网页上说清楚，不发给电脑
    b.typed = p;
    if (bad) {
      b.error = bad;
      return renderAdd(machineId);
    }
    browseTo(p);
  };
}

const samePath = (a, b) => String(a).replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();

async function browseTo(path) {
  const b = S.browse;
  if (!b) return;
  b.loading = true;
  b.error = '';
  const seq = (b.seq = (b.seq ?? 0) + 1);
  if (route().name === 'add') renderAdd(b.machineId);
  try {
    await waitConnected();
    const listing = await request({ t: 'list_dir', machineId: b.machineId, path: path || undefined });
    if (seq !== b.seq) return;
    b.listing = listing;
    storage.set('rc_browse_' + b.machineId, listing.path || null);
  } catch (err) {
    if (seq !== b.seq) return;
    b.error = err.message;
    // 上次的位置打不开了（比如文件夹被删了）：回到磁盘列表
    if (path && !b.listing) {
      storage.set('rc_browse_' + b.machineId, null);
      b.loading = false;
      return browseTo('');
    }
  }
  b.loading = false;
  if (route().name === 'add' && S.browse === b) {
    renderAdd(b.machineId);
    $('.page').scrollTop = 0;
  }
}

async function makeDirHere() {
  const b = S.browse;
  const parent = b?.listing?.path;
  if (!parent) return;
  const name = prompt('新文件夹名称', '')?.trim();
  if (!name) return;
  try {
    const { path } = await request({ t: 'make_dir', machineId: b.machineId, parent, name });
    browseTo(path);
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function addProjectHere(btn) {
  const b = S.browse;
  const path = b?.listing?.path;
  if (!path) return;
  btn.disabled = true;
  try {
    const name = addpName();
    const { projectId } = await request({ t: 'add_project', machineId: b.machineId, path, ...(name ? { name } : {}) });
    storage.set('rc_last_project', projectId);
    // 从“新会话”的项目选择进来的：回去继续写；否则回到来的地方，问要不要在新项目里开事项（addproj.js）
    if (S.addFrom === 'new') {
      toast('已添加项目');
      goBack();
    } else addpDone(projectId, name || path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path, b.machineId, path);
  } catch (err) {
    addpAddFailed(err);
    btn.disabled = false;
  }
}

/** 会话页右上角“⋯” */
function sessionMenu(id) {
  const s = S.sessions.get(id);
  if (!s) return;
  const groups = [...document.querySelectorAll('#timeline > .run-toggle')];
  const stepsOpen = groups.some((g) => g.getAttribute('aria-expanded') === 'true');
  const owner = taskOfSession(id);
  const t = owner?.direct ? owner : null;
  sheet(t ? tnoText(t) + t.title : shortTitle(s.title), [
    ...(t?.direct && !s.peer && projectOf(s)?.isGit && !t.discussing && !t.pauseState ? [
      { label: '先讨论方案', sub: '把要求放入输入框，发送后生效', fn: () => {
        const ta = $('#msg');
        if (!ta || route().id !== id) return;
        if (!ta.value.startsWith('先讨论方案，先别动代码。')) ta.value = '先讨论方案，先别动代码。' + ta.value;
        ta.dispatchEvent(new Event('input'));
        ta.focus();
      } },
    ] : []),
    ...(t ? [
      { label: '编辑标题和目标', sub: t.goal, fn: () => { S.taskEdit = t.id; renderTaskForm(t); } },
      { label: t.status === 'closed' ? '重新打开事项' : '关闭事项', sub: t.status === 'closed' ? '' : '停止后续执行，保留会话记录', fn: () =>
          BRAIN_ACTIONS['task-status']({ dataset: { tid: t.id, status: t.status === 'closed' ? 'in_progress' : 'closed' } }) },
    ] : [s.archivedAt
      ? { label: '取消归档', fn: () => archive([id], false) }
      : {
          label: '归档这个会话',
          sub: s.state === 'running' ? '运行中，结束后才能归档' : '归档后不在列表里显示，继续发消息会自动取消归档',
          disabled: s.state === 'running',
          fn: () => {
            archive([id], true);
            goBack();
          },
        }]),
    ...(s.workspace?.branch && !s.workspace.branchDeleted ? [{ label: `分支：${s.workspace.branch}`, sub: '点了复制分支名', fn: () => copyText(s.workspace.branch) }] : []), // 顶栏不再显示分支名
    ...(S.events.get(id)?.some(e => e.kind === 'snapshot' && e.reason === 'task') ? [
      { label: '恢复最近的任务快照', sub: '仅恢复文件，保留对话。操作前需确认', disabled: s.state === 'running', fn: () => rollbackLast(id) },
    ] : []),
    { label: '改动 · 提交 · PR', fn: () => go(`#/s/${id}/diff`) },
    { label: '文件', sub: '只读浏览这个事项工作目录里的文件', fn: () => go(`#/s/${id}/files`) },
    { label: '终端', sub: termCount(id) ? `开着 ${termCount(id)} 个终端` : '在这个事项的工作目录里开终端', fn: () => go(`#/s/${id}/term`) },
    { label: '在这个项目里新建会话', fn: () => go(`#/new/${encodeURIComponent(s.projectId)}`) },
    { label: stepsOpen ? '收起全部过程' : '展开全部过程', disabled: !groups.length, fn: () => groups.forEach((g) => AwenReply.setOpen(g, !stepsOpen)) },
    { label: '按路径打开文件…', sub: '图片、视频、PDF 或文本', fn: openFilePrompt },
    ...(window.AwenQuickFeedback ? [{ label: '反馈当前事项的问题', sub: '自动带脱敏现场和最近报错发给开发者', fn: () => window.AwenQuickFeedback.openForTask(t || owner, id) }] : []),
  ]);
}

// ============ 新建会话 ============

// 选模型用全产品共用的选型号面板（modelpick.js）：按提供方列出所有原始型号 ID
const modelName = (id) => mpLabel(id);

/** 会话 / 新会话的选模型：只列这台电脑上报的文字模型（OpenAI 的用 Codex 跑） */
function pickSessionModel(cur, machine, onPick, direct = false, extra = {}) {
  openModelPicker({
    ...extra, // 新建事项：别人授权给你的型号（collaboration.js 的 peerPickerExtra）
    title: '换模型',
    cur: cur ?? '',
    def: direct ? { label: '默认 · ' + lmDefault(), sub: '跟随事项默认模型' } : { label: '默认', sub: '跟随电脑上 Claude Code 的设置' },
    machine,
    hint: `只列${machine ? ` ${machine} ` : '在线电脑'}从接口实际拿到的型号；OpenAI 的型号用这台电脑的 Codex 跑，Gemini 的用 Antigravity CLI 跑。`,
    onPick,
  });
}

const ADD_OPT = '__add__:';

/** 项目下拉框：按电脑分组，离线电脑的项目不能选；每台电脑最后一项是“添加其他文件夹” */
function projectOptions(selected) {
  const none = S.projects.some((p) => p.id === selected) ? '' : '<option value="" disabled selected>选择项目</option>';
  return none + S.machines
    .slice()
    .sort((a, b) => b.online - a.online || a.name.localeCompare(b.name))
    .map((m) => {
      const opts = S.projects
        .filter((p) => p.machineId === m.id)
        .map((p) => `<option value="${esc(p.id)}"${p.id === selected ? ' selected' : ''}${m.online ? '' : ' disabled'}>${p.chat ? '💬 不选项目（普通对话）' : esc(p.name)}</option>`)
        .join('') + (m.manageProjects ? `<option value="${ADD_OPT}${esc(m.id)}">＋ 添加其他文件夹…</option>` : '');
      return opts ? `<optgroup label="${esc(m.name)}${m.online ? '' : '（离线）'}">${opts}</optgroup>` : '';
    })
    .join('');
}

function defaultProject(preset) {
  const usable = (id) => S.projects.some((p) => p.id === id && machineOf(id)?.online);
  if (preset && S.projects.some((p) => p.id === preset)) return preset;
  const last = storage.get('rc_last_project');
  if (last && usable(last)) return last;
  return S.projects.find((p) => usable(p.id))?.id ?? S.projects[0]?.id ?? '';
}

/**
 * 新会话：和会话页同样的布局（上面空白欢迎区，下面输入框）。
 * 从某个项目点“＋”进来时项目固定；从首页“新会话”进来才能选项目。
 */
function renderNew(preset) {
  const locked = !!preset && S.projects.some((p) => p.id === preset);
  const pid = locked ? preset : defaultProject();
  const p = S.projects.find((x) => x.id === pid);
  const draftKey = 'new:' + (locked ? pid : '');
  const model = storage.get('rc_model') ?? '';
  const effort = storage.get('rc_effort') ?? '';
  view.innerHTML = `
    <div class="session new-page">
      <header class="bar">
        <button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
        <div class="title">新会话${locked ? `<small>${esc(projectLabel(pid))}</small>` : ''}</div>
      </header>
      <div class="timeline-wrap"><main class="timeline">
        <div class="hello">
          <div class="hello-mark">${ic('mark')}</div>
          <div class="hello-title" id="hello-title"></div>
        </div>
      </main></div>
      <footer class="composer">
        <div class="new-hints"><span id="new-hint"></span><span id="new-dirty" class="warn-text"></span></div>
        <div class="composer-actions">
          ${locked
            ? `<span class="chip fixed" title="${esc(p?.path ?? '')}">${ic(p?.chat ? 'chat' : 'folder')}${esc(p?.name ?? pid)}</span><input type="hidden" id="new-project" value="${esc(pid)}">`
            : `<label class="chip pick" title="选择项目"><span id="proj-icon">${ic('folder')}</span><span class="pick-text" id="proj-text"></span><span class="caret"></span>
                <select id="new-project">${projectOptions(pid)}</select></label>`}
          <button type="button" class="chip pick mp-btn" title="选择模型" data-action="new-model-pick">${ic('sparkles')}<span id="model-text" class="pick-text"></span><span class="caret"></span></button>
          <input type="hidden" id="new-model" value="${esc(model)}">
          <span id="new-eff-wrap" class="mp-eff-wrap"></span><input type="hidden" id="new-effort" value="${esc(effort)}">
          <span id="task-chip" class="task-chip"></span>
        </div>
        ${composerInput(
          `<textarea id="new-text" rows="1" placeholder="描述你想让 Claude 做什么…" enterkeyhint="${ENTER_SENDS ? 'send' : 'enter'}">${esc(S.drafts[draftKey] ?? '')}</textarea>`,
          `<button class="send-btn" id="new-send" data-action="create" aria-label="开始">${ic('up')}</button>`,
        )}
      </footer>
    </div>`;
  const ta = $('#new-text');
  const grow = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 200) + 'px';
  };
  ta.oninput = () => {
    S.drafts[draftKey] = ta.value;
    grow();
    updateNewForm();
  };
  $('#new-project').onchange = () => {
    const sel = $('#new-project');
    if (sel.value.startsWith(ADD_OPT)) {
      const mid = sel.value.slice(ADD_OPT.length);
      sel.value = sel.dataset.prev || defaultProject();
      updateNewForm();
      return openAdd(mid);
    }
    sel.dataset.prev = sel.value;
    const pid = sel.value;
    storage.set('rc_last_project', pid);
    // 附件存在原来那台电脑上，换到别的电脑就用不了了
    const list = attList();
    if (list.some((a) => machineOf(a.projectId)?.id !== machineOf(pid)?.id)) {
      list.forEach((a) => a.xhr?.abort());
      list.length = 0;
      toast('换了电脑，附件需要重新添加');
    }
    for (const a of list) a.projectId = pid;
    renderTray();
    updateNewForm();
  };
  $('#new-model').onchange = () => {
    storage.set('rc_model', $('#new-model').value);
    storage.set('rc_effort', $('#new-effort').value);
    updateNewForm();
  };
  $('#new-project').dataset.prev = $('#new-project').value;
  bindCtrlEnter(ta, createSession);
  bindComposer(ta);
  grow();
  renderTray();
  updateNewForm();
  updateTaskChip();
  if (ENTER_SENDS) ta.focus();
}

/** 刷新新建页的显示（电脑上下线时也会调用，不影响正在输入的内容） */
function updateNewForm(refreshOptions = false) {
  const sel = $('#new-project');
  if (!sel) return;
  if (refreshOptions && sel.tagName === 'SELECT') sel.innerHTML = projectOptions(sel.value || defaultProject());
  const p = S.projects.find((x) => x.id === sel.value);
  const m = p && machineOf(p.id);
  const pname = p?.chat ? '不选项目' : p?.name;
  if ($('#proj-text')) $('#proj-text').textContent = p ? (S.machines.length > 1 ? `${m?.name ?? ''} · ${pname}` : pname) : '选择项目';
  if ($('#proj-icon')) $('#proj-icon').innerHTML = ic(p?.chat ? 'chat' : 'folder');
  $('#model-text').textContent = modelName($('#new-model').value);
  $('#new-eff-wrap').innerHTML = mpEffortChip(mpEffModel($('#new-model').value), $('#new-effort').value, 'new-effort-pick');
  $('#hello-title').textContent = p?.chat ? '有什么可以帮你？' : p ? `在「${p.name}」里要做什么？` : '要做点什么？';
  const hint = $('#new-hint');
  if ($('#proj-text')?.parentElement && p) $('#proj-text').parentElement.title = p.path;
  if (!p)
    hint.innerHTML = S.machines.some((x) => x.manageProjects)
      ? '在下面选择项目，或者“添加其他文件夹”'
      : '<span class="err-text">没有可用的项目，请先让电脑上的 agent 连上</span>';
  else if (!m?.online) hint.innerHTML = `<span class="err-text">${esc(m?.name ?? '电脑')} 离线，无法开始</span>`;
  else if (netBad(m)) hint.innerHTML = `<span class="err-text">${esc(m.name)} ${esc(netBadText(m))}：发出后先排队，恢复后自动开始</span>`;
  else if (p.chat) hint.textContent = `在 ${m.name} 上运行 · 不关联项目，需要时 Claude 也能读写电脑上的文件`;
  else hint.textContent = isolationHint(p, m);
  updateDirtyHint(p, m);
  const key = attKey();
  $('#new-send').disabled = !p || !m?.online || attBusy(key) || (!$('#new-text').value.trim() && !attReady(key).length);
}

async function createSession() {
  const ta = $('#new-text');
  const key = attKey();
  if (attBusy(key)) return toast('附件还在上传，请稍等');
  const text = withAttachments(ta.value.trim(), key);
  const projectId = $('#new-project').value;
  const model = $('#new-model').value || undefined;
  const taskId = $('#new-task')?.value || undefined;
  if (!text || !projectId) return;
  // 用 readOnly 而不是 disabled：disabled 会让手机键盘收起，页面跟着跳一下
  const hadFocus = document.activeElement === ta;
  ta.readOnly = true;
  $('#new-send').disabled = true;
  S.creating = true;
  S.earlyEvents = new Map();
  try {
    const { session } = await request({ t: 'create_session', projectId, text, model, taskId, effort: $('#new-effort')?.value || undefined });
    S.newTask = null;
    S.sessions.set(session.id, session);
    // 第一条消息已经推过来了：直接带进会话页，不出现“加载中”
    const early = S.earlyEvents.get(session.id);
    if (early?.length) S.events.set(session.id, early.slice().sort((a, b) => a.seq - b.seq));
    delete S.drafts['new:' + projectId];
    delete S.drafts['new:'];
    clearAttachments(key);
    storage.set('rc_last_project', projectId);
    // 新建页和会话页布局一样，直接原地换成会话，不要滑动动画；返回时回到进入“新会话”之前的页面
    go(`#/s/${session.id}`, { replace: true, anim: 'none' });
    if (hadFocus) $('#msg')?.focus({ preventScroll: true });
  } catch (err) {
    toast(err.message, 'err');
    ta.readOnly = false;
    updateNewForm();
  } finally {
    S.creating = false;
    S.earlyEvents = null;
  }
}

// ============ 附件：手机上传图片 / 视频给 Claude 看 ============

const ATT_MARK = '\n\n📎 附件：';
S.attach = {}; // 草稿 key（会话 id 或 "new:<项目>"）-> 附件数组
S.localMedia = new Map(); // 电脑上的路径 -> 本机的 objectURL（刚上传的图片直接显示，不用再从电脑下载）
let attSeq = 0;

/** 这一页的输入框是发给总管的（总管聊天、事项页） */
const isSupComposer = () => isSupView() || (route().name === 'task' && !!$('#task-composer'));

function attKey() {
  const r = route();
  if (isSupComposer()) return supAttachProject() ? 'sup' : null;
  if (r.name === 'session') return r.id;
  if (r.name === 'new') return 'new:' + ($('#new-project')?.type === 'hidden' ? $('#new-project').value : '');
  return null;
}

function attProject() {
  const r = route();
  if (isSupComposer()) return supAttachProject();
  return r.name === 'session' ? S.sessions.get(r.id)?.projectId : $('#new-project')?.value;
}

const attList = (key = attKey()) => (key ? (S.attach[key] ??= []) : []);
const attBusy = (key) => attList(key).some((a) => a.status === 'uploading');
const attReady = (key) => attList(key).filter((a) => a.status === 'done');

/** 大图在手机上先缩到 2000px 的 JPEG：上传快，Claude 也看得清（它本来就会缩到 1500px 左右） */
async function shrinkImage(file) {
  if (!/^image\/(jpeg|png|webp|heic|heif|bmp|avif)$/i.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 1.5 * 1024 * 1024 && /jpeg|png|webp/.test(file.type)) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
    if (!blob) return file;
    return new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file; // 浏览器解不开（比如有的 HEIC），原样上传
  }
}

function addFiles(files) {
  const key = attKey();
  const projectId = attProject();
  if (!key || !projectId) return toast('请先选择项目', 'err');
  const m = machineOf(projectId);
  if (!m?.online) return toast(`${m?.name ?? '电脑'} 离线，无法上传`, 'err');
  for (const file of files) {
    const kind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : 'other';
    const a = { id: ++attSeq, name: file.name, kind, status: 'uploading', progress: 0, projectId, url: URL.createObjectURL(file) };
    attList(key).push(a);
    uploadAtt(key, a, file);
  }
  renderTray();
}

/** 上传几十秒没有进展就断开重传 */
const UPLOAD_STALL_MS = globalThis.ERRAND_UPLOAD_TIMES?.stall ?? 30_000;
/** 传完以后等分析结果最多多久（大文件电脑收得慢，按大小多给一点） */
const analyzeLimit = (size) => (globalThis.ERRAND_UPLOAD_TIMES?.analyze ?? 60_000) + Math.round((size || 0) / (5 * 1024 * 1024)) * 1000;
// （ERRAND_UPLOAD_TIMES 只给浏览器测试用：把等待时间改短）
/** 网络问题自动重试几次（加上第一次） */
const UPLOAD_TRIES = 3;

/** “原画”开关（默认关）：关着时视频转 720p、大图缩小再传（mediaprep.js），开着原样传 */
const attOriginal = () => localStorage.getItem('errand.attOriginal') === '1';

async function uploadAtt(key, a, file) {
  let f = a.file;
  if (!f) {
    const original = attOriginal();
    if (globalThis.MediaPrep && (a.kind === 'image' || a.kind === 'video')) {
      if (a.kind === 'video' && !original) a.note = '准备中';
      updateAttEl(a);
      const r = await MediaPrep.prepare(file, {
        original,
        onProgress: (p) => {
          a.note = `压缩 ${Math.round(p * 100)}%`;
          updateAttEl(a);
        },
      });
      a.note = '';
      a.prep = { from: r.from, to: r.to, ms: Math.round(r.ms), changed: r.changed, original };
      f = r.file;
    } else f = a.kind === 'image' && !original ? await shrinkImage(file) : file;
  }
  if (!attList(key).includes(a)) return; // 压缩期间被删掉了
  a.file = f;
  // 这次上传的名字（重试时不变）：relay 按它记进度，回复丢了也能查到结果，重传时已经分析好的直接拿
  a.uid ??= `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  startUpload(key, a);
}

/** 停掉这个附件正在进行的上传 / 查进度（之后旧的回调都不算数） */
function stopUpload(a) {
  clearInterval(a.watch);
  clearTimeout(a.retryTimer);
  a.run = null;
  const x = a.xhr;
  a.xhr = null;
  if (x && x.readyState !== 4) x.abort();
}

/**
 * 传一次：传的过程中 30 秒没进展就断开；传完以后每 3 秒查一次 relay 那边的进度（回复丢了也能拿到结果）；
 * 网络问题自动重试（同一个 uid）；分析太久、电脑一直没回来就显示失败，点一下重试。
 */
function startUpload(key, a) {
  stopUpload(a);
  const run = {};
  a.run = run;
  a.status = 'uploading';
  a.error = undefined;
  a.progress = 0;
  a.sentAt = 0;
  a.note = '';
  a.tries = (a.tries ?? 0) + 1;
  const live = () => a.run === run && attList(key).includes(a);
  const headers = { authorization: `Bearer ${S.token}` };
  const xhr = new XMLHttpRequest();
  a.xhr = xhr;
  // prep：上传前压缩的前后大小和用时（relay 记进 [upload] 日志，看压缩省了多少）
  const prep = a.prep ? `&prep=${encodeURIComponent(`${a.prep.from},${a.prep.to},${a.prep.ms},${a.prep.original ? 'orig' : a.prep.changed ? 'shrunk' : 'kept'}`)}` : '';
  // 续传：上次断在哪（relay 查进度说已经收到 received 字节），这次只传剩下的；total：整个文件多大
  const from = a.resumeAt || 0;
  xhr.open('POST', `/api/upload?project=${encodeURIComponent(a.projectId)}&name=${encodeURIComponent(a.file.name)}&uid=${encodeURIComponent(a.uid)}${prep}&total=${a.file.size}&offset=${from}`);
  xhr.setRequestHeader('authorization', headers.authorization);
  xhr.setRequestHeader('content-type', 'application/octet-stream');
  let lastProgress = Date.now();
  let xhrDead = false;
  const sent = () => {
    if (a.sentAt) return;
    a.progress = 1;
    a.sentAt = Date.now();
    updateAttEl(a);
  };
  xhr.upload.onprogress = (e) => {
    if (!live()) return;
    lastProgress = Date.now();
    if (e.lengthComputable) a.progress = Math.min((from + e.loaded) / (from + e.total), 0.999);
    updateAttEl(a);
  };
  xhr.upload.onload = () => live() && sent();
  const finish = (result) => {
    if (!live()) return;
    stopUpload(a);
    a.status = 'done';
    a.result = result;
    if (a.kind === 'image') S.localMedia.set(result.path, a.url);
    renderTray();
  };
  const fail = (msg, retry) => {
    if (!live()) return;
    stopUpload(a);
    if (retry && a.tries < UPLOAD_TRIES) {
      a.note = '重试中';
      updateAttEl(a);
      a.retryTimer = setTimeout(() => attList(key).includes(a) && a.status === 'uploading' && startUpload(key, a), 2000);
      return;
    }
    a.status = 'error';
    a.error = msg;
    renderTray();
    toast(`上传失败：${msg}`, 'err');
  };
  /** 问 relay 这次上传到哪一步了 */
  const check = async () => {
    let s = null;
    try {
      const r = await fetch(`/api/upload/status?uid=${encodeURIComponent(a.uid)}`, { headers });
      if (r.status === 401) return logout();
      s = r.status === 200 ? await r.json() : r.status === 404 ? { state: 'none' } : null;
    } catch {}
    if (!live()) return;
    if (s?.state === 'done' && s.result) return finish(s.result);
    // 收了一半断了：下次从 relay 收到的地方接着传（有进展就不算用掉重试次数）
    if (s?.state === 'partial' && s.received > 0) {
      if (s.received > from) a.tries = 0;
      a.resumeAt = s.received;
      return fail('网络中断', true);
    }
    if (s?.state === 'none') a.resumeAt = 0;
    if (s?.state === 'error') return fail(s.error || '上传失败', true);
    if (s?.state === 'analyzing') {
      sent();
      a.note = s.machineOnline === false ? '等电脑重连' : '';
    }
    if (a.sentAt && Date.now() - a.sentAt > analyzeLimit(a.file.size)) {
      return fail(s?.machineOnline === false ? '电脑断线了，分析结果没传回来' : '分析太久没有结果', false);
    }
    // 请求已经断了、relay 那边也没在分析：重传
    if (xhrDead && s && s.state !== 'analyzing') return fail('网络中断', true);
    updateAttEl(a);
  };
  xhr.onload = () => {
    if (!live()) return;
    let data = {};
    try {
      data = JSON.parse(xhr.responseText);
    } catch {}
    if (xhr.status === 401) return logout();
    if (xhr.status === 200 && data.path) return finish(data);
    // 续传位置对不上：按 relay 说的位置重来
    if (xhr.status === 409) {
      a.resumeAt = data.received || 0;
      a.tries = Math.max(0, a.tries - 1); // 只是对一下位置，不算一次失败
      return fail('续传位置不对', true);
    }
    // 网关 / 电脑那边的问题（5xx、空回复）：先查一下进度，可能其实已经好了
    if (xhr.status >= 500 || xhr.status === 0 || xhr.status === 200) {
      xhrDead = true;
      return void check();
    }
    fail(data.error || `HTTP ${xhr.status}`, false);
  };
  xhr.onerror = () => {
    if (!live()) return;
    xhrDead = true;
    void check();
  };
  a.watch = setInterval(() => {
    if (!live()) return;
    if (!a.sentAt) {
      // 还在传：太久没进展就断开（重传）
      if (Date.now() - lastProgress > UPLOAD_STALL_MS) {
        xhrDead = true;
        a.xhr = null;
        xhr.abort();
        void check();
      }
      return;
    }
    updateAttEl(a);
    if (Date.now() - a.sentAt >= 4000) void check();
  }, 3000);
  xhr.send(from ? a.file.slice(from) : a.file);
  renderTray();
}

/** 点“重试”：重新来（同一个 uid：relay 那边已经分析好的话马上拿到） */
function retryAtt(id) {
  const a = attList().find((x) => x.id === id);
  if (!a?.file) return;
  a.tries = 0;
  startUpload(attKey(), a);
}

function removeAtt(id) {
  const list = attList();
  const i = list.findIndex((a) => a.id === id);
  if (i < 0) return;
  stopUpload(list[i]);
  list.splice(i, 1);
  renderTray();
}

function updateAttEl(a) {
  const el = document.querySelector(`.att[data-aid="${a.id}"] .att-prog`);
  if (!el) return;
  // 视频传完后电脑要挑帧、转文字：显示等了几秒，让人知道还在动
  const wait = a.sentAt ? Math.round((Date.now() - a.sentAt) / 1000) : 0;
  el.textContent = a.note
    ? a.note
    : a.sentAt
      ? `${a.kind === 'video' ? '分析中' : '保存中'}${wait >= 3 ? ` ${wait}s` : ''}`
      : `${Math.round(a.progress * 100)}%`;
}
/** 输入框上方的附件条 */
function renderTray() {
  const tray = $('#att-tray');
  if (!tray) return;
  const list = attList();
  tray.hidden = !list.length;
  tray.innerHTML = list
    .map(
      (a) => `<div class="att ${a.status}" data-aid="${a.id}" title="${esc(a.error ?? a.name)}">
        ${a.kind === 'image' ? `<img src="${esc(a.url)}" alt="">`
          : a.kind === 'video' ? `<video src="${esc(a.url)}#t=0.1" muted playsinline preload="metadata"></video><span class="att-badge">▶</span>`
          : `<span class="att-name">${ic('read')}${esc(a.name)}</span>`}
        ${a.status === 'uploading' ? '<span class="att-prog">0%</span>' : a.status === 'error' ? `<button class="att-prog att-retry" data-action="att-retry" data-aid="${a.id}" aria-label="重试上传">失败<br>点我重试</button>` : ''}
        <button class="att-x" data-action="att-remove" data-aid="${a.id}" aria-label="移除">×</button></div>`,
    )
    .join('');
  for (const a of list) if (a.status === 'uploading') updateAttEl(a);
  updateSendState();
}

function updateSendState() {
  const r = route();
  if (r.name === 'session') {
    const ta = $('#msg');
    const btn = $('#send-btn');
    const stop = $('#stop-btn');
    if (!ta || !btn || !stop) return;
    const session = S.sessions.get(r.id);
    const running = session?.state === 'running';
    stop.hidden = !running;
    if (!running) stop.disabled = false;
    btn.disabled = (running && stop.disabled) || attBusy() || (!ta.value.trim() && !attReady().length);
  } else if (isSupComposer()) {
    const ta = $('#msg');
    const btn = $('#send-btn');
    if (ta && btn) btn.disabled = attBusy('sup') || (!ta.value.trim() && !attReady('sup').length);
  } else if (r.name === 'new') updateNewForm();
}

/** 把附件写进消息：Claude 看到的是电脑上的路径，网页显示时再换回缩略图 */
function withAttachments(text, key) {
  const ready = attReady(key);
  if (!ready.length) return text;
  const lines = ready.map((a) => {
    const r = a.result;
    // relay 收完就回的视频：还在往电脑转 / 分析，发给电脑时 relay 补上时间线
    if (r.kind === 'video' && r.pending) return `- 视频 \`${r.path}\`（正在分析）`;
    if (r.kind === 'video' && r.timeline) {
      // 新版电脑端：帧和时间线在同一个文件夹，不逐个列帧（和 shared/attachments.ts 的 videoLine 一样）
      const talk = { done: '旁白已转文字', pending: '旁白正在转文字', none: '没有说话声', no_audio: '没有声音', unavailable: '没转文字', failed: '转文字失败' };
      const extra = [r.duration ? `时长 ${r.duration} 秒` : '', `时间线：\`${r.timeline}\``, `${r.frames?.length ?? 0} 张帧`, talk[r.transcript] ?? '']
        .filter(Boolean)
        .join('；');
      return `- 视频 \`${r.path}\`（${extra}）`;
    }
    if (r.kind === 'video') {
      const extra = [r.duration ? `时长 ${r.duration} 秒` : '', r.frames?.length ? `关键帧：${r.frames.map((f) => `\`${f}\``).join('、')}` : '没有截到关键帧']
        .filter(Boolean)
        .join('；');
      return `- 视频 \`${r.path}\`（${extra}）`;
    }
    return `- ${r.kind === 'image' ? '图片' : '文件'} \`${r.path}\``;
  });
  return `${text || '请看附件。'}${ATT_MARK}\n${lines.join('\n')}`;
}

function clearAttachments(key) {
  delete S.attach[key];
}

/** 用户消息里的附件：显示成缩略图（不显示路径和关键帧） */
function userAttachments(block) {
  const pid = sessionProject();
  const items = [...block.matchAll(/^- (图片|视频|文件) `([^`]+)`/gm)];
  if (!items.length) return '';
  return `<div class="msg-atts">${items
    .map(([, kind, p]) => {
      const local = S.localMedia.get(p);
      if (kind === '图片') {
        const src = local ?? fileUrl(pid, p) + '&v=preview';
        return `<a href="${esc(local ?? fileUrl(pid, p))}" target="_blank" rel="noopener" class="media"><img class="att-img" src="${esc(src)}" loading="lazy" alt=""></a>`;
      }
      if (kind === '视频') return `<div class="att-video">${mediaPreview(pid, p)}</div>`;
      return `<div class="small att-file">${ic('read')}${esc(p.split(/[\\/]/).pop())}</div>`;
    })
    .join('')}</div>`;
}

// 选文件 / 粘贴图片
document.addEventListener('change', (e) => {
  if (e.target.id !== 'file-in' && e.target.id !== 'file-any') return;
  addFiles([...e.target.files]);
  e.target.value = '';
});
document.addEventListener('paste', (e) => {
  if (!e.target.matches?.('#msg, #new-text')) return;
  const files = [...(e.clipboardData?.files ?? [])].filter((f) => /^(image|video)\//.test(f.type));
  if (!files.length) return;
  e.preventDefault();
  addFiles(files);
});

/** 输入卡片：上面是附件缩略图条和输入框，底部一行左边“+”（图片、视频、文件、命令）和 tools，右边发送按钮；
 *  / 命令和 @ 文件的候选列表浮在卡片上方（会话页和新建页共用） */
function composerInput(textarea, sendBtn, { top = '', tools = '' } = {}) {
  return `<div class="suggest" id="suggest" role="listbox" hidden></div>
    <div class="composer-card">
      ${top}
      <div class="att-tray" id="att-tray" hidden></div>
      ${textarea}
      <div class="composer-row">
        <button class="attach-btn" data-action="plus-menu" aria-label="添加：图片、视频、文件、命令" title="添加：图片、视频、文件、/ 命令（输入 @ 引用文件）">${ic('plus')}</button>
        <input type="file" id="file-in" accept="image/*,video/*" multiple hidden>
        <input type="file" id="file-any" multiple hidden>
        ${tools}<span class="sp"></span>${sendBtn}
      </div>
    </div>`;
}

/** 上下文用量小圆环：percent 为空时只画底圈 */
function ctxRing(percent) {
  const c = 2 * Math.PI * 7;
  const p = Math.max(0, Math.min(100, percent ?? 0));
  return `<svg class="ring" viewBox="0 0 18 18" aria-hidden="true"><circle class="ring-bg" cx="9" cy="9" r="7"/>${
    percent == null ? '' : `<circle class="ring-fg" cx="9" cy="9" r="7" stroke-dasharray="${((p / 100) * c).toFixed(2)} ${c.toFixed(2)}" transform="rotate(-90 9 9)"/>`
  }</svg>`;
}

// ============ 会话页 ============

function renderSession(id) {
  const cached = S.events.get(id);
  const showCached = cached?.length || cached?.loaded;
  const directTask = taskOfSession(id);
  if (directTask?.direct) boardSeeTask(directTask.id);
  const s = S.sessions.get(id);
  AwenTaskRead.open(s); // 没看过的：记下上次看到哪，插“以下为新消息”（taskread.js）
  view.innerHTML = `
    <div class="session">
      <header class="bar">
        <button class="back" data-action="back" aria-label="返回">${ic('back')}</button>${AwenDrawer.btn(true)}<span id="s-exit"></span>
        <div class="title" id="s-title"></div>
        <span id="s-pill"></span>
        <span id="s-task-control" hidden></span><span id="s-split"></span>
        <button class="icon-btn" data-action="session-menu" aria-label="更多">${ic('more')}</button>
      </header>
      <div id="peer-review" hidden></div>
      <a id="s-task" class="s-task" data-action="to-task" hidden></a>
      <div class="muted small" style="padding:3px 14px" id="sw-worker"></div>
      <div id="ws-box" class="ws-box" hidden></div>
      ${window.artBarHtml?.('session', id) ?? ''}
      ${window.AwenMine?.barHtml(id) ?? ''}
      <div class="timeline-wrap">
        <main class="timeline session-timeline" tabindex="0" id="timeline">${showCached ? '' : '<div class="tl-loading"><span class="spinner"></span>正在加载对话…</div>'}</main>
        <button class="to-bottom" id="to-bottom" data-action="to-bottom" aria-label="回到底部" title="回到底部" hidden>${ic('down')}</button>
      </div>
      ${pinHtml('s-pin', '')}
      <footer class="composer">
        ${composerInput(
          `<textarea id="msg" rows="1" placeholder="回复…" enterkeyhint="${ENTER_SENDS ? 'send' : 'enter'}">${esc(S.drafts[id] ?? '')}</textarea>`,
          `<button type="button" class="send-btn stop" id="stop-btn" data-action="stop" aria-label="停止当前工作" title="停止当前工作，保留草稿" hidden>${ic('stop')}</button><button class="send-btn" id="send-btn" data-action="send" aria-label="发送" title="发送">${ic('up')}</button>`,
          {
            top: '<div id="plan-hint" hidden></div>',
            tools: `<button type="button" class="model-pick pick mp-btn" title="切换模型（下一条消息起生效）" aria-label="模型" data-action="s-model-pick"><span id="s-model"></span><span class="caret"></span></button>
              <input type="hidden" id="s-model-sel" value="${esc(s?.model ?? '')}">
              <span id="s-eff-wrap" class="mp-eff-wrap"></span><input type="hidden" id="s-effort-sel" value="${esc(s?.effort ?? '')}">
              <button class="ctx-btn" id="ctx-chip" data-action="usage">${ctxRing()}<span id="ctx-text"></span></button>`,
          },
        )}
      </footer>
    </div>`;
  const ta = $('#msg');
  const grow = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
    updateSendState();
  };
  ta.oninput = () => {
    S.drafts[id] = ta.value;
    grow();
  };
  renderTray();
  grow();
  // 宽度变了（窗口缩放、手机转屏、切换三栏）时重新量高度，避免折行后高度不对
  let taWidth = 0;
  const taRo = new ResizeObserver(() => {
    if (!ta.isConnected) return taRo.disconnect();
    if (ta.clientWidth !== taWidth && (taWidth = ta.clientWidth)) grow();
  });
  taRo.observe(ta);
  // 电脑上 ⌘ / Ctrl + Enter：工人在跑时直接“立即发送”；回车照常发出（先排队）
  bindCtrlEnter(ta, (e) => sendMessage(ENTER_SENDS && !!(e?.ctrlKey || e?.metaKey)));
  $('#s-model-sel').onchange = (e) => {
    const model = e.target.value;
    const effort = $('#s-effort-sel')?.value ?? '';
    wsSend({ t: 'set_model', sessionId: id, model: model || undefined, effort: effort || null });
    toast(`下一条消息起使用 ${modelName(model)}${effort ? ` · 思考${mpEffLabel(effort)}` : ''}`);
  };
  const tl = $('#timeline');
  // 禁用浏览器锚定后，图片撑高只改变底部距离。滚轮、触摸、键盘、滚动条
  // 真正向上翻时 scrollTop 才会减小。内容收缩把位置截到新底部时仍要跟随。
  tl.__stick = true;
  let lastTop = tl.scrollTop;
  let anchor;
  tl.__bottom = () => {
    anchor = null;
    tl.__stick = true;
    tl.scrollTop = tl.scrollHeight;
    lastTop = tl.scrollTop;
  };
  // 用户上翻后，保持正在读的那一行。只补偿它上方内容的高度变化。
  const readingAnchor = () => {
    const top = tl.getBoundingClientRect().top;
    for (const el of tl.children) {
      const rect = el.getBoundingClientRect();
      if (rect.height && rect.bottom > top) return { el, offset: rect.top - top };
    }
  };
  tl.__align = (el, offset) => {
    tl.__stick = false;
    const delta = el.getBoundingClientRect().top - tl.getBoundingClientRect().top - offset;
    if (Math.abs(delta) >= 1) tl.scrollTop += delta;
    lastTop = tl.scrollTop;
    anchor = { el, offset };
  };
  // load / ResizeObserver 有时先于 scroll 到达，不能把刚开始的上翻拉回底部。
  const trackScroll = () => {
    const top = tl.scrollTop;
    if (top === lastTop) return;
    const bottom = tl.scrollHeight - tl.clientHeight - top <= 1;
    if (bottom) tl.__stick = true;
    else if (top < lastTop) tl.__stick = false;
    lastTop = top;
    anchor = tl.__stick ? null : readingAnchor();
  };
  tl.__trackScroll = trackScroll;
  tl.addEventListener('scroll', () => {
    trackScroll();
    syncBottomButton(tl);
    sessionPinSync();
  }, { passive: true });
  const alignTimeline = () => {
    trackScroll();
    if (tl.__stick) tl.__bottom();
    else if (anchor?.el.isConnected) tl.__align(anchor.el, anchor.offset);
  };
  tl.addEventListener('load', (e) => {
    trackScroll();
    if (e.target.matches?.('.dl-img')) e.target.style.removeProperty('height');
    alignTimeline();
  }, true);
  const ro = new ResizeObserver(() => {
    if (!tl.isConnected) {
      rows.disconnect();
      return ro.disconnect();
    }
    alignTimeline();
  });
  const rows = new MutationObserver((changes) => {
    for (const { addedNodes, removedNodes } of changes) {
      for (const node of removedNodes) if (node.nodeType === 1) ro.unobserve(node);
      for (const node of addedNodes) if (node.nodeType === 1) ro.observe(node);
    }
  });
  ro.observe(tl);
  rows.observe(tl, { childList: true });
  updateSessionHeader();
  if (showCached) appendToTimeline(cached, true);
  updateSessionPending(s);
  subscribe(id);
  watchSessionHistory(id, tl);
  tl.__bottom();
  bindComposer(ta);
  if (isDesk() && !S.kbNav && document.activeElement === document.body) ta.focus({ preventScroll: true });
  markRead(id);
  if (directTask?.direct) AwenTaskRead.seeTask(directTask); // 事项下面别的会话也算看过（taskread.js）
}

function syncBottomButton(tl, unread) {
  const btn = tl.parentElement?.querySelector('#to-bottom');
  if (!btn) return;
  const gap = tl.scrollHeight - tl.scrollTop - tl.clientHeight;
  const atBottom = tl.__stick ?? (gap < 120);
  if (atBottom) delete btn.dataset.unread;
  else if (unread !== undefined) btn.toggleAttribute('data-unread', unread);
  const dotted = btn.hasAttribute('data-unread');
  btn.hidden = atBottom || (!dotted && gap < 120);
  const label = dotted ? '有新消息，回到底部' : '回到底部';
  if (btn.title !== label) {
    btn.title = label;
    btn.setAttribute('aria-label', label);
  }
}

function returnToBottom(tl) {
  if (tl.__bottom) tl.__bottom();
  // 未读消息滚过视口时，沿用主聊天已有的可见性判断。
  else if (tl.parentElement.querySelector('#to-bottom[data-unread]')) tl.scrollTo({ top: tl.scrollHeight, behavior: 'smooth' });
  else tl.scrollTop = tl.scrollHeight;
  syncBottomButton(tl);
}

function isNearBottom(tl) {
  tl.__trackScroll?.();
  if (tl.__stick != null) return tl.__stick; // 事项页所有追加路径沿用同一状态，主聊天仍按距离判断
  return tl.scrollHeight - tl.scrollTop - tl.clientHeight < 120;
}

/** 本轮任务开始的时间：最后一条用户消息的时间 */
function runStartTs(id) {
  const list = S.events.get(id) ?? [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === 'user' && !list[i].now) return list[i].ts;
  return S.sessions.get(id)?.updatedAt;
}

/** 运行中：时间线末尾一行“✻ 思考中… 12 秒”，有步骤在跑时换成这一步；每秒刷新 */
function tickWorking() {
  const r = route();
  const tl = $('#timeline');
  if (r.name !== 'session' || !tl) return;
  let w = tl.querySelector('#working');
  if (S.sessions.get(r.id)?.state !== 'running' || tl.querySelector('.tl-loading')) return void w?.remove();
  const pb = tl.querySelector(':scope > #pending-box'); // “思考中”在最后，只排在要你决定的卡片前面
  if (!w) {
    const stick = isNearBottom(tl);
    const tmp = document.createElement('div');
    tmp.innerHTML = `<div id="working" class="working" role="status"><span class="working-mark" aria-hidden="true">✻</span><span class="working-text" id="working-text"></span><span class="working-time" id="working-time"></span></div>`;
    w = tmp.firstElementChild;
    tl.insertBefore(w, pb);
    if (stick) tl.__bottom();
  } else if (w.nextElementSibling !== pb) tl.insertBefore(w, pb);
  const start = runStartTs(r.id);
  $('#working-time').textContent = start ? fmtDuration(Math.max(0, Date.now() - start)) : '';
  const pending = [...tl.querySelectorAll('.tool.pending')].pop();
  const label = pending?.querySelector('.label').textContent;
  $('#working-text').textContent = !pending ? '思考中…' : pending.dataset.icon === 'terminal' ? `正在运行 ${label}…` : `${label}…`;
}
setInterval(tickWorking, 1000);
// 首页的“几分钟前”每分钟刷新一次（项目页有输入框，不刷新以免打断输入）
// 事项页标题下面的“N 分钟前有动静 / 都停了”：每分钟刷新一次（内容没变不重画）
setInterval(() => route().name === 'task' && S.token && document.visibilityState === 'visible' && renderTask(route().id), 60000);
setInterval(() => ['home', 'tasks', 'workers'].includes(route().name) && !isSupView() && S.token && document.visibilityState === 'visible' && render(), 60000);

function updateSessionHeader() {
  const r = route();
  if (r.name !== 'session') return;
  const s = S.sessions.get(r.id);
  // 切页动画期间地址已经变了，但会话页还没画出来
  if (!s || !$('#s-title')) return;
  const owner = taskOfSession(s.id);
  const t = owner?.direct ? owner : null;
  const control = $('#s-task-control');
  control.hidden = !t || t.status === 'closed';
  if (!control.hidden) control.innerHTML = `<button class="link" data-action="task-pause" data-id="${esc(t.id)}" data-pause="${t.pauseState ? 0 : 1}">${t.pauseState ? '恢复' : '暂停'}</button>`;
  const split = AwenCalm.splitForSession(s.id); // 电脑：「并排对照」（homecalm.js）
  if ($('#s-split').innerHTML !== split) $('#s-split').innerHTML = split;
  const exit = owner ? AwenCalm.exitBtn() : ''; // 电脑：「退出」回 Awen 聊天（homecalm.js）
  if (!!exit !== !!$('#s-exit').firstChild) $('#s-exit').innerHTML = exit;
  $('#s-title').innerHTML = `<span class="session-name">${t ? tnoHtml(t) + esc(t.title) : esc(shortTitle(s.title))}</span><small>${EMBED && t ? tnoHtml(t) : ''}${esc(
    [projectLabel(s.projectId), s.peer ? '协作 · ' + s.peer.owner + ' · ' + s.peer.model : s.actualModel && mpName(s.actualModel)] // 分支名放在“⋯”菜单里；型号显示原始编号
      .filter(Boolean)
      .join(' · '),
  )}</small>`;
  if ($('#sw-worker')) $('#sw-worker').innerHTML = swCard(s,'worker');
  renderWsBox(s);
  sessionTaskLink(s);
  window.AwenTitles?.paintBar(t); // 改过名的事项：标题栏下面一行“原名：…”
  $('#s-model').textContent = s.model ? modelName(s.model) : s.actualModel ? mpName(s.actualModel) : '默认';
  if (t && !s.fixedModel) $('#s-model').textContent = modelName((s.quotaFrom != null && s.model) || lmDefault());
  $('#s-model-sel').value = t && !s.fixedModel ? '' : s.model ?? '';
  $('#s-effort-sel').value = s.effort ?? '';
  $('#s-eff-wrap').innerHTML = mpEffortChip(mpEffModel(s.model, s.actualModel), s.effort ?? '', 's-effort-pick', 'model-pick pick mp-btn mp-eff');
  $('#s-pill').innerHTML = s.archivedAt ? '<span class="pill">已归档</span>' : sessionPill(s);
  if (t && (t.status === 'closed' || t.pauseState)) $('#s-pill').innerHTML = '<span class="pill">' +
    (t.status === 'closed' ? '已完成' : t.takenOver ? esc(takenText(t)) : '已暂停') + '</span>';
  else if (t && AwenQuiet.of(t) === 'watch') $('#s-pill').innerHTML = `<span class="pill">${AwenQuiet.LABEL.watch}</span>`;
  const running = s.state === 'running';
  // 用量按钮：显示上下文百分比；额度快用完时也提醒
  const c = s.context;
  const q5 = window.AwenQuota ? AwenQuota.tightest(AwenQuota.provData(machineOf(s.projectId), AwenQuota.provOf(s.model)), s.model) : machineOf(s.projectId)?.usage?.windows.find((w) => w.key === 'five_hour'); // 这里用的型号那家最紧的窗口
  const chip = $('#ctx-chip');
  const quotaHot = q5 && q5.percent >= 90;
  const tip = (c ? `上下文已用 ${c.percent}%` : '上下文：任务完成一次后显示') + (quotaHot ? ` · 额度已用 ${q5.percent}%` : '') + '（点开看详情）';
  chip.title = tip;
  chip.setAttribute('aria-label', tip);
  chip.querySelector('.ring').outerHTML = ctxRing(c?.percent);
  $('#ctx-text').textContent = quotaHot ? (q5.percent >= 100 ? (q5.codex ? (q5.credits?.state === 'available' ? '用积分' : '订阅用完') : '额度用完') : `额度 ${q5.percent}%`) : '';
  chip.className = `ctx-btn ${level(Math.max(c?.percent ?? 0, quotaHot ? q5.percent : 0))}`;
  const hint = $('#plan-hint');
  hint.hidden = !t?.discussing || !!t.pauseState || t.status === 'closed';
  if (!hint.hidden) {
    const label = t.releaseAfterPlan ? '开始并部署' : '开始实施';
    if (hint.querySelector('button')?.textContent !== label)
      hint.innerHTML = `讨论方案中 · 暂不执行<button type="button" class="link" data-action="plan-start">${label}</button>`;
  }
  $('#msg').placeholder = t?.pauseState ? '请先恢复事项' : t?.status === 'closed' ? '发送消息会重新打开事项' : running ? (s.queuePaused ? '待发消息已暂停' : s.injectBlocked ? '本轮结束后自动发送…' : '正在处理中：发出后先排队，可点「立即发送」…') : '继续追问…';
  peerSession(s);
  renderQueue(s);
  updateSendState();
  updateSessionPending(s);
  tickWorking();
}

/** 会话页顶栏的状态：在等你时写要你做什么（不再出现“完成”和下面“需要你决定”打架）；空闲写“停下了” */
function sessionPill(s) {
  if (s.switchWait && !s.queuePaused) return '<span class="pill s-wait">'+(s.switchWait.backup ? '等你选模型' : '等模型恢复')+'</span>';
  const askPill = window.AwenTaskDetail?.sessionPillHtml(s);
  if (askPill) return askPill;
  if (s.pending?.held) return '<span class="pill s-idle">等 Awen 定</span>';
  if (s.pending && !sysWaiting(s)) return `<span class="pill s-wait">${esc((PENDING_TAG[s.pending.kind] ?? ['等你处理'])[0].replace('需要你决定', '等你决定'))}</span>`;
  if (s.state === 'running') return '<span class="pill s-running">在跑</span>';
  if (s.resWait?.cap && !s.queuePaused) return '<span class="pill s-idle">等 Claude 空位</span>';
  if (s.state === 'idle') return `<span class="pill s-idle${isUnread(s) ? ' unread' : ''}">${isUnread(s) ? '新完成' : '停下了'}</span>`;
  return pill(s.state);
}

/**
 * 会话页“需要你决定 / 卡住了”的卡片：放在对话最后（工人最后一条回复下面），随对话滚动，不盖住回复；
 * 卡片不在屏幕上时输入框上面出一行提示，点了滚过去（和事项页、秘书聊天一样）
 */
function updateSessionPending(s) {
  const tl = $('#timeline');
  if (!tl || !s) return;
  // 旧报告仍可查阅，但归入事项后不再把历史选项画成给用户的指令。
  const owned = !!taskOfSession(s.id)?.leadId;
  for (const note of tl.querySelectorAll('.note.report.r-needs_decision')) {
    note.querySelector('b').textContent = owned ? '事项请求决定（由 Awen 处理）' : '需要你决定';
    const options = note.querySelector('.muted');
    if (options) options.hidden = owned;
  }
  let pb = tl.querySelector(':scope > #pending-box');
  const fallbackHtml = s.pending ? decisionCard(s, { chat: false, where: false }) : '';
  const html = tl.querySelector('.tl-loading') ? '' : (window.AwenTaskDetail ? window.AwenTaskDetail.pendingBoxHtml(s, fallbackHtml) : fallbackHtml) || AwenQuiet.recheckHtml(taskOfSession(s.id));
  if (!html) {
    pb?.remove();
    tl.querySelectorAll('.note.report.dup').forEach((n) => n.classList.remove('dup'));
    window.AwenTaskDetail?.syncTurnNotices(tl, s);
    return sessionPinSync();
  }
  const stick = isNearBottom(tl);
  if (!pb) {
    pb = document.createElement('div');
    pb.id = 'pending-box';
    pb.className = 'pending-box';
  }
  if (pb.__html !== html) pb.innerHTML = pb.__html = html;
  if (pb.parentNode !== tl || pb !== tl.lastElementChild) tl.append(pb);
  // 最后那条“需要你决定 / 卡住了”的说明和下面的卡片是同一件事：只留卡片
  const notes = tl.querySelectorAll('.note.report.r-needs_decision, .note.report.r-blocked');
  notes.forEach((n, i) => n.classList.toggle('dup', !!s.pending && i === notes.length - 1));
  window.AwenTaskDetail?.syncTurnNotices(tl, s);
  if (stick) tl.__bottom();
  sessionPinSync();
}

function sessionPinSync() {
  const pin = $('#s-pin');
  if (!pin) return;
  const pb = $('#timeline > #pending-box');
  const s = S.sessions.get(route().id);
  const askPin = window.AwenTaskDetail?.pinText(s);
  if (!pb || (!s?.pending && !askPin)) return void (pin.hidden = true);
  const text = askPin || `${s.pending.held ? 'Awen 先定' : (PENDING_TAG[s.pending.kind] ?? ['需要你'])[0]}：${AwenCardMd.plain(s.pending.text).split('\n')[0]}`;
  const sp = pin.querySelector('span');
  if (sp.textContent !== text) sp.textContent = text;
  pinSync($('#timeline'), pb, pin);
}

/** 会话页顶栏下面：这个工人属于哪个事项，点了回到事项页 */
function sessionTaskLink(s) {
  const a = $('#s-task');
  if (!a) return;
  const t = taskOfSession(s.id);
  a.hidden = !t || !!t.direct;
  if (a.hidden) return;
  a.dataset.tid = t.id;
  a.href = `#/t/${encodeURIComponent(t.id)}`;
  const html = `${ic('back')}<span>事项：<b>${tnoHtml(t)}${esc(t.title)}</b></span><small>回到事项</small>`;
  if (a.__html !== html) a.innerHTML = a.__html = html;
}

/** 回到事项页：刚从它点进来的就后退（不在历史里叠一层），否则直接打开 */
function toTask(tid) {
  const hash = `#/t/${encodeURIComponent(tid)}`;
  if (histN() > 0 && S.prevHash === hash) return history.back();
  go(hash, { anim: 'back' });
}

/** now：立即发送（插话，按快捷键 / 开始实施）；不写就和 Claude 一样，工人在跑时先排队，排队条上点「立即发送」才插进这一轮 */
function sendMessage(now = false) {
  if ($('#stop-btn')?.disabled) return toast('正在停止，草稿已保留');
  const id = route().id;
  const ta = $('#msg');
  const owner = taskOfSession(id);
  if (owner?.direct && owner.pauseState && !/^(继续|恢复|恢复推进|继续执行)$/.test(ta.value.trim()) && !/接手|接管|替代|取代|一起做|[并合归][进到入给]|停掉|停了|不(?:用|要|想)?再?(?:做|搞|弄|推|继续)|不要了|作废|放弃|取消|撤掉|关[掉闭了上]|结束/.test(ta.value)) return toast('事项已暂停，点上方恢复后再发送');
  // 整条消息就是一个命令（/commit 等）：执行命令，不发给 Claude
  const cmd = COMMANDS.find((c) => c.cmd === ta.value.trim() && !c.passThrough);
  if (cmd && !attReady(id).length) {
    ta.value = '';
    delete S.drafts[id];
    updateSendState();
    return runCommand(cmd, id);
  }
  if (attBusy(id)) return toast('附件还在上传，请稍等');
  if (!peerCanAttach(S.sessions.get(id)) && attReady(id).length) return toast('同意对方的型号读你电脑上的文件后才能带附件，请先移除附件');
  const text = withAttachments(window.AwenVoice?.wrap(ta.value.trim()) ?? ta.value.trim(), id); // 输入框挂着原声：拼上语音标记（voice.js）
  if (!text) return;
  const m = machineOf(S.sessions.get(id)?.projectId);
  if (!m?.online) return toast(`${m?.name ?? '电脑'} 离线，无法发送`, 'err');
  now = now && canSteer(S.sessions.get(id));
  if (!queueSend(id, text, now, window.AwenQuote?.peek(id))) return toast('未连接到服务器', 'err'); // 先显示“发送中”，等回执（queue.js）
  window.AwenQuote?.take(id); // 引用发出去了：收起引用条
  ta.value = '';
  ta.style.height = 'auto';
  $('#send-btn').disabled = true;
  delete S.drafts[id];
  clearAttachments(id);
  renderTray();
  const tl = $('#timeline');
  tl.__bottom();
}

function appendToTimeline(events, initial = false, keepScroll = false) {
  const tl = $('#timeline');
  if (!tl) return;
  tl.querySelector('.tl-loading')?.remove();
  const nearBottom = initial || isNearBottom(tl);
  // 只加载了最近一段：最上面放“显示更早的消息”
  const list = S.events.get(route().id);
  const btn = tl.querySelector('.load-earlier');
  if (list?.more && !btn)
    tl.insertAdjacentHTML('afterbegin', '<button class="load-earlier" data-action="load-earlier">显示更早的消息</button>');
  else if (!list?.more && btn) btn.remove();
  tl.querySelector('#working')?.remove(); // “思考中”一行始终在最后，新内容加在它前面
  const pb = tl.querySelector(':scope > #pending-box'); // 要你决定的卡片也始终在最后（拿开再放回，步骤分组看的是最后一个元素）
  pb?.remove();
  // 等待回执的气泡不参与已送达事件的分组、快照和回复折叠。
  const queue = tl.querySelector('#queue');
  const focus = queue?.contains(document.activeElement) ? document.activeElement : null;
  queue?.remove();
  const sid = route().name === 'session' ? route().id : null;
  for (const ev of events) {
    if (sid) AwenTaskRead.before(tl, ev, sid); // 上次看之后那一轮前插“以下为新消息”（taskread.js）
    const prev = tl.lastElementChild;
    renderEvent(tl, ev);
    window.AwenQuote?.stamp(tl, prev, ev); // 气泡标上编号，能长按 / 悬停引用（quote.js）
  }
  if (queue) tl.append(queue);
  else renderQueue(S.sessions.get(route().id));
  if (focus) focus.focus({ preventScroll: true });
  if (route().name === 'session') updateSessionPending(S.sessions.get(route().id)); // 每次追加事件后同步卡片位置与去重状态
  else if (pb) tl.append(pb);
  if (sid && (initial || keepScroll || events.length > 1)) window.AwenQuote?.decorate();
  if (keepScroll) return tickWorking();
  if (nearBottom) tl.__bottom();
  else syncBottomButton(tl, true);
  tickWorking();
}

/** 连续的工具调用收进一个“步骤”组，避免刷屏。只有一步时直接展示这一步。 */
function stepsGroup(tl) {
  const last = tl.lastElementChild;
  if (last?.classList.contains('steps') && !last.__sealed) return last;
  tl.insertAdjacentHTML(
    'beforeend',
    `<details class="steps single" open><summary class="steps-sum">
      <span class="steps-icons"></span><span class="steps-text"></span><span class="steps-stat"></span><span class="dot"></span>
    </summary><div class="steps-body"></div></details>`,
  );
  return tl.lastElementChild;
}

function updateSteps(g) {
  const cards = [...g.querySelectorAll('.tool')];
  const n = cards.length;
  if (n > 1 && g.classList.contains('single')) {
    g.classList.remove('single');
    g.open = false;
  }
  let added = 0, removed = 0;
  for (const c of cards) {
    added += +(c.dataset.add || 0);
    removed += +(c.dataset.del || 0);
  }
  const pending = cards.some((c) => c.classList.contains('pending'));
  const errs = cards.filter((c) => c.classList.contains('err')).length;
  g.classList.toggle('pending', pending);
  g.classList.toggle('err', !pending && errs > 0);
  g.classList.toggle('ok', !pending && !errs);
  // 用到的工具种类（去重，最多 4 个图标）
  const kinds = [...new Set(cards.map((c) => c.dataset.icon))];
  const iconsHtml = kinds.slice(-4).map((k) => ic(k)).join('');
  const box = g.querySelector('.steps-icons');
  if (box.dataset.k !== kinds.join()) {
    box.dataset.k = kinds.join();
    box.innerHTML = iconsHtml;
  }
  const lastLabel = cards[n - 1].querySelector('.label').textContent;
  g.querySelector('.steps-text').textContent = `${n} 个步骤${errs ? ` · ${errs} 个失败` : ''} · ${pending ? '' : '最后：'}${lastLabel}`;
  g.querySelector('.steps-stat').innerHTML =
    added || removed ? `<b class="add">+${added}</b> <b class="del">−${removed}</b>` : '';
}

/** 任务结束后，还在转圈的工具（被停止、出错时没有结果）改成“未知”状态 */
function settlePending(tl) {
  for (const c of tl.querySelectorAll('.tool.pending')) c.classList.replace('pending', 'unknown');
  for (const g of tl.querySelectorAll('.steps.pending')) updateSteps(g);
}

/** ts 是这条消息自己的时间；没有就只写名字。中间进度的抬头由 style.css 藏着（.progress），定为回复才露出来 */
function workerReply(text, cls, ts) {
  return `<div class="msg assistant md ${cls}"><div class="sup-who">${ic('mark')}<span>Awen</span>${ts ? `<time>${fmtClock(ts)}</time>` : ''}</div><div class="md-body">${markdown(text)}</div>${mediaStrip(sessionProject(), text)}</div>`; // 复制 / 回复在 quote.js 的图标行里
}

const REPORT_TOOL = 'mcp__errand__report_status';

// 秘书只读时不显示。真正提醒时占一行，后续回报更新原行，刷新和翻页按事件顺序重建。
function showCoordination(tl, ev) {
  const c = ev.coordination;
  const box = document.createElement('details');
  box.className = 'coordination run-log';
  box.innerHTML = `<summary><span>系统复核 · ${esc(c.reason.length <= 16 ? c.reason : c.action)}</span></summary>
    <div><b>复核依据 · ${esc(c.basis.who)}　${fmtClock(c.basis.ts)}</b>${esc(c.basis.text)}</div>
    <div><b>复核判断</b>${esc(c.reason)}</div>
    <div><b>补跑指令　${fmtClock(ev.ts)}</b>${esc(ev.text)}</div>
    <div><b>结果</b><span>已发出，等待接收</span></div>`;
  tl.append(box);
  tl.__coordination = box;
}

function updateCoordination(tl, ev) {
  const box = tl.__coordination;
  if (!box || !tl.contains(box)) return;
  const line = box.querySelector('div:last-child span');
  if (ev.kind === 'user' && !ev.source) {
    line.textContent += '（你已补充新消息，以最新要求为准）';
    tl.__coordination = null;
  } else if (ev.kind === 'report' || ev.kind === 'error') {
    line.textContent = ev.kind === 'error' ? ev.message : ev.text;
    box.__reported = true;
  } else if (ev.kind === 'result' && !box.__reported && ev.summary) {
    line.textContent = ev.summary;
    box.__reported = true;
  } else if (ev.kind === 'status') {
    if (ev.state === 'running') line.textContent = '已接收，正在核对';
    else {
      if (!box.__reported) line.textContent = ev.state === 'stopped' ? '已停止' : '本轮结束，未收到明确结果';
      tl.__coordination = null;
    }
  }
}

// 建议只存在原会话，按服务器的当前 id 使历史按钮失效。不要借用事项的问答/授权按钮。
function syncHabit(box, s) {
  const { habit: h, text } = box.__habit;
  if (!s || s.id !== h.sid) return;
  const key = [s.habitAsk, s.habitReceipt, s.habitsOff, s.archivedAt].join('/');
  if (box.dataset.state === key) return;
  box.dataset.state = key;
  const button = (act, label, ghost = false) => `<button class="small-btn${ghost ? ' ghost' : ''}" data-action="habit-reply" data-act="${act}">${esc(label)}</button>`;
  const project = esc(h.project);
  if (h.type === 'ask') {
    box.hidden = s.habitAsk !== h.id || !!s.archivedAt;
    box.innerHTML = box.hidden ? '' : `<section class="card"><b>Awen · 要把这条习惯记在 ${project} 吗？</b>
      <p>${esc(text)}</p><details><summary>查看两次原话</summary>${h.words.map(x => `<blockquote>${esc(x)}</blockquote>`).join('')}</details>
      <div class="habit-edit" hidden><textarea class="pref-in" maxlength="200" rows="3" aria-label="习惯">${esc(text)}</textarea>
      <select class="pref-in" aria-label="适用范围"><option value="${esc(s.projectId)}">仅 ${project}</option><option value="">所有项目</option></select></div>
      <footer>${button('save','记在 ' + h.project)}${button('edit','改一下',true)}${button('dismiss','不用记',true)}</footer></section>`;
  } else if (h.type === 'receipt') {
    const current = s.habitReceipt === h.id && !s.archivedAt;
    const off = current && s.habitsOff;
    const open = box.querySelector('details')?.open;
    box.innerHTML = `<details ${open ? 'open' : ''}><summary>${esc(text)}${off ? ' · 后续已停用' : ''}</summary>
      ${h.items.map(x => `<p><b>${x.projectId ? project : '通用'}</b>　${esc(x.text)}</p>`).join('')}
      ${current ? `<footer>${button(off ? 'restore' : 'skip',off ? '恢复使用' : '这次不用',true)}<small>从下一轮起，仅影响本事项</small></footer>` : ''}</details>`;
  } else if (h.type === 'saved') box.innerHTML = `<details><summary>Awen 已记住 · ${project}</summary><p>${esc(text)}</p></details>`;
}

async function replyHabit(el) {
  const box = el.closest('.habit-line');
  const { sid, id } = box.__habit.habit;
  const act = el.dataset.act;
  const editor = box.querySelector('.habit-edit');
  if (act === 'edit') {
    editor.hidden = false;
    el.hidden = true;
    box.querySelector('[data-act=save]').textContent = '确认记住';
    editor.querySelector('textarea').focus();
    return;
  }
  el.disabled = true;
  try {
    await request({ t: 'habit_reply', sid, id, act, ...(act === 'save' && !editor.hidden ?
      { text: editor.querySelector('textarea').value, projectId: editor.querySelector('select').value } : {}) });
  } catch (err) { toast(err.message, 'err'); }
  finally { el.disabled = false; }
}

function renderEvent(tl, ev) {
  if (ev.kind === 'notice' && ev.habit) {
    return; // 习惯卡片已停用（改成“我的规矩”一份短文），老记录里的不再显示，免得按钮点了报错
    if (ev.habit.type === 'dismiss') return;
    const box = document.createElement('div');
    box.className = 'habit-line turn-stop';
    box.__habit = ev;
    tl.appendChild(box);
    syncHabit(box, S.sessions.get(ev.habit.sid));
    return;
  }
  updateCoordination(tl, ev);
  if (ev.kind === 'user' || (ev.kind === 'result' && !ev.ok) || (ev.kind === 'status' && ev.state !== 'running')) AwenReply.markTail(tl);
  if (ev.kind === 'user' && ev.source === 'secretary' && ev.coordination?.basis) return showCoordination(tl, ev);
  const add = (html) => tl.insertAdjacentHTML('beforeend', html);
  switch (ev.kind) {
    case 'user': {
      // 旧消息里是“秘书补充背景”，一样认
      const mk = ['secretary', 'supervisor', 'delegate'].includes(ev.source) ? /\n\n(?:Awen |秘书)补充背景（不扩大用户授权）：/.exec(ev.text) : null;
      const split = mk ? mk.index : -1;
      const marker = mk ? mk[0] : '';
      const words = split > 0 ? ev.text.slice(0, split) : ev.text;
      const context = split > 0 ? `<details class="relay-context"><summary>Awen 补充背景（不扩大用户授权）</summary>${esc(ev.text.slice(split + marker.length))}</details>` : '';
      const i = words.indexOf(ATT_MARK);
      const body = i < 0 ? words : words.slice(0, i);
      const atts = i < 0 ? '' : userAttachments(words.slice(i));
      // 负责 AI 发给这个工人的：标“负责 AI”（不是你说的）
      if (ev.source === 'lead')
        return add(`<div class="msg user role-lead${atts ? ' has-atts' : ''}"><div class="msg-src">${roleTag('lead')}<span>发给事项的</span>${nowTagHtml(ev)}</div>${atts}${esc(body)}<div class="msg-time">${fmtClock(ev.ts)}</div></div>`);
      const qt = window.AwenQuote?.split(body); // 引用回复：relay 拼在正文前面的那段画成引用块（quote.js）
      const src = { secretary: '来自主聊天', supervisor: '来自主聊天', 'supervisor-button': '你点了 Awen 的按钮', 'auto-resume': '被打断后自动继续（系统发的）', 'artifact-check': '成品校验失败，系统自动发回', 'deliver-limit': '成品超出显示上限，系统自动告知', 'wait-wake': '在等的事没人叫醒，系统叫它查结果', delegate: '发起人通过你的代表说的' }[ev.source];
      const vo = !src && !atts && window.AwenVoice?.userHtml(ev, qt ? qt.body : body, qt?.html ?? ''); // 语音消息（voice.js）
      if (vo) return add(vo);
      return add(`<div class="msg user${atts ? ' has-atts' : ''}${src ? ' from-sup' : ''}">${src ? `<div class="msg-src">${ic('mark')}${src}</div>` : ''}${qt?.html ?? ''}${atts}${artifactImplHtml(body) ?? artifactNotesHtml(body) ?? esc(qt ? qt.body : body)}${context}<div class="msg-time">${nowTagHtml(ev)}${fmtClock(ev.ts)}</div></div>`);
    }
    case 'deliver':
      return add(deliverHtml(ev));
    case 'text':
      if (AwenReply.isBlank(ev.text)) return; // “<br>”、零宽字符之类的占位
      add(workerReply(ev.text, 'progress', ev.ts));
      tl.lastElementChild.__ev = ev;
      if (AwenReply.hasDone(tl)) AwenReply.settle(tl); // 声明做完之后又写了一段：和声明只留一段（见 turnreply.js）
      return;
    case 'tool': {
      if (ev.name === REPORT_TOOL) return; // 状态声明单独显示（见 report）
      const g = stepsGroup(tl);
      g.querySelector('.steps-body').insertAdjacentHTML('beforeend', toolCard(ev, sessionProject()));
      return updateSteps(g);
    }
    case 'tool_result': {
      const card = [...tl.querySelectorAll(`[data-tool-id="${CSS.escape(ev.id)}"]`)].pop();
      if (!card) return;
      card.classList.remove('pending', 'unknown');
      card.classList.add(ev.ok ? 'ok' : 'err');
      if (ev.output) {
        card.querySelector('.tool-body').insertAdjacentHTML(
          'beforeend',
          `<div class="label">${ev.ok ? '输出' : '错误'}</div><pre>${esc(ev.output)}</pre>`,
        );
      }
      const g = card.closest('.steps');
      if (g) updateSteps(g);
      return;
    }
    case 'snapshot': {
      // 任务前的快照：挂在触发它的那条用户消息上（悬停出现“↺”），不单独占一行
      const u = ev.reason === 'task' ? [...tl.querySelectorAll('.msg.user')].pop() : null;
      const slot = u && !u.querySelector('.snap-btn') ? u.querySelector('.msg-time') : null;
      if (slot)
        return slot.insertAdjacentHTML('afterbegin', `<button class="snap-btn" data-action="rollback" data-commit="${esc(ev.commit)}"
          title="回滚到这条消息之前" aria-label="回滚到这条消息之前">${ic('undo')}</button>`);
      return add(`<div class="note muted">${ic('camera')}${ev.reason === 'task' ? '任务前已保存快照' : '回滚前已保存当前状态'}
        <button class="link small" data-action="rollback" data-commit="${esc(ev.commit)}">${ev.reason === 'task' ? '回滚到这之前' : '撤销这次回滚'}</button></div>`);
    }
    case 'snapshot_skipped':
      return add(`<div class="note muted run-log sys-meta">${esc(ev.reason)}</div>`);
    case 'rollback':
      return add(`<div class="note">${ic('undo')}已回滚到快照 ${esc(ev.commit.slice(0, 7))}</div>`);
    case 'result': {
      settlePending(tl);
      const meta = [
        ev.durationMs != null ? fmtDuration(ev.durationMs) : '',
        ev.costUsd != null ? `$${ev.costUsd.toFixed(3)}` : '',
        ev.turns != null ? `${ev.turns} 轮` : '',
      ].filter(Boolean).join(' · ');
      if (ev.ok) {
        let last = tl.lastElementChild;
        while (last?.matches('.deliver')) last = last.previousElementSibling;
        if (last?.__sealed) return; // 后台任务叫醒的一轮什么都没说：不再多报一次完成
        const reply = AwenReply.finish(tl, ev.summary, (text) => {
          add(workerReply(text, 'progress', ev.ts));
          tl.lastElementChild.__ev = { kind: 'text', text, ts: ev.ts };
        });
        if (reply) {
          const toggle = reply.__runToggle;
          if (meta && toggle) {
            if (window.AwenTurnSummary) window.AwenTurnSummary.setDuration(toggle, ev.durationMs != null ? fmtDuration(ev.durationMs) : '', meta);
            else {
              if (ev.durationMs != null) toggle.textContent = '用时 ' + fmtDuration(ev.durationMs);
              toggle.title = '查看过程 · ' + meta;
              toggle.setAttribute('aria-label', toggle.title);
            }
          } else if (meta) reply.dataset.meta = meta; // quote.js 图标行悬停时显示
          return;
        }
      }
      return add(`<div class="result ${ev.ok ? 'ok' : 'err'}"><div class="result-head">${ic(ev.ok ? 'ok' : 'alert')}<span>${ev.ok ? '完成' : '未完成'}</span>
        ${meta ? `<span class="result-meta">· ${meta}</span>` : ''}</div>${ev.ok ? '' : `<div class="small">${esc(ev.summary)}</div>`}</div>`);
    }
    case 'error':
      return add(`<div class="note err-text">${ic('alert')}<span>${esc(ev.message)}</span></div>`);
    case 'notice': {
      if (ev.echo && window.AwenEcho) return add(AwenEcho.html(ev)); // Awen 替执行 AI 回你的（pageecho.js）
      if (ev.handoff) return add(`<div class="note handoff-line">${ic('ok')}<span>${esc(AwenCardMd.plain(ev.text))}</span></div>`);
      const role = window.AwenTaskDetail?.noticeRole(ev.text) || '';
      return add(`<div class="note muted run-log"${role ? ` data-td-notice="${role}"` : ''}><span>${esc(role ? AwenCardMd.plain(ev.text) : ev.text)}</span></div>`);
    }
    case 'report': {
      if (ev.text && !AwenReply.isBlank(ev.text)) {
        add(workerReply(ev.text, 'r-done', ev.ts));
        tl.lastElementChild.__ev = ev;
        return void AwenReply.settle(tl);
      }
      const [icon, label] = { done: ['ok', '做完了'], waiting: ['pause', '等待中'], needs_decision: ['bell', '需要你决定'], blocked: ['pause', '停下了'] }[ev.status] ?? ['alert', ev.status];
      add(`<div class="note report r-${esc(ev.status)}">${ic(icon)}<b>${esc(label)}</b></div>`);
      tl.lastElementChild.__ev = ev;
      return;
    }
    case 'workspace': {
      const parts = [];
      if (ev.mode === 'worktree') {
        parts.push(ev.rebuilt ? `按分支 <code>${esc(ev.branch)}</code> 重新建好了工作目录` : `在新分支 <code>${esc(ev.branch)}</code> 里干活${ev.base ? `（从 ${esc(ev.base)} 切出）` : ''}，不影响主目录`);
        const copied = Number(ev.copied) || 0;
        const dirty = Number(ev.mainDirty) || 0;
        if (copied) parts.push(`带进了 ${copied} 个被忽略的本地文件`);
        if (dirty) parts.push(`主目录有 ${dirty} 处没提交的改动，这里看不到`);
      } else parts.push(esc(ev.note || '在项目目录里干活'));
      return add(`<div class="note ws-note${ev.mainDirty ? '' : ' run-log'}">${ic('git')}<span>${parts.join(' · ')}</span></div>`);
    }
    case 'terminal':
      return add(`<div class="note muted run-log">${ic('terminal')}<span>${esc(ev.text)}</span></div>`);
    case 'git':
      return add(`<div class="note git-note">${ic('git')}<span>${esc(ev.text)}</span>${ev.url ? ` <a class="link" href="${esc(ev.url)}" target="_blank" rel="noopener">${esc(ev.url)}</a>` : ''}</div>`);
    case 'status':
      if (ev.state !== 'running') settlePending(tl);
      if (ev.state === 'stopped') add(`<div class="note muted turn-stop">${ic('stop')}已停止</div>`);
      return;
  }
}

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

function miniDiff(oldStr, newStr) {
  const lines = [
    ...String(oldStr ?? '').split('\n').filter((l, i, a) => l || i < a.length - 1).map((l) => `<div class="d-del">-${esc(l)}</div>`),
    ...String(newStr ?? '').split('\n').filter((l, i, a) => l || i < a.length - 1).map((l) => `<div class="d-add">+${esc(l)}</div>`),
  ];
  return `<div class="patch">${lines.join('')}</div>`;
}

function toolCard(ev, projectId) {
  const i = ev.input ?? {};
  const projPath = S.projects.find((p) => p.id === projectId)?.path;
  const sp = (p) => window.AwenTaskDetail ? window.AwenTaskDetail.shortPath(p, projPath) : p;
  const sc = (c) => window.AwenTaskDetail ? window.AwenTaskDetail.shortCmd(c, projPath) : c;
  let icon = 'tool';
  let label = ev.name;
  let body = '';
  switch (ev.name) {
    case 'Read':
      icon = 'read'; label = `读取 ${sp(i.file_path)}`; body = mediaPreview(projectId, i.file_path); break;
    case 'Write':
      icon = 'write'; label = `写入 ${sp(i.file_path)}`;
      body = mediaKind(i.file_path) ? mediaPreview(projectId, i.file_path) : `<pre>${esc(i.content)}</pre>`; break;
    case 'Edit':
      icon = 'edit'; label = `编辑 ${sp(i.file_path)}`; body = miniDiff(i.old_string, i.new_string); break;
    case 'MultiEdit':
      icon = 'edit'; label = `编辑 ${sp(i.file_path)}`;
      body = (i.edits ?? []).map((e) => miniDiff(e.old_string, e.new_string)).join(''); break;
    case 'Bash':
    case 'PowerShell':
      icon = 'terminal'; label = sc(i.description || i.command); body = `<pre class="cmd">$ ${esc(i.command)}</pre>`; break;
    case 'Glob':
      icon = 'search'; label = `查找文件 ${i.pattern}`; break;
    case 'Grep':
      icon = 'search'; label = `搜索 ${i.pattern}`; break;
    case 'TodoWrite': {
      const todos = Array.isArray(i.todos) ? i.todos : [];
      const done = todos.filter((t) => t.status === 'completed').length;
      icon = 'todo'; label = `待办 ${done}/${todos.length}`;
      body = `<ul class="todos">${todos
        .map((t) => `<li class="t-${t.status}">${t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '▶' : '☐'} ${esc(t.content)}</li>`)
        .join('')}</ul>`;
      break;
    }
    case 'Task':
    case 'Agent':
      icon = 'bot'; label = `子任务：${i.description ?? ''}`; body = `<pre>${esc(i.prompt)}</pre>`; break;
    case 'WebFetch':
      icon = 'globe'; label = `读取网页 ${i.url}`; break;
    case 'WebSearch':
      icon = 'globe'; label = `搜索网页 ${i.query}`; break;
    case 'mcp__errand__declare_changes':
      icon = 'edit'; label = `报要改的：${(i.items ?? []).map((x) => x.target).join('、')}`; body = `<div class="md-body">${markdown([...(i.items ?? []).map((x) => `- ${x.target}${x.change ? `：${x.change}` : ''}`), i.beyond_goal && `\n超出目标：${i.beyond_goal}`].filter(Boolean).join('\n'))}</div>`; break;
    case 'mcp__errand__ask_awen':
      icon = 'chat'; label = `后台协调：${i.title ?? ''}`; body = `<div class="md-body">${markdown([i.text, ...(i.options ?? []).map((o) => `- ${o}`)].filter(Boolean).join('\n\n'))}</div>`; break;
    default:
      body = `<pre>${esc(JSON.stringify(i, null, 2))}</pre>`;
  }
  const stats = ev.stats
    ? `<span class="stat"><b class="add">+${ev.stats.added}</b> <b class="del">−${ev.stats.removed}</b></span>`
    : '';
  // 读写过的文件：点一下在文件面板里打开
  const fp = ['Read', 'Write', 'Edit', 'MultiEdit'].includes(ev.name) && typeof i.file_path === 'string' && !mediaKind(i.file_path) ? i.file_path : '';
  if (fp) body = `<button class="link small open-file" data-action="open-path" data-path="${esc(fp)}">${ic('read')}在文件面板里打开</button>${body}`;
  return `<details class="tool pending" data-tool-id="${esc(ev.id)}" data-icon="${icon}"
    data-add="${ev.stats?.added ?? 0}" data-del="${ev.stats?.removed ?? 0}">
    <summary><span class="icon">${ic(icon)}</span><span class="label">${esc(label)}</span>${stats}<span class="dot"></span></summary>
    <div class="tool-body">${body}</div></details>`;
}

// ============ 图片 / 视频 / 音频 / PDF 预览 ============

const MEDIA_EXT = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg'],
  video: ['mp4', 'm4v', 'webm', 'mov', 'mkv'],
  audio: ['mp3', 'wav', 'ogg', 'm4a'],
  pdf: ['pdf'],
  ppt: ['ppt', 'pptx'],
};
const ALL_MEDIA_EXT = Object.values(MEDIA_EXT).flat().join('|');

function mediaKind(p) {
  const ext = /\.([a-z0-9]+)$/i.exec(String(p ?? ''))?.[1]?.toLowerCase();
  return ext ? Object.keys(MEDIA_EXT).find((k) => MEDIA_EXT[k].includes(ext)) : undefined;
}

function sessionProject() {
  // 秘书聊天和事项页的附件都传在秘书那台电脑的“普通对话”里
  if (isSupView() || route().name === 'task') return supAttachProject();
  return S.sessions.get(route().id)?.projectId;
}

/** 电脑上文件的地址。path 可以是项目内相对路径，也可以是完整路径。 */
function fileUrl(projectId, p) {
  // 在会话里看文件：相对路径按这个会话的工作目录（worktree）找
  const sid = route().id;
  const sess = sid && S.sessions.get(sid)?.projectId === projectId ? `&session=${encodeURIComponent(sid)}` : '';
  return `/api/file?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(p)}${sess}&token=${encodeURIComponent(S.token)}`;
}

// 电脑上行带宽很小，默认加载压缩版（v=preview）：图片缩到 1600px，视频转 480p；点“原图/原视频”看原文件。
// 视频不自动加载，点播放才开始，避免几段视频同时抢带宽。
function mediaPreview(projectId, p) {
  const kind = mediaKind(p);
  if (!kind || !projectId) return '';
  const url = esc(fileUrl(projectId, p));
  const small = esc(fileUrl(projectId, p) + '&v=preview');
  const el =
    kind === 'image' ? `<a href="${url}" target="_blank" rel="noopener"><img src="${small}" loading="lazy" alt="" /></a>`
    : kind === 'video' ? `<button class="media-play" data-action="play-video" data-src="${small}">▶ 播放视频<small>压缩版，加载更快</small></button>`
    : kind === 'audio' ? `<audio src="${url}" controls preload="none"></audio>`
    : '';
  const orig = kind === 'image' ? ' · 原图' : kind === 'video' ? ' · 原视频' : '';
  const capLink =
    kind === 'pdf' || kind === 'ppt'
      ? `<a href="${url}" data-action="media-${kind}" data-url="${url}" data-title="${esc(p)}">${ic('read')}${esc(p)}</a>`
      : kind === 'image'
        ? `<a href="${url}" data-action="media-orig" data-src="${small}" data-full="${url}">${esc(p)}${orig}</a>`
        : `<a href="${url}" target="_blank" rel="noopener">${esc(p)}${orig}</a>`;
  return `<figure class="media">${el}<figcaption>${capLink}</figcaption></figure>`;
}

/** 点播放：电脑先压缩视频（显示进度），压好后再开始边下边播。 */
async function playVideo(btn) {
  const src = btn.dataset.src;
  btn.disabled = true;
  const show = (t) => (btn.innerHTML = t);
  show('⏳ 连接电脑…');
  try {
    for (let i = 0; i < 900; i++) {
      const res = await fetch(src, { headers: { range: 'bytes=0-0' } });
      if (res.status === 202) {
        const { preparing } = await res.json();
        show(`⏳ 电脑正在压缩视频 ${Math.round((preparing || 0) * 100)}%<small>压缩后体积小很多，播放更流畅</small>`);
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `加载失败（${res.status}）`);
      if (!btn.isConnected) return;
      btn.outerHTML = `<video src="${esc(src)}"${btn.dataset.poster ? ` poster="${esc(btn.dataset.poster)}"` : ''} controls autoplay playsinline preload="auto"></video>`;
      return;
    }
    throw new Error('压缩时间过长');
  } catch (err) {
    btn.disabled = false;
    show(`${esc(err.message)}<small>点击重试</small>`);
  }
}

/** 从回复文字里找出媒体文件路径：反引号里的整段（允许空格和中文），以及正文里的英文路径。 */
function findMediaPaths(text) {
  const found = [];
  const add = (p) => {
    p = p.trim().replace(/^["']|["']$/g, '');
    if (mediaKind(p) && !found.includes(p)) found.push(p);
  };
  const re = new RegExp(`(?:[A-Za-z]:)?[\\w\\-./\\\\]*[\\w\\-]\\.(?:${ALL_MEDIA_EXT})(?![\\w.])`, 'gi');
  const scan = (s) => {
    for (const m of s.replace(/[a-z][\w+.-]*:\/\/\S+/gi, ' ').matchAll(re)) add(m[0]);
  };
  const src = String(text ?? '');
  for (const m of src.matchAll(/`([^`\n]+)`/g)) {
    const code = m[1].trim();
    // 像路径的整段收下（路径里可能有空格）；像命令的（如 ffmpeg -i a.mp4 b.webm）再从里面找路径
    if (!/\s/.test(code) || /^([A-Za-z]:[\\/]|[\\/~]|\.{1,2}[\\/])/.test(code)) add(code);
    else scan(code);
  }
  for (const m of src.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)) if (!/^https?:/i.test(m[1])) add(m[1]);
  scan(src.replace(/`[^`\n]*`/g, ' ').replace(/\]\([^)]*\)/g, ' '));
  return found;
}

function mediaStrip(projectId, text) {
  const paths = findMediaPaths(text).slice(0, 8);
  return paths.length ? `<div class="media-strip">${paths.map((p) => mediaPreview(projectId, p)).join('')}</div>` : '';
}

function openFilePrompt() {
  const projectId = sessionProject();
  if (!projectId) return;
  const p = prompt('要查看的文件路径（项目内相对路径，或电脑上的完整路径）\n支持图片、视频、音频、PPT、PDF');
  if (!p?.trim()) return;
  if (!mediaKind(p.trim())) return toast('只能查看图片、视频、音频、PPT 和 PDF', 'err');
  const tl = $('#timeline');
  tl.insertAdjacentHTML('beforeend', `<div class="msg assistant">${mediaPreview(projectId, p.trim())}</div>`);
  tl.scrollTop = tl.scrollHeight;
}

// 加载失败时说明原因（文件不存在 / 电脑离线等）
document.addEventListener(
  'error',
  async (e) => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || !el.matches('.media img, .media video, .media audio')) return;
    const fig = el.closest('.media');
    if (fig.dataset.failed) return;
    fig.dataset.failed = '1';
    let reason = '加载失败';
    try {
      const res = await fetch(el.getAttribute('src'), { headers: { range: 'bytes=0-0' } });
      if (!res.ok) reason = (await res.json().catch(() => ({}))).error || `加载失败（${res.status}）`;
      else if (el.tagName !== 'IMG') reason = '浏览器无法播放这个格式（建议转成 mp4/H.264）';
    } catch {}
    fig.insertAdjacentHTML('afterbegin', `<div class="media-err">${ic('alert')}${esc(reason)}</div>`);
    el.remove();
  },
  true,
);

// ============ 工人交的成品图片 / 视频（deliver 事件） ============
// 事件里只有 id；看图链接向 relay 要（只对这一个文件、24 小时有效，不带登录令牌），页面上出现新卡片时自动去要。

S.mediaUrls = new Map(); // id -> { file, poster, at }
const MEDIA_URL_TTL = 20 * 3600_000; // 链接 24 小时过期，提前换

function fmtDur(sec) {
  const s = Math.round(sec || 0);
  return s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
}

/** 一件成品 */
function deliverItemHtml(x) {
  const ratio = x.width && x.height ? ` style="aspect-ratio:${Number(x.width)}/${Number(x.height)}"` : '';
  const cap = `<figcaption>${x.caption ? `<b>${esc(x.caption)}</b> ` : ''}<span class="muted">${esc(String(x.name || '').split('/').pop())}</span></figcaption>`;
  if (x.kind === 'video')
    return `<figure class="media dl-item" data-mid="${esc(x.id)}" data-kind="video"><button class="media-play dl-play" data-action="play-video" data-src="" disabled${ratio}>
      <span class="dl-play-icon">▶</span><small>${fmtDur(x.duration) || '视频'}</small></button>${cap}${window.awenMediaShare?.actsHtml(x) ?? ''}</figure>`;
  return `<figure class="media dl-item" data-mid="${esc(x.id)}" data-kind="image"><a class="dl-open" target="_blank" rel="noopener"><img class="dl-img" alt=""${ratio}></a>${cap}</figure>`;
}

/** 工人会话 / 事项聊天里的成品卡片（事项聊天里的带工人卡片）；交互稿（html）和 Markdown 文档单独展示 */
document.addEventListener('click',async e=>{
  const b=e.target.closest?.('button[data-delivery-zip]');
  if(!b||b.disabled) return;
  b.disabled=true;
  try {
    const res=await fetch('/api/delivery-zip',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+S.token},body:b.dataset.deliveryZip});
    if(!res.ok) throw Error((await res.json()).error||'打包失败');
    const link=document.createElement('a');
    link.href=URL.createObjectURL(await res.blob());
    link.download='Awen.zip';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(()=>URL.revokeObjectURL(link.href),60000);
  } catch(err) {toast(err.message,'err')} finally {b.disabled=false}
});

function deliverHtml(ev) {
  const items = (ev.items || []).filter((x) => x && x.id);
  if (!items.length) return '';
  const media = items.filter((x) => x.kind === 'image' || x.kind === 'video');
  const files = items.filter((x) => x.kind === 'file');
  const docs = items.filter((x) => x.kind === 'markdown');
  const arts = items.filter((x) => x.kind === 'html');
  const who = ev.from ? `<a href="#/s/${esc(ev.from)}">${esc(ev.title || '事项')}</a>` : '这一轮';
  // 事项聊天里（from 是哪个工人）：标“工人”，和负责 AI 的消息分开
  return `<div class="msg assistant deliver${ev.from ? ' role-worker' : ''}" data-seq="${ev.seq ?? ''}"><div class="sup-who">${ev.from ? roleTag('worker') : ic('camera')}<span>${who}交了 ${items.length} 件成品</span>${ev.ts ? `<time>${fmtClock(ev.ts)}</time>` : ''}</div>
    ${media.length ? `<div class="dl-grid${media.length === 1 ? ' one' : ''}">${media.map(deliverItemHtml).join('')}</div>` : ''}
    ${files.map((x) => window.AwenChatFile.html(x)).join('')}
    ${docs.length && window.AwenMdView?.deliverMdCardHtml ? docs.map((x) => window.AwenMdView.deliverMdCardHtml(x)).join('') : ''}
    ${arts.map((x) => artifactSlot(x.id, x.version, x.title, x.caption)).join('')}
    <button type="button" class="small-btn ghost" data-delivery-zip="${esc(JSON.stringify({items:items.map(({id,version})=>({id,version}))}))}">下载这批成品（ZIP）</button></div>`;
}

// ============ 交互稿（可点的原型，单文件 HTML） ============
// relay 按事项 + 标题存版本（见 relay/src/artifacts.ts）。聊天里先放一个占位（artifactSlot），出现在页面上时向 relay 要
// 这份稿的版本和看稿链接，再用共用组件 /artifact/artifact.js 画成预览卡片；点开全屏沙箱预览、切版本、切手机 / 桌面宽度。
// 事项聊天、工人会话、秘书聊天要显示交互稿都用 artifactSlot。

S.artifacts = new Map(); // id -> { data, at }
const ARTIFACT_TTL = 20 * 3600_000; // 看稿链接 24 小时过期，提前换

/** 交互稿卡片的占位：id 是稿子，v 是这张卡片对应的版本 */
function artifactSlot(id, v, title, caption) {
  return `<div class="art-slot" data-art-id="${esc(id)}" data-art-v="${esc(v ?? '')}">${caption ? `<div class="art-cap"><b>${esc(caption)}</b></div>` : ''}<div class="art-card-box"><div class="ad-card ad-missing">正在载入交互稿「${esc(title || '')}」…</div></div></div>`;
}

async function loadArtifact(id, fresh) {
  const c = S.artifacts.get(id);
  if (!fresh && c && Date.now() - c.at < ARTIFACT_TTL) return c.data;
  const { artifact } = await api(`/api/artifacts/${encodeURIComponent(id)}`);
  S.artifacts.set(id, { data: artifact, at: Date.now() });
  return artifact;
}

/** relay 给的稿 → 组件要的样子 */
const artifactModel = (a) => ({
  title: a.title,
  kind: a.docKind === 'page' ? '网页附件' : '交互稿',
  docKind: a.docKind,
  taskId: a.taskId,
  versions: a.versions.map((x) => ({ id: `v${x.v}`, v: x.v, label: `v${x.v}`, src: x.url, note: x.caption || '', viewport: x.viewport })),
  form: a.form,
  pair: a.pair, // 同一方案的另一种形态（手机 ↔ 电脑），预览器里一键切
});

/** 标注意见发到哪：稿子属于的事项（发给它的负责 AI）；不属于事项的发给秘书 */
function artifactNotesTarget(a) {
  const t = a.taskId && S.tasks.find((x) => x.id === a.taskId);
  return t ? { taskId: t.id, name: `事项「${tnoText(t)}${shortTitle(t.title)}」` } : { name: 'Awen' };
}

/** 预览器里点了“发给生成者”：relay 存下这批意见（带元素缩略图），再把整理好的文字作为你的消息发进聊天 */
async function sendArtifactNotes(id, a, batch) {
  const res = await fetch(`/api/artifacts/${encodeURIComponent(id)}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${S.token}` },
    body: JSON.stringify(batch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  const to = artifactNotesTarget(a);
  const ok = to.taskId ? wsSend({ t: 'lead_send', taskId: to.taskId, text: data.text }) : wsSend({ t: 'sup_send', text: data.text });
  if (!ok) throw new Error('未连接到服务器');
  toast(`已把 ${batch.label} 的 ${data.notes.count} 条意见发给${to.name}${data.notes.onto ? `，在最新的 v${data.notes.onto} 上改` : ''}`);
}

/** 预览器里点了“按这版实现”：relay 整理好这一版（看稿链接、这一版的全部标注、补充），作为你的消息发给负责 AI，由它派工人 */
async function sendArtifactImplement(id, a, batch) {
  const res = await fetch(`/api/artifacts/${encodeURIComponent(id)}/implement`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${S.token}` },
    body: JSON.stringify(batch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  const to = artifactNotesTarget(a);
  const ok = to.taskId ? wsSend({ t: 'lead_send', taskId: to.taskId, text: data.text }) : wsSend({ t: 'sup_send', text: data.text });
  if (!ok) throw new Error('未连接到服务器');
  toast(`已把 ${batch.label} 交给${to.name}实现`);
}

/** 用户消息里的“按这版实现”标记（relay 的 implMarker）：换成说明卡片（哪一版、带了几条意见，原文收起来） */
const ART_IMPL_RE = /\n?\[\[交互稿实现 ([\w-]{8,40})\/(\d{1,4})\/(\d{1,4})\]\]\s*$/;
function artifactImplHtml(text) {
  const m = ART_IMPL_RE.exec(text);
  if (!m) return null;
  const body = text.slice(0, m.index);
  const extra = /\n补充：(.*)/.exec(body)?.[1] || '';
  return `<div class="art-impl" data-art-id="${esc(m[1])}" data-art-v="${esc(m[2])}">
    <div class="art-impl-head"><span class="art-impl-badge">按这版实现</span><span>交互稿 v${esc(m[2])}</span></div>
    <div class="art-impl-slot art-slot" data-art-id="${esc(m[1])}" data-art-v="${esc(m[2])}"><div class="art-card-box"><div class="ad-card ad-missing">正在载入交互稿…</div></div></div>
    <div class="art-impl-meta">${Number(m[3]) ? `连同这一版的 ${Number(m[3])} 条标注意见，` : ''}交给对应事项实现</div>
    ${extra ? `<div>补充：${esc(extra)}</div>` : ''}
    <details><summary>发给事项的原文</summary><pre>${esc(body)}</pre></details></div>`;
}

/** 用户消息里的标注标记（relay 的 notesMarker）：换成带元素缩略图的意见卡片 */
const ART_NOTES_RE = /\n?\[\[交互稿标注 ([\w-]{8,40})\/([\w-]{8,40})\]\]\s*$/;
function artifactNotesHtml(text) {
  const m = ART_NOTES_RE.exec(text);
  if (!m) return null;
  // 先放整理好的文字（取不到缩略图时也能看），载入后换成卡片
  return `<div class="art-notes-slot" data-art-id="${esc(m[1])}" data-notes-id="${esc(m[2])}">${esc(text.slice(0, m.index))}</div>`;
}

async function hydrateArtifactNotes() {
  for (const el of document.querySelectorAll('.art-notes-slot:not([data-ready])')) {
    el.dataset.ready = '1';
    try {
      const { notes, title } = await api(`/api/artifacts/${encodeURIComponent(el.dataset.artId)}/notes/${encodeURIComponent(el.dataset.notesId)}`);
      const box = document.createElement('div');
      box.className = 'art-notes';
      box.insertAdjacentHTML('beforeend', `<div class="art-notes-head">对交互稿「${esc(title)}」${[...new Set(notes.items.map((it) => it.v ?? notes.v))].sort((a, b) => a - b).map((v) => `v${v}`).join('、') || `v${notes.v}`} 的 ${notes.items.length} 处意见</div>${notes.onto ? `<div class="art-notes-onto">在最新的 v${notes.onto} 上改，已经改好的保留</div>` : ''}`);
      notes.items.forEach((it, i) => {
        const row = document.createElement('div');
        row.className = 'art-notes-item';
        row.innerHTML = `<span class="ad-num">${i + 1}</span><div class="art-notes-body"><div>${esc(it.note)}</div></div>`;
        const pv = it.preview && AwenArtifact.preview(it.preview, 72);
        if (pv) row.querySelector('.art-notes-body').append(pv);
        box.append(row);
      });
      if (notes.overall) box.insertAdjacentHTML('beforeend', `<div>整体：${esc(notes.overall)}</div>`);
      el.replaceChildren(box);
    } catch {} // 取不到（清理了）就留着文字
  }
}

new MutationObserver(() => {
  if (document.querySelector('.art-notes-slot:not([data-ready])')) queueMicrotask(hydrateArtifactNotes);
}).observe(document.documentElement, { childList: true, subtree: true });

/** 预览器的选项（卡片点开、手机版 / 电脑版互切时都用这一套） */
function artifactViewerOpts(id, model) {
  const isPage = model.docKind === 'page';
  return {
    ...(isPage
      ? { annotate: false }
      : {
          // 标注意见：发给稿子所在事项的负责 AI（不属于事项的发给秘书）
          onSend: (batch) => sendArtifactNotes(id, model, batch),
          sendHint: `发给${artifactNotesTarget(model).name}，它按意见改稿后会交新版本。`,
          // 按这版实现：交给同一个负责 AI（不属于事项的交给秘书）
          onImplement: (batch) => sendArtifactImplement(id, model, batch),
          implementTo: artifactNotesTarget(model).name,
        }),
    // 预览器自己出错（不是稿子的错）：反馈给 Awen 的开发者（feedback.js）
    onFeedback: (x) => feedbackOpen(x),
    // 切到同一方案的另一种形态（「X·手机」↔「X·电脑」）
    openPair: async (pid) => {
      try {
        const m = artifactModel(await loadArtifact(pid, true));
        AwenArtifact.open(m, { ...artifactViewerOpts(pid, m), reload: async () => artifactModel(await loadArtifact(pid, true)) });
      } catch (err) { toast(`打不开另一份稿：${err.message}`); }
    },
  };
}

async function hydrateArtifacts() {
  if (!window.AwenArtifact) return;
  for (const el of document.querySelectorAll('.art-slot:not([data-ready])')) {
    el.dataset.ready = '1';
    const box = el.querySelector('.art-card-box');
    try {
      let a = await loadArtifact(el.dataset.artId);
      // 刚交的新版还不在缓存里：重新取一次，不然新卡片显示、点开的都是旧版
      if (el.dataset.artV && !a.versions.some((x) => String(x.v) === el.dataset.artV)) a = await loadArtifact(el.dataset.artId, true);
      const model = artifactModel(a);
      const i = model.versions.findIndex((x) => x.label === `v${el.dataset.artV}`);
      const id = el.dataset.artId;
      box.replaceChildren(AwenArtifact.card(model, { sessionThumb: !!el.closest('.session-timeline'), ver: i < 0 ? undefined : i, refresh: async () => artifactModel(await loadArtifact(id, true)), ...artifactViewerOpts(id, model) }));
    } catch (err) {
      box.innerHTML = `<div class="ad-card ad-missing">${ic('alert')}交互稿打不开：${esc(err.message)}</div>`;
    }
  }
}

new MutationObserver(() => {
  if (document.querySelector('.art-slot:not([data-ready])')) queueMicrotask(hydrateArtifacts);
}).observe(document.documentElement, { childList: true, subtree: true });

let mediaSigning = false;
/** 页面上还没有链接的成品：一起向 relay 要链接，填上 */
async function hydrateDeliver() {
  if (mediaSigning) return;
  const els = [...document.querySelectorAll('.dl-item:not([data-ready])')];
  if (!els.length) return;
  const now = Date.now();
  const need = [...new Set(els.map((el) => el.dataset.mid).filter((id) => !(now - (S.mediaUrls.get(id)?.at ?? 0) < MEDIA_URL_TTL)))];
  const asked = new Set(need);
  if (need.length) {
    mediaSigning = true;
    try {
      const { urls } = await api('/api/media/sign', { ids: need });
      for (const [id, u] of Object.entries(urls || {})) S.mediaUrls.set(id, { ...u, at: now });
    } catch {
      mediaSigning = false;
      return setTimeout(hydrateDeliver, 10_000);
    }
    mediaSigning = false;
  }
  for (const el of document.querySelectorAll('.dl-item:not([data-ready])')) {
    const u = S.mediaUrls.get(el.dataset.mid);
    // 要链接期间新出现的卡片：这次没要它的链接，下一轮再要（不能当成过期）
    if (!u && !asked.has(el.dataset.mid)) {
      queueMicrotask(hydrateDeliver);
      continue;
    }
    el.dataset.ready = '1';
    if (!u) {
      el.insertAdjacentHTML('afterbegin', `<div class="media-err">${ic('alert')}已过期或已清理</div>`);
      el.querySelector('a, button')?.remove();
      continue;
    }
    if (el.dataset.kind === 'image') {
      el.querySelector('a').href = u.file;
      const img = el.querySelector('img');
      // 没有尺寸的旧成品会在 load 前就改变布局。先维持占位高度，等 load 时与滚动一起更新。
      if (!img.style.aspectRatio && img.closest('.session-timeline')) img.style.height = '60px';
      img.src = u.file;
    } else if (el.dataset.kind === 'markdown') {
      el.dataset.url = u.file;
    } else {
      const btn = el.querySelector('.dl-play');
      if (!btn) continue;
      btn.dataset.src = u.file;
      if (u.poster) {
        btn.dataset.poster = u.poster;
        btn.style.backgroundImage = `url("${u.poster}")`;
      }
      btn.disabled = false;
    }
  }
}

new MutationObserver(() => {
  if (document.querySelector('.dl-item:not([data-ready])')) queueMicrotask(hydrateDeliver);
}).observe(document.documentElement, { childList: true, subtree: true });

// ============ 改动页 ============

async function renderDiff(id) {
  const s = S.sessions.get(id);
  view.innerHTML = `
    <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
      <div class="title">改动<small>${esc(shortTitle(s?.title))}</small></div>
      <button class="icon-btn" data-action="refresh-diff" aria-label="刷新" title="刷新">${ic('refresh')}</button></header>
    <main class="page" id="diff-body"><div class="tl-loading"><span class="spinner"></span>正在读取改动…</div></main>
    <footer class="git-foot" data-git-bar="${esc(id)}"></footer>`;
  subscribe(id);
  loadGitInfo(id);
  const body = $('#diff-body');
  try {
    if (!S.connected) await waitConnected();
    const { files } = await request({ t: 'get_diff', sessionId: id });
    if (route().id !== id || route().name !== 'diff') return;
    if (!files.length) return (body.innerHTML = '<p class="muted">没有改动</p>');
    const add = files.reduce((n, f) => n + f.additions, 0);
    const del = files.reduce((n, f) => n + f.deletions, 0);
    body.innerHTML = `<p class="muted">本会话共 ${files.length} 个文件 <b class="add">+${add}</b> <b class="del">−${del}</b></p>
      ${files
        .map(
          (f) => `<details class="file"><summary><span class="fstatus f-${f.status}">${f.status}</span>
          <span class="fpath">${esc(f.path)}</span><span class="stat"><b class="add">+${f.additions}</b> <b class="del">−${f.deletions}</b></span></summary>
          ${mediaKind(f.path) && f.status !== 'D'
            ? `<div class="patch">${mediaPreview(s?.projectId, f.path)}</div>`
            : `<div class="patch">${renderPatch(f.patch)}${f.truncated ? '<div class="muted small">…内容过长，已截断</div>' : ''}</div>`}</details>`,
        )
        .join('')}`;
  } catch (err) {
    body.innerHTML = `<p class="err-text">${esc(err.message)}</p>`;
  }
}

function waitConnected() {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (S.connected) { clearInterval(timer); resolve(); }
      else if (Date.now() - start > 10000) { clearInterval(timer); reject(new Error('未连接到服务器')); }
    }, 200);
  });
}

function renderPatch(patch) {
  return patch
    .split('\n')
    .filter((l) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|rename from|rename to)/.test(l))
    .map((l) => {
      const cls = l.startsWith('+') ? 'd-add' : l.startsWith('-') ? 'd-del' : l.startsWith('@@') ? 'd-hunk' : '';
      return `<div class="${cls}">${esc(l) || ' '}</div>`;
    })
    .join('');
}

// ============ Markdown（只支持常用语法） ============

/** 行内代码；像文件路径的点一下打开（保留行号，见 pathref.js）。c 已经转义过 */
function codeSpan(c) {
  const raw = c.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  if (window.AwenPathRef?.renderInlineCode) return window.AwenPathRef.renderInlineCode(raw, c);
  if (looksLikePath(raw) && !mediaKind(raw)) return `<code class="path-link" data-action="open-path" data-path="${esc(raw)}" role="link" tabindex="0">${c}</code>`;
  return `<code>${c}</code>`;
}

function looksLikePath(t) {
  if (window.AwenPathRef?.looksLikePath) return window.AwenPathRef.looksLikePath(t);
  if (!t || /\s/.test(t) || /^[a-z][\w+.-]*:\/\//i.test(t) || t.length > 300) return false;
  return /^(?:[A-Za-z]:[\\/]|[\\/~.]|[\w@-])[\w@.\-~/\\]*\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?)?$/.test(t) && /[\\/]|^[\w.-]+\.\w+(:\d+)?$/.test(t) && !/^\d+(\.\d+)+$/.test(t);
}

function markdown(src) {
  const blocks = [];
  // 占位用的控制字符先去掉：原文里带着的话会和占位混在一起
  src = String(src).replace(/[\u0000-\u0002]/g, '').replace(/```([\w+-]*)[^\n]*\n?([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
    const clean = code.replace(/\n$/, '');
    const hl = window.AwenMdView?.highlightCode ? window.AwenMdView.highlightCode(clean, lang) : esc(clean);
    blocks.push(`<div class="code-wrap"><div class="code-head"><span>${esc(lang || '代码')}</span>
      <button class="link small" data-action="copy-code">复制</button></div>
      <pre class="code hl"><code>${hl}</code></pre></div>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  const inline = (t) => {
    const codes = [];
    const hold = (h) => `\u0001${codes.push(h) - 1}\u0001`;
    // 链接文字里的行内代码：放回成普通 <code>（不再套一层能点的路径）
    const unhold = (s) => s.replace(/\u0001(\d+)\u0001/g, (_, i) => codes[i].replace(/^<code[^>]*>/, '<code>'));
    let out = esc(t)
      .replace(/`([^`]+)`/g, (_, c) => hold(codeSpan(c)))
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])/g, '$1<em>$2</em>') // 收尾的 * 前面不能是空白：“*.ts 和 *.js”不是斜体
      .replace(/~~(.+?)~~/g, '<del>$1</del>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s\u0000-\u0002]+)\)/g, (_, label, href) => hold(`<a href="${href}" target="_blank" rel="noopener">${unhold(label)}</a>`))
      .replace(/\[([^\]]+)\]\(([^)\s\u0000-\u0002]+)\)/g, (full, label, href) => {
        const rawHref = href.replace(/&amp;/g, '&');
        if (window.AwenPathRef?.looksLikePath?.(rawHref)) {
          return hold(`<a class="md-ref-link path-link" href="javascript:void(0)" data-action="open-path" data-path="${esc(rawHref)}">${unhold(label)}</a>`);
        }
        return full;
      });
    if (window.AwenTaskDetail?.linkifyUrls) out = window.AwenTaskDetail.linkifyUrls(out, hold);
    else out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)\u0001]+)/g, (_, lead, u) => lead + hold(`<a href="${u}" target="_blank" rel="noopener">${u}</a>`));
    if (window.AwenPathRef?.linkifyBarePaths) out = window.AwenPathRef.linkifyBarePaths(out, hold);
    return out.replace(/\u0001(\d+)\u0001/g, (_, i) => codes[i]);
  };
  const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const lines = src.split('\n');
  const out = [];
  let list = null;
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    // 表格：表头行 + 分隔行（|---|:--:|）
    if (line.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      closeList();
      const head = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      i--;
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if ((m = line.match(/^(#{1,6})\s+(.*)/))) {
      closeList();
      const level = Math.min(m[1].length + 2, 6); // # → h3，## → h4 …
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { closeList(); out.push('<hr>'); }
    else if ((m = line.match(/^\s*>\s?(.*)/))) { closeList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); }
    else if ((m = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)/))) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li class="task">${m[1] === ' ' ? '☐' : '☑'} ${inline(m[2])}</li>`);
    } else if ((m = line.match(/^\s*[-*+]\s+(.*)/))) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = line.match(/^\s*(\d+)[.)]\s+(.*)/))) {
      if (list !== 'ol') { closeList(); out.push(`<ol start="${m[1]}">`); list = 'ol'; }
      out.push(`<li>${inline(m[2])}</li>`);
    } else if (/^\u0000\d+\u0000$/.test(line.trim())) { closeList(); out.push(line.trim()); }
    else {
      closeList();
      if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[i]);
}

// ============ 事件绑定 ============

function bindCtrlEnter(ta, fn) {
  ta.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return; // 输入法选词时的回车不算
    if (e.ctrlKey || e.metaKey || (ENTER_SENDS && !e.shiftKey)) {
      e.preventDefault();
      fn(e);
    }
  });
}

const SETTINGS_ACTIONS = new Set([
  'add-machine', 'cancel-add-machine', 'dismiss-new', 'copy-cfg', 'copy-invite',
  'revoke-token', 'legacy-token', 'invite', 'member-disable', 'set-tz',
]);

document.addEventListener('click', async (e) => {
  // 站内跳转统一走 go()：有切换动画，返回键行为和 App 一致
  const nav = e.target.closest('[data-action], [data-href], a[href^="#"]');
  if (nav && !nav.dataset.action) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || nav.target) return;
    e.preventDefault();
    if (Date.now() - (S.gestureAt ?? 0) < 400) return; // 刚滑动 / 长按过，不算点击
    // 从抽屉在两个首页之间切换，不把来回切换写进返回历史。
    if (!isDesk() && isMainPage(route()) && nav.matches('#side .side-home, #side [data-sup-ent]'))
      return go(nav.getAttribute('href'), { replace: true, anim: 'fade' });
    return go(nav.dataset.href ?? nav.getAttribute('href'));
  }
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  const id = route().id;
  if (action === 'create') createSession();
  else if (action === 'back') goBack();
  else if (action === 'tw-toggle') toggleTaskWorkers(el.dataset.tid);
  else if (action === 'to-task') {
    e.preventDefault();
    toTask(el.dataset.tid);
  }
  else if (action === 'attach') $('#file-in')?.click();
  else if (Object.hasOwn(WORK_ACTIONS, action)) WORK_ACTIONS[action](el, e); // 三栏、右栏、输入框、命令面板（见下面“电脑端”）
  else if (Object.hasOwn(BRAIN_ACTIONS, action)) BRAIN_ACTIONS[action](el, e);
  else if (Object.hasOwn(BOARD_ACTIONS, action)) BOARD_ACTIONS[action](el, e); // 秘书聊天顶上的事项看板 // 事项和记忆（见“事项和总管记忆”）
  else if (Object.hasOwn(ADDPROJ_ACTIONS, action)) ADDPROJ_ACTIONS[action](el, e); // 添加项目（addproj.js）
  else if (Object.hasOwn(PROJLOC_ACTIONS, action)) PROJLOC_ACTIONS[action](el, e); // 项目和位置（projloc.js）
  else if (Object.hasOwn(LEADMODEL_ACTIONS, action)) LEADMODEL_ACTIONS[action](el, e); // 新建事项、事项默认模型（leadmodel.js）
  else if (Object.hasOwn(QUOTA_SWITCH_ACTIONS, action)) QUOTA_SWITCH_ACTIONS[action](el, e); // 按额度自动换模型的标记（quotaswitch.js）
  else if (Object.hasOwn(AWEN_MODELS_ACTIONS, action)) AWEN_MODELS_ACTIONS[action](el, e); // Awen 后台几类活的模型（awenmodels.js）
  else if (action === 'att-remove') removeAtt(+el.dataset.aid);
  else if (action === 'att-retry') retryAtt(+el.dataset.aid);
  else if (action === 'archive') {
    e.preventDefault();
    const s = S.sessions.get(el.dataset.sid);
    if (s) archive([s.id], !s.archivedAt);
  } else if (action === 'tidy') tidyProject(id);
  else if (action === 'session-menu') sessionMenu(id);
  else if (action === 'install') {
    S.installEvt?.prompt();
    S.installEvt = null;
    render();
  } else if (action === 'install-dismiss') {
    storage.set('rc_install_dismiss', '1');
    render();
  }
  else if (action === 'new-in') {
    e.preventDefault(); // 按钮在 <summary> 里，阻止它顺带展开 / 收起项目
    go(`#/new/${encodeURIComponent(el.dataset.project)}`);
  }
  else if (action === 'add-proj') {
    e.preventDefault();
    openAdd(el.dataset.machine);
  }
  else if (action === 'browse') browseTo(el.dataset.path ?? '');
  else if (action === 'mkdir') makeDirHere();
  else if (action === 'add-project') addProjectHere(el);
  else if (action === 'open-proj') go(`#/new/${encodeURIComponent(el.dataset.project)}`, { replace: true });
  else if (action === 'send') sendMessage();
  else if (action === 'sup-send') sendSup();
  else if (action === 'sup-opt') supOpt(el);
  else if (action === 'sup-proj') pickSupProject();
  else if (action === 'sup-model') pickSupModel();
  else if (action === 'new-model-pick' || action === 's-model-pick') pickConvModel();
  else if (action === 'lead-model-pick') pickLeadModel();
  else if (action === 'new-effort-pick' || action === 's-effort-pick') pickConvEffort();
  else if (action === 'sup-effort-pick') pickSupEffort();
  else if (action === 'lead-effort-pick') pickLeadEffort();
  else if (action === 'sup-confirm') {
    const cid = el.dataset.id;
    const act = el.dataset.act === 'reject' ? 'reject' : 'approve';
    const box = el.closest('.lead-ask-acts, .pcard-actions');
    const btns = box ? [...box.querySelectorAll('button[data-action="sup-confirm"]')] : [el];
    btns.forEach((b) => (b.disabled = true));
    request({ t: 'sup_confirm', id: cid, act }, 60000)
      .then((r) => toast(r?.text || (act === 'approve' ? '已执行' : '已取消')))
      .catch((err) => {
        btns.forEach((b) => (b.disabled = false));
        toast(err.message || '操作失败', 'err');
      });
  }
  else if (action === 'sup-reply') {
    // 确认卡片上的按钮：就是你在秘书聊天里说了这句话（秘书按“同意”判断要不要执行）
    el.disabled = true;
    if (!wsSend({ t: 'sup_send', text: el.dataset.text })) {
      el.disabled = false;
      return toast('未连接到服务器', 'err');
    }
  }
  else if (action === 'sup-earlier') supEarlier(el);
  else if (action === 'sup-try') {
    const ta = $('#msg');
    if (!ta) return;
    ta.value = el.textContent.replace(/……/, '');
    ta.dispatchEvent(new Event('input'));
    ta.focus();
  }
  else if (action === 'plan-start') {
    const task = taskOfSession(id);
    if (!task?.discussing || task.pauseState) return;
    if ($('#msg').value.trim() || attList().length) return toast('请先处理输入框里的草稿');
    if (S.sessions.get(id)?.queued?.length) return toast('请先等前面的消息送达或撤回');
    if (!confirm(task.releaseAfterPlan ? '现在开始实施，并按事项约定在验证后部署？' : '现在开始按方案实施？')) return;
    $('#msg').value = '按这个方案开始实施';
    $('#msg').dispatchEvent(new Event('input'));
    sendMessage(true);
  }
  else if (action === 'stop') {
    if (!wsSend({ t: 'stop', sessionId: id })) return toast('未连接到服务器', 'err');
    el.disabled = true;
    updateSendState();
    // 没有收到停止状态时允许重试，避免一直锁住输入。
    setTimeout(() => {
      if (el.isConnected && el.disabled && !el.hidden) {
        el.disabled = false;
        updateSendState();
        toast('还没有收到停止确认，可以重试');
      }
    }, 10000);
    const n = S.sessions.get(id)?.queued?.length;
    toast(n ? `正在停止，未送达的消息会暂停` : '正在停止…');
  } else if (action === 'queue-cancel' || action === 'queue-run') {
    if (!wsSend({ t: 'queue', sessionId: id, id: el.dataset.qid, action: action === 'queue-run' ? 'run' : 'cancel' }))
      toast('未连接到服务器', 'err');
  }
  else if (action.startsWith('queue-')) queueAction(action, el, id);
  else if (action === 'refresh-diff') renderDiff(id);
  else if (action === 'load-earlier') loadEarlier(el);
  else if (action === 'open-file') openFilePrompt();
  else if (action === 'claude-add' || action === 'claude-profile') {
    const machine = S.machines.find((m) => m.id === el.dataset.machine);
    if (!machine?.online) return toast('电脑离线', 'err');
    if (action === 'claude-add') claudeLabelDialog(machine);
    else {
      const profile = machine.claudeAccounts?.profiles.find((p) => p.id === el.dataset.profile);
      if (profile) claudeProfileSheet(machine, profile);
    }
  }
  else if (action === 'usage') {
    e.preventDefault();
    const s = !el.dataset.machine && route().name === 'session' ? S.sessions.get(id) : null;
    if (window.AwenQuota && (el.dataset.machine || s)) AwenQuota.show({ machineId: el.dataset.machine || machineOf(s.projectId)?.id, model: s?.model || undefined, prov: s ? AwenQuota.provOf(s.model) : undefined, ctx: s?.context, anchor: el, who: s ? '这里用' : '' });
    else if (el.dataset.machine) usageSheet(S.machines.find((m) => m.id === el.dataset.machine));
    else {
      const s = route().name === 'session' ? S.sessions.get(id) : null;
      usageSheet(machineOf(s?.projectId), s);
    }
  }
  else if (action === 'play-video') playVideo(el);
  else if (action === 'media-ppt') {
    e.preventDefault();
    window.awenImageViewer.slides({ name: el.dataset.title, url: el.dataset.url });
  } else if (action === 'media-pdf') {
    e.preventDefault();
    if (window.AwenMdView) window.AwenMdView.openModal({ title: el.dataset.title || 'PDF 预览', path: el.dataset.title || 'file.pdf', downloadUrl: el.dataset.url, media: { kind: 'pdf', url: el.dataset.url, downloadUrl: el.dataset.url } });
  } else if (action === 'media-orig') {
    e.preventDefault();
    if (window.awenImageViewer) window.awenImageViewer.open([{ src: el.dataset.full || el.dataset.src, full: '' }], 0);
  }
  else if (action === 'pending-opt') sendPendingOption(el.dataset.sid, +el.dataset.opt);
  else if (action === 'pending-continue') sendPendingOption(el.dataset.sid, 'continue');
  else if (action === 'pending-resume') {
    const s = S.sessions.get(el.dataset.sid);
    if (!s || !wsSend({ t: 'pending_resume', sessionId: s.id, action: el.dataset.do })) return toast('未连接到服务器', 'err');
    s.pending = undefined;
    updateBadge();
    route().name === 'session' ? updateSessionHeader() : render();
    toast(el.dataset.do === 'resume' ? '已恢复并发送' : '已取消，没有发送');
  }
  else if (action === 'pending-dismiss') {
    const s = S.sessions.get(el.dataset.sid);
    if (!s || !wsSend({ t: 'dismiss_pending', sessionId: s.id })) return toast('未连接到服务器', 'err');
    s.pending = undefined;
    updateBadge();
    route().name === 'session' ? updateSessionHeader() : render();
  } else if (action === 'ack-done') {
    e.preventDefault(); // 按钮在 <summary> 里
    const ids = [...S.sessions.values()].filter((s) => s.done).map((s) => s.id);
    if (!ids.length || !wsSend({ t: 'ack_done', sessionIds: ids })) return;
    for (const id of ids) S.sessions.get(id).done = undefined;
    render();
  }
  else if (action === 'read-all') {
    for (const s of S.sessions.values()) {
      if (!isUnread(s)) continue;
      s.readAt = Date.now();
      wsSend({ t: 'mark_read', sessionId: s.id });
    }
    render();
  } else if (action === 'copy-code') copyText(el.closest('.code-wrap').querySelector('pre').textContent);
  else if (action === 'copy-msg') copyText(el.closest('.msg').querySelector('.md-body').innerText.trim());
  else if (action === 'task-pause') {
    e.preventDefault();
    el.disabled = true;
    const pause = el.dataset.pause === '1';
    request({ t: 'task_pause', taskId: el.dataset.id, pause })
      .then(() => toast(pause ? '已暂停，保留现场' : '已恢复，按最新进度处理'))
      .catch(err => { el.disabled = false; toast(err.message, 'err'); });
  }
  else if (action === 'task-park') {
    e.preventDefault();
    el.disabled = true;
    const park = el.dataset.park === '1';
    request({ t: 'task_park', taskId: el.dataset.id, park })
      .then(() => toast(park ? '先放着了：不算在角标里，有新问题时会再提醒你' : '已取消放着'))
      .catch((err) => {
        el.disabled = false;
        toast(err.message, 'err');
      });
  } else if (action === 'to-bottom') {
    returnToBottom($('#timeline'));
  } else if (action === 'chat-search') {
    openChatSearch();
  }
  else if (action === 'settings') go('#/settings');
  else if (Object.hasOwn(SETTINGS_UI_ACTIONS, action)) SETTINGS_UI_ACTIONS[action](el, e); // 设置页（settings.js）
  else if (SETTINGS_ACTIONS.has(action)) {
    e.preventDefault();
    settingsAction(action, el);
  }
  else if (action === 'logout') logout(true);
  else if (action === 'forget-machine') {
    e.preventDefault();
    const m = S.machines.find((x) => x.id === el.dataset.machine);
    if (m && confirm(`从列表里移除「${m.name}」？\n会话历史会保留；这台电脑下次连上时会重新出现。`))
      wsSend({ t: 'forget_machine', machineId: m.id });
  }
  else if (action === 'enable-push') enablePush();
  else if (action === 'test-push') testPush();
  else if (action === 'rollback') {
    if (!confirm('把项目文件恢复到这个快照？\n当前状态会先自动保存，之后可以撤销。')) return;
    el.disabled = true;
    try {
      await request({ t: 'rollback', sessionId: id, commit: el.dataset.commit });
      toast('已回滚');
    } catch (err) {
      toast(err.message, 'err');
    }
    el.disabled = false;
  }
});

// ============ 手势：左滑归档、长按菜单 ============

document.addEventListener(
  'touchstart',
  (e) => {
    const row = e.target.closest('.swipe > .s-row');
    if (!row || e.touches.length > 1 || e.target.closest('[data-action]')) return;
    const t = e.touches[0];
    swipe = { row, wrap: row.parentElement, x: t.clientX, y: t.clientY, dx: 0, lock: null, armed: false };
    // 长按：弹出这个会话的操作菜单
    swipe.press = setTimeout(() => {
      if (!swipe || swipe.lock) return;
      const id = swipe.wrap.dataset.sid;
      swipe = null;
      S.gestureAt = Date.now();
      navigator.vibrate?.(12);
      rowMenu(id);
    }, 480);
  },
  { passive: true },
);

document.addEventListener(
  'touchmove',
  (e) => {
    if (!swipe) return;
    const t = e.touches[0];
    const dx = t.clientX - swipe.x;
    const dy = t.clientY - swipe.y;
    if (!swipe.lock) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      clearTimeout(swipe.press);
      swipe.lock = Math.abs(dx) > Math.abs(dy) * 1.2 && dx < 0 ? 'x' : 'y';
      if (swipe.lock === 'y') return void (swipe = null); // 上下滚动，不管
      swipe.wrap.classList.add('swiping');
    }
    e.preventDefault();
    const w = swipe.wrap.clientWidth;
    swipe.dx = Math.max(-w, Math.min(0, dx));
    swipe.row.style.transform = `translateX(${swipe.dx}px)`;
    const armed = -swipe.dx > Math.min(140, w * 0.35);
    if (armed !== swipe.armed) {
      swipe.armed = armed;
      swipe.wrap.classList.toggle('armed', armed);
      if (armed) navigator.vibrate?.(8);
    }
  },
  { passive: false },
);

function endSwipe() {
  if (!swipe) return;
  clearTimeout(swipe.press);
  const sw = swipe;
  swipe = null;
  if (sw.lock !== 'x') return;
  S.gestureAt = Date.now();
  const s = S.sessions.get(sw.wrap.dataset.sid);
  const ok = sw.armed && s && (s.archivedAt || s.state !== 'running');
  sw.row.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1)';
  if (!ok) {
    sw.row.style.transform = '';
    sw.wrap.classList.remove('swiping', 'armed');
    if (sw.armed && s?.state === 'running') toast('运行中的会话不能归档', 'err');
    if (S.renderPending) setTimeout(flushRender, 230);
    return;
  }
  // 滑走 + 收起这一行，然后再真正归档
  sw.row.style.transform = 'translateX(-100%)';
  sw.wrap.style.height = sw.wrap.offsetHeight + 'px';
  requestAnimationFrame(() => {
    sw.wrap.style.transition = 'height .2s ease .12s';
    sw.wrap.style.height = '0px';
  });
  setTimeout(() => {
    S.renderPending = false;
    archive([s.id], !s.archivedAt);
  }, 330);
}
document.addEventListener('touchend', endSwipe);
document.addEventListener('touchcancel', endSwipe);

function flushRender() {
  if (!S.renderPending || swipe) return;
  S.renderPending = false;
  render();
}

/** 长按会话行时的菜单 */
function rowMenu(id) {
  const s = S.sessions.get(id);
  if (!s) return;
  sheet(shortTitle(s.title), [
    { label: '打开', fn: () => go(`#/s/${id}`) },
    s.archivedAt
      ? { label: '取消归档', fn: () => archive([id], false) }
      : { label: '归档', sub: s.state === 'running' ? '运行中，结束后才能归档' : '', disabled: s.state === 'running', fn: () => archive([id], true) },
  ]);
}

// 右键（电脑）/ 系统长按菜单（安卓）：换成我们自己的菜单，不弹浏览器的链接菜单
document.addEventListener('contextmenu', (e) => {
  const wrap = e.target.closest('.swipe');
  if (!wrap) return;
  e.preventDefault();
  if (swipe) {
    clearTimeout(swipe.press);
    swipe = null;
  }
  if (Date.now() - (S.gestureAt ?? 0) < 800) return; // 长按计时器已经弹过了
  S.gestureAt = Date.now();
  rowMenu(wrap.dataset.sid);
});

// 用键盘时，在会话行上按回车打开
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches?.('[data-href]')) go(e.target.dataset.href);
});

// Chrome 等浏览器支持一键“安装到桌面”
const IS_STANDALONE = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  if (IS_STANDALONE) return;
  S.installEvt = e;
  if (S.token && route().name === 'home') render(); // 没登录时首页是登录 / 申请页，没有安装卡片，不用重画
});
window.addEventListener('appinstalled', () => {
  S.installEvt = null;
  render();
});

// ============ 电脑端：三栏、右栏（改动 / 文件）、输入框、命令面板、快捷键 ============
// 宽屏（≥ 1100px）：左栏导航（总管、等你、电脑 → 项目 → 工人）、中栏一个对话、右栏当前工人的改动和文件。
// 窄屏（手机）只有中栏，改动和文件是单独的页面（#/s/<id>/diff、#/s/<id>/files）。

const DESK_MQ = matchMedia('(min-width: 1100px)');
const isDesk = () => !EMBED && DESK_MQ.matches; // 分栏里那份一律按窄屏画
DESK_MQ.addEventListener?.('change', () => {
  if (!S.token) return;
  // 秘书对话原地保留，跨宽度时只移动电脑选择器，不打断输入。
  const machine = $('#sup-chat .cur-mbar');
  if (machine && !EMBED) {
    const bar = $('#sup-chat .main-bar');
    (isDesk() ? bar : bar.querySelector('.dr-btn')).after(machine);
  }
  render();
});

/** 当前打开的会话（会话页、改动页、文件页） */
function curSession() {
  const r = route();
  return ['session', 'diff', 'files', 'term'].includes(r.name) ? S.sessions.get(r.id) : undefined;
}
const isChatSession = (s) => !!S.projects.find((p) => p.id === s?.projectId)?.chat;
const projectOf = (s) => S.projects.find((p) => p.id === s?.projectId);

let shellFrame = 0;
function scheduleShell() {
  if (shellFrame) return;
  shellFrame = requestAnimationFrame(() => {
    shellFrame = 0;
    renderShell();
  });
}

function renderShell() {
  panelBind();
  panelDrop(); // 先换成整页再收分栏：收起后就量不到它看到哪了
  panelSync(); // 右侧分栏（panel.js）
  window.AwenSplit?.land();
  panelAdopt();
  setTimeout(termSync); // 看不见的终端断开
  const on = !!S.token && isDesk() && route().name !== 'invite';
  document.body.classList.toggle('desk', on);
  AwenDrawer.sync(S.token && !EMBED && !on ? needsCount() : 0); // 手机上的左栏抽屉（sidedrawer.js）
  const side = $('#side');
  const rail = $('#rail');
  if (!on) {
    if (AwenDrawer.wants()) renderSide();
    else if (side.innerHTML) side.innerHTML = side.__html = '';
    if (rail.innerHTML) rail.innerHTML = '';
    rail.__key = '';
    document.body.classList.remove('has-rail', 'rail-open');
    return;
  }
  renderSide();
  renderRail();
}

// ---------- 左栏 ----------

/** 工人的状态点：等你 / 运行中 / 排队中 / 做完了 / 失败 */
function sessStatus(s) {
  if (s.pending?.held) return 'waiting';
  if (s.pending) return s.pending.kind === 'failed' ? 'failed' : 'wait';
  if (s.state === 'running') return 'run';
  if (s.queued?.length && !s.queuePaused) return 'queued';
  if (s.waiting) return 'waiting';
  if (s.state === 'error') return 'failed';
  if (s.done || isUnread(s)) return 'done';
  return 'idle';
}
const STATUS_LABEL = { wait: '等你', run: '运行中', queued: '排队中', waiting: '等待中', done: '做完了', failed: '失败', idle: '' };
const SIDE_MAX = 3;

/** 左栏里工人的顺序（快捷键上下切换用） */
function sideOrder() {
  const machines = [...S.machines].sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
  const all = [...S.sessions.values()].filter((s) => !s.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt);
  return machines.flatMap((m) => S.projects.filter((p) => p.machineId === m.id).flatMap((p) => all.filter((s) => s.projectId === p.id)));
}

function renderSide() {
  const side = $('#side');
  const r = route();
  const cur = ['session', 'diff', 'files'].includes(r.name) ? r.id : null;
  const all = [...S.sessions.values()].filter((s) => !s.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt);
  const nWait = pendingSessions().length;
  const machines = [...S.machines].sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
  // 按电脑分组（方案 A）：电脑一行（在线点、名字、网络状态、等你 / 在跑 / 共几个，可折叠，离线的默认收起），
  // 下面按项目列工人，等你、出错、在跑的排前面，每个项目先列 SIDE_MAX 个，其余“还有 N 个”
  const byRank = AwenSide.byRank(sessStatus);
  const tree = machines
    .map((m) => {
      const projs = S.projects.filter((p) => p.machineId === m.id);
      const mine = all.filter((s) => projs.some((p) => p.id === s.projectId));
      const mOpen = S.sideMachOpen.get(m.id) ?? (m.online || mine.some((s) => s.id === cur));
      const body = !mOpen
        ? ''
        : projs
            .map((p) => {
              const own = all.filter((s) => s.projectId === p.id).sort(byRank);
              const shown = own.slice(0, SIDE_MAX);
              const c = cur && own.find((s) => s.id === cur);
              if (c && !shown.includes(c)) shown.push(c);
              return `<div class="side-p"><a class="side-pname" href="#/p/${encodeURIComponent(p.id)}" title="${esc(p.chat ? '普通对话' : p.path)}">
              ${ic(p.chat ? 'chat' : 'folder')}<span>${esc(p.name)}</span></a>
              <button class="side-padd" data-action="new-in" data-project="${esc(p.id)}" title="在这里新建会话" aria-label="在${esc(p.name)}里新建会话">${ic('plus')}</button></div>
            ${shown
              .map((s) => {
                const st = sessStatus(s);
                const meta = s.pending ? `${s.pending.held ? '等 Awen 定' : PENDING_SHORT[s.pending.kind] ?? '等你'}：${AwenCardMd.plain(s.pending.text).split('\n')[0]}` : `${AwenSide.LABEL[st] ? AwenSide.LABEL[st] + ' · ' : ''}${timeAgo(s.updatedAt)}`;
                return `<a class="side-s side-ws${s.id === cur ? ' active' : ''}" href="#/s/${s.id}"${STATUS_LABEL[st] ? ` title="${STATUS_LABEL[st]}"` : ''}>${AwenSide.icon(st)}<span class="side-wmain"><span class="side-st">${esc(shortTitle(s.title))}</span><small class="sw-${st}">${esc(meta)}</small></span></a>`;
              })
              .join('')}
            ${own.length > shown.length ? `<a class="side-more" href="#/p/${encodeURIComponent(p.id)}">还有 ${own.length - shown.length} 个 ›</a>` : ''}`;
            })
            .join('');
      return `<div class="side-m${m.online ? '' : ' offline'}"><button class="side-mt" data-action="side-mach" data-mid="${esc(m.id)}" aria-expanded="${mOpen}"><span class="chev${mOpen ? ' open' : ''}">${ic('right')}</span><span class="online-dot${m.online && !netBad(m) ? ' on' : ''}"></span><span>${esc(m.name)}</span>${m.online ? netBadTag(m) : '<small>离线</small>'}</button>
        ${AwenSide.machStats(mine.map(sessStatus), mine.length)}${(window.AwenQuota && AwenQuota.chip(m)) || (m.claudeAccounts ? `<button class="quota" data-action="usage" data-machine="${esc(m.id)}" aria-label="${esc(m.name)} 的 Claude 账号">Claude 账号</button>` : '')}</div>${body}`;
    })
    .join('');
  // 仅在存在不属于任何事项的独立会话时默认露出「电脑和会话」，减少左栏噪音（⌘K 和设置照常可达）
  const looseCur = cur && !taskOfSession(cur) ? cur : null;
  const looseCount = all.filter((s) => !taskOfSession(s.id)).length;
  const showWorkers = !S.supervisor || looseCount > 0 || !!looseCur || storage.get('rc_side_workers') === '1';
  const workersOpen = !S.supervisor || storage.get('rc_side_workers') === '1' || (!!looseCur && S.sideWorkersShut !== looseCur);
  const workersFold = S.supervisor && showWorkers
    ? `<button class="side-fold" data-action="side-fold" aria-expanded="${workersOpen}"${looseCur ? ` data-cur="${esc(looseCur)}"` : ''}><span class="chev${workersOpen ? ' open' : ''}">${ic('right')}</span>电脑和会话<b class="side-fsum" title="${all.length} 个会话">${AwenSide.foldSum(nWait, all.filter((s) => sessStatus(s) === 'run').length) || `${all.length} 个会话`}</b></button>`
    : '';
  const html = `
    <div class="side-brand"><span class="brand"><img class="brand-ic" src="/icon.svg" alt=""></span><span>Awen</span>${AwenDrawer.closeBtn()}</div>
    <button class="side-search" data-action="palette">${ic('search')}<span>搜索或跳转</span><kbd>⌘K</kbd></button>
    <div class="side-nav">
      ${S.supervisor
        ? `<a class="side-link${isSupView() ? ' active' : ''}" href="#/" data-sup-ent title="右键：全部标为已读">${ic('chat')}<span>Awen</span>${awenSupRead.allReadBtn()}${awenSupRead.badge('side-dot')}${
            !S.supervisor.online ? '<small>离线</small>' : S.supervisor.running ? '<span class="sdot st-run" title="正在看事项进展"></span>' : ''}</a>${window.AwenAskTab ? AwenAskTab.sideLink(r.name === 'needs', needsCount()) : ''}${window.AwenTodo ? AwenTodo.sideLink(r.name === 'todo') : ''}${window.AwenInbox ? AwenInbox.sideLink(r.name === 'inbox' || r.name === 'ibx') : ''}${window.AwenQuickFeedback ? AwenQuickFeedback.sideLink(r.name === 'fbpool' || r.name === 'fbpool_item') : ''}`
        : `<a class="side-link${r.name === 'home' ? ' active' : ''}" href="#/" title="电脑上的 Awen 程序更新后就能用">${ic('chat')}<span>Awen</span><small>需要更新</small></a>
          <a class="side-link${r.name === 'workers' ? ' active' : ''}" href="#/w" data-action="side-wait">${ic('bell')}<span>等你</span>${nWait ? `<b class="side-count">${nWait}</b>` : ''}</a>`}
    </div>
    ${sideTasksHtml(!workersOpen)}
    ${workersFold}
    ${workersOpen ? `<div class="side-sec"><a class="side-sec-link${r.name === 'workers' ? ' active' : ''}" href="#/w">全部会话</a><a class="side-new${r.name === 'new' ? ' active' : ''}" href="#/new">${ic('compose')}新会话</a></div>
    <div class="side-tree">${tree || '<div class="muted small side-empty">电脑连上后，这里会列出项目和会话</div>'}</div>` : ''}
    <a class="side-link side-foot${r.name === 'settings' ? ' active' : ''}" href="#/settings">${ic('settings')}<span>设置</span></a>`;
  if (side.__html === html) return;
  // 左栏的事项 / 工人列表：按视野里的锚点保持位置（事项换组、上面多了少了几行都不跳）
  const st = AwenScroll.save(side.querySelector('.side-tree'));
  const tst = AwenScroll.save(side.querySelector('.side-tasks'));
  side.innerHTML = side.__html = html;
  AwenScroll.restore(st, side.querySelector('.side-tree'));
  AwenScroll.restore(tst, side.querySelector('.side-tasks'));
}

function stepWorker(dir) {
  const list = sideOrder();
  if (!list.length) return;
  const cur = curSession()?.id ?? panelFocus()?.sessionId; // 分栏里开着的执行 AI 也算当前（panel.js）
  const i = list.findIndex((s) => s.id === cur);
  const next = list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length];
  S.kbNav = true; // 用快捷键切换时不自动聚焦输入框，方便连续切换
  go(`#/s/${next.id}`, { anim: 'none' });
  S.kbNav = false;
}

// ---------- 右栏：改动、文件、终端 ----------

S.rail = { open: storage.get('rc_rail_open') === '1', tab: ['files', 'term'].includes(storage.get('rc_rail_tab')) ? storage.get('rc_rail_tab') : 'diff' };

function railOpen(tab) {
  S.rail.open = true;
  if (tab) S.rail.tab = tab;
  storage.set('rc_rail_open', '1');
  storage.set('rc_rail_tab', S.rail.tab);
  scheduleShell();
}

function railClose() {
  S.rail.open = false;
  storage.set('rc_rail_open', null);
  scheduleShell();
}

function renderRail() {
  const rail = $('#rail');
  const s = curSession();
  const rt = route();
  const task = rt.name === 'task' ? S.tasks.find((t) => t.id === rt.id) : null;
  if (task) {
    document.body.classList.add('has-rail', 'rail-open', 'task-rail');
    const html = taskRailHtml(task);
    if (rail.__key !== 'task:' + html) {
      rail.__key = 'task:' + html;
      rail.innerHTML = html;
    }
    return;
  }
  document.body.classList.remove('task-rail');
  const show = !!s && route().name === 'session';
  document.body.classList.toggle('has-rail', show);
  document.body.classList.toggle('rail-open', show && S.rail.open);
  if (!show) {
    rail.innerHTML = '';
    rail.__key = '';
    return;
  }
  const removed = !!s.workspace?.removed;
  // 普通对话只有终端
  const chat = isChatSession(s);
  const tab = chat ? 'term' : S.rail.tab;
  if (!TERM.sessions.has(s.id)) termLoad(s.id, true);
  const nTerm = termCount(s.id);
  const termLabel = `终端${nTerm ? `<i class="term-dot" title="${nTerm} 个终端在运行"></i>` : ''}`;
  const key = `${s.id}|${S.rail.open}|${tab}|${removed}|${nTerm > 0}`;
  if (rail.__key !== key) {
    rail.__key = key;
    if (removed) {
      // 归档时 worktree 被清理了：之前读到的改动和文件都作废
      WSD.diff.delete(s.id);
      WSD.info.delete(s.id);
      FP.delete(s.id);
    }
    const filesOk = machineOf(s.projectId)?.files;
    rail.innerHTML = S.rail.open
      ? `<div class="rail-tabs" role="tablist">
          ${chat ? '' : `<button role="tab" aria-selected="${tab === 'diff'}" data-action="rail-tab" data-tab="diff">改动 <span class="rail-stat" data-rail-stat></span></button>
          <button role="tab" aria-selected="${tab === 'files'}" data-action="rail-tab" data-tab="files">文件</button>`}
          <button role="tab" aria-selected="${tab === 'term'}" data-action="rail-tab" data-tab="term">${termLabel}</button>
          <span class="sp"></span>
          <button class="icon-btn" data-action="rail-refresh" title="刷新" aria-label="刷新">${ic('refresh')}</button>
          <button class="icon-btn" data-action="rail-close" title="收起右栏" aria-label="收起右栏">${ic('right')}</button></div>
        <div class="rail-body">${
          tab === 'term'
            ? termPanelHtml(s.id)
            : removed
            ? '<p class="muted small pad rail-note">这个事项的工作目录已清理（归档时）。继续对话会按分支重新建好。</p>'
            : S.rail.tab === 'files'
            ? filesOk === false
              ? '<p class="muted small pad">这台电脑上的 Awen 程序是旧版本，重启后才能浏览文件</p>'
              : `<div class="files-panel" data-files="${esc(s.id)}"></div>`
            : `<div class="rail-diff" data-diff-list="${esc(s.id)}"></div><footer class="git-foot" data-git-bar="${esc(s.id)}"></footer>`
        }</div>`
      : `<button class="rail-btn" data-action="rail-open" title="展开右栏" aria-label="展开右栏">${ic('back')}</button>
        ${chat ? '' : `<button class="rail-item" data-action="rail-open" data-tab="diff">${ic('diff')}<span>改动</span><span class="rail-stat" data-rail-stat></span></button>
        <button class="rail-item" data-action="rail-open" data-tab="files">${ic('read')}<span>文件</span></button>`}
        <button class="rail-item" data-action="rail-open" data-tab="term">${ic('terminal')}<span>${termLabel}</span></button>
        <span class="sp"></span>
        ${chat ? '' : '<button class="rail-commit" data-action="git-commit" title="提交改动">提交</button>'}`;
    if (S.rail.open && tab === 'term') termPaint(s.id);
    if (removed || chat) return;
    paintDiff(s.id);
    paintGitBar(s.id);
    if (S.rail.open && S.rail.tab === 'files') {
      ensureFiles(s.id);
      paintFiles(s.id);
    }
  }
  if (removed || chat) return;
  if (!WSD.diff.has(s.id)) loadDiff(s.id);
  if (S.rail.open && S.rail.tab === 'diff' && !WSD.info.has(s.id)) loadGitInfo(s.id);
}

// ---------- 终端（右栏“终端”标签、手机上的终端页 #/s/<id>/term） ----------
// 终端开在工人所在的电脑和工作目录里；网页关掉后终端继续跑，再打开时 agent 把缓冲（最近约 1 MB 输出）整段重放。
// 同一时间只接上正在看的那个终端，切走就断开（不占流量，没人看久了电脑会自动结束它）。

const TERM = {
  /** sid -> { terms: TermInfo[], available, reason, loading } */
  sessions: new Map(),
  /** termId -> { sid, term, fit, el, state: 'attaching' | 'live' | 'detached' | 'offline' | 'exited', title, ro } */
  xt: new Map(),
  /** sid -> 当前标签的 termId */
  active: new Map(),
  lib: null,
};
const TERM_KEYS = [
  ['Ctrl-C', '\x03'],
  ['Tab', '\t'],
  ['↑', '\x1b[A'],
  ['↓', '\x1b[B'],
  ['Esc', '\x1b'],
];

/** xterm.js 放在 /vendor/xterm（不经过构建，第一次打开终端时才加载） */
function loadXterm() {
  return (TERM.lib ??= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/vendor/xterm/xterm.css';
    document.head.append(css);
    const add = (src, next) => {
      const sc = document.createElement('script');
      sc.src = src;
      sc.onload = next;
      sc.onerror = () => {
        TERM.lib = null;
        reject(new Error('终端组件加载失败'));
      };
      document.head.append(sc);
    };
    add('/vendor/xterm/xterm.js', () => add('/vendor/xterm/addon-fit.js', resolve));
  }));
}

/** 这个会话还开着的终端数（右栏绿点） */
const termCount = (sid) => TERM.sessions.get(sid)?.terms?.length ?? 0;

async function termLoad(sid, quiet) {
  const st = TERM.sessions.get(sid) ?? {};
  if (st.loading) return;
  st.loading = true;
  TERM.sessions.set(sid, st);
  try {
    if (!S.connected) await waitConnected();
    const r = await request({ t: 'term_list', sessionId: sid });
    st.available = r.available;
    st.reason = r.reason;
    termApply(sid, r.terms ?? []);
  } catch (err) {
    st.error = err.message;
    if (!quiet) termPaint(sid);
  } finally {
    st.loading = false;
  }
}

/** 终端列表变了：新出现的（电脑重连后）重新接上，消失的标成“断开了” */
function termApply(sid, terms) {
  const st = TERM.sessions.get(sid) ?? {};
  const before = termCount(sid);
  st.terms = terms;
  st.loaded = true;
  st.error = undefined;
  TERM.sessions.set(sid, st);
  const ids = new Set(terms.map((t) => t.id));
  for (const [id, x] of TERM.xt) {
    if (x.sid !== sid || x.state === 'exited') continue;
    const info = terms.find((t) => t.id === id);
    if (info) x.title = info.title;
    if (!ids.has(id)) x.state = 'offline';
    else if (x.state === 'offline' && x.el.isConnected) termAttach(id);
  }
  if (before !== termCount(sid)) scheduleShell(); // 右栏的绿点
  termPaint(sid);
}

/** 标签：服务器上的终端，加上本地已结束但还没关掉的 */
function termTabs(sid) {
  const tabs = (TERM.sessions.get(sid)?.terms ?? []).map((t) => ({ id: t.id, title: t.title, gone: TERM.xt.get(t.id)?.state === 'exited' }));
  for (const [id, x] of TERM.xt) if (x.sid === sid && !tabs.some((t) => t.id === id) && x.state === 'exited') tabs.push({ id, title: x.title, gone: true });
  return tabs;
}

function termPanelHtml(sid) {
  return `<div class="term-panel" data-term="${esc(sid)}"></div>`;
}

/** 画终端面板（右栏和手机终端页共用） */
function termPaint(sid) {
  const sub = $('#term-sub');
  const cur = S.sessions.get(sid);
  if (sub && cur) sub.textContent = [shortTitle(cur.title), cur.workspace?.branch].filter(Boolean).join(' · ');
  for (const panel of document.querySelectorAll(`[data-term="${CSS.escape(sid)}"]`)) {
    const s = S.sessions.get(sid);
    const st = TERM.sessions.get(sid);
    const tabs = termTabs(sid);
    let active = TERM.active.get(sid);
    if (!tabs.some((t) => t.id === active)) active = tabs[0]?.id;
    if (active) TERM.active.set(sid, active);
    else TERM.active.delete(sid);
    const m = machineOf(s?.projectId);
    const phone = !panel.closest('#rail');
    const where = s?.workspace?.path || (isChatSession(s) ? '普通对话的文件夹' : projectOf(s)?.path) || '';
    let body;
    if (!st?.loaded) body = st?.error ? `<p class="err-text small pad">${esc(st.error)}</p>` : '<div class="tl-loading"><span class="spinner"></span>正在读取终端…</div>';
    else if (!tabs.length)
      body = st.available
        ? `<div class="term-empty"><p class="muted small">在 ${esc(m?.name ?? '这台电脑')} 上这个事项的工作目录里开一个终端，跑测试、启动服务、查日志。</p>
            <button class="small-btn" data-action="term-new">${ic('terminal')}打开终端</button></div>`
        : `<p class="muted small pad term-why">${esc(st.reason || '现在不能开终端')}</p>`;
    else {
      const x = TERM.xt.get(active);
      const status =
        x?.state === 'offline'
          ? `${esc(m?.name ?? '电脑')} 断开了，连上后自动接上`
          : x?.state === 'exited'
          ? '终端已结束'
          : !S.connected
          ? '正在重新连接…'
          : x?.state === 'attaching' || !x
          ? '正在接上…'
          : '';
      body = `<div class="term-path"><code>${esc(where)}</code>${s?.workspace?.branch ? `<span>${esc(s.workspace.branch)}</span>` : ''}</div>
        <div class="term-box"><div class="term-host" data-tid="${esc(active)}"></div>${status ? `<div class="term-status">${status}</div>` : ''}</div>
        ${phone ? `<div class="term-keys">${TERM_KEYS.map(([label], i) => `<button data-action="term-key" data-k="${i}">${esc(label)}</button>`).join('')}
            <button data-action="term-paste">粘贴</button></div>
            <form class="term-line" data-sid="${esc(sid)}"><input name="line" placeholder="输入命令" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send" />
            <button class="small-btn" type="submit">发送</button></form>` : ''}
        <p class="muted small term-foot">运行在 ${esc(m?.name ?? '电脑')} 上这个事项的工作目录里。关掉网页，进程会继续跑；结束终端时里面的程序一起结束，但用 nohup / disown 放到后台的不会。${phone ? '' : '选中文字后 ⌘C / Ctrl+Shift+C 复制，⌘V / Ctrl+Shift+V 粘贴。'}</p>`;
    }
    const tabsHtml =
      tabs.length || st?.available
        ? `<div class="term-tabs">${tabs
            .map(
              (t) => `<span class="term-tab${t.id === active ? ' on' : ''}${t.gone ? ' gone' : ''}"><button data-action="term-tab" data-tid="${esc(t.id)}">${t.gone ? '' : '<i class="term-dot"></i>'}${esc(t.title || 'shell')}</button>
                <button class="term-x" data-action="term-close" data-tid="${esc(t.id)}" title="${t.gone ? '关掉标签' : '结束这个终端'}" aria-label="关闭">×</button></span>`,
            )
            .join('')}${st?.available ? `<button class="term-add" data-action="term-new" title="新终端" aria-label="新终端">${ic('plus')}</button>` : ''}
            <span class="sp"></span>${tabs.length ? '<button class="term-copy" data-action="term-copy" title="复制选中的文字">复制</button>' : ''}</div>`
        : '';
    // 终端本身（xterm 的 DOM）不重建，只搬进新的位置，滚动和选区都保留
    const html = tabsHtml + body;
    if (panel.__html !== html) {
      const keepLine = panel.querySelector('.term-line input');
      const line = keepLine?.value;
      const focused = document.activeElement === keepLine;
      panel.innerHTML = panel.__html = html;
      if (line) panel.querySelector('.term-line input').value = line;
      if (focused) panel.querySelector('.term-line input')?.focus();
    }
    const host = panel.querySelector('.term-host');
    if (host && active) termMount(active, sid, host);
  }
  termSync();
}

async function termMount(id, sid, host) {
  let x = TERM.xt.get(id);
  if (!x) {
    x = { sid, state: 'detached', title: termTabs(sid).find((t) => t.id === id)?.title, el: document.createElement('div') };
    x.el.className = 'term-xt';
    TERM.xt.set(id, x);
  }
  if (x.el.parentNode !== host) host.replaceChildren(x.el);
  try {
    await loadXterm();
  } catch (err) {
    host.innerHTML = `<p class="err-text small pad">${esc(err.message)}</p>`;
    return;
  }
  if (!x.term) termCreate(id, x);
  if (x.state === 'detached') termAttach(id);
  requestAnimationFrame(() => termFit(id));
}

/** 终端里的链接（OSC 8 超链接）：只开 http / https，其他（javascript:、data:、file: 等）一律不理 */
function termSafeUrl(uri) {
  try {
    const u = new URL(String(uri ?? ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function termOpenLink(uri) {
  const url = termSafeUrl(uri);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
}

function termCreate(id, x) {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  x.term = new window.Terminal({
    fontFamily: '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, "Cascadia Mono", Consolas, monospace',
    fontSize: isDesk() ? 12.5 : 12,
    lineHeight: 1.25,
    cursorBlink: true,
    scrollback: 5000,
    allowProposedApi: false,
    macOptionIsMeta: true,
    linkHandler: { activate: (_e, uri) => termOpenLink(uri), allowNonHttpProtocols: false },
    theme: { background: '#1b1d22', foreground: '#d9dadd', cursor: '#d9dadd', selectionBackground: dark ? '#3a4254' : '#44506a', green: '#4cc37e', brightGreen: '#6fd99a', blue: '#7fa7ff' },
  });
  x.fit = new window.FitAddon.FitAddon();
  x.term.loadAddon(x.fit);
  x.term.open(x.el);
  x.term.onData((d) => x.state === 'live' && wsSend({ t: 'term_input', termId: id, data: d }));
  x.term.onResize(({ cols, rows }) => x.state === 'live' && wsSend({ t: 'term_resize', termId: id, cols, rows }));
  // Ctrl+Shift+C / V（Windows、Linux 上的终端习惯）；⌘C / ⌘V 浏览器自己会处理
  x.term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown' || !e.ctrlKey || !e.shiftKey || e.metaKey) return true;
    const k = e.key.toLowerCase();
    if (k === 'c') {
      termCopy(id);
      return false;
    }
    if (k === 'v') {
      termPaste(id);
      return false;
    }
    return true;
  });
  x.ro = new ResizeObserver(() => termFit(id));
  x.ro.observe(x.el);
}

function termFit(id) {
  const x = TERM.xt.get(id);
  if (!x?.term || !x.el.isConnected || !x.el.clientWidth || !x.el.clientHeight) return;
  try {
    x.fit.fit();
  } catch {}
}

async function termAttach(id) {
  const x = TERM.xt.get(id);
  if (!x || x.state === 'attaching' || x.state === 'exited') return;
  x.state = 'attaching';
  termPaint(x.sid);
  try {
    if (!S.connected) await waitConnected();
    const r = await request({ t: 'term_attach', termId: id });
    if (TERM.xt.get(id) !== x || x.state !== 'attaching') return;
    x.term.reset();
    x.term.write(r.data ?? '');
    x.state = 'live';
    termFit(id);
    // 以这个网页的大小为准（多个网页同时看时，最后接上 / 改大小的说了算）
    wsSend({ t: 'term_resize', termId: id, cols: x.term.cols, rows: x.term.rows });
  } catch (err) {
    if (TERM.xt.get(id) !== x) return;
    x.state = S.connected ? 'exited' : 'offline';
    if (x.state === 'exited') x.term?.write(`\r\n\x1b[2m[${err.message}]\x1b[0m\r\n`);
  }
  termPaint(x.sid);
}

/** 看不见的终端断开（不再收输出）；网页重连后看得见的重新接上 */
function termSync() {
  for (const [id, x] of TERM.xt) {
    if (x.el.isConnected) continue;
    if (x.state === 'live' || x.state === 'attaching') {
      wsSend({ t: 'term_detach', termId: id });
      x.state = 'detached';
    }
  }
}

/** 网页重新连上服务器：之前接着的终端都要重新接（服务器那边已经断开了） */
function termReconnected() {
  for (const x of TERM.xt.values()) if (x.state === 'live' || x.state === 'attaching') x.state = 'detached';
  const s = curSession();
  const tabOpen = route().name === 'term' || (isDesk() && document.querySelector('#rail [data-term]'));
  for (const sid of TERM.sessions.keys()) if (sid !== s?.id) TERM.sessions.delete(sid);
  if (s) termLoad(s.id, !tabOpen);
}

function termOnMessage(m) {
  if (m.t === 'terms') return termApply(m.sessionId, m.terms ?? []);
  const x = TERM.xt.get(m.termId);
  if (!x?.term) return;
  if (m.t === 'term_data') {
    if (x.state === 'live') x.term.write(m.data);
  } else if (m.t === 'term_reset') {
    x.term.reset();
    x.term.write(m.data ?? '');
  } else if (m.t === 'term_exit') {
    x.state = 'exited';
    x.term.write(`\r\n\x1b[2m[${m.reason || '终端已结束'}${m.code ? `，退出码 ${m.code}` : ''}]\x1b[0m\r\n`);
    termPaint(x.sid);
  }
}

async function termNew(sid) {
  const st = TERM.sessions.get(sid);
  if (!st?.available) return;
  try {
    // 先按面板大小估一个行列数，接上后会再按实际大小调整
    const host = document.querySelector(`[data-term="${CSS.escape(sid)}"]`);
    const w = host?.clientWidth || 600;
    const h = host?.clientHeight || 400;
    const r = await request({ t: 'term_open', sessionId: sid, cols: Math.max(20, Math.floor((w - 24) / 7.6)), rows: Math.max(5, Math.floor((h - 140) / 16)) });
    const id = r.term.id;
    const x = { sid, state: 'attaching', title: r.term.title, el: document.createElement('div') };
    x.el.className = 'term-xt';
    TERM.xt.set(id, x);
    TERM.active.set(sid, id);
    if (!st.terms.some((t) => t.id === id)) st.terms.push(r.term);
    await loadXterm();
    termCreate(id, x);
    x.state = 'live'; // relay 已经把这个网页登记为观看者
    termPaint(sid);
    requestAnimationFrame(() => {
      termFit(id);
      wsSend({ t: 'term_resize', termId: id, cols: x.term.cols, rows: x.term.rows });
      x.term.focus();
    });
    scheduleShell();
  } catch (err) {
    toast(err.message, 'err');
  }
}

function termClose(id) {
  const x = TERM.xt.get(id);
  const sid = x?.sid ?? curSession()?.id;
  if (x?.state !== 'exited') {
    if (!confirm('结束这个终端？里面正在跑的程序也会被结束。')) return;
    wsSend({ t: 'term_close', termId: id });
  }
  if (x) {
    x.ro?.disconnect();
    x.term?.dispose();
    TERM.xt.delete(id);
  }
  const st = TERM.sessions.get(sid);
  if (st?.terms) st.terms = st.terms.filter((t) => t.id !== id);
  scheduleShell();
  termPaint(sid);
}

function termCopy(id) {
  const sel = TERM.xt.get(id)?.term?.getSelection();
  if (!sel) return toast('先在终端里选中要复制的文字');
  navigator.clipboard?.writeText(sel).then(
    () => toast('已复制'),
    () => toast('复制失败', 'err'),
  );
}

async function termPaste(id) {
  const x = TERM.xt.get(id);
  if (x?.state !== 'live') return;
  try {
    const text = await navigator.clipboard.readText();
    if (text) x.term.paste(text);
  } catch {
    toast('浏览器不让读剪贴板，请长按输入框粘贴', 'err');
  }
}

const termActiveId = () => TERM.active.get(curSession()?.id);

const TERM_ACTIONS = {
  'term-new': () => {
    const s = curSession();
    if (s) termNew(s.id);
  },
  'term-tab': (el) => {
    const s = curSession();
    if (!s) return;
    TERM.active.set(s.id, el.dataset.tid);
    termPaint(s.id);
    requestAnimationFrame(() => TERM.xt.get(el.dataset.tid)?.term?.focus());
  },
  'term-close': (el) => termClose(el.dataset.tid),
  'term-copy': () => termCopy(termActiveId()),
  'term-paste': () => termPaste(termActiveId()),
  'term-key': (el) => {
    const id = termActiveId();
    const k = TERM_KEYS[+el.dataset.k];
    if (k && TERM.xt.get(id)?.state === 'live') wsSend({ t: 'term_input', termId: id, data: k[1] });
  },
};

document.addEventListener('submit', (e) => {
  if (!e.target.matches?.('.term-line')) return;
  e.preventDefault();
  const id = TERM.active.get(e.target.dataset.sid);
  const input = e.target.line;
  if (TERM.xt.get(id)?.state !== 'live') return toast('终端还没接上', 'err');
  wsSend({ t: 'term_input', termId: id, data: input.value + '\r' });
  input.value = '';
});

/** 手机上的终端页 */
function renderTermPage(id) {
  const s = S.sessions.get(id);
  view.innerHTML = `
    <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
      <div class="title">终端<small id="term-sub"></small></div></header>
    <main class="page term-page">${termPanelHtml(id)}</main>`;
  if (!TERM.sessions.get(id)?.loaded) termLoad(id);
  termPaint(id);
}

/** 设置里的终端开关（账号总开关、每台电脑）：第一次用到时加载，加载完重画设置页（开关见 settings.js） */
function loadTermSettings() {
  if (S.termSettings !== undefined) return;
  S.termSettings = null;
  request({ t: 'term_settings' })
    .then((r) => {
      S.termSettings = r;
      if (route().name === 'settings') renderSettings();
    })
    .catch(() => (S.termSettings = undefined));
}

/** 每个会话的改动和分支状态（右栏、改动页用） */
const WSD = { diff: new Map(), info: new Map(), busy: new Set() };

async function loadDiff(sid) {
  if (WSD.busy.has('d' + sid)) return;
  WSD.busy.add('d' + sid);
  try {
    if (!S.connected) await waitConnected();
    const { files } = await request({ t: 'get_diff', sessionId: sid });
    WSD.diff.set(sid, { files });
  } catch (err) {
    WSD.diff.set(sid, { error: err.message });
  } finally {
    WSD.busy.delete('d' + sid);
  }
  paintDiff(sid);
  if (FP.has(sid)) paintFiles(sid); // 文件树上标出改过的文件
}

async function loadGitInfo(sid) {
  const s = S.sessions.get(sid);
  if (!s || isChatSession(s) || WSD.busy.has('g' + sid)) return;
  WSD.busy.add('g' + sid);
  try {
    if (!S.connected) await waitConnected();
    WSD.info.set(sid, await request({ t: 'git', sessionId: sid, op: 'info' }));
  } catch (err) {
    WSD.info.set(sid, { error: err.message });
  } finally {
    WSD.busy.delete('g' + sid);
  }
  paintGitBar(sid);
}

/** 时间线上有新事件：一轮结束、回滚、提交等之后刷新改动和分支状态 */
const wsRefreshTimers = new Map();
function onWorkspaceEvents(sid, events) {
  if (!events.some((e) => (e.kind === 'status' && e.state !== 'running') || ['rollback', 'git', 'workspace'].includes(e.kind))) return;
  WSD.info.delete(sid);
  clearTimeout(wsRefreshTimers.get(sid));
  wsRefreshTimers.set(
    sid,
    setTimeout(() => {
      if (curSession()?.id !== sid) return void WSD.diff.delete(sid);
      loadDiff(sid);
      if (document.querySelector(`[data-git-bar="${CSS.escape(sid)}"]`)) loadGitInfo(sid);
      const fp = FP.get(sid);
      if (fp) {
        fp.dirs.clear();
        ensureFiles(sid);
        if (fp.file?.path) fpOpenFile(sid, fp.file.path, { quiet: true });
      }
    }, 400),
  );
}

/** 大数字缩写：1165992 → 117万，12345 → 1.2万 */
function fmtCount(n) {
  if (n < 10000) return String(n);
  if (n < 1e8) return `${n < 1e5 ? (n / 1e4).toFixed(1).replace(/\.0$/, '') : Math.round(n / 1e4)}万`;
  return `${(n / 1e8).toFixed(1).replace(/\.0$/, '')}亿`;
}

function diffTotals(files) {
  return { add: files.reduce((n, f) => n + f.additions, 0), del: files.reduce((n, f) => n + f.deletions, 0) };
}

function paintDiff(sid) {
  if (curSession()?.id !== sid) return;
  const d = WSD.diff.get(sid);
  let stat = '';
  if (d?.files) {
    const t = diffTotals(d.files);
    stat = d.files.length ? `<b class="add" title="+${t.add}">+${fmtCount(t.add)}</b> <b class="del" title="−${t.del}">−${fmtCount(t.del)}</b>` : '<span class="muted">无</span>';
  }
  for (const el of document.querySelectorAll('[data-rail-stat]')) el.innerHTML = stat;
  for (const el of document.querySelectorAll(`[data-diff-list="${CSS.escape(sid)}"]`)) {
    const open = new Set([...el.querySelectorAll('details.file[open]')].map((x) => x.dataset.path));
    const s = S.sessions.get(sid);
    if (!d) el.innerHTML = '<div class="tl-loading"><span class="spinner"></span>正在读取改动…</div>';
    else if (d.error) el.innerHTML = `<p class="err-text small pad">${esc(d.error)}</p>`;
    else if (!d.files.length) el.innerHTML = '<p class="muted small pad">这个事项还没有改动</p>';
    else {
      const t = diffTotals(d.files);
      el.innerHTML = `<p class="muted small pad">共 ${d.files.length} 个文件 <b class="add">+${t.add}</b> <b class="del">−${t.del}</b></p>
        ${d.files
          .map(
            (f) => `<details class="file" data-path="${esc(f.path)}"${open.has(f.path) ? ' open' : ''}><summary><span class="fstatus f-${f.status}">${f.status}</span>
              <span class="fpath">${esc(f.path)}</span><span class="stat"><b class="add">+${f.additions}</b> <b class="del">−${f.deletions}</b></span></summary>
              ${f.status !== 'D' ? `<button class="link small open-file" data-action="open-path" data-path="${esc(f.path)}">${ic('read')}在文件面板里打开</button>` : ''}
              ${mediaKind(f.path) && f.status !== 'D'
                ? `<div class="patch">${mediaPreview(s?.projectId, f.path)}</div>`
                : `<div class="patch">${renderPatch(f.patch)}${f.truncated ? '<div class="muted small">…内容过长，已截断</div>' : ''}</div>`}</details>`,
          )
          .join('')}`;
    }
  }
}

/** 改动下面的收尾按钮：提交、推送、开 PR、合并到本地主分支（都只能由你来点） */
function gitBarHtml(sid) {
  const s = S.sessions.get(sid);
  const i = WSD.info.get(sid);
  if (!s) return '';
  if (!i) return '<div class="git-line muted small"><span class="spinner"></span>读取分支状态…</div>';
  if (i.error) return `<div class="git-line muted small">${esc(i.error)}</div>`;
  const running = s.state === 'running';
  const wt = i.mode === 'worktree';
  const line = `${ic('git')}<code>${esc(i.branch ?? '（没有分支）')}</code>${wt && i.base ? `<span class="muted">← ${esc(i.base)}</span>` : ''}
    <span class="muted">· ${i.dirty ? `${i.dirty} 处没提交` : '没有未提交的改动'}${i.ahead ? ` · ${i.ahead} 个提交` : ''}</span>`;
  const why = [];
  if (running) why.push('Awen 正在处理中，等停下再操作');
  if (!i.remote) why.push('推送、开 PR：项目没有远程仓库');
  else if (!i.gh) why.push(`开 PR：${i.ghReason ?? 'gh 不可用'}`);
  if (wt && i.mergeBlocked) why.push(`合并：${i.mergeBlocked}`);
  if (wt && i.ship && i.shipBlocked && i.shipBlocked !== i.mergeBlocked) why.push(`一键收尾：${i.shipBlocked}`);
  const btn = (op, label, dis, primary) =>
    `<button class="small-btn${primary ? '' : ' ghost'}" data-action="git-${op}" data-sid="${esc(sid)}"${dis ? ' disabled' : ''}>${label}</button>`;
  return `<div class="git-line">${line}</div>
    <div class="git-btns">${btn('commit', '提交', running || !i.dirty, true)}${btn('push', '推送', running || !i.remote)}${btn('pr', '开 PR', running || !i.gh)}${
      wt ? btn('merge', `合并到 ${esc(i.base ?? '主分支')}`, running || !!i.mergeBlocked) : ''}${
      wt && i.ship ? btn('ship', `提交、合并并推送到 ${esc(i.base ?? '主分支')}`, running || !!i.shipBlocked || (!i.dirty && !i.ahead)) : ''}</div>
    ${why.length ? `<div class="git-why muted small">${why.map(esc).join('<br>')}</div>` : ''}
    ${s.pr ? `<div class="small">PR：<a class="link" href="${esc(s.pr.url)}" target="_blank" rel="noopener">${esc(s.pr.url)}</a></div>` : ''}`;
}

function paintGitBar(sid) {
  for (const el of document.querySelectorAll(`[data-git-bar="${CSS.escape(sid)}"]`)) el.innerHTML = gitBarHtml(sid);
}

/** 简单的对话框；返回值 'ok' 时调用 onOk(dialog) */
function modal(title, bodyHtml, okLabel, onOk) {
  const d = document.createElement('dialog');
  d.className = 'modal';
  d.innerHTML = `<form method="dialog" class="modal-in"><div class="modal-title">${esc(title)}</div>${bodyHtml}
    <div class="modal-actions"><button value="cancel" class="small-btn ghost" formnovalidate>取消</button><button value="ok" class="small-btn">${esc(okLabel)}</button></div></form>`;
  document.body.append(d);
  d.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      d.close('ok');
    }
  });
  d.addEventListener('close', () => {
    if (d.returnValue === 'ok') onOk(d);
    d.remove();
  });
  d.showModal();
  const f = d.querySelector('textarea, input');
  f?.focus();
  f?.select?.();
}

/** 工人最后一次汇报的一句话（提交信息、PR 描述的默认值） */
function lastReport(s) {
  const list = S.events.get(s.id) ?? [];
  for (let i = list.length - 1; i >= 0; i--) if (list[i].kind === 'report' && list[i].status === 'done') return list[i].text;
  return s.done?.summary ?? '';
}

async function gitAction(sid, op, extra = {}) {
  const s = S.sessions.get(sid);
  try {
    const r = await request({ t: 'git', sessionId: sid, op, ...extra });
    toast(r?.text || '完成');
  } catch (err) {
    const base = WSD.info.get(sid)?.base ?? s?.workspace?.base ?? '主分支';
    if ((op === 'merge' || op === 'ship') && /冲突/.test(err.message)) {
      // 一键收尾也要把远端最新的 base 合进来，工人解决完冲突后你再点一次就能接着合并、推送
      const remote = op === 'ship' ? WSD.info.get(sid)?.remote : undefined;
      const refs = remote ? `${remote}/${base} 和本地的 ${base}` : `${base} 分支`;
      const cmd = remote ? `git fetch ${remote} ${base} && git merge ${remote}/${base}，再 git merge ${base}` : `git merge ${base}`;
      if (confirm(`${err.message}\n\n交给 Awen 处理冲突？它会把 ${refs}合并进当前分支、解决冲突并提交${op === 'ship' ? '；之后你再点一次“提交、合并并推送”' : ''}。`))
        wsSend({ t: 'send', sessionId: sid, text: `把 ${refs}合并进你现在的分支（${cmd}），解决冲突后提交（不要推送），然后告诉我结果。` });
    } else toast(err.message, 'err');
  }
  WSD.info.delete(sid);
  loadGitInfo(sid);
  loadDiff(sid);
}

function sidOf(el) {
  return el?.dataset?.sid || curSession()?.id;
}

function openCommit(sid) {
  const s = S.sessions.get(sid);
  if (!s || isChatSession(s)) return toast('普通对话没有项目，不能提交', 'err');
  const msg = lastReport(s) || shortTitle(s.title);
  const where = s.workspace?.branch ? `提交到事项分支 ${s.workspace.branch}` : '提交到项目目录当前的分支';
  modal('提交改动', `<p class="muted small">${esc(where)}。提交信息先用最后的总结，可以改。</p>
    <textarea name="msg" rows="4" required>${esc(msg)}</textarea>`, '提交', (d) => gitAction(sid, 'commit', { message: d.querySelector('textarea').value }));
}

function openPr(sid) {
  const s = S.sessions.get(sid);
  if (!s || isChatSession(s)) return;
  const i = WSD.info.get(sid);
  if (i && !i.error && !i.gh) return toast(i.ghReason ?? '这台电脑的 gh 不可用', 'err');
  modal('开 PR', `<p class="muted small">先推送分支，再用这台电脑上登录的 gh 开 PR${s.workspace?.base ? `，目标分支 ${esc(s.workspace.base)}` : ''}。</p>
    <input name="title" value="${esc(shortTitle(s.title))}" placeholder="标题" required />
    <textarea name="body" rows="5" placeholder="描述">${esc(lastReport(s))}</textarea>`, '开 PR', (d) =>
    gitAction(sid, 'pr', { title: d.querySelector('input').value, body: d.querySelector('textarea').value }),
  );
}

/** 一键收尾：提交 → 把远端最新的 base 合进工人分支 → 合并到本地 base → 推送。只确认一次，有冲突才停 */
async function openShip(sid) {
  const s = S.sessions.get(sid);
  if (!s || isChatSession(s)) return toast('普通对话没有项目，不能提交', 'err');
  let i = WSD.info.get(sid);
  if (!i || i.error) {
    try {
      i = await request({ t: 'git', sessionId: sid, op: 'info' });
      WSD.info.set(sid, i);
    } catch (err) {
      return toast(err.message, 'err');
    }
  }
  if (!i.ship) return toast(`${machineOf(s.projectId)?.name ?? '这台电脑'} 上的 Awen 版本太旧，更新后才能一键提交合并推送`, 'err');
  if (i.mode !== 'worktree') return toast('只有在独立分支里运行的事项才能合并', 'err');
  if (i.shipBlocked) return toast(`不能合并：${i.shipBlocked}`, 'err');
  if (!i.dirty && !i.ahead) return toast(`${i.branch} 上没有要合并的改动`, 'err');
  const base = i.base ?? '主分支';
  const plan = [
    i.dirty ? `提交 ${i.dirty} 处改动` : '',
    i.remote ? `把远端 ${i.remote}/${base} 的新提交合进 ${i.branch}` : '',
    `合并到本地 ${base}`,
    i.remote ? `推送 ${base} 到 ${i.remote}` : '（项目没有远程仓库，不推送）',
  ].filter(Boolean);
  modal(
    `提交、合并并推送到 ${base}`,
    `<p class="muted small">依次：${plan.map(esc).join(' → ')}。哪一步有冲突就停在那里（那次合并会取消，不会强推），可以交给 Awen 解决后再点一次。</p>
    ${i.dirty ? `<p class="muted small">提交信息先用最后的总结，可以改。</p><textarea name="msg" rows="4" required>${esc(lastReport(s) || shortTitle(s.title))}</textarea>` : ''}`,
    '确认',
    (d) => gitAction(sid, 'ship', { message: d.querySelector('textarea')?.value ?? '' }),
  );
}

function openMerge(sid) {
  const s = S.sessions.get(sid);
  const i = WSD.info.get(sid);
  const base = i?.base ?? s?.workspace?.base;
  if (!confirm(`把分支 ${i?.branch ?? s?.workspace?.branch} 合并到本地的 ${base}？\n合并在项目主目录里执行。`)) return;
  gitAction(sid, 'merge');
}

// ---------- 文件面板（只读，带简单的语法高亮） ----------

const FP = new Map(); // 会话 id -> { open: Set<目录>, dirs: Map<目录, 条目 | 'loading' | {error}>, file, sel }

function fpState(sid) {
  let st = FP.get(sid);
  if (!st) FP.set(sid, (st = { open: new Set(), dirs: new Map(), file: null, sel: '' }));
  return st;
}

function ensureFiles(sid) {
  const st = fpState(sid);
  if (!st.dirs.has('')) fpLoadDir(sid, '');
  for (const d of st.open) if (!st.dirs.has(d)) fpLoadDir(sid, d);
}

async function fpLoadDir(sid, dir) {
  const st = fpState(sid);
  st.dirs.set(dir, 'loading');
  paintFiles(sid);
  try {
    if (!S.connected) await waitConnected();
    const r = await request({ t: 'fs', sessionId: sid, op: 'list', path: dir });
    st.dirs.set(dir, r.entries);
  } catch (err) {
    st.dirs.set(dir, { error: err.message });
  }
  paintFiles(sid);
}

async function fpOpenFile(sid, p, { quiet = false, line = 0, endLine = 0 } = {}) {
  const st = fpState(sid);
  const parsed = window.AwenPathRef?.parsePathRef ? window.AwenPathRef.parsePathRef(p) : { path: String(p ?? ''), line: 0, endLine: 0 };
  const targetLine = Number(line) || parsed.line || 0;
  const targetEndLine = Number(endLine) || parsed.endLine || 0;
  const rel = String(parsed.path || p).replace(/^\.\//, '');
  st.sel = rel;
  // 展开它所在的文件夹
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) {
    const d = parts.slice(0, i).join('/');
    st.open.add(d);
    if (!st.dirs.has(d)) fpLoadDir(sid, d);
  }
  // 图片 / 视频 / 音频 / PDF 直接内联预览，不再按文本 fs.read 报错
  const mk = mediaKind(rel);
  const s = S.sessions.get(sid);
  if (mk && s?.projectId) {
    const url = `/api/file?project=${encodeURIComponent(s.projectId)}&path=${encodeURIComponent(rel)}&session=${encodeURIComponent(sid)}&token=${encodeURIComponent(S.token)}`;
    if (mk === 'ppt') {
      if (!quiet) window.awenImageViewer.slides({ name: rel, url });
      return;
    }
    const previewUrl = mk === 'image' || mk === 'video' ? url + '&v=preview' : url;
    st.file = { path: rel, mediaKind: mk, url, previewUrl };
    paintFiles(sid);
    return;
  }
  if (!quiet) st.file = { path: rel, loading: true, line: targetLine, endLine: targetEndLine };
  paintFiles(sid);
  try {
    if (!S.connected) await waitConnected();
    const r = await request({ t: 'fs', sessionId: sid, op: 'read', path: rel });
    const prevMode = quiet && st.file?.path === r.path ? st.file.mode : undefined;
    st.file = { ...r, line: targetLine, endLine: targetEndLine, ...(prevMode ? { mode: prevMode } : {}) };
    st.sel = r.path;
  } catch (err) {
    st.file = { path: rel, error: err.message };
  }
  paintFiles(sid);
  const panel = document.querySelector(`[data-files="${CSS.escape(sid)}"]`);
  if (targetLine > 0 && window.AwenMdView?.scrollToLine) {
    window.AwenMdView.scrollToLine(panel, targetLine);
  } else if (!quiet) {
    const v = panel?.querySelector('.fv-lines, .fv-code, .fv-md-scroll');
    if (v) v.scrollTop = 0;
  }
}

function filesHtml(sid) {
  const st = fpState(sid);
  const changed = new Map((WSD.diff.get(sid)?.files ?? []).map((f) => [f.path, f.status]));
  const dirHtml = (dir, depth) => {
    const ents = st.dirs.get(dir);
    if (!ents || ents === 'loading') return `<div class="ft-row muted" style="--d:${depth}"><span class="spinner"></span>加载中…</div>`;
    if (ents.error) return `<div class="ft-row err-text" style="--d:${depth}">${esc(ents.error)}</div>`;
    if (!ents.length) return `<div class="ft-row muted" style="--d:${depth}">（空）</div>`;
    return ents
      .map((e) => {
        const full = dir ? `${dir}/${e.name}` : e.name;
        if (e.dir) {
          const open = st.open.has(full);
          return `<button class="ft-row dir" style="--d:${depth}" data-action="ft-dir" data-path="${esc(full)}"><span class="ft-caret">${open ? '▾' : '▸'}</span>${esc(e.name)}</button>${open ? dirHtml(full, depth + 1) : ''}`;
        }
        const ch = changed.get(full);
        return `<button class="ft-row${st.sel === full ? ' sel' : ''}" style="--d:${depth}" data-action="ft-file" data-path="${esc(full)}">${esc(e.name)}${ch ? `<span class="fstatus f-${ch}">${ch}</span>` : ''}</button>`;
      })
      .join('');
  };
  const s = S.sessions.get(sid);
  const rootPath = (!s?.workspace?.removed && s?.workspace?.path) || (s && projectOf(s)?.path) || '';
  const resolveAsset = s?.projectId
    ? (rel) => {
        const base = `/api/file?project=${encodeURIComponent(s.projectId)}&path=${encodeURIComponent(rel)}&session=${encodeURIComponent(sid)}&token=${encodeURIComponent(S.token)}`;
        return { src: base + '&v=preview', full: base };
      }
    : undefined;
  let viewer;
  if (window.AwenMdView?.renderFilePanelViewer) {
    viewer = window.AwenMdView.renderFilePanelViewer(sid, st, { rootPath, resolveAsset });
  } else {
    const f = st.file;
    if (!f) viewer = '<div class="fv-empty muted small">选一个文件查看。会话里提到的文件路径，点一下也会在这里打开。</div>';
    else if (f.loading) viewer = `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span></div><div class="tl-loading"><span class="spinner"></span>正在读取…</div>`;
    else if (f.error) viewer = `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span></div><p class="err-text small pad">${esc(f.error)}</p>`;
    else {
      const lines = f.text.split('\n');
      if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
      viewer = `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span><span class="tag">只读</span>${f.truncated ? '<span class="muted small">只显示前 512KB</span>' : ''}</div>
        <div class="fv-code"><pre class="ln" aria-hidden="true">${lines.map((_, i) => i + 1).join('\n')}</pre><pre class="code hl"><code>${highlight(lines.join('\n'), f.path)}</code></pre></div>
        <div class="fv-foot muted small">想改这个文件？直接在对话里跟 Awen 说。</div>`;
    }
  }
  return `<div class="ft">${dirHtml('', 0)}</div><div class="splitter" data-split="ftree"></div><div class="fv">${viewer}</div>`;
}

function paintFiles(sid) {
  for (const el of document.querySelectorAll(`[data-files="${CSS.escape(sid)}"]`)) {
    const ft = el.querySelector('.ft')?.scrollTop ?? 0;
    const sc = el.querySelector('.fv-lines, .fv-code, .fv-md-scroll');
    const fv = sc?.scrollTop ?? 0;
    el.innerHTML = filesHtml(sid);
    if (el.querySelector('.ft')) el.querySelector('.ft').scrollTop = ft;
    const sc2 = el.querySelector('.fv-lines, .fv-code, .fv-md-scroll');
    if (sc2) sc2.scrollTop = fv;
  }
}

/** 手机上的文件页 */
function renderFilesPage(id) {
  const s = S.sessions.get(id);
  view.innerHTML = `
    <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
      <div class="title">文件<small>${esc([shortTitle(s?.title), s?.workspace?.branch].filter(Boolean).join(' · '))}</small></div>
      <button class="icon-btn" data-action="files-refresh" aria-label="刷新" title="刷新">${ic('refresh')}</button></header>
    <main class="page files-page"><div class="files-panel" data-files="${esc(id)}"></div></main>`;
  const st = fpState(id);
  ensureFiles(id);
  if (!WSD.diff.has(id)) loadDiff(id);
  paintFiles(id);
  if (st.pending) {
    const p = st.pending;
    st.pending = null;
    if (typeof p === 'object' && p.path) fpOpenFile(id, p.path, { line: p.line, endLine: p.endLine });
    else fpOpenFile(id, p);
  }
}

/** 全场景点了文件路径：保留行号并按上下文打开（见 pathref.js） */
function openPath(p, el) {
  if (window.AwenPathRef?.openPath) return window.AwenPathRef.openPath(p, el);
  const s = curSession();
  if (!s || isChatSession(s)) return;
  let rel = String(p).trim().replace(/\\/g, '/');
  for (const root of [s.workspace?.path, projectOf(s)?.path].filter(Boolean)) {
    const r = String(root).replace(/\\/g, '/').replace(/\/+$/, '');
    if (rel.toLowerCase().startsWith(r.toLowerCase() + '/')) {
      rel = rel.slice(r.length + 1);
      break;
    }
  }
  if (isDesk()) {
    railOpen('files');
    ensureFiles(s.id);
    fpOpenFile(s.id, rel);
  } else {
    fpState(s.id).pending = rel;
    go(`#/s/${s.id}/files`);
  }
}

const HL_KW = new Set(
  ('abstract as async await break case catch class const continue def default defer del delete do elif else enum except export extends false final finally fn for from func function go if impl implements import in instanceof interface is lambda let loop match mod mut namespace new nil none not null of or and package pass private protected pub public raise return self select static struct super switch this throw throws trait true try type typeof using var void where while with yield None True False')
    .split(' '),
);
const HASH_COMMENT = /\.(py|sh|bash|zsh|ya?ml|toml|rb|pl|r|conf|ini|cfg|env|gitignore|dockerfile|mk|cmake|ps1)$|(^|\/)(dockerfile|makefile|\.env[^/]*)$/i;
const PLAIN = /\.(md|markdown|txt|log|csv|tsv|rst)$/i;

/** 很小的语法高亮：注释、字符串、数字、关键字（不认识的语言也能大致看） */
function highlight(text, file) {
  if (text.length > 300_000 || PLAIN.test(file)) return esc(text);
  const hash = HASH_COMMENT.test(file);
  const markup = /\.(html?|xml|svg|vue)$/i.test(file);
  const re = new RegExp(
    [
      hash ? '#[^\\n]*' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/',
      markup ? '<!--[\\s\\S]*?-->' : null,
      '"(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`',
      '\\b(?:0x[\\da-fA-F]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b',
      '[A-Za-z_$][\\w$]*',
    ]
      .filter(Boolean)
      .map((x) => `(${x})`)
      .join('|'),
    'g',
  );
  let out = '';
  let last = 0;
  for (const m of text.matchAll(re)) {
    out += esc(text.slice(last, m.index));
    last = m.index + m[0].length;
    const t = m[0];
    const g = m.slice(1).findIndex((x) => x !== undefined);
    const kind = markup ? ['c', 'c', 's', 'n', 'w'][g] : ['c', 's', 'n', 'w'][g];
    if (kind === 'w') out += HL_KW.has(t) ? `<span class="hl-k">${t}</span>` : /^[A-Z]/.test(t) ? `<span class="hl-t">${t}</span>` : t;
    else out += `<span class="hl-${kind}">${esc(t)}</span>`;
  }
  return out + esc(text.slice(last));
}

// ---------- 输入框：“+”菜单、/ 命令、@ 文件、拖入附件 ----------

const COMMANDS = [
  { cmd: '/commit', desc: '提交改动', git: true, run: (sid) => openCommit(sid) },
  { cmd: '/pr', desc: '开 PR', git: true, run: (sid) => openPr(sid) },
  { cmd: '/rollback', desc: '回滚到这一轮开始前', git: true, run: (sid) => rollbackLast(sid) },
  { cmd: '/model', desc: '换模型', any: true, run: () => pickModel() },
  { cmd: '/compact', desc: '压缩上下文（交给 Claude 执行）', passThrough: true },
  { cmd: '/stop', desc: '停止这个事项', run: (sid) => stopSession(sid) },
];

function commandsHere() {
  const s = route().name === 'session' ? curSession() : null;
  if (!s) return COMMANDS.filter((c) => c.any);
  return COMMANDS.filter((c) => !(c.git && isChatSession(s)));
}

function runCommand(c, sid) {
  if (c.passThrough) {
    const ta = $('#msg');
    if (!ta) return;
    ta.value = c.cmd;
    return sendMessage();
  }
  c.run(sid ?? curSession()?.id);
}

function stopSession(sid) {
  if (!sid || !wsSend({ t: 'stop', sessionId: sid })) return toast('未连接到服务器', 'err');
  toast('正在停止…');
}

function pickModel() {
  if ($('#sup-model')) return pickSupModel();
  pickConvModel();
}

/** 会话 / 新会话输入框旁的模型按钮：只列这台电脑（会话 / 新会话选的项目所在的电脑）上报的型号 */
function pickConvModel() {
  const sel = $('#s-model-sel') ?? $('#new-model');
  if (!sel) return;
  const r = route();
  if (r.name === 'session' && AwenPeerSwitch.on(S.sessions.get(r.id))) return AwenPeerSwitch.open(r.id); // 有别人共享的型号可选（peerswitch.js）
  const pid = r.name === 'session' ? S.sessions.get(r.id)?.projectId : $('#new-project')?.value;
  pickSessionModel(sel.value, machineOf(pid)?.name, (id) => {
    // 新型号不支持现在的思考强度：降到它能用的档（不能调就清掉）
    const ef = $('#s-effort-sel') ?? $('#new-effort');
    if (ef) ef.value = mpFitEffort(mpEffModel(id, r.name === 'session' ? S.sessions.get(r.id)?.actualModel : undefined), ef.value);
    sel.value = id;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, r.name === 'session' && !!taskOfSession(r.id)?.direct);
}

/** 会话 / 新会话输入框旁的思考强度胶囊（型号不能调时不显示） */
function pickConvEffort() {
  const sel = $('#s-model-sel') ?? $('#new-model');
  const ef = $('#s-effort-sel') ?? $('#new-effort');
  if (!sel || !ef) return;
  const r = route();
  openEffortPicker({
    model: mpEffModel(sel.value, r.name === 'session' ? S.sessions.get(r.id)?.actualModel : undefined),
    cur: ef.value,
    onPick: (e) => {
      ef.value = e;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    },
  });
}

async function rollbackLast(sid) {
  const list = S.events.get(sid) ?? [];
  const snap = [...list].reverse().find((e) => e.kind === 'snapshot' && e.reason === 'task');
  if (!snap) return toast('这个会话还没有快照', 'err');
  if (!confirm('把工作目录恢复到最近保存的任务快照？\n当前状态会先自动保存，之后可以撤销。')) return;
  try {
    await request({ t: 'rollback', sessionId: sid, commit: snap.commit });
    toast('已回滚');
  } catch (err) {
    toast(err.message, 'err');
  }
}

function plusMenu() {
  const items = [
    { label: '图片或视频', sub: attOriginal() ? '原画：原样上传' : '视频压到 720p、大图缩小，传得快', fn: () => $('#file-in')?.click() },
    {
      label: `原画：${attOriginal() ? '开' : '关'}`,
      sub: attOriginal() ? '点一下关掉：视频压到 720p、大图缩小再传' : '点一下打开：图片和视频原样上传（清楚，但传得慢）',
      fn: () => {
        localStorage.setItem('errand.attOriginal', attOriginal() ? '0' : '1');
        toast(attOriginal() ? '已打开原画：之后选的图片和视频原样上传' : '已关闭原画：视频压到 720p、大图缩小再传');
        plusMenu();
      },
    },
    { label: '文件', sub: '保存到那台电脑上，Claude 能读到', fn: () => $('#file-any')?.click() },
    ...commandsHere().map((c) => ({ label: c.cmd, sub: c.desc, fn: () => runCommand(c) })),
  ];
  sheet('', items);
}

/** 给输入框加上 / 命令、@ 文件、拖入附件（会话页和新建页） */
function bindComposer(ta) {
  const box = $('#suggest');
  if (!box) return;
  let items = [];
  let sel = 0;
  let kind = '';
  let seq = 0;
  let timer;
  const close = () => {
    box.hidden = true;
    items = [];
    kind = '';
  };
  const paint = () => {
    if (!items.length) return close();
    box.innerHTML = `<div class="suggest-head">${kind === 'cmd' ? '命令' : '文件和目录'}</div>${items
      .map((it, i) => `<div class="suggest-item${i === sel ? ' sel' : ''}" role="option" aria-selected="${i === sel}" data-i="${i}">${it.html}</div>`)
      .join('')}`;
    box.hidden = false;
  };
  const choose = (i) => {
    const it = items[i];
    if (!it) return;
    close();
    it.pick();
  };
  const update = () => {
    const v = ta.value;
    const before = v.slice(0, ta.selectionStart);
    if (/^\/[\w-]*$/.test(v)) {
      kind = 'cmd';
      items = commandsHere()
        .filter((c) => c.cmd.startsWith(v))
        .map((c) => ({
          html: `<b>${esc(c.cmd)}</b><span class="muted">${esc(c.desc)}</span>`,
          pick: () => {
            ta.value = '';
            ta.dispatchEvent(new Event('input'));
            runCommand(c);
          },
        }));
      sel = Math.min(sel, Math.max(0, items.length - 1));
      return paint();
    }
    const trig = window.AwenAtMention?.matchTrigger ? window.AwenAtMention.matchTrigger(before) : (() => {
      const m = /(^|\s)@([^\s@`]*)$/.exec(before);
      return m ? { query: m[2], start: before.length - m[2].length - 1 } : null;
    })();
    if (!trig) return close();
    kind = 'file';
    const q = trig.query;
    const start = trig.start;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const my = ++seq;
      const target = window.AwenAtMention?.resolveTarget ? window.AwenAtMention.resolveTarget() : (() => {
        const s = route().name === 'session' ? curSession() : null;
        const projectId = s ? undefined : $('#new-project')?.value;
        if ((!s && !projectId) || (s && isChatSession(s))) return null;
        return s ? { sessionId: s.id } : { projectId };
      })();
      if (!target || (!target.sessionId && !target.projectId)) return close();
      try {
        const resp = await request({ t: 'fs', op: 'search', query: q, ...(target.sessionId ? { sessionId: target.sessionId } : { projectId: target.projectId }) });
        if (my !== seq || kind !== 'file') return;
        const pick = (p) => {
          const after = ta.value.slice(start + q.length + 1);
          ta.value = `${ta.value.slice(0, start)}@${p} ${after.replace(/^\s+/, '')}`;
          const pos = start + p.length + 2;
          ta.setSelectionRange(pos, pos);
          ta.dispatchEvent(new Event('input'));
          ta.focus();
        };
        items = window.AwenAtMention?.buildItems
          ? window.AwenAtMention.buildItems(resp, q, pick)
          : (resp.paths ?? []).slice(0, 12).map((p) => ({ html: `${ic('read')}<span>${esc(p)}</span>`, pick: () => pick(p) }));
        sel = 0;
        paint();
      } catch {
        close();
      }
    }, 140);
  };
  ta.addEventListener('input', update);
  ta.addEventListener('click', update);
  ta.addEventListener('blur', () => setTimeout(close, 150));
  // 捕获阶段：候选列表打开时，回车是选中而不是发送
  ta.addEventListener(
    'keydown',
    (e) => {
      if (box.hidden || !items.length || e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        paint();
      } else if (e.key === 'Enter' || e.key === 'Tab') choose(sel);
      else if (e.key === 'Escape') close();
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
  box.addEventListener('pointerdown', (e) => {
    const it = e.target.closest('.suggest-item');
    if (!it) return;
    e.preventDefault();
    choose(+it.dataset.i);
  });
  // 拖进来的图片、视频和文件（桌面端拖入项目内文件优先智能引用路径）
  const zone = ta.closest('.composer');
  zone?.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    zone.classList.add('drop');
  });
  zone?.addEventListener('dragleave', (e) => {
    if (!zone.contains(e.relatedTarget)) zone.classList.remove('drop');
  });
  zone?.addEventListener('drop', (e) => {
    zone.classList.remove('drop');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    if (window.AwenAtMention?.handleDrop?.(e, ta, files)) return;
    addFiles(files);
  });
}

// ---------- 新会话页的提示 ----------

function isolationHint(p, m) {
  if (!m.worktree) return `${m.name} 上的 Awen 程序是旧版本：事项直接在项目目录里运行，同时开多个可能互相干扰`;
  if (!p.isGit && p.multiRepo) return '项目目录下有多个 git 子仓库：多个事项并行处理，要改哪个子仓库就开各自的 worktree';
  if (!p.isGit) return '这个项目不是 git 仓库，没有隔离：事项在项目目录里运行，同一时间只跑一个，其他的排队';
  if (p.isolation === 'shared') return '共用目录：事项在项目目录里运行，同一时间只跑一个，其他的排队';
  return '回车发出就开始干活，在新分支里做，不影响主目录';
}

const dirtyCache = new Map();
async function updateDirtyHint(p, m) {
  const el = $('#new-dirty');
  if (!el) return;
  if (!p || p.chat || !p.isGit || !m?.online || !m.files || p.isolation === 'shared') return void (el.textContent = '');
  const c = dirtyCache.get(p.id);
  el.textContent = c?.text ?? '';
  if (c && (c.loading || Date.now() - c.at < 15000)) return;
  dirtyCache.set(p.id, { loading: true, at: 0, text: c?.text ?? '' });
  let text = '';
  try {
    const r = await request({ t: 'project_info', projectId: p.id });
    text = r.dirty ? `主目录有 ${r.dirty} 处没提交的改动，新事项里看不到` : '';
  } catch {}
  dirtyCache.set(p.id, { at: Date.now(), text });
  if ($('#new-project')?.value === p.id && $('#new-dirty')) $('#new-dirty').textContent = text;
}

// ---------- 会话页：worktree 已清理的提示 ----------

function renderWsBox(s) {
  const box = $('#ws-box');
  if (!box) return;
  const w = s.workspace;
  let html = '';
  if (w?.mode === 'worktree' && w.removed) {
    if (w.branchDeleted && !w.restore)
      html = `${ic('archive')}<span>这个会话的工作目录和分支都已清理，继续对话会失败，请新开一个会话。</span>`;
    else
      html = `${ic('archive')}<span>工作目录已清理${w.restore ? '（没提交的改动存成了快照）' : ''}，继续对话会按分支 <code>${esc(w.branch)}</code> 重新建好。${
        w.unmerged && !w.branchDeleted ? `分支上还有 ${w.unmerged} 个没合并的提交，已保留。` : ''}</span>${
        w.unmerged && !w.branchDeleted ? `<button class="link small" data-action="git-delete-branch" data-sid="${esc(s.id)}">删除分支</button>` : ''}`;
  }
  box.hidden = !html;
  box.innerHTML = html;
}

// ---------- ⌘K 命令面板 ----------

function openPalette() {
  if (!S.token || $('dialog.palette')) return;
  const d = document.createElement('dialog');
  d.className = 'palette';
  d.innerHTML = `<div class="pal-in"><div class="pal-q">${ic('search')}<input id="pal-q" placeholder="找事项、会话、项目、文件，或者执行操作" autocomplete="off" spellcheck="false" aria-label="搜索" /><kbd>esc</kbd></div>
    <div class="pal-list" id="pal-list" role="listbox"></div></div>`;
  document.body.append(d);
  const q = d.querySelector('#pal-q');
  const listEl = d.querySelector('#pal-list');
  const s = curSession();
  const canGit = s && !isChatSession(s);
  let items = [];
  let sel = 0;
  let files = [];
  let seq = 0;
  let timer;
  const mark = (text, t) => {
    const i = t ? text.toLowerCase().indexOf(t) : -1;
    return i < 0 ? esc(text) : `${esc(text.slice(0, i))}<b>${esc(text.slice(i, i + t.length))}</b>${esc(text.slice(i + t.length))}`;
  };
  const build = () => {
    const t = q.value.trim().toLowerCase();
    const hit = (str) => !t || str.toLowerCase().includes(t);
    items = [];
    const workers = [...S.sessions.values()]
      .filter((x) => hit(`${shortTitle(x.title)} ${projectLabel(x.projectId)}`))
      .sort((a, b) => !!a.archivedAt - !!b.archivedAt || b.updatedAt - a.updatedAt)
      .slice(0, t ? 8 : 5);
    for (const x of workers)
      items.push({
        sec: '会话',
        html: `<span class="sdot st-${sessStatus(x)}"></span><span>${mark(shortTitle(x.title), t)} <span class="muted">· ${esc(projectLabel(x.projectId))}${x.archivedAt ? ' · 已归档' : ''}</span></span>`,
        hint: '打开',
        run: () => go(`#/s/${x.id}`, { anim: 'none' }),
      });
    // 事项（含已完成的）：左栏把做完的收起来了，这里按编号 / 标题随时找回
    // 曾用名也算（改过名的按记得的旧名能找到，标出“原名：…”，tasktitles.js）
    const prevHit = (x) => window.AwenTitles?.hitPrev(x, t, tnoText(x) + x.title) ?? '';
    for (const x of t ? S.tasks.filter((x) => hit(tnoText(x) + x.title) || prevHit(x)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8) : [])
      items.push({
        sec: '事项',
        html: `${ic('todo')}<span>${mark(tnoText(x) + x.title, t)}${x.status === 'closed' ? ' <span class="muted">· 已完成</span>' : ''}${window.AwenTitles?.hitHtml(prevHit(x), t) ?? ''}</span>`,
        hint: '打开',
        run: () => go(`#/t/${encodeURIComponent(x.id)}`, { anim: 'none' }),
      });
    for (const p of S.projects.filter((p) => hit(p.name)).slice(0, t ? 5 : 3))
      items.push({ sec: '项目', html: `${ic(p.chat ? 'chat' : 'folder')}<span>在「${mark(p.name, t)}」里新会话</span>`, run: () => go(`#/new/${encodeURIComponent(p.id)}`) });
    const acts = [{ label: '新会话', kbd: 'N', run: () => go('#/new') }];
    if (canGit) {
      const title = shortTitle(s.title);
      acts.push(
        { label: `提交「${title}」的改动`, run: () => openCommit(s.id) },
        { label: `推送「${title}」的分支`, run: () => gitAction(s.id, 'push') },
        { label: `为「${title}」开 PR`, run: () => openPr(s.id) },
        { label: `把「${title}」合并到本地主分支`, run: () => openMerge(s.id) },
        { label: `把「${title}」提交、合并并推送到主分支`, run: () => openShip(s.id) },
        { label: '查看改动', run: () => (isDesk() ? railOpen('diff') : go(`#/s/${s.id}/diff`)) },
        { label: '浏览文件', run: () => (isDesk() ? railOpen('files') : go(`#/s/${s.id}/files`)) },
      );
    }
    acts.push({ label: '设置', run: () => go('#/settings') });
    for (const a of acts.filter((a) => hit(a.label))) items.push({ sec: '操作', html: `<span>${mark(a.label, t)}</span>`, hint: a.kbd, run: a.run });
    for (const p of files) items.push({ sec: '文件', html: `${ic('read')}<span>${mark(p, t)}</span>`, run: () => openPath(p) });
    sel = Math.min(sel, Math.max(0, items.length - 1));
  };
  const paint = () => {
    let last = '';
    listEl.innerHTML =
      items
        .map((it, i) => {
          const head = it.sec !== last ? `<div class="pal-sec">${it.sec}</div>` : '';
          last = it.sec;
          return `${head}<div class="pal-item${i === sel ? ' sel' : ''}" role="option" aria-selected="${i === sel}" data-i="${i}">${it.html}${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : ''}</div>`;
        })
        .join('') || '<div class="pal-empty muted small">没有找到</div>';
    listEl.querySelector('.pal-item.sel')?.scrollIntoView({ block: 'nearest' });
  };
  const runAt = (i) => {
    const it = items[i];
    if (!it) return;
    d.close();
    it.run();
  };
  q.addEventListener('input', () => {
    sel = 0;
    files = [];
    build();
    paint();
    clearTimeout(timer);
    const t = q.value.trim();
    if (!canGit || !t || machineOf(s.projectId)?.files === false) return;
    timer = setTimeout(async () => {
      const my = ++seq;
      try {
        const r = await request({ t: 'fs', op: 'search', sessionId: s.id, query: t });
        if (my !== seq || !d.open) return;
        files = r.paths.slice(0, 8);
        build();
        paint();
      } catch {}
    }, 160);
  });
  q.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
      paint();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runAt(sel);
    }
  });
  listEl.addEventListener('click', (e) => {
    const it = e.target.closest('.pal-item');
    if (it) runAt(+it.dataset.i);
  });
  d.addEventListener('click', (e) => e.target === d && d.close());
  d.addEventListener('close', () => d.remove());
  build();
  paint();
  d.showModal();
  q.focus();
}

// ---------- 快捷键 ----------
// ⌘K / Ctrl+K 命令面板；J / K 或 Alt+↓ / Alt+↑ 在工人之间切换；N 新会话；/ 聚焦输入框；
// 有“等你”的卡片时，1–4 点对应的选项，E 表示“不用管了”。

document.addEventListener('keydown', (e) => {
  if (!S.token || e.isComposing) return;
  if (e.target.closest?.('.xterm')) return; // 终端里的按键都交给终端（Ctrl+K 等）
  const typing = !!e.target.closest?.('input, textarea, select, [contenteditable="true"]');
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    return openPalette();
  }
  if (document.querySelector('dialog[open]')) return;
  if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && (!typing || !e.target.value)) {
    e.preventDefault();
    return stepWorker(e.key === 'ArrowDown' ? 1 : -1);
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'j' || k === 'k') {
    e.preventDefault();
    return stepWorker(k === 'j' ? 1 : -1);
  }
  if (k === 'n') {
    e.preventDefault();
    return go('#/new');
  }
  if (e.key === '/') {
    const ta = $('#msg') ?? $('#new-text');
    if (ta) {
      e.preventDefault();
      ta.focus();
    }
    return;
  }
  if (/^[1-4]$/.test(e.key) || k === 'e') {
    const card = $('#pending-box:not([hidden]) .pcard') ?? $('.wait .pcard');
    if (!card) return;
    if (k === 'e') card.querySelector('[data-action="pending-dismiss"]')?.click();
    else card.querySelectorAll('[data-action="pending-opt"]')[+e.key - 1]?.click();
  }
});

// ---------- 点击 ----------

const WORK_ACTIONS = {
  ...TERM_ACTIONS,
  palette: () => openPalette(),
  'side-wait': (el, e) => {
    e.preventDefault();
    const scroll = () => $('.wait')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    // 等你的列表在工人页（有总管时首页是聊天）
    const target = S.supervisor ? '#/w' : '#/';
    if (curHash() === target || (target === '#/' && route().name === 'home')) scroll();
    else {
      go(target);
      setTimeout(scroll, 300);
    }
  },
  'rail-open': (el) => railOpen(el.dataset.tab),
  'rail-tab': (el) => railOpen(el.dataset.tab),
  'rail-close': () => railClose(),
  'rail-refresh': () => {
    const s = curSession();
    if (!s) return;
    termLoad(s.id);
    if (isChatSession(s)) return;
    WSD.info.delete(s.id);
    loadDiff(s.id);
    loadGitInfo(s.id);
    const fp = FP.get(s.id);
    if (fp) {
      fp.dirs.clear();
      ensureFiles(s.id);
      if (fp.file?.path) fpOpenFile(s.id, fp.file.path, { quiet: true });
    }
  },
  'files-refresh': () => WORK_ACTIONS['rail-refresh'](),
  'git-commit': (el) => openCommit(sidOf(el)),
  'git-push': (el) => gitAction(sidOf(el), 'push'),
  'git-pr': (el) => openPr(sidOf(el)),
  'git-merge': (el) => openMerge(sidOf(el)),
  'git-ship': (el) => openShip(sidOf(el)),
  'git-delete-branch': (el) => {
    const s = S.sessions.get(sidOf(el));
    const w = s?.workspace;
    if (!w?.branch) return;
    if (!confirm(`删除分支 ${w.branch}？\n上面有 ${w.unmerged ?? 0} 个没合并的提交，删除后很难找回。`)) return;
    gitAction(s.id, 'delete_branch');
  },
  'ft-dir': (el) => {
    const sid = el.closest('[data-files]')?.dataset.files;
    const st = fpState(sid);
    const p = el.dataset.path;
    if (st.open.has(p)) st.open.delete(p);
    else {
      st.open.add(p);
      if (!st.dirs.has(p) || st.dirs.get(p)?.error) return fpLoadDir(sid, p);
    }
    paintFiles(sid);
  },
  'ft-file': (el) => fpOpenFile(el.closest('[data-files]')?.dataset.files, el.dataset.path),
  'open-path': (el, e) => {
    e.preventDefault();
    openPath(el.dataset.path, el);
  },
  'plus-menu': () => plusMenu(),
};

// 行内代码里的路径用键盘也能打开
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches?.('.path-link')) openPath(e.target.dataset.path, e.target);
});

// ============ 推送通知 ============

function urlB64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function enablePush() {
  const status = $('#push-status') ?? {};
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('当前浏览器不支持推送（需要 HTTPS）');
    if ((await Notification.requestPermission()) !== 'granted') throw new Error('你拒绝了通知权限');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api('/api/push/key');
    const sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(key) }));
    await api('/api/push/subscribe', sub.toJSON());
    status.textContent = '网页推送已开启';
    await testPush();
  } catch (err) {
    status.textContent = `网页推送开启失败：${err.message}`;
  }
}

async function testPush() {
  const status = $('#push-status') ?? {};
  try {
    const { result } = await api('/api/push/test', {});
    status.textContent = `测试通知 — 网页推送：${result.webPush}；ntfy：${result.ntfy}${result.app ? `；App：${result.app}` : ''}`;
  } catch (err) {
    status.textContent = `发送失败：${err.message}`;
  }
}

// ============ 总管聊天（首页） ============
// 首页就是和总管的聊天：顶部“还有 N 件等你”，总管的消息里有工人卡片和按钮。
// 手机上总管离线时首页退回工人列表（#/w 一直是工人列表）；电脑上中栏照常显示聊天，带离线提示。

const SUP_OPTION_TTL = 24 * 3600_000; // 总管消息上的按钮 24 小时后过期（服务器也会拒绝）
const NEXT_OPTION_TTL = 7 * 24 * 3600_000; // 建议下一步的按钮

/** 秘书 / 负责 AI 不设时用的（relay 的 SEC.defaultModel / LEAD_DEFAULT_MODEL）；显示时换成型号列表里最新的原始 ID */
// 只接了 ChatGPT / Gemini 的账号，默认是那家的型号（supervisor 信息里的 defaultModel / defaultLead，收到时更新）
let SEC_DEFAULT_MODEL = 'opus';
let LEAD_DEFAULT_MODEL = 'sonnet';
const noteDefaults = () => { SEC_DEFAULT_MODEL = S.supervisor?.defaultModel || 'opus'; LEAD_DEFAULT_MODEL = S.supervisor?.defaultLead || 'sonnet'; };

/**
 * 秘书可以在其他支持对应型号的在线电脑上跑，和当前项目所在的电脑分别选择。
 * 改回默认发 null：undefined 会被 JSON 丢掉，服务器以为没改（以前的下拉选“默认”就改不回去）。
 */
function pickSupRoleModel(title, cur, def, onPick, extra = {}) {
  openModelPicker({
    ...extra,
    ...(cur === 'peer:' ? { curElsewhere: true } : {}),
    title,
    cur: cur ?? '',
    def: { label: mpLabel('', def), sub: '不设就用这个，跟着出新版自动换', dot: def },
    providers: ['claude', 'openai', 'google'],
    fit: (model) => {
      if (model.kind !== 'text') return '不是文字模型';
      if (mpProv(model.id) === 'openai' && !S.machines.some(m => m.online && m.secretaryCodex && model.machines?.includes(m.name))) return '请更新支持该型号的电脑端';
      if (mpProv(model.id) === 'google' && !S.machines.some(m => m.online && m.secretaryGemini && model.machines?.includes(m.name))) return '请更新支持该型号的电脑端';
      return true;
    },
    hint: 'OpenAI 型号由已接入的电脑通过 Codex 运行，Gemini 型号通过 Antigravity CLI 运行。切换后下一轮生效，聊天记录保留。',
    onPick,
  });
}
// 型号列表到了（modelpick.js）：显示的型号名（老设置的别名 → 原始 ID）跟着刷新
document.addEventListener('mp-data', () => {
  updateSessionHeader();
  if ($('#model-text')) updateNewForm();
  lmNewSync();
  for (const el of document.querySelectorAll('#sup-model')) el.textContent = awenPeerModelName(supModelName(S.supervisor?.settings?.model));
  for (const el of document.querySelectorAll('#sup-eff')) el.innerHTML = supEffChip();
  if (route().name === 'settings' && (['model', 'ai', 'routing', 'impact', 'swap'].includes(route().sub) || !route().sub)) renderSettings();
});
function pickLeadModel() {
  return lmPickDefault();
}
/** 秘书 / 负责 AI 的思考强度（设置里、秘书聊天输入框旁的胶囊） */
function pickSupEffort() {
  const st = S.supervisor?.settings;
  openEffortPicker({
    title: 'Awen 的思考强度',
    model: st?.model || SEC_DEFAULT_MODEL,
    cur: st?.effort ?? '',
    onPick: (e) => {
      if (!wsSend({ t: 'set_supervisor', effort: e || null })) return toast('未连接到服务器', 'err');
      toast(`Awen 的思考强度改为${mpEffLabel(e)}，下一轮生效`);
    },
  });
}
function pickLeadEffort() {
  const st = S.supervisor?.settings;
  openEffortPicker({
    title: '事项的默认思考强度',
    model: st?.models?.lead || LEAD_DEFAULT_MODEL,
    cur: st?.leadEffort ?? '',
    onPick: (e) => {
      if (!wsSend({ t: 'set_supervisor', leadEffort: e || null })) return toast('未连接到服务器', 'err');
      toast(`事项的默认思考强度改为${mpEffLabel(e)}，下一轮生效`);
    },
  });
}

/** 首页显示总管聊天吗：有总管，并且（电脑端，或者总管在线） */
function supHome() {
  return !!S.supervisor && (isDesk() || S.supervisor.online);
}

/** 当前页面是总管聊天 */
function isSupView() {
  const r = route();
  return !!S.token && !!S.supervisor && (r.name === 'sup' || r.name === 'home');
}

function supMachineName() {
  const id = S.supervisor?.machineId;
  return S.machines.find((m) => m.id === id)?.name ?? id ?? '';
}

/** 给总管的附件放在总管那台电脑的“普通对话”里（总管自己读不了文件，但可以把路径转给工人） */
function supAttachProject() {
  const id = S.supervisor?.machineId;
  return S.projects.find((p) => p.chat && p.machineId === id)?.id;
}

/** 工人卡片：状态点、标题、项目；点开进会话页 */
function workerCard(id) {
  const s = S.sessions.get(id);
  if (!s) return `<span class="wcard gone role-worker" data-wcard="${esc(id)}"><span class="sdot st-idle"></span><span class="wc-main"><b>这个会话已不在列表里</b></span></span>`;
  const st = sessStatus(s);
  const sys = sysText(s);
  const label = sys ? `⚠ ${sys}` : STATUS_LABEL[st] || (s.archivedAt ? '已归档' : '空闲');
  return `<a class="wcard role-worker" href="#/s/${esc(id)}" data-wcard="${esc(id)}"><span class="sdot st-${st}"></span>
    <span class="wc-main"><b>${esc(shortTitle(s.title))}</b><small><span>${esc(projectLabel(s.projectId))}</span></small></span>
    <span class="wc-st st-${st}">${esc(label)}</span>${ic('right')}</a>`;
}

/** 事项卡片：状态点、标题、现在在等什么 / 在做什么；点开进事项页（事项和它的负责 AI 的聊天），在等你的直接定位到那个问题 */
function taskCard(id) {
  const t = S.tasks.find((x) => x.id === id);
  if (!t) return `<span class="wcard tcard gone" data-tcard="${esc(id)}"><span class="sdot st-idle"></span><span class="wc-main"><b>这个事项已不在列表里</b></span></span>`;
  // 已关闭的（多半是秘书以前回复里附的卡片）：缩成一行灰字，不再像一件待办
  // 有负责 AI 的事项：卡片标“负责 AI”（点开就是和它的聊天），和工人卡片分开
  const role = t.leadId ? ' role-lead' : '';
  if (t.status === 'closed') return `<a class="wcard tcard closed${role}" href="#/t/${esc(t.id)}" data-tcard="${esc(t.id)}"><span class="tc-closed">✓ 已关闭：${tnoHtml(t)}${esc(t.title)}</span></a>`;
  const st = { ...taskState(t), ...(taskAskGist(t) != null ? { text: taskAskGist(t) } : {}) };
  // 在等你回答 / 确认的：点了直接定位到那个问题
  const href = `#/t/${esc(t.id)}${t.status !== 'closed' && (t.awaiting || t.confirm) ? '/ask' : ''}`;
  return `<a class="wcard tcard${role}" href="${href}" data-tcard="${esc(t.id)}"><span class="sdot st-${st.dot}"></span>
    <span class="wc-main"><b>${tnoHtml(t)}${esc(t.title)}</b><small class="${st.warn ? 'warn' : ''}">${t.leadId ? roleTag('lead') : ''}${esc(plainLine(st.text))}</small></span>${ic('right')}</a>`;
}

/** 一段话拆成句子（和 relay 的 sentencesOf 一样）：去掉代码块、小标题、Markdown 符号和系统前缀 */
const ASK_PREFIX = /^\s*(要你确认|等你回答|在等你回答|需要你决定|要你决定|要你看看)\s*[:：]\s*/;
function sentencesOf(text) {
  const flat = String(text ?? '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .split('\n')
    .filter((l) => !/^\s*#{1,6}\s/.test(l)) // 小标题不是要点
    .map((l) => l.replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_~]/g, '').replace(ASK_PREFIX, '').trim())
    .filter(Boolean)
    .join('\n');
  return (flat.match(/[^。！？!?；;\n]+[。！？!?；;]?/g) ?? []).map((x) => x.trim()).filter(Boolean);
}
/** 要你做什么的那句：第一个问句，没有就找“要不要 / 请你 / 你选……”的句子（和 relay 的 askSentence 一样） */
const ASK_CUE = /(要不要|是否|可以吗|行吗|好吗|请你|需要你|你来|你选|选哪|选一|同意|拍板|决定|回复我|告诉我)/;
function askSentence(text) {
  const ss = sentencesOf(text);
  return ss.find((x) => /[？?]$/.test(x)) ?? ss.find((x) => ASK_CUE.test(x));
}
/** 一段话的要点，最多 max 字（电脑客户端的通知也用） */
function gist(text, max = 60) {
  const one = askSentence(text) ?? sentencesOf(text)[0] ?? '';
  return one.length > max ? one.slice(0, max - 1) + '…' : one;
}

/** 事项卡片上那句：在等你的直接说要你做什么（和推送一样）；没在等你就是 null（用平常的状态） */
const CONFIRM_VERB = { commit: '提交', merge: '合并', push: '推送', pr: '开 PR 提交', ship: '合并', deploy: '部署' };
const CONFIRM_EFFECT = {
  commit: '改动先存到它自己的分支，主分支不变',
  merge: '合进本地主分支，还没推送、没上线',
  push: '推送到远端主分支',
  pr: '开一个 PR 等评审，主分支先不动',
  ship: '合进主分支并推送到远端',
  deploy: '按项目的部署方式部署到线上',
};
function taskAskGist(t) {
  if (t.status === 'closed') return null;
  if (t.confirm) {
    const c = t.confirm;
    return `${CONFIRM_VERB[c.action] ?? c.action}${c.brief || '这次的改动'}？${c.impact || CONFIRM_EFFECT[c.action] || ''}`;
  }
  if (t.awaiting) {
    const w = t.awaiting;
    return (w.brief && (askSentence(w.brief) ?? w.brief)) || askSentence(w.text) || `点开看它问了什么：${sentencesOf(w.text)[0] ?? ''}`;
  }
  if (t.leadHold) return '自动推进暂停了，回一句就接着做';
  return null;
}

/** 电脑卡片（秘书提醒里：电脑上的 Awen 要更新 / 更新失败 / 要手动重启）：名字、现在的情况；点开进电脑和设置页（那里有更新 / 重启按钮） */
function machineCard(id) {
  const m = S.machines.find((x) => x.id === id);
  if (!m) return `<span class="wcard mcard gone" data-mcard="${esc(id)}"><span class="sdot st-idle"></span><span class="wc-main"><b>这台电脑已不在列表里</b></span></span>`;
  const st = machineNeedState(m);
  return `<a class="wcard tcard mcard" href="#/settings/m/${encodeURIComponent(m.id)}" data-mcard="${esc(m.id)}"><span class="sdot st-${st.dot}"></span>
    <span class="wc-main"><b>${esc(m.name)}</b><small class="${st.warn ? 'warn' : ''}">${esc(st.text)}</small></span>${ic('right')}</a>`;
}
/** 电脑上的 Awen 现在要不要你处理（和 needsItems 里的 update / update-fail 一样算） */
function machineNeedState(m) {
  const u = m.update;
  if (u && u.phase === 'failed' && !S.updateSeen.has(m.id + ':' + u.at)) return { dot: 'failed', warn: true, text: `更新失败：${u.text || '点开看看'}` };
  if (u && u.phase === 'manual_restart' && !S.updateSeen.has(m.id + ':' + u.at)) return { dot: 'wait', warn: true, text: `要手动重启：${u.text || `在 ${m.name} 上重启 Awen 的 agent`}` };
  if (u && UPDATE_BUSY.includes(u.phase)) return { dot: 'run', text: `正在更新：${u.text || ''}` };
  if (outdatedMachines().includes(m)) return { dot: 'wait', warn: true, text: `落后${m.version?.behind ? ` ${m.version.behind} 个提交` : ''}，点开去更新` };
  if (netBad(m)) return { dot: 'failed', warn: true, text: `${netBadText(m)}，按离线处理（先不在这台电脑上开新事项）` };
  if (m.online && m.disk && m.disk.level !== 'ok') return { dot: m.disk.level === 'critical' ? 'failed' : 'wait', warn: true, text: `${m.disk.level === 'critical' ? '磁盘快写满了，新开的事项排队、自动回收中' : '磁盘空间偏紧'}：${m.disk.text}` };
  const mlv = m.online && m.mem?.level;
  if (mlv === 'critical' || mlv === 'pause') return { dot: mlv === 'critical' ? 'failed' : 'wait', warn: true, text: `内存快耗尽，新开的事项排队、自动关空闲 Unity：可用 ${fmtGB(m.mem.avail)} / 共 ${fmtGB(m.mem.total)}` };
  if (!m.online) return { dot: 'idle', text: '不在线' };
  return { dot: 'done', text: '已是最新' };
}

/** 一行去掉 Markdown 符号（和做标题时一样） */
const plainLine = (l) => String(l ?? '').replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '').replace(/[`*#_~]/g, '').trim();

/** 去掉重复的开头：第一行是后面内容的一截摘要（以前长消息存成“第一行截断… + 全文”），只留后面的全文（和 relay 的 dedupeHead 一样） */
function dedupeHead(full) {
  const text = String(full ?? '').trim();
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.trim());
  if (i < 0) return '';
  let j = i + 1;
  while (j < lines.length && !lines[j].trim()) j++;
  if (j >= lines.length) return text;
  const head = plainLine(lines[i]).replace(/(…|\.\.\.)$/, '').replace(/[\s。.!！?？，,：:；;]+$/, '');
  if ([...head].length >= 4 && plainLine(lines[j]).startsWith(head)) return lines.slice(j).join('\n').trim();
  return text;
}

/** 一条秘书 / 总管消息的完整正文：整条显示一次（像普通对话）。问题卡片、确认卡片只要标题（问题和要确认的事卡片上有） */
function supBody(ev) {
  // 旧的问题卡片、确认卡片：text 里有问题和要确认的事，一样整条显示
  const title = String(ev.title ?? '').trim();
  const text = String(ev.text ?? '').trim();
  if (text) return dedupeHead(text);
  const detail = String(ev.detail ?? '').trim();
  return dedupeHead(detail ? `${title}\n\n${detail}` : title);
}

/** 秘书带按钮问你的事（按钮发给秘书、不是发给工人的）：还没点、没过期、你后来也没回话，就还算“需要你” */
function supQuestionOpen(ev) {
  if (ev.kind !== 'sup_msg' || ev.plan || ev.ask || ev.confirm || !ev.options?.length) return false;
  if (ev.options.some((o) => o.together)) return false; // 一起过规矩（together.js）：是聊天，不算要你处理
  if (ev.firstRun) return false; // 新用户报到时问的两句（firstrun.ts）：是聊天，不算要你处理
  if (ev.quick && ev.quick.state !== 'needs_task' && !ev.options.some((o) => o.next)) return false; // 快速查询：只有“要改东西，开不开事项”、带建议下一步的算要你处理
  if (ev.options.some((o) => o.sessionId || o.sessionIds?.length)) return false; // 发给执行 AI 的按钮：算在那个执行 AI 的待处理里
  if (supChoice(ev.seq) >= 0 || Date.now() - ev.ts > SUP_OPTION_TTL) return false;
  const list = S.events.get(S.supervisor?.id) ?? [];
  return !list.some((e) => e.seq > ev.seq && e.kind === 'user');
}

/** 秘书聊天里每件事项最新的那条提醒（事项 id → seq）：每件事项只有这一条算数，旧的折起来 */
function remindLatest() {
  const list = S.events.get(S.supervisor?.id) ?? [];
  const key = `${list.length}:${list[list.length - 1]?.seq ?? 0}`;
  if (S.remindLatestKey === key) return S.remindLatest;
  const m = new Map();
  for (const e of list) if (e.kind === 'sup_msg' && e.remind) for (const id of e.taskCards ?? []) m.set(id, e.seq);
  S.remindLatestKey = key;
  return (S.remindLatest = m);
}

/** 这条提醒对这件事项还算数吗：事项还在等你（没放着）、这是它最新的提醒、而且说的还是它现在的问题（旧记录没有 asks 就只看是不是最新的） */
function remindLive(ev, id) {
  const t = S.tasks.find((x) => x.id === id);
  if (!t || !taskNeeds(t) || remindLatest().get(id) !== ev.seq) return false;
  return ev.asks?.[id] == null || ev.asks[id] === taskAskSince(t);
}

/** 只提到事项的提醒（单件，或者几件的汇总）：按事项现在的情况画 */
const isTaskRemind = (ev) => ev.kind === 'sup_msg' && ev.remind && (ev.taskCards ?? []).length && !(ev.cards ?? []).length && !(ev.machineCards ?? []).length;

/** 这条提醒为什么不算数了 */
function remindWhy(ev) {
  const ts = ev.taskCards.map((id) => S.tasks.find((x) => x.id === id)).filter(Boolean);
  const latest = ev.taskCards.some((id) => remindLatest().get(id) === ev.seq);
  return !latest ? '已有新的提醒' : ts.some((t) => taskParked(t)) ? '先放着了' : ts.some((t) => taskNeeds(t)) ? '已换了新问题' : '已处理';
}

/** 这条提醒里还挂着的“先放着”的事项（是它最新的提醒、问的还是现在这个问题）：留着卡片和“取消放着” */
function remindParked(ev, id) {
  const t = S.tasks.find((x) => x.id === id);
  if (!t || !taskParked(t) || remindLatest().get(id) !== ev.seq) return false;
  return ev.asks?.[id] == null || ev.asks[id] === taskAskSince(t);
}

/** 还有卡片的提醒里最新的那条（它下面列出“还有几件在等你”） */
function remindNewestSeq() {
  const list = S.events.get(S.supervisor?.id) ?? [];
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i];
    if (isTaskRemind(e) && e.taskCards.some((id) => remindLive(e, id) || remindParked(e, id))) return e.seq;
  }
  return null;
}

const REMIND_TAG = (t) => (t.confirm ? '要你确认' : t.awaiting ? '等你回答' : t.leadHold ? '暂停了' : '在等你');

/**
 * 事项提醒（秘书聊天里唯一的“要你处理”）：还算数的事项一件一张卡片，卡片上写着要你做什么，旁边“先放着”；
 * 先放着的留着卡片（灰一点）和“取消放着”；一件都不算数了（换了新问题、处理完了）：聊天里不再显示，只留一个看不见的占位，
 * 连着的几条由 groupOldReminds 收成一行灰字“之前 N 条提醒已处理”（默认不展开）。
 * 最新那条提醒下面列出别的还在等你的事项（点了直接去），这样不用往上翻也能一眼看出要处理哪几件；总数和“事项”角标一样
 */
function remindHtml(ev) {
  const live = ev.taskCards.filter((id) => remindLive(ev, id));
  const parked = ev.taskCards.filter((id) => remindParked(ev, id));
  if (!live.length && !parked.length) return `<div class="sup-old" data-seq="${ev.seq}" data-remind="1" hidden></div>`;
  // 卡片上已经写着“等你回答 / 要你确认”，头上不再另标“要你处理”（同一张卡两个标签）
  const head = `<div class="sup-who">${ic('mark')}<span>Awen</span><time>${fmtClock(ev.ts)}</time></div>`;
  const title = live.length > 1 ? `<div class="md-body sup-body"><p>${/^你不在时/.test(ev.title ?? '') ? '你不在时，' : ''}有 ${live.length} 件事等你处理</p></div>` : '';
  const row = (id, isParked) => {
    const t = S.tasks.find((x) => x.id === id);
    const btn = t.leadId && taskAskSince(t) != null ? `<button class="rm-park" data-action="task-park" data-id="${esc(t.id)}" data-park="${isParked ? '0' : '1'}">${isParked ? '取消放着' : '先放着'}</button>` : '';
    return `<div class="rm-row${isParked ? ' parked' : ''}${btn ? ' has-btn' : ''}" data-rm="${esc(t.id)}"><span class="rm-tag ${isParked ? 'parked' : t.confirm ? 'confirm' : ''}">${isParked ? '先放着' : REMIND_TAG(t)}</span>${taskCard(t.id)}${btn}</div>`;
  };
  let more = '';
  if (live.length && remindNewestSeq() === ev.seq) {
    const others = S.tasks.filter((t) => taskNeeds(t) && !live.includes(t.id));
    if (others.length) more = `<div class="rm-more">还有 ${others.length} 件在等你：${others.map((t) => `<a href="#/t/${esc(t.id)}${t.awaiting || t.confirm ? '/ask' : ''}">${tnoHtml(t)}${esc(t.title)}</a>`).join('、')}</div>`;
  }
  return `<div class="msg assistant md sup-msg sup-remind" data-seq="${ev.seq}" data-remind="1">${head}${title}<div class="wcards">${live.map((id) => row(id, false)).join('')}${parked.map((id) => row(id, true)).join('')}</div>${more}</div>`;
}

/** 事项提醒跟着事项现在的情况重画（换了新问题、处理完了、先放着了、来了更新的提醒），再把旧的收起来 */
function paintReminds() {
  const evs = S.events.get(S.supervisor?.id) ?? [];
  for (const el of document.querySelectorAll('#timeline [data-remind]')) {
    const msg = evs.find((e) => e.seq === +el.dataset.seq);
    if (!msg) continue;
    const html = remindHtml(msg);
    if (el.__html === html) continue;
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const neu = tmp.firstElementChild;
    neu.__html = html;
    el.replaceWith(neu);
  }
  groupOldReminds();
}

/** 秘书聊天里连着的旧提醒（看不见的占位）：每一串前面放一行“之前 N 条提醒已处理”，点开才列出来（时间、标题、为什么不算了） */
function groupOldReminds() {
  const tl = $('#timeline');
  if (!tl || !$('#sup-chat')) return;
  const evs = S.events.get(S.supervisor?.id) ?? [];
  const keep = new Set();
  const runs = [];
  let run = [];
  for (const el of tl.children) {
    if (el.matches('.sup-old[data-remind]')) run.push(el);
    else if (!el.matches('.sup-old-group') && run.length) runs.push(run), (run = []);
  }
  if (run.length) runs.push(run);
  for (const r of runs) {
    const rows = r.map((el) => evs.find((e) => e.seq === +el.dataset.seq)).filter(Boolean)
      .map((ev) => `<div class="so-row"><time>${fmtClock(ev.ts)}</time><span class="so-text">${esc(ev.title || '')}</span><span class="so-why">${remindWhy(ev)}</span></div>`);
    const html = `<summary>${ic('mark')}<span>之前 ${r.length} 条提醒已处理</span></summary><div class="so-items">${rows.join('')}</div>`;
    const prev = r[0].previousElementSibling;
    let g = prev?.matches('.sup-old-group') ? prev : null;
    if (!g) {
      g = document.createElement('details');
      g.className = 'sup-old-group';
      r[0].before(g);
    }
    if (g.__html !== html) g.innerHTML = g.__html = html;
    keep.add(g);
  }
  for (const g of tl.querySelectorAll('.sup-old-group')) if (!keep.has(g)) g.remove();
}

/** 这条秘书消息现在还要你处理吗（显示“要你处理”） */
function supMsgOpen(ev) {
  if (supQuestionOpen(ev)) return true;
  if ((ev.machineCards ?? []).some((id) => {
    const m = S.machines.find((x) => x.id === id);
    return m && machineNeedState(m).warn;
  })) return true;
  // relay 发的“在等你”提醒：只有某件事项最新的那条、说的还是它现在这个问题，才算（秘书平时回答里提到事项不算）
  if (ev.remind && (ev.taskCards ?? []).some((id) => remindLive(ev, id))) return true;
  const ids = [...(ev.cards ?? []), ...(ev.options ?? []).flatMap((o) => (o.sessionId ? [o.sessionId] : o.sessionIds ?? []))];
  return ids.some((id) => {
    const s = S.sessions.get(id);
    return !!s?.pending && !s.archivedAt && !sysWaiting(s);
  });
}

/** 一条秘书消息：整条正文（Markdown，完整显示一次）+ 工人卡片 + 按钮。以前的计划卡片、问题卡片、确认卡片都按普通消息显示 */
function supMsgHtml(ev, { inTask = false } = {}) {
  if (!inTask && ev.uask && window.AwenChatAsk) return AwenChatAsk.html(ev); // 聊天里的确认卡（chatask.js）
  const pastHtml = !inTask && ev.together && window.AwenTogether?.past(ev); // 答过的收成一行（together.js）
  if (pastHtml) return pastHtml;
  if (!inTask && isTaskRemind(ev)) return remindHtml(ev);
  // 旧版离线时发过的单工人提醒（没有事项 asks），不能让历史消息继续要求用户代答。
  if (!inTask && ev.alert && ev.needsYou && !ev.urgent && !ev.quick && ev.cards?.length === 1 && !ev.taskCards?.length &&
      !ev.options?.length && !ev.machineCards?.length && !ev.confirmId && !ev.ask) {
    const s = S.sessions.get(ev.cards[0]);
    const owner = s && taskOfSession(s.id);
    if (owner?.leadId && !s.pending && /^帮「.*」做个决定$/.test(ev.title ?? ''))
      return `<div class="sup-old" data-seq="${ev.seq}"><a href="#/t/${esc(owner.id)}">这个问题已交给 Awen 处理</a></div>`;
  }
  // relay 发的“在等你”提醒：每件在等什么卡片上有（还是最新的），正文只留开头一句
  // 定时汇报：每个事项那一行下面紧跟它的卡片（不再统一放末尾），正文只留开头一句
  const rows = !inTask && ev.report && ev.reportRows?.length ? ev.reportRows : null;
  const rowIds = new Set((rows ?? []).map((r) => r.taskId).filter(Boolean));
  const body = rows ? ev.title || '' : ev.remind && ev.title && (ev.taskCards?.length || ev.cards?.length) ? ev.title : supBody(ev);
  const tcards0 = (inTask ? (ev.taskCards ?? []).filter((id) => id !== ev.taskId) : ev.taskCards ?? []).filter((id) => !rowIds.has(id));
  // 事项页上不显示别的事项的会话卡片（以前总管把几个事项汇总进一条消息时混进来的）
  const cards0 = inTask ? (ev.cards ?? []).filter((id) => !otherTaskSession(ev.taskId, id)) : ev.cards;
  // 已经没有“工人”了：属于某个事项的会话显示成那个事项的卡片（见 cardmap.js）
  const { tcards, cards } = window.awenCardMap?.cardsAsTasks(tcards0, cards0, { inTask, taskId: ev.taskId, rowIds, ownerOf: (sid) => taskOfSession(sid)?.id }) ?? { tcards: tcards0, cards: cards0 };
  const open = !inTask && supMsgOpen(ev);
  const tag = inTask ? '' : `<span class="sup-flag act"${open ? '' : ' hidden'}>要你处理</span>`;
  const evTask = !inTask && ev.taskId ? S.tasks.find((t) => t.id === ev.taskId) : undefined;
  const taskLink = !inTask && ev.taskId ? `<a class="sup-task" href="#/t/${esc(ev.taskId)}">${tnoHtml(evTask)}${esc(evTask?.title ?? '事项')}</a>` : '';
  const qk = !inTask && ev.quick && window.awenQuick; // 快速查询卡片（quick.js）
  if (qk) qk.settle(ev);
  const supList = qk ? S.events.get(S.supervisor?.id) : null;
  const cw = !inTask && !qk && !rows && !ev.remind && window.AwenWeight; // 聊天分轻重（chatweight.js）
  const bodyHtml = !cw ? `<div class="md-body sup-body">${markdown(body)}</div>` : ev.result ? cw.resultBodyHtml(ev, body, markdown) : `<div class="md-body sup-body">${markdown(body)}</div>`;
  const decide = cw && open;
  const qline = !!(qk && qk.hideBody?.(ev));
  return `<div class="msg assistant md sup-msg${qk ? ' sup-quick' : ''}${decide ? ' sup-decide' : ''}${cw && ev.result ? ' sup-result' : ''}" data-seq="${ev.seq}"${ev.together ? ` data-tg="${ev.seq}"` : ''}${qline ? ' data-no-qa="1"' : ''}><div class="sup-who">${ic('mark')}<span>Awen</span><time>${fmtClock(ev.ts)}</time>${taskLink}${tag}</div>
    ${qk ? qk.head(ev, supList) : ''}${!inTask && ev.together ? window.AwenTogether?.head(ev) ?? '' : ''}
    ${!inTask && ev.replyTo ? window.AwenQuote?.block(ev.replyTo, { time: true }) ?? '' : ''}
    ${body && !(qk && qk.hideBody?.(ev)) ? bodyHtml : ''}
    ${!inTask && ev.askCard ? window.AwenChatAsk?.linkHtml(ev) ?? '' : ''}
    ${awenViaHtml(ev)}
    ${rows ? reportRowsHtml(rows) : ''}
    ${window.awenAccept?.html(ev) ?? ''}
    ${!inTask && ev.decided ? window.AwenMine?.resultHtml(ev) ?? '' : ''}
    ${!inTask && ev.firstRun ? window.AwenOnboard?.html(ev) ?? '' : ''}
    ${!inTask && ev.todoCards?.length ? window.AwenTodo?.cardsHtml(ev) ?? '' : ''}
    ${!inTask && ev.inboxCards?.length ? window.AwenInbox?.cardsHtml(ev) ?? '' : ''}
    ${ev.learned?.length ? window.AwenLearned?.html(ev) ?? '' : ''}
    ${cw && !ev.options?.length && !ev.confirmId ? (ev.cards ?? []).map((sid) => cw.pendOptsHtml(sid, S.sessions.get(sid))).join('') : ''}
    ${tcards.length || cards?.length || ev.machineCards?.length ? `<div class="wcards">${tcards.map(taskCard).join('')}${(cards ?? []).map(workerCard).join('')}${(ev.machineCards ?? []).map(machineCard).join('')}</div>` : ''}
    ${ev.plan || ev.ask || ev.confirm || inTask || (qk && qk.hideOptions(ev, supList)) ? '' : supOptionsHtml(ev)}
    ${ev.watches && !inTask ? watchHtml(ev) : ''}
    ${ev.confirmId && !inTask ? `<div class="sup-cacts" data-confirm="${esc(ev.confirmId)}">${supConfirmActs(ev.confirmId)}</div>` : ''}</div>`;
}

/** 定时汇报的一段一段：每个事项那几行 + 紧跟在下面的事项卡片（点了进事项、和负责 AI 聊） */
function reportRowsHtml(rows) {
  return `<div class="rep-rows">${rows
    .map((r) => `<div class="rep-row"${r.taskId ? ` data-rep="${esc(r.taskId)}"` : ''}>${r.text ? `<div class="md-body sup-body">${markdown(r.text)}</div>` : ''}${r.taskId ? `<div class="wcards">${taskCard(r.taskId)}</div>` : ''}</div>`)
    .join('')}</div>`;
}

/** 秘书请你确认的操作（添加项目、严谨档位拦截的配置/账号/目标调整等）：按钮就在那条消息里，点一下直接执行，也兼容聊天回“同意” */
function supConfirmActs(id) {
  const c = S.supervisor?.confirm;
  if (!c || c.id !== id) return '';
  return `<div class="lead-ask-acts"><button type="button" class="small-btn" data-action="sup-confirm" data-id="${esc(id)}" data-act="approve">同意，执行</button><button type="button" class="small-btn ghost" data-action="sup-confirm" data-id="${esc(id)}" data-act="reject">不用了</button><span class="muted small">也可以在下面直接回“同意”或“不用了”</span></div>`;
}

/**
 * 输入框上面的一行提示（待确认 / 在等你回答）：只在那条消息不在屏幕上时出现，只占一行、不盖住消息；点了滚到那条消息。
 * scroller：滚动的消息区；target：那条消息；pin：提示条
 */
function pinSync(scroller, target, pin) {
  if (!pin) return;
  let show = false;
  if (scroller && target?.isConnected) {
    const a = scroller.getBoundingClientRect();
    const b = target.getBoundingClientRect();
    show = b.bottom < a.top + 24 || b.top > a.bottom - 24; // 整条都不在可见范围里
  }
  if (pin.hidden === !show) return;
  pin.hidden = !show;
}

function pinHtml(id, text) {
  return `<button class="ask-pin" id="${id}" data-action="ask-pin" hidden>${ic('bell')}<span>${esc(text)}</span><b>跳过去</b></button>`;
}

/** 已经点过的按钮：这条消息的哪个（-1 表示还没点） */
function supChoice(seq, watchTask) {
  const list = S.events.get(S.supervisor?.id) ?? [];
  const c = list.find((e) => e.kind === 'sup_choice' && e.of === seq && e.watchTask === watchTask);
  return c ? c.index : -1;
}

/** 这个会话属于 taskId 以外的另一个事项 */
function otherTaskSession(taskId, sid) {
  return S.tasks.some((x) => x.id !== taskId && x.sessionIds.includes(sid));
}

function watchHtml(ev) {
  return `<div data-watch="${ev.seq}">${ev.watches.map(w => watchRow(ev, w)).join('')}</div>`;
}

function watchRow(ev, w) {
  const chosen = supChoice(ev.seq, w.taskId);
  const wrap = body => `<div class="sup-opts" data-watch-task="${esc(w.taskId)}">${body}</div>`;
  const title = ev.watches.length > 1 ? (S.tasks.find(t => t.id === w.taskId)?.title || '') + ' · ' : '';
  if (w.failed) return wrap(`<span class="muted small">${esc(title + w.line)}</span>`);
  if (chosen === 1 || Date.now() >= w.at) return '';
  const active = (S.todoMeta?.wakes ?? []).some(x => x.kind === 'watch' && x.taskId === w.taskId &&
    (w.wakeId ? x.id === w.wakeId : x.at === w.at));
  if (w.wakeId || chosen === 0) {
    if (!active || (w.wakeId && chosen === 0)) return '';
    if (!w.wakeId) return wrap('<a class="muted small" href="#/settings/wakes">已安排复查 ›</a>');
  }
  const btn = (i, label) => `<button class="small-btn${w.wakeId || i ? ' ghost' : ''}" data-action="sup-opt" data-seq="${ev.seq}" data-i="${i}">${label}</button>`;
  return wrap(`<span class="muted small">${esc(title + w.line)}</span>` +
    (w.wakeId ? btn(0, '不用盯了') : btn(0, '定时复查') + btn(1, '不用')));
}

function paintWatches() {
  const events = S.events.get(S.supervisor?.id) ?? [];
  for (const el of document.querySelectorAll('#timeline [data-watch]')) {
    const msg = events.find(e => e.seq === +el.dataset.watch);
    if (msg?.watches) el.outerHTML = watchHtml(msg);
  }
}

function supOptionsHtml(ev, inTask = false) {
  if (!ev.options?.length) return '';
  const chosen = supChoice(ev.seq);
  // 建议下一步的按钮也是 7 天（结果卡片可能过几天才回来看）
  const old = Date.now() - ev.ts > (ev.options.some((o) => o.next) ? NEXT_OPTION_TTL : SUP_OPTION_TTL);
  let anyExpired = false;
  const html = ev.options
    .map((o, i) => {
      // 事项页上不显示发给别的事项的会话的按钮（下标不变，点按钮仍按原来的序号）
      if (inTask && o.sessionId && otherTaskSession(ev.taskId, o.sessionId)) return '';
      const to = o.sessionId ? S.sessions.get(o.sessionId) : null;
      const many = o.sessionIds?.length ? o.sessionIds : null;
      const wakePast = !!(o.wake?.at && Date.now() >= o.wake.at);
      const expired =
        chosen < 0 &&
        (old || wakePast || (o.sessionId && to?.pending?.since !== o.pendingSince) || (many && !many.some((sid, k) => S.sessions.get(sid)?.pending?.since === o.pendingSinces?.[k])));
      if (expired) anyExpired = true;
      const tip = expired
        ? '已过期'
        : many
          ? `把“${o.label}”作为你的回复发给这 ${many.length} 个事项`
          : o.wake
            ? `确认设为用户定时：${o.wake.when} · ${o.wake.note}`
            : o.quick && window.awenQuick
            ? window.awenQuick.tip(o)
            : o.next
            ? o.next.act === 'open' ? `开一个事项去做：${o.next.goal ?? ''}（带上原来的结果）` : '不做，收起这些按钮'
            : o.sessionId
              ? `把“${o.label}”作为你的回复发给「${shortTitle(to?.title ?? '事项')}」`
              : '作为你的消息发给 Awen';
      if (o.href && /^#\//.test(o.href)) return `<a class="small-btn${i === 0 ? '' : ' ghost'}" href="${esc(o.href)}">${esc(AwenCardMd.plain(o.label))}</a>`; // 系统通知里的链接按钮（跨账号授权后“用它开个事项”）
      return `<button class="small-btn${i === 0 && !['undo', 'gap'].includes(o.together?.act) ? '' : ' ghost'}${chosen === i ? ' chosen' : ''}" data-action="sup-opt" data-seq="${ev.seq}" data-i="${i}"
        title="${esc(tip)}"${chosen >= 0 || expired ? ' disabled' : ''}>${chosen === i ? ic('ok') : ''}${esc(AwenCardMd.plain(o.label))}</button>`;
    })
    .join('');
  if (!html) return '';
  const wakeOpts = ev.options.filter((o) => o.wake);
  const wakePrev = wakeOpts.length
    ? `<div class="sup-wake-prev">${wakeOpts
        .map((o) => `<div><b>${wakeOpts.length > 1 ? esc(AwenCardMd.plain(o.label)) + '：' : '将设定时：'}</b><span>${esc(o.wake.when)}</span> · ${esc(o.wake.note)}</div>`)
        .join('')}</div>`
    : '';
  return `${wakePrev}<div class="sup-opts" data-opts="${ev.seq}">${html}${anyExpired ? '<span class="muted small sup-expired">已过期，打开会话处理</span>' : ''}</div>`;
}

/** 你发给总管的一条消息（带附件缩略图）；总管聊天和事项页共用 */
function supUserHtml(ev) {
  const i = ev.text.indexOf(ATT_MARK);
  const body = i < 0 ? ev.text : ev.text.slice(0, i);
  const atts = i < 0 ? '' : userAttachments(ev.text.slice(i));
  // 交互稿的标注意见：画成带元素缩略图的卡片
  const vo = window.AwenVoice?.userHtml(ev, body, window.AwenQuote?.block(ev.replyTo) ?? ''); // 语音消息：语音气泡 + 转出来的文字（voice.js）
  if (vo) return vo;
  const notes = artifactImplHtml(body) ?? artifactNotesHtml(body);
  return `<div class="msg user${atts ? ' has-atts' : ''}">${window.AwenQuote?.block(ev.replyTo) ?? ''}${ev.todo ? window.AwenTodo?.refHtml(ev.todo) ?? '' : ''}${ev.inbox ? window.AwenInbox?.refHtml(ev.inbox) ?? '' : ''}${atts}${notes ?? esc(body)}<div class="msg-time">${fmtClock(ev.ts)}</div></div>`;
}

function renderSupEvent(tl, ev) {
  const add = (html) => tl.insertAdjacentHTML('beforeend', html);
  const last = [...tl.children].reverse().find((x) => x.id !== 'working');
  if (ev.kind === 'notice') {
    // 系统消息（电脑不在线、这一轮出错……）收成一行“系统消息 N 条”，点开才看
    const item = `<div class="sys-item">${ic('alert')}<span>${esc(ev.text)}</span><time>${fmtClock(ev.ts)}</time></div>`;
    if (last?.classList.contains('sys-group')) {
      last.querySelector('.sys-items').insertAdjacentHTML('beforeend', item);
      const n = last.querySelectorAll('.sys-item').length;
      last.querySelector('.sys-n').textContent = `系统消息 ${n} 条`;
      last.querySelector('.sys-last').textContent = ev.text;
      return;
    }
    return add(`<details class="sys-group"><summary>${ic('alert')}<span class="sys-n">系统消息 1 条</span><span class="sys-last">${esc(ev.text)}</span></summary><div class="sys-items">${item}</div></details>`);
  }
  // 系统动作的回执：一行灰字，连着的并成一行（chatweight.js）
  if (window.AwenWeight?.isSysAct(ev)) {
    if (last?.classList.contains('cw-sys') && ev.ts - (last.__ts ?? 0) < 5 * 60_000) return void window.AwenWeight.appendSysAct(last, ev);
    add(window.AwenWeight.sysActHtml(ev, fmtClock(ev.ts)));
    tl.lastElementChild.__ts = ev.ts;
    return;
  }
  if (ev.kind === 'quick_back') return void window.awenQuick?.settle(ev); // 查询结果交给了 Awen（不显示）：“正在查”那行改成“查过了”（quick.js）
  switch (ev.kind) {
    case 'user':
      return add(supUserHtml(ev));
    case 'sup_msg':
      add(awenSupRead.before(ev) + supMsgHtml(ev));
      window.awenQuick?.mergeTail?.(tl);
      if (ev.together) window.AwenTogether?.repaint();
      return;
    case 'uask_done':
      return void window.AwenChatAsk?.paint();
    case 'sup_ack':
      return void (ev.echo && add(AwenEcho.mention(ev))); // 事项页说的话有回音了（pageecho.js）
    case 'sup_choice': {
      if (ev.watchTask) return paintWatches();
      if (ev.said) window.AwenTogether?.repaint();
      // 按钮点过了：那条消息的按钮变成已选
      const box = tl.querySelector(`[data-opts="${ev.of}"]`);
      const msg = (S.events.get(S.supervisor?.id) ?? []).find((e) => e.seq === ev.of);
      if (box && msg) box.outerHTML = supOptionsHtml(msg);
      const m = msg && tl.querySelector(`:scope > .sup-msg[data-seq="${ev.of}"]`);
      if (m) m.classList.toggle('sup-decide', supMsgOpen(msg)), m.querySelector('.sup-flag')?.toggleAttribute('hidden', !supMsgOpen(msg));
      return;
    }
  }
}

/** 时间线末尾的“总管在想…” */
function supWorking() {
  const tl = $('#timeline');
  if (!tl || !isSupView()) return;
  let w = tl.querySelector('#working');
  if (!(S.supervisor?.replyingUser ?? S.supervisor?.running)) return void w?.remove();
  if (!w) {
    const stick = isNearBottom(tl);
    tl.insertAdjacentHTML('beforeend', `<div id="working" class="working" role="status"><span class="working-mark" aria-hidden="true">✻</span><span class="working-text">Awen 在想…</span></div>`);
    if (stick) tl.scrollTop = tl.scrollHeight;
  } else if (w !== tl.lastElementChild) tl.append(w);
}

function supEmpty() {
  return `<div class="sup-empty">
    <div class="sup-empty-mark">${ic('mark')}</div>
    <p><b>我是 Awen。</b>告诉我要做什么，我会在对应项目开一个事项。你可以点进事项跟我单线深聊这件事，退回这里后我会在后台继续推进。</p>
    <p class="muted small">可以这样说：</p>
    <div class="sup-try">
      <button class="chip" data-action="sup-try">今天还有啥没弄完？</button>
      <button class="chip" data-action="sup-try">开个事项：把……改一下</button>
      <button class="chip" data-action="sup-try">告诉「某个事项」：……</button>
      <button class="chip" data-action="sup-try">上午那个登录的事后来怎么样了？</button>
    </div>${noMachineCard()}</div>`;
}

/** 追加总管聊天的事件 */
function supAppend(events, initial = false, reopen = false) {
  const tl = $('#timeline');
  if (!tl) return;
  tl.querySelector('.tl-loading')?.remove();
  const list = S.events.get(S.supervisor?.id) ?? [];
  const shown = list.filter((e) => ['user', 'sup_msg', 'notice'].includes(e.kind));
  const empty = tl.querySelector('.sup-empty');
  if (shown.length && empty) empty.remove();
  else if (!shown.length && !empty && list.loaded !== false) tl.insertAdjacentHTML('afterbegin', supEmpty());
  const btn = tl.querySelector('.load-earlier');
  if (list.more && !btn) tl.insertAdjacentHTML('afterbegin', '<button class="load-earlier" data-action="sup-earlier">显示更早的消息</button>');
  else if (!list.more && btn) btn.remove();
  const nearBottom = initial || isNearBottom(tl);
  tl.querySelector('#working')?.remove();
  for (const ev of events) {
    const prev = tl.lastElementChild;
    renderSupEvent(tl, ev);
    window.AwenQuote?.stamp(tl, prev, ev); // 气泡标上编号，能长按 / 悬停引用（quote.js）
  }
  paintReminds();
  window.AwenChatAsk?.paint();
  supWorking();
  if (nearBottom) tl.scrollTop = tl.scrollHeight;
  if (route().source) AwenAskTab.showSource(tl, list, route().source), awenSupRead.afterAppend(false, true);
  else awenSupRead.afterAppend(reopen); // 有没读的先滚到第一条没读的，看到了才算读；打开前没读的插“以下为新消息”
}

async function supEarlier(btn) {
  const id = S.supervisor?.id;
  const list = S.events.get(id);
  if (!list?.length) return;
  btn.disabled = true;
  try {
    const { events, more } = await request({ t: 'history', sessionId: id, beforeSeq: list[0].seq, limit: 200 });
    const have = new Set(list.map((e) => e.seq));
    list.unshift(...events.filter((e) => !have.has(e.seq)));
    list.sort((a, b) => a.seq - b.seq);
    list.more = more;
    const tl = $('#timeline');
    if (!tl || !isSupView()) return;
    const fromBottom = tl.scrollHeight - tl.scrollTop;
    tl.innerHTML = '';
    supAppend(list, false);
    tl.scrollTop = tl.scrollHeight - fromBottom;
  } catch (err) {
    toast(err.message, 'err');
    btn.disabled = false;
  }
}

/** 顶栏、“还有 N 件等你”、离线提示、工人卡片的状态：不重画时间线 */
function supChrome() {
  if (!isSupView() || !$('#sup-chat')) return;
  const sup = S.supervisor;
  const none = !S.machines.length; // 一台电脑都没接（新账号）
  const modelDown = !sup.online && S.machines.some(m => m.online && m.supervisor);
  const sub = modelDown && !sup.outdated ? 'Awen 模型暂不可用' : sup.outdated ? `${supMachineName()} 上的 Awen 要更新` : !sup.online ? (none ? '还没有接入电脑' : `${supMachineName() || '能跑 Awen 的电脑'} 不在线`) : (sup.replyingUser ?? sup.running) ? (awenPeerSub(sup) ? `正在回复…（${awenPeerSub(sup)}）` : '正在回复…') : awenPeerSub(sup) ? awenPeerSub(sup) : sup.fallbackModel ? `首选模型暂不可用，暂用 ${sup.fallbackModel}` : '';
  for (const el of document.querySelectorAll('.sup-sub')) {
    el.textContent = sub;
    el.classList.toggle('off', !sup.online);
  }
  curMachineSync();
  // 要你处理的事不在顶上单独提示（以前的铃铛条已经去掉）：relay 在秘书聊天里提醒，附可点的卡片
  const off = $('#sup-off');
  const switchBox = $('#sw-secretary');
  if (switchBox) {
    switchBox.innerHTML = swCard(sup,'secretary');
    switchBox.hidden = !switchBox.innerHTML;
  }
  // 新用户报到时聊天里已经有“把电脑接进来”卡片（onboard.js）：不再重复提示没接电脑
  off.hidden = sup.online || !!sup.switchWait || (none && (S.events.get(S.supervisor?.id) ?? []).some((e) => e.firstRun?.pair));
  off.innerHTML = sup.online
    ? ''
    : none
      ? `${ic('alert')}<span>还没有接入电脑：Awen 和事项都在你自己的电脑上运行，先装好 Awen 电脑端。</span><a class="link small" href="#/settings/add">去添加电脑</a>`
    : sup.outdated
      ? `${ic('alert')}<span>${esc(supMachineName())} 上的 Awen 电脑端是旧版，Awen 跑不起来（开事项、转话给事项都要新版）。更新后 Awen 就能回复你。</span><a class="link small" href="${S.supervisor?.machineId ? `#/settings/m/${encodeURIComponent(S.supervisor.machineId)}` : '#/settings/pcs'}">去更新</a>`
    : modelDown
      ? `${ic('alert')}<span>暂时没有能运行 Awen 模型的电脑。请检查额度、登录状态或电脑端版本。</span><a class="link small" href="#/settings/routing">换模型</a>`
      : `${ic('alert')}<span>Awen 所在的电脑（${esc(supMachineName() || '未指定')}）不在线：等你的事和推送照常，会话列表里能看到全部会话。</span><a class="link small" href="#/w">会话列表</a>`;
  // 秘书空状态里的“去装电脑端”卡片：接好电脑就收起
  for (const el of document.querySelectorAll('.nm-card')) el.hidden = !none;
  for (const el of document.querySelectorAll('#timeline [data-wcard]')) {
    const html = workerCard(el.dataset.wcard);
    if (el.outerHTML !== html) el.outerHTML = html;
  }
  // 事项卡片跟着事项现在的情况变（回答过了、换了问题、关了）；电脑卡片跟着电脑现在的情况变（更新了、重启了）
  for (const el of document.querySelectorAll('#timeline [data-tcard]:not([data-mcard])')) {
    const html = taskCard(el.dataset.tcard);
    if (el.outerHTML !== html) el.outerHTML = html;
  }
  for (const el of document.querySelectorAll('#timeline [data-mcard]')) {
    const html = machineCard(el.dataset.mcard);
    if (el.outerHTML !== html) el.outerHTML = html;
  }
  const evs = S.events.get(sup.id) ?? [];
  for (const el of document.querySelectorAll('#timeline [data-opts]')) {
    const msg = evs.find((e) => e.seq === +el.dataset.opts);
    if (msg && el.isConnected) el.outerHTML = supOptionsHtml(msg);
  }
  paintReminds();
  window.AwenChatAsk?.paint();
  boardPaint();
  // “要你处理”跟着现在的情况变（按钮点了、工人被回复了）
  for (const el of document.querySelectorAll('#timeline .sup-msg[data-seq] .sup-flag')) {
    const msg = evs.find((e) => e.seq === +el.closest('.sup-msg').dataset.seq);
    if (msg) el.hidden = !supMsgOpen(msg);
    if (msg && window.AwenWeight) el.closest('.sup-msg').classList.toggle('sup-decide', !el.hidden);
  }
  for (const el of document.querySelectorAll('#timeline .cw-popts[data-psid]')) {
    const html = window.AwenWeight.pendOptsHtml(el.dataset.psid, S.sessions.get(el.dataset.psid));
    if (el.outerHTML !== html) el.outerHTML = html;
  }
  // 秘书请你确认的动电脑操作：按钮在那条消息里；那条不在屏幕上时，输入框上面一行提示
  for (const el of document.querySelectorAll('#timeline .sup-cacts')) {
    const html = supConfirmActs(el.dataset.confirm);
    if (el.__html !== html) el.innerHTML = el.__html = html;
  }
  const pin = $('#sup-pin');
  if (pin) {
    const c = sup.confirm;
    pin.querySelector('span').textContent = c ? `要你确认：${c.label}` : '';
    if (!c) pin.hidden = true;
    else pinSync($('#timeline'), supConfirmMsgEl(), pin);
  }
  $('#sup-model').textContent = awenPeerModelName(supModelName(sup.settings?.model));
  window.AwenQuota?.sync(); // 额度圆环跟着 Awen 的型号走（quota.js）
  if ($('#sup-eff')) $('#sup-eff').innerHTML = supEffChip();
  supProjSync();
  supWorking();
  updateSendState();
}

// ============ 秘书聊天顶上的事项看板（分组、一句人话、上次看之后的变化；纯逻辑在 board.js） ============
// 钉在秘书聊天最上面（不随聊天滚动），跟着事项 / 工人状态原地刷新，不往聊天里发消息（取代以前定时发的“事项进展”汇总）。
// “上次看”存在这台设备本地：每个事项看过时的签名；签名变了（新增 / 换组 / 现状更新 / 换了问题）就标“新”。
// 平时折叠成顶上薄薄的一条（各组数字 + 有几件变化），点了才展开。
// 看过 = 在展开的看板里展开着它那一组、或者进了这个事项；“新”在这次停留期间保留，下次打开秘书聊天时消失。
const BOARD_SEEN_KEY = 'errand.board.seen';
/** 看板展开 / 各组展开：只记在这次打开的页面里（每次打开网页默认整个看板折叠成一条） */
S.boardUi = { open: false, groups: {} };
/** 这次停留期间标“新”的事项（进秘书聊天时清空重算） */
S.boardFresh = null;
const boardGroupOpen = (g) => S.boardUi.groups[g.key] ?? g.open;
/** 折叠条上各组的简称（等你回答单独用醒目的小标签） */
const BOARD_SHORT = { stopped: '已停', running: '在干活', waiting: '在等', observing: '观察', done: '待关' };
const boardHhmm = (at) => new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

/** 看板上一件的文字：line 那一句（现在到哪 / 下一步 / 在等谁），full 点开看的全文 */
function boardText(t, g, stuck) {
  const cut = (x) => AwenBoard.gist(x);
  if (g === 'ask') {
    const st = taskState(t);
    return { line: cut(st.text).text, full: st.text };
  }
  if (g === 'stopped' && !t.board) return { line: cut(stuck).text, full: t.statusText ? `${stuck}\n\n现状：${t.statusText}` : stuck };
  // 观察中：“观察中 · 还剩N天 · 复发M次”，点开看结果和要观察什么
  if (taskWatching(t) && (!t.board || g === 'observing')) {
    const x = watchLabel(t.watch);
    return { line: x, full: [x, t.watch.result, t.watch.signals ? `观察：${t.watch.signals}` : ''].filter(Boolean).join('\n') };
  }
  // relay 算的状态（依据）：已停 / 在干活 / 在等条件；写的现状放进全文
  if (t.board) {
    const why = AwenBoard.stateLine(t.board, Date.now(), boardHhmm);
    return { line: why, full: t.statusText ? `${why}\n\n现状：${t.statusText}` : why };
  }
  if (taskParked(t)) {
    const x = leadTaskState(t).text;
    return { line: cut(x).text, full: x };
  }
  const x = t.statusText?.trim() || taskState(t).text;
  return { line: cut(x).text, full: x };
}

/** 看板上的全部事项（没关闭的），按组排好；同组里最近有动静的在前 */
function boardItems() {
  const out = [];
  for (const t of S.tasks) {
    if (t.status === 'closed') continue;
    // 状态由 relay 按工人事件实时算（t.board）；旧 relay 没给时退回按网页上的情况猜
    const needs = !t.board && taskNeeds(t);
    const stuck = '';
    const g = t.board ? AwenBoard.groupOf(t.board) : AwenBoard.group({ closed: false, needs, stuck: !!stuck });
    if (!g) continue;
    const tx = boardText(t, g, stuck);
    out.push({ id: t.id, t, g, sig: AwenBoard.sig(t, g), line: tx.line, full: String(tx.full ?? '').trim() });
  }
  const at = (x) => Math.max(x.t.updatedAt ?? 0, x.t.statusAt ?? 0);
  return out.sort((a, b) => at(b) - at(a));
}

/** 记下看过的事项 */
function boardMark(items, ids) {
  if (!ids.length) return;
  const seen = AwenBoard.load(storage.get(BOARD_SEEN_KEY));
  const next = JSON.stringify(AwenBoard.mark(seen ?? AwenBoard.baseline(items), items, ids));
  if (next === storage.get(BOARD_SEEN_KEY)) return;
  storage.set(BOARD_SEEN_KEY, next);
  scheduleShell(); // 左栏的“新结果”跟着变
}
// 分栏（iframe）里看过的事项：外面的左栏也跟着变
window.addEventListener('storage', (e) => e.key === BOARD_SEEN_KEY && scheduleShell());

/** 进了某个事项：它在看板上就算看过了 */
function boardSeeTask(id) {
  const items = boardItems();
  if (items.some((x) => x.id === id)) boardMark(items, [id]);
}

/** 看板上每项前面的项目名（同一个仓库算一个项目，projside.js）；只有一个项目时不写 */
function boardProjHtml(t) {
  const names = new Set(S.tasks.filter((x) => x.status !== 'closed').map((x) => AwenProj.groupOfTask(x, S.sessions, S.projects).name));
  if (names.size < 2) return '';
  const g = AwenProj.groupOfTask(t, S.sessions, S.projects);
  return g.key === AwenProj.OTHER.key ? '' : `<span class="board-proj">${esc(g.name)}</span>`;
}

function boardRowHtml(x) {
  // 首页红点减法（homecalm.js）：不标“新”，不写状态字（列的都是在跑的）
  return `<a class="brow t-${x.g}" href="#/t/${esc(x.id)}">
    <span class="brow-main"><span class="brow-top">${tnoHtml(x.t)}${boardProjHtml(x.t)}<b class="brow-t">${esc(x.t.title)}</b>${window.AwenDelegates?.tag(x.t) ?? ''}</span>${x.line ? `<span class="brow-line">${esc(x.line)}</span>` : ''}</span>
    <span class="brow-go">${ic('right')}</span></a>`;
}

/** 画聊天上方的进度条（秘书聊天里每次数据变了都会叫；内容没变就不动 DOM）。
 *  首页红点减法（方案 A，homecalm.js）：只剩一行“N 件在跑”，没有在跑的整条隐身；点开是在跑的那几件 */
function boardPaint() {
  const el = $('#board');
  if (!el) return;
  const html = AwenCalm.html(boardItems().filter((x) => x.t.board || AwenQuiet.of(x.t) === 'run'), S.boardUi.open, boardRowHtml);
  el.hidden = !html;
  el.classList.add('calm');
  el.classList.toggle('open', !!html && S.boardUi.open);
  AwenCalm.paint(el, html); // 原地更新：不重放淡入、不丢滚动和悬停
}
// “都停了 N 分钟没动静”跟着时间变：秘书聊天开着时每分钟看一次
setInterval(() => {
  if (!isSupView()) return;
  boardPaint();
  paintWatches();
}, 60_000);

const BOARD_ACTIONS = {
  'board-toggle': (el, e) => {
    e.preventDefault();
    S.boardUi.open = !S.boardUi.open;
    boardPaint();
  },
  // 点折叠条上的某一类（“在等 3”）：展开看板、只展开这一组，列出是哪几件、各自在等什么；再点同一类收起
  'board-only': (el, e) => {
    e.preventDefault();
    e.stopPropagation();
    const key = el.dataset.g;
    const only = S.boardUi.open && boardGroupOpen(AwenBoard.GROUPS.find((x) => x.key === key)) && AwenBoard.GROUPS.every((x) => x.key === key || !boardGroupOpen(x));
    if (only) S.boardUi.open = false;
    else {
      S.boardUi.open = true;
      for (const g of AwenBoard.GROUPS) S.boardUi.groups[g.key] = g.key === key;
    }
    boardPaint();
  },
  'board-group': (el, e) => {
    e.preventDefault();
    const g = AwenBoard.GROUPS.find((x) => x.key === el.dataset.g);
    if (!g) return;
    S.boardUi.groups[g.key] = !boardGroupOpen(g);
    boardPaint();
  },
};

/** 次要入口：全部会话（工人）、新会话、电脑和设置、长期记忆 */
function mainMore() {
  const loose = [...S.sessions.values()].filter((s) => !s.archivedAt).length;
  const n = needsCount();
  sheet('', [
    { label: '待你处理', sub: n ? `${n} 件` : '没有要你处理的事', fn: () => go('#/needs') },
    { label: '全部会话', sub: loose ? `${loose} 个会话，按电脑和项目列出` : '按电脑和项目列出', fn: () => go('#/w') },
    { label: '新会话', sub: '直接在某个项目里开一个会话', fn: () => go('#/new') },
    { label: '设置', sub: '电脑、通知、模型、记忆', fn: () => go('#/settings') },
  ], '关闭');
}

/** 秘书聊天里正在等你确认的那条消息 */
function supConfirmMsgEl() {
  const id = S.supervisor?.confirm?.id;
  return id ? $(`#timeline .sup-cacts[data-confirm="${CSS.escape(id)}"]`)?.closest('.sup-msg') : null;
}

// 只读历史片段与实时列表分开，避免跨很长时间跳转时加载中间全部消息或误改已读位置。
function openChatSearch() {
  const tl = $('#timeline');
  const sessionId = S.supervisor.id;
  const d = document.createElement('dialog');
  d.className = 'chat-search';
  d.setAttribute('aria-label', '搜索聊天记录');
  d.innerHTML = `<div class="pal-q">${ic('search')}<input type="search" maxlength="120" placeholder="搜索聊天记录" aria-label="关键词" autofocus><button class="ghost">取消</button></div>
    <div class="search-list"></div>
    <div class="search-context" hidden>
      <div class="pal-q"><button class="ghost">${ic('back')}搜索结果</button><b>聊天记录</b></div>
      <div class="timeline"></div>
      <div class="search-foot"><button>${ic('down')}回到底部</button></div>
    </div>`;
  $('#sup-chat').append(d);
  const input = $('input', d), list = $('.search-list', d), context = $('.search-context', d);
  const bar = input.parentElement, history = $('.timeline', context);
  const hint = text => `<div class="pal-empty muted small" role="status">${esc(text)}</div>`;
  let timer, revision = 0, contextRevision = 0, scroll = 0;
  const marked = text => {
    const words = input.value.trim().split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return String(text ?? '').split(new RegExp('(' + words.join('|') + ')', 'ig'))
      .map((part, i) => i % 2 ? `<mark>${esc(part)}</mark>` : esc(part)).join('');
  };
  async function search(before) {
    const rev = ++revision;
    const status = document.createElement('div');
    status.innerHTML = hint('搜索中…');
    list.append(status);
    try {
      const page = await api('/api/chat/search', { query: input.value.trim(), before });
      if (rev !== revision || !d.open) return;
      status.remove();
      if (!page.lines.length) return list.insertAdjacentHTML('beforeend', hint(before ? '没有更早的结果了' : '没有找到相关消息'));
      for (const line of page.lines) {
        const row = document.createElement('button');
        row.className = 'search-hit';
        row.innerHTML = `<small>${line.from} · ${fmtClock(Number(line.time))}</small><span>${marked(line.text)}</span>`;
        row.onclick = () => showContext(line.seq);
        list.append(row);
      }
      if (page.before) {
        const more = document.createElement('button');
        more.className = 'load-earlier';
        more.textContent = '显示更早的结果';
        more.onclick = () => { more.remove(); search(page.before); };
        list.append(more);
      }
    } catch (err) { status.innerHTML = hint(err.message); }
  }
  async function showContext(seq) {
    scroll = list.scrollTop;
    list.hidden = bar.hidden = true;
    context.hidden = false;
    history.innerHTML = hint('加载中…');
    const rev = ++contextRevision;
    try {
      const { events } = await request({ t: 'history', sessionId, beforeSeq: seq + 21, limit: 60 }, 15000);
      if (rev !== contextRevision || !d.open) return;
      history.innerHTML = events.filter(e => ['user', 'sup_msg'].includes(e.kind)).map(e =>
        `<div class="msg ${e.kind === 'user' ? 'user' : 'assistant'}${e.seq === seq ? ' search-target' : ''}" data-seq="${e.seq}">${e.seq === seq ? marked(e.text) : esc(e.text)}<div class="msg-time">${fmtClock(e.ts)}</div></div>`).join('');
      const target = $('.search-target', history);
      if (!target) history.innerHTML = hint('找不到这条消息了');
      else ($('mark', target) || target).scrollIntoView({ block: 'center' });
    } catch (err) { if (rev === contextRevision) history.innerHTML = hint(err.message); }
  }
  function back() {
    contextRevision++;
    context.hidden = true;
    list.hidden = bar.hidden = false;
    list.scrollTop = scroll;
  }
  $('button', bar).onclick = () => d.close();
  $('button', context).onclick = back;
  $('.search-foot button', d).onclick = () => { d.close(); returnToBottom(tl); };
  d.oncancel = e => { if (!context.hidden) { e.preventDefault(); back(); } };
  d.onclose = () => { clearTimeout(timer); d.remove(); };
  input.oncompositionend = () => input.oninput({});
  input.oninput = e => {
    clearTimeout(timer);
    revision++;
    list.replaceChildren();
    if (!e.isComposing && input.value.trim()) timer = setTimeout(search, 220);
  };
  d.showModal();
}

function renderSup() {
  const sup = S.supervisor;
  // 同一页面再画一次（列表数据变了）：只更新顶栏和卡片，不打断输入和滚动
  if (S.sameView && $('#sup-chat')) return supChrome();
  const list = S.events.get(sup.id);
  S.boardFresh = null; // 新进秘书聊天：重新和上次看的比
  view.innerHTML = `
    <div class="session sup-chat" id="sup-chat">
      <header class="bar main-bar">
        ${AwenDrawer.btn()}${isDesk() ? '' : curMachineBar()}
        <div class="title sup-title wide-only"><span class="sup-mark">${ic('mark')}</span><span>Awen<small class="sup-sub"></small></span></div>
        <button class="icon-btn" data-action="chat-search" aria-label="搜索聊天记录" title="搜索聊天记录">${ic('search')}</button>
        <button class="icon-btn narrow-only" data-action="settings" aria-label="设置">${ic('settings')}</button>
        <button class="icon-btn narrow-only" data-action="main-more" aria-label="更多：全部会话、设置">${ic('more')}</button>
      </header>
      ${window.AwenAskTab ? AwenAskTab.seg('chat', needsCount()) : ''}
      ${isDesk() ? curMachineBar() : ''}
      <div class="sup-substrip narrow-only"><small class="sup-sub"></small></div>
      <div class="muted small" style="padding:3px 14px" id="sw-secretary" hidden></div>
      <div class="sup-off" id="sup-off" hidden></div>
      <section class="board" id="board" aria-label="事项看板" hidden></section>
      <div class="timeline-wrap">
        <main class="timeline" id="timeline">${list ? '' : '<div class="tl-loading"><span class="spinner"></span>正在加载…</div>'}</main>
        <button class="to-bottom" id="to-bottom" data-action="to-bottom" aria-label="回到底部" title="回到底部" hidden>${ic('down')}</button>
      </div>
      ${pinHtml('sup-pin', '')}
      <footer class="composer">
        ${composerInput(
          `<textarea id="msg" rows="1" placeholder="跟 Awen 说要做什么…" enterkeyhint="${ENTER_SENDS ? 'send' : 'enter'}">${esc(S.drafts.sup ?? '')}</textarea>`,
          `<span class="aq-slot" data-aq-sup>${window.AwenQuota ? AwenQuota.supChip() : ''}</span><button class="send-btn" id="send-btn" data-action="sup-send" aria-label="发送" title="发送">${ic('up')}</button>`,
          { top: window.AwenQuota ? `<div data-aq-banner hidden></div>` : '', tools: `<div class="sup-opts-bar sup-opts-inline"><span data-supproj>${supProjChip()}</span>${supModelChip()}</div>` }, // 项目、模型收进输入框那一行，聊天区多出一行
        )}
      </footer>
    </div>`;
  const ta = $('#msg');
  const grow = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
    updateSendState();
  };
  ta.oninput = () => {
    window.AwenTypeBase?.onInput(S.drafts.sup, ta.value, S.events.get(S.supervisor?.id)); // 防回复撞车：开始打字时看到第几条（typebase.js）
    S.drafts.sup = ta.value;
    grow();
  };
  renderTray();
  grow();
  bindCtrlEnter(ta, sendSup);
  bindComposer(ta);
  // 电脑不在线 / 要更新的提示只占一行，点一下展开全文
  $('#sup-off').onclick = (e) => !e.target.closest('a') && e.currentTarget.classList.toggle('open');
  const tl = $('#timeline');
  let stick = true;
  tl.addEventListener('scroll', () => {
    stick = isNearBottom(tl);
    if (!tl.isConnected) return; // 已经换页了（平滑滚动还没停）
    syncBottomButton(tl);
    if (S.supervisor?.confirm) pinSync(tl, supConfirmMsgEl(), $('#sup-pin'));
  }, { passive: true });
  const ro = new ResizeObserver(() => {
    if (!tl.isConnected) return ro.disconnect();
    if (stick) tl.scrollTop = tl.scrollHeight;
  });
  ro.observe(tl);
  if (list) supAppend(list, true);
  // 切到事项再切回来：回到原来看的位置（原来在最底下的照常跟到最新）
  if (list && tlScroll.has(sup.id) && !awenSupRead.took()) {
    tl.scrollTop = tlScroll.get(sup.id);
    stick = isNearBottom(tl);
  }
  subscribe(sup.id);
  supChrome();
  if (isDesk() && !S.kbNav && document.activeElement === document.body) ta.focus({ preventScroll: true });
}

function sendSup() {
  const ta = $('#msg');
  if (!ta) return;
  if (attBusy('sup')) return toast('附件还在上传，请稍等');
  const text = withAttachments(window.AwenVoice?.wrap(ta.value.trim()) ?? ta.value.trim(), 'sup'); // 输入框挂着原声：拼上语音标记（voice.js）
  if (!text) return;
  // 事项页上说的：这一轮关于这个事项
  const taskId = route().name === 'task' ? route().id : undefined;
  // 输入框里有从别的 App 分享进来的文字：整条标成 share（不算你自己打的字）
  const shared = S.sharedText && text.includes(S.sharedText);
  // 事项页：发给事项的执行会话（relay 的 lead_send；旧流程的事项只读，relay 会回错）
  const leadTask = taskId && S.tasks.find((t) => t.id === taskId);
  if (leadTask) {
    if (!wsSend({ t: 'lead_send', taskId, text })) return toast('未连接到服务器', 'err');
  } else {
    const replyTo = window.AwenQuote?.peek('sup') ? { seq: window.AwenQuote.peek('sup').seq } : undefined; // 引用回复（quote.js）
    const todo = window.AwenTodo?.talkPeek(); // 在待办上点了“和 Awen 聊这条”（todos.js）
    const baseSeq = taskId ? undefined : window.AwenTypeBase?.peek(); // 开始打字时画面里最新那条（typebase.js）
    if (!wsSend({ t: 'sup_send', text, ...(shared ? { source: 'share' } : {}), project: supProject() ?? null, ...(replyTo ? { replyTo } : {}), ...(todo ? { todo } : {}), ...(window.AwenInbox?.talkPeek() ?? {}), ...(baseSeq ? { baseSeq } : {}) })) return toast('未连接到服务器', 'err');
    window.AwenQuote?.take('sup');
    window.AwenTodo?.talkTake();
    window.AwenInbox?.talkTake();
  }
  S.sharedText = null;
  ta.value = '';
  ta.style.height = 'auto';
  if (taskId) delete S.drafts['task:' + taskId];
  else {
    delete S.drafts.sup;
    window.AwenTypeBase?.clear();
  }
  clearAttachments('sup');
  renderTray();
  updateSendState();
  const tl = $('#timeline');
  if (tl) tl.scrollTop = tl.scrollHeight;
}

async function supOpt(el) {
  const seq = +el.dataset.seq;
  const i = +el.dataset.i;
  const box = el.closest('.sup-opts');
  for (const b of box?.querySelectorAll('button') ?? []) b.disabled = true;
  try {
    const r = await request({ t: 'sup_option', seq, index: i, watchTask: box?.dataset.watchTask });
    const msg = (S.events.get(S.supervisor?.id) ?? []).find((e) => e.seq === seq);
    const o = msg?.options?.[i];
    if (r?.to === 'worker' && o) toast(`已发给「${shortTitle(S.sessions.get(o.sessionId)?.title ?? '事项')}」：${o.text ?? o.label}`);
    if (['pref', 'next', 'quick', 'together', 'wake'].includes(r?.to) && r.note) toast(r.note);
    if (r?.to === 'together') window.AwenTogether?.repaint();
    if (r?.to === 'workers' && o) toast(`已发给 ${r.sent.length} 个事项：${o.label}${r.skipped?.length ? `（${r.skipped.length} 个已经回答过，跳过）` : ''}`);
  } catch (err) {
    toast(err.message, 'err');
    for (const b of box?.querySelectorAll('button') ?? []) b.disabled = false;
  }
}

window.addEventListener('hashchange', () => setTimeout(paintSupDot, 50)); // 页面重画后：进了秘书聊天就读到最新

/** 秘书入口上的未读数（relay 存的已读位置，所有设备共用）；开着秘书聊天就标成已读（supread.js） */
function paintSupDot() {
  awenSupRead.sync();
}

/** 告诉服务器你是不是正开着总管聊天（总管据此实时说话，你回来时给一句汇总） */
function supPresenceSync(force = false) {
  paintSupDot();
  const present = (isSupView() || ['tasks', 'task', 'needs'].includes(route().name)) && document.visibilityState === 'visible';
  if (!force && present === !!S.supPresent) return;
  if (!S.supervisor) return;
  if (wsSend({ t: 'sup_presence', present })) S.supPresent = present;
}

function bindSupSettings() {
  const m = $('#sup-machine');
  if (m)
    m.onchange = () => {
      if (!wsSend({ t: 'set_supervisor', machineId: m.value })) toast('未连接到服务器', 'err');
      else toast('已保存');
    };
  const sa = $('#ship-ask-set');
  if (sa)
    sa.onchange = () => {
      if (!wsSend({ t: 'set_supervisor', shipAsk: sa.value === 'ask' })) toast('未连接到服务器', 'err');
      else toast('已保存，下一次合并 / 部署生效');
    };
}

// ============ 事项（15.2）和总管记忆（15.1） ============
// 事项：一件跨多个会话、可能持续几天的事。状态 计划中 / 进行中 / 已关闭；“需要你”按关联会话的待处理现算。
// 手机：总管聊天页和工人页里的一个区块；电脑：左栏工人树之上，中栏是事项详情（#/t/<id>）。
// 记忆：设置 → 记忆和规则 → 背景笔记（#/settings/memory），可以编辑、看版本、对比、一键恢复。

const TASK_GROUPS = [
  ['needs', '需要你'],
  ['in_progress', '进行中'],
  ['waiting', '等待中'],
  ['stale', '搁着'],
  ['closed', '已关闭'],
];
const TASK_DOT = { needs: 'wait', in_progress: 'task', waiting: 'idle', stale: 'idle', closed: 'idle' };

/** 事项在等你的那件（问题 / 确认 / 自动推进暂停）从什么时候开始（和 relay 的 taskAsk 一样：确认优先） */
const taskAskSince = (t) => t.confirm?.at ?? t.awaiting?.since ?? t.leadHold?.since;
/** 你点了“先放着”，而且负责 AI 还没换新问题（换了就不算放着了） */
const taskParked = (t) => !!t.parked && t.status !== 'closed' && taskAskSince(t) === t.parked.since;

/** 事项是不是“需要你”：关联的会话里有待处理。先放着的不算（不计入角标） */
function taskNeeds(t) {
  if (t.status === 'closed' || t.pauseState || taskParked(t)) return false;
  // relay 算的看板状态说在等你：和看板“等你”一致
  if (t.board) return AwenBoard.groupOf(t.board) === 'ask';
  return t.sessionIds.some((id) => {
    const s = S.sessions.get(id);
    return s && !s.archivedAt && s.pending;
  });
}
/** 5 天没动静（和 Orca 一样）：不占着“进行中”，放进“搁着” */
const STALE_MS = 5 * 86400_000;
const taskStale = (t) => t.status !== 'closed' && Date.now() - (t.board?.since ?? t.updatedAt) > STALE_MS && Date.now() - t.updatedAt > STALE_MS;
const taskGroup = (t) => {
  if (t.status === 'closed') return 'closed';
  if (taskNeeds(t)) return 'needs';
  // 停了 / 出错 / 你暂停的留在进行中（排前面提醒你），不会被“搁着”藏起来
  if (taskStale(t) && !taskState(t).warn && !t.pauseState) return 'stale';
  return AwenBoard.groupOf(t.board) === 'waiting' ? 'waiting' : 'in_progress';
};
const taskSessions = (t) => t.sessionIds.map((id) => S.sessions.get(id)).filter(Boolean);
const taskOfSession = (sid) => S.tasks.find((t) => t.sessionIds.includes(sid));
const activeTasks = () => S.tasks.filter((t) => t.status !== 'closed');
function tasksByGroup() {
  const g = { needs: [], in_progress: [], waiting: [], stale: [], closed: [] };
  for (const t of [...S.tasks].sort((a, b) => b.updatedAt - a.updatedAt)) g[taskGroup(t)].push(t);
  return g;
}
/** 展开过的事项 / 分组（只在这次打开页面期间记住；“已关闭”默认收起） */
S.taskOpen = new Set();

/** 事项下的一个会话（小行） */
function taskSessRow(s) {
  const st = sessStatus(s);
  return `<a class="tsess" href="#/s/${esc(s.id)}"><span class="sdot st-${st}"></span><span class="tsess-title">${esc(shortTitle(s.title))}</span>
    <small>${esc(projectLabel(s.projectId))}${s.archivedAt ? ' · 已归档' : STATUS_LABEL[st] ? ` · ${STATUS_LABEL[st]}` : ''}</small></a>`;
}

/** 一个事项（手机上的区块里）：点标题进详情，点右边展开关联的会话 */
function taskRowHtml(t) {
  const g = taskGroup(t);
  const ss = taskSessions(t);
  const open = !t.direct && S.taskOpen.has(t.id);
  const sub = t.statusText || t.goal || '';
  return `<div class="trow${open ? ' open' : ''}" data-tid="${esc(t.id)}">
    <div class="trow-head"><span class="sdot st-${TASK_DOT[g]}"></span>
      <a class="trow-main" href="#/t/${esc(t.id)}"><b>${tnoHtml(t)}${esc(t.title)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</a>
      ${t.direct ? '' : `<button class="trow-n" data-action="task-toggle" data-tid="${esc(t.id)}" aria-expanded="${open}" title="${open ? '收起' : '展开关联的会话'}">${ss.length}<span class="chev">${ic('right')}</span></button>`}</div>
    ${open ? `<div class="trow-body">${ss.map(taskSessRow).join('') || '<div class="muted small tsess-empty">还没有关联的会话</div>'}</div>` : ''}
  </div>`;
}

/** 手机上的事项区块（没有秘书时的工人页） */
function tasksBlock() {
  const g = tasksByGroup();
  const groups = TASK_GROUPS.map(([k, label]) => {
    const list = g[k];
    if (!list.length) return '';
    const closed = k === 'closed';
    const open = !closed || S.taskOpen.has('g:closed');
    const head = closed
      ? `<button class="tgroup-head" data-action="task-toggle" data-tid="g:closed" aria-expanded="${open}">${label}<span>${list.length}</span><span class="chev${open ? ' open' : ''}">${ic('right')}</span></button>`
      : `<div class="tgroup-head">${label}<span>${list.length}</span></div>`;
    return `<div class="tgroup g-${k}">${head}${open ? `<div class="list tlist">${list.map(taskRowHtml).join('')}</div>` : ''}</div>`;
  }).join('');
  const body = groups || '<div class="muted small tasks-empty">还没有事项。建一个事项，直接在同一会话里处理。</div>';
  return `<section class="tasks-sec"><h2>事项<button class="link" data-action="task-new">${ic('plus')}新事项</button></h2>${body}</section>`;
}

/** 新建 / 编辑事项的表单 */
function renderTaskForm(t) {
  const isNew = !t;
  view.__html = null;
  view.innerHTML = `
    <header class="bar"><button class="back" data-action="${isNew ? 'back' : 'task-edit-cancel'}" aria-label="返回">${ic('back')}</button>
      <div class="title">${isNew ? '新事项' : '编辑事项'}</div></header>
    <main class="page task-page">
      <form class="card set-card set-form task-form" id="task-form">
        <label class="tf"><span>标题</span><input id="tf-title" maxlength="80" placeholder="例如：上线短信登录" value="${esc(t?.title ?? '')}" required /></label>
        <label class="tf"><span>目标</span><textarea id="tf-goal" rows="3" maxlength="1000" placeholder="要做成什么样（可选）">${esc(t?.goal ?? '')}</textarea></label>
        ${isNew ? addpTaskChip() : ''}
        <p class="muted small">${isNew ? '目标将作为会话的第一条消息。' : '这里只修改标题和目标，不会发送新消息。'}</p>
        <div class="set-actions"><button type="submit" class="small-btn">${isNew ? '新建' : '保存'}</button>
          <button type="button" class="small-btn ghost" data-action="${isNew ? 'back' : 'task-edit-cancel'}">取消</button></div>
      </form>
    </main>`;
  const f = $('#task-form');
  if (!isNew || ENTER_SENDS) $('#tf-title').focus();
  f.onsubmit = async (e) => {
    e.preventDefault();
    const title = $('#tf-title').value.trim();
    if (!title) return;
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      if (isNew) {
        const text = $('#tf-goal').value.trim() || title;
        const { task } = await request({ t: 'task_create', title, goal: $('#tf-goal').value, text, ...addpTaskExtra(text) }); // 从某个项目开的：带上电脑和项目（addproj.js）
        upsertTask(task);
        go(`#/t/${task.id}`, { replace: true, anim: 'none' });
      } else {
        const { task } = await request({
          t: 'task_update',
          taskId: t.id,
          title,
          goal: $('#tf-goal').value,
        });
        upsertTask(task);
        S.taskEdit = null;
        renderTask(t.id);
        toast('已保存');
      }
    } catch (err) {
      toast(err.message, 'err');
      btn.disabled = false;
    }
  };
}

function upsertTask(task) {
  if (!task) return;
  const i = S.tasks.findIndex((x) => x.id === task.id);
  if (i < 0) S.tasks.unshift(task);
  else S.tasks[i] = task;
}

async function taskLink(sid, taskId) {
  try {
    await request({ t: 'task_link', sessionId: sid, taskId: taskId ?? null });
    toast(taskId ? '已归到这个事项' : '已移出事项');
  } catch (err) {
    toast(err.message, 'err');
  }
}

/** 事项或会话变了：重画用到事项的地方（左栏另外由 renderShell 画） */
function onTasksChanged() {
  scheduleShell();
  const r = route();
  // 正看着的单会话事项出了结果：算看过了（左栏不标“新结果”）
  const viewing = r.name === 'session' && document.visibilityState !== 'hidden' ? taskOfSession(r.id) : null;
  if (viewing?.direct) boardSeeTask(viewing.id);
  if (isSupView()) supChrome();
  else if (r.name === 'home' || r.name === 'tasks' || r.name === 'workers') render();
  else if (r.name === 'task') renderTask(r.id);
  else if (r.name === 'needs') renderNeeds();
  else if (r.name === 'settings' && r.sub === 'impact') renderSettings();
  else if (r.name === 'new') updateTaskChip();
  else if (r.name === 'session') r.taskId && !$('#s-title') ? render() : updateSessionHeader();
}

// ---- 新会话页：归到哪个事项（默认不归类） ----

function taskChipHtml() {
  const list = activeTasks().filter(t => !t.direct);
  if (!list.length) return '';
  const cur = list.some((t) => t.id === S.newTask) ? S.newTask : '';
  return `<label class="chip pick${cur ? ' on' : ''}" title="归到哪个事项">${ic('todo')}<span id="task-text"></span><span class="caret"></span>
    <select id="new-task" aria-label="归到事项"><option value="">不归类</option>${list
      .map((t) => `<option value="${esc(t.id)}"${t.id === cur ? ' selected' : ''}>${esc(tnoText(t) + t.title)}</option>`)
      .join('')}</select></label>`;
}

function updateTaskChip() {
  const holder = $('#task-chip');
  if (!holder) return;
  const html = taskChipHtml();
  if (holder.__html === html) return;
  holder.innerHTML = holder.__html = html;
  const sel = $('#new-task');
  if (!sel) return;
  const paint = () => {
    $('#task-text').textContent = sel.value ? ((t) => (t ? tnoText(t) + t.title : '事项'))(S.tasks.find((t) => t.id === sel.value)) : '不归类';
    sel.parentElement.classList.toggle('on', !!sel.value);
  };
  sel.onchange = () => {
    S.newTask = sel.value || null;
    holder.__html = null;
    paint();
  };
  paint();
}

// ============ 事项：首页、需要你 ============
// 每个事项由它自己的负责 AI 处理：事项页就是和它的聊天（见下面“事项负责 AI”）。没有计划、步骤、批准。
// 首页（手机和电脑）是秘书聊天；另一个主要入口是事项列表（#/tasks）：每个事项一行（状态点、标题、一句话状态），等你回答的在前；“N 件事需要你”进需要你页。
// 工人会话、电脑、设置退到次要入口（手机：右上角“更多”；电脑：左栏下面收起的“工人和电脑”）。

const PENDING_SHORT = { decision: '等你决定', blocked: '要你动手', failed: '出问题', unreported: '要你看看', review: '要你看看' };
/** 旧计划（只读）里一步的状态 */
const LEGACY_STEP_LABEL = { pending: '没开始', running: '运行中', waiting: '等待中', needs_you: '等你', done: '做完了', skipped: '跳过', failed: '出问题' };
const taskPending = (t) => taskSessions(t).filter((s) => s.pending && !s.archivedAt);

/** 事项的一句话状态：dot 状态点、text 文字、warn 要你处理 */
function taskState(t) {
  if (t.status === 'closed') return { dot: 'done', text: '已完成' };
  // 工人的问题直接要你处理
  const act = taskPending(t).filter((s) => !sysWaiting(s) && !s.pending.held);
  if (act.length) {
    const p = act[0].pending;
    return { dot: 'wait', warn: true, text: `${act.length > 1 ? `${act.length} 件等你 · ` : ''}${PENDING_SHORT[p.kind] ?? '需要你'}：${p.text.split('\n')[0]}` };
  }
  return leadTaskState(t);
}

/** 首页 / 左栏的一行事项 */
function taskLineHtml(t, { side = false, active = false, as, proj = '' } = {}) {
  const st = as ?? taskState(t); // as / proj：收起来的那几组的灰字、项目名（quietlist.js）
  const mn = !side && S.machines.length > 1 ? taskMachineName(t) : '';
  return `<a class="${side ? 'side-t' : 'tline'}${active ? ' active' : ''}" href="#/t/${esc(t.id)}">
    <span class="sdot st-${st.dot}"></span>
    <span class="tline-main"><b>${tnoHtml(t)}${esc(t.title)}${window.AwenDelegates?.tag(t) ?? ''}${AwenTaskRead.dot(t)}</b>${side ? '' : `<small class="${st.warn ? 'warn' : ''}">${mn ? `<span class="tline-m">${ic('monitor')}${esc(mn)}</span>` : ''}${proj ? `<span class="qt-p">${esc(proj)}</span> · ` : ''}${esc(plainLine(st.text))}</small>`}</span>
    <span class="tline-n">${side ? esc(st.tag ?? '') : ic('right')}</span></a>`;
}

/**
 * “需要你”的唯一来源（首页横幅、需要你页、事项页顶部、角标都用它）：
 * 事项的负责 AI 在等你回答 / 请你确认 / 自动推进暂停；秘书请你确认的动电脑操作、秘书带按钮问你的事；
 * 电脑端要更新；工人自己的待处理只在它不属于事项、或者负责 AI 不在线时才算（负责 AI 在线时它决定要不要问你）
 * Awen 的 list_asks 用同样的规则（relay/src/needslist.ts），改这里也要改那里
 */
function needsItems() {
  const items = [];
  for (const s of pendingSessions()) {
    if (sysWaiting(s)) continue;
    const ot = taskOfSession(s.id);
    if (ot?.direct && (ot.pauseState || ot.status === 'closed')) continue;
    items.push({ kind: 'session', key: 's:' + s.id, s, taskId: ot?.id ?? '' });
  }
  // 执行中途登记的（asktab.js）；同一事项已经在等你的，Awen 挂的 / 系统转的没时效的那张不另显示（你回了一起清，relay/src/askdedup.ts）
  const waiting = new Set(items.filter((i) => !i.s.pending?.sys).map((i) => i.s.id)); // 系统状态（重启中断、额度、API）不算在问你
  for (const a of window.AwenAskTab?.list() ?? []) {
    if (waiting.has(a.sessionId) && (a.by === 'awen' || a.by === 'direct') && !(a.code || a.url || a.expiresAt)) continue;
    items.push({ kind: 'uask', key: 'ua:' + a.id, a, taskId: a.taskId ?? '' });
  }
  // 没开事项、在聊天里挂的那几件，卡片只在聊天里（chatask.js），这里不再列
  if (window.AwenChatAsk) items.splice(0, items.length, ...items.filter((i) => !(i.s?.pending ?? i.a)?.chatKey));
  items.push(...(window.AwenPeerNeeds?.items() ?? [])); // 借来的型号等你允许改文件、跑测试（peerneeds.js）
  if (S.supervisor?.confirm) items.push({ kind: 'sup-confirm', key: 'sc:' + S.supervisor.confirm.at, c: S.supervisor.confirm, taskId: '' });
  for (const ev of S.events.get(S.supervisor?.id) ?? []) if (supQuestionOpen(ev)) items.push({ kind: 'ask', key: 'q:' + ev.seq, ev, taskId: '' });
  // 电脑端的 Awen 落后了（一件：全部更新）；更新失败、要你手动重启的（每台一件）
  const behind = outdatedMachines();
  if (behind.length) items.push({ kind: 'update', key: 'u:all', ms: behind, taskId: '' });
  for (const m of S.machines) if (m.update && ['failed', 'manual_restart'].includes(m.update.phase) && !S.updateSeen.has(m.id + ':' + m.update.at)) items.push({ kind: 'update-fail', key: 'uf:' + m.id, m, taskId: '' });
  return window.AwenNeedsOrder ? AwenNeedsOrder.sort(items) : items; // 按你规矩里的优先级（needsorder.js）
}

// ---- 电脑端的 Awen 版本和一键更新 ----

S.updateSeen = new Set(); // 看过、点了“知道了”的更新结果（机器 id:时间）
const UPDATE_BUSY = ['fetching', 'merging', 'waiting_idle', 'restarting', 'installing'];
/** 落后、在线、能自己更新、没在更新的电脑 */
const outdatedMachines = () => S.machines.filter((m) => m.online && m.outdated && m.selfUpdate && !(m.update && UPDATE_BUSY.includes(m.update.phase)));
const MANAGED_LABEL = { launchd: 'launchd 管着', windows: 'start.ps1 管着', 'windows-old': '旧版 start.ps1 管着', manual: '手动启动的' };

// 设置里的电脑页（版本、更新、内存、硬盘）见 settings.js 的 settingsMachine

// ---- 当前电脑：之后新开的事项、新派的工人在这台（存在 relay 上，手机和电脑一致）；资源（内存 / 磁盘）由系统自动管理，这里只显示 ----

const fmtGB = (b) => `${(b / 1024 ** 3).toFixed(1)}GB`;
const curMachine = () => S.machines.find((m) => m.id === S.supervisor?.currentMachineId);

/** 秘书聊天、事项列表顶部的“当前电脑：xxx”，点了弹出电脑列表切换 */
function curMachineChip() {
  if (!S.supervisor || !S.machines.length) return '';
  const m = curMachine();
  return `<button class="cur-mchip${m && !m.online ? ' off' : ''}" data-action="cur-machine" title="之后新开的事项、新开的会话在这台电脑上；已经在跑的不迁移">${ic('monitor')}<span><i class="cm-pre">当前电脑：</i><b>${esc(m?.name ?? '未选')}</b>${m && !m.online ? '（离线）' : netBad(m) ? '（网络不可用）' : ''}</span><span class="caret"></span></button>`;
}
const curMachineBar = () => `<div class="cur-mbar" data-curm>${curMachineChip()}</div>`;

// ---- 秘书输入框上方的“项目”和“模型”选项（一行两个胶囊，点了弹出选项卡） ----
// 项目：默认“不选”；选了一直保持（存在本机），每条消息带上项目名，秘书的输入里多一段这个项目的情境。
// 只列当前电脑上的项目；切换电脑后原来选的项目在新电脑上没有（同名的也没有）就回到“不选”并轻提示。
const SUP_PROJ_KEY = 'rc_sup_project';
const SUP_PROJ_MID_KEY = 'rc_sup_project_mid'; // 选项目时的当前电脑：换了电脑才核对一次
/** 选的项目名（不选就是 undefined） */
const supProject = () => storage.get(SUP_PROJ_KEY) || undefined;
const projKey = (name) => String(name ?? '').trim().toLowerCase();
/** 可选的项目：当前电脑上的项目（普通对话不算）；没选当前电脑时列出全部，同名的合成一项 */
function supProjectChoices() {
  const mid = S.supervisor?.currentMachineId;
  const on = mid && S.machines.some((m) => m.id === mid);
  const by = new Map();
  for (const p of S.projects) {
    if (p.chat || (on && p.machineId !== mid)) continue;
    const k = projKey(p.name);
    if (k && !by.has(k)) by.set(k, { name: p.name, path: p.path });
  }
  for (const p of plocPickExtra()) if (!by.has(projKey(p.name))) by.set(projKey(p.name), p); // 没有位置的项目（projloc.js）
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'));
}
/** 换了当前电脑：选的项目在新电脑上有同名的就继续用（项目按名字记），没有就回到“不选”并提示 */
function supProjGuard() {
  const mid = S.supervisor?.currentMachineId;
  if (!mid || !S.gotState || !S.machines.some((m) => m.id === mid)) return;
  const was = storage.get(SUP_PROJ_MID_KEY);
  if (was === mid) return;
  storage.set(SUP_PROJ_MID_KEY, mid);
  const cur = supProject();
  if (!was || !cur || supProjectChoices().some((p) => projKey(p.name) === projKey(cur))) return;
  storage.set(SUP_PROJ_KEY, null);
  const m = curMachine();
  toast(`「${m?.name ?? '这台电脑'}」上没有项目「${cur}」，已改为不选项目`);
}
function supProjChip() {
  supProjGuard();
  const p = supProject();
  return `<button class="opt-pill sup-proj${p ? ' on' : ''}" data-action="sup-proj" title="不选就由 Awen 自己判断是哪个项目；选了她每次都带着这个项目的情况">${ic('folder')}<span class="opt-pill-t">${p ? esc(p) : '<i class="op-pre">项目：</i>Awen 判断'}</span><span class="caret"></span></button>`;
}
const supModelName = (id) => mpLabel(id ?? '', SEC_DEFAULT_MODEL);
function supModelChip() {
  return `<button class="opt-pill sup-model" data-action="sup-model" title="Awen 用的模型（设置里也能改）">${ic('sparkles')}<span class="opt-pill-t" id="sup-model">${esc(awenPeerModelName(supModelName(S.supervisor?.settings?.model)))}</span><span class="caret"></span></button><span id="sup-eff" class="mp-eff-wrap">${supEffChip()}</span>`;
}
/** 秘书聊天输入框旁的思考强度胶囊（秘书的型号不能调时不显示） */
const supEffChip = () => mpEffortChip(S.supervisor?.settings?.model || SEC_DEFAULT_MODEL, S.supervisor?.settings?.effort ?? '', 'sup-effort-pick', 'opt-pill sup-eff-pill mp-eff');
function supProjSync() {
  for (const el of document.querySelectorAll('[data-supproj]')) {
    const h = supProjChip();
    if (el.__h !== h) el.innerHTML = el.__h = h;
  }
}
const OPT_CHECK = '<svg class="opt-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
/** 选项卡：底部弹出，选项是圆角卡片，选中的高亮带勾。wrap：选项短（项目名）时自适应换行排成胶囊 */
function optSheet(title, items, { hint = '', wrap = false } = {}) {
  const d = document.createElement('dialog');
  d.className = 'sheet opt-sheet';
  d.innerHTML = `<div class="sheet-in"><div class="opt-panel">
      <div class="opt-head"><span>${esc(title)}</span>${hint ? `<small>${esc(hint)}</small>` : ''}</div>
      <div class="opt-list${wrap ? ' wrap' : ''}" role="listbox">${items
        .map((it, i) => `<button class="opt-item${it.on ? ' on' : ''}" role="option" aria-selected="${it.on ? 'true' : 'false'}" data-i="${i}">
          ${it.icon ? ic(it.icon) : ''}<span class="opt-item-t">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span>${it.on ? OPT_CHECK : ''}</button>`)
        .join('')}</div></div></div>`;
  document.body.append(d);
  const openedAt = Date.now();
  const close = () => {
    d.classList.add('closing');
    setTimeout(() => d.close(), 160);
  };
  d.addEventListener('click', (e) => {
    if (Date.now() - openedAt < 400) return; // 长按松手时的那次点击不算
    if (e.target === d || e.target.classList.contains('sheet-in')) return close(); // 点空白处关闭
    const b = e.target.closest('.opt-item');
    if (!b) return;
    close();
    items[+b.dataset.i]?.fn?.();
  });
  d.addEventListener('close', () => d.remove());
  d.showModal();
}
function pickSupProject() {
  const cur = projKey(supProject());
  const set = (name) => {
    storage.set(SUP_PROJ_KEY, name ?? null);
    storage.set(SUP_PROJ_MID_KEY, S.supervisor?.currentMachineId ?? null);
    supProjSync();
  };
  const list = supProjectChoices();
  const m = curMachine();
  optSheet(m ? `${m.name} 上的项目` : 'Awen 聊的项目', [
    { label: '不选项目', icon: 'list', on: !cur, fn: () => set(undefined) },
    ...list.map((p) => ({ label: p.name, icon: 'folder', on: projKey(p.name) === cur, fn: () => set(p.name) })),
  ], { wrap: true, hint: list.length ? '选了项目，Awen 每次回答都带着这个项目的情况' : '这台电脑上还没有项目' });
}
function pickSupModel() {
  const cur = S.supervisor?.settings?.model ?? '';
  // 选了别人共享的（awenpeer.js）：自己那一行再点哪个（包括现在这个）都是换回自己的
  const peer = !!S.supervisor?.settings?.peerModel;
  pickSupRoleModel('Awen 的模型', peer ? 'peer:' : cur, SEC_DEFAULT_MODEL, async (id) => {
    if (id === cur && !peer) return;
    const eff = S.supervisor?.settings?.effort ?? '';
    const fitted = mpFitEffort(id || SEC_DEFAULT_MODEL, eff);
    try {
      await request({ t: 'set_supervisor', model: id || null, effort: fitted || null });
      toast(`Awen 改用 ${supModelName(id)}，下一轮生效`);
    } catch (err) { toast('未保存：' + err.message, 'err'); }
  }, awenPeerPickerExtra());
}

function curMachineSync() {
  for (const el of document.querySelectorAll('[data-curm]')) {
    const h = curMachineChip();
    if (el.__h !== h) el.innerHTML = el.__h = h;
  }
}

function memSub(m) {
  return [netLine(m) || (m.online ? '在线' : '离线'), m.online && m.mem ? `可用内存 ${fmtGB(m.mem.avail)} / ${fmtGB(m.mem.total)}` : '', m.resQueued ? `${m.resQueued} 个事项排队等资源` : '']
    .filter(Boolean)
    .join(' · ');
}

function curMachineSheet() {
  const cur = S.supervisor?.currentMachineId;
  sheet(
    '切换当前电脑（只影响之后新开的事项）',
    S.machines.map((m) => ({
      label: `${m.id === cur ? '✓ ' : ''}${m.name}`,
      sub: memSub(m),
      fn: () => {
        if (m.id === cur) return;
        if (!wsSend({ t: 'set_current_machine', machineId: m.id })) return toast('未连接到服务器', 'err');
        toast(`当前电脑切到「${m.name}」${m.online ? '' : '（它现在离线）'}`);
      },
    })),
  );
}

/** 事项所在的电脑：开事项时记下的；旧事项按它的工人所在的电脑 */
function taskMachineName(t) {
  let id = t.machineId;
  if (!id) for (const sid of t.sessionIds ?? []) {
    const p = S.sessions.get(sid)?.projectId;
    if (p) {
      id = machineOf(p)?.id ?? String(p).split('/')[0];
      break;
    }
  }
  return id ? (S.machines.find((m) => m.id === id)?.name ?? '') : '';
}

/** 电脑设置里的内存一行：真实内存、谁在吃内存、排队情况（资源由系统自动管理，没有可设的上限） */
const MEM_LEVEL_TEXT = { warn: '偏紧', pause: '快耗尽，新开的事项排队', critical: '快耗尽，新开的事项排队' };

function memHtml(m) {
  const lv = m.mem?.level && m.mem.level !== 'ok' ? m.mem.level : '';
  const warn = lv === 'pause' || lv === 'critical';
  // 谁在吃内存：占用最多的程序、各工人（会话）占用（新版电脑端每分钟报）
  const top = m.mem?.top?.length ? `占内存最多：${m.mem.top.map((g) => `${esc(g.name)}${g.count > 1 ? `×${g.count}` : ''} ${fmtGB(g.bytes)}`).join('、')}` : '';
  const workers = m.mem?.workers?.length
    ? `事项占用：${m.mem.workers.map((w) => `${esc(S.sessions.get(w.sessionId)?.title || w.label)} ${fmtGB(w.bytes)}`).join('、')}`
    : '';
  const detail = [top, workers].filter(Boolean).map((x) => `<div class="muted small">${x}</div>`).join('');
  return `<div class="mdisk${warn ? ' warn' : ''}">${warn ? ic('alert') : ''}<span>${m.mem ? `内存：可用 ${fmtGB(m.mem.avail)} / 共 ${fmtGB(m.mem.total)}${lv ? `（${MEM_LEVEL_TEXT[lv]}）` : ''}` : '内存：未知'}${m.resQueued ? ` · ${m.resQueued} 个事项排队等资源` : ''} · 资源由系统自动管理</span></div>${detail}`;
}

// ---- 磁盘保护：剩余空间、worktree 数、回收（先预演列出会删什么，你确认后再删） ----

function diskHtml(d) {
  const wts = (d.worktrees ?? []).map((w) => `${w.projectId} ${w.count}/${w.limit}`).join('、');
  const cls = d.level === 'ok' ? '' : ' warn';
  return `<div class="mdisk${cls}">${d.level === 'ok' ? '' : ic('alert')}<span>磁盘：${esc(d.text)}${wts ? ` · worktree ${esc(wts)}` : ''}${d.autoReclaim ? ' · 自动回收已开' : ''}</span></div>${
    (d.notes ?? []).map((n) => `<div class="mdisk warn"><span>${esc(n)}</span></div>`).join('')
  }`;
}

function reclaimItemHtml(it) {
  const name = it.title || it.sessionId || it.path;
  const why = it.safe ? `已归档 / 事项已关闭 · 没有未提交改动 · 已合进 ${it.target ?? '主分支'}` : it.reasons.join('；');
  return `<li class="${it.safe ? 'ok' : 'keep'}"><b>${esc(name)}</b>${it.branch ? ` <code>${esc(it.branch)}</code>` : ''}<div class="row-meta">${esc(it.path)}</div><div class="row-meta">${esc(why)}${it.error ? ` · 删除失败：${esc(it.error)}` : ''}</div></li>`;
}

async function wtReclaim(mid, btn) {
  if (btn) btn.disabled = true;
  try {
    const r = await request({ t: 'wt_reclaim', machineId: mid, dryRun: true });
    const safe = r.items.filter((x) => x.safe);
    const keep = r.items.filter((x) => !x.safe);
    const body = `<div class="reclaim">${
      r.items.length ? '' : '<p>这台电脑上没有 Awen 建的 worktree。</p>'
    }${safe.length ? `<p>可以安全删除 ${safe.length} 个（确认后删除，分支保留）：</p><ul>${safe.map(reclaimItemHtml).join('')}</ul>` : r.items.length ? '<p>没有符合回收条件的 worktree。</p>' : ''}${
      keep.length ? `<p>保留 ${keep.length} 个（不会删）：</p><ul>${keep.map(reclaimItemHtml).join('')}</ul>` : ''
    }${r.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}</div>`;
    if (!safe.length) return modal('检查可清理的 worktree', body, '知道了', () => {});
    modal('检查可清理的 worktree', body, `删除这 ${safe.length} 个`, async () => {
      toast('正在删除，文件多的话要几分钟…');
      try {
        const done = await request({ t: 'wt_reclaim', machineId: mid, dryRun: false, only: safe.map((x) => x.path) });
        const ok = done.items.filter((x) => x.removed).length;
        const bad = done.items.filter((x) => x.error);
        toast(bad.length ? `删除了 ${ok} 个，${bad.length} 个失败：${bad[0].error}` : `删除了 ${ok} 个 worktree`, bad.length ? 'err' : undefined);
      } catch (err) {
        toast(err.message, 'err');
      }
    });
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function updateAgents(ids, btn) {
  if (btn) btn.disabled = true;
  try {
    const { results } = await request({ t: 'update_agents', machineIds: ids });
    const bad = results.filter((r) => !r.ok);
    const name = (id) => S.machines.find((m) => m.id === id)?.name ?? id;
    if (!bad.length) toast(results.length > 1 ? `${results.length} 台电脑开始更新：等手上的活做完自动重启` : '开始更新：等手上的活做完自动重启');
    else toast(bad.map((r) => `${name(r.machineId)}：${r.error}`).join('；'), 'err');
  } catch (err) {
    toast(err.message, 'err');
  }
  refreshOrch();
  if (route().name === 'settings') renderSettings();
}

function needsCount() {
  return needsItems().length;
}

/** 一件需要你的事：一句“要你做什么” + 能直接处理的按钮。where：显示它在哪个事项 / 会话 */
function needsItemHtml(it, { where = true } = {}) {
  if (it.kind === 'session') return decisionCard(it.s, { where });
  if (it.kind === 'uask') return AwenAskTab.itemHtml(it.a, { where });
  if (it.kind === 'peer-review') return AwenPeerNeeds.itemHtml(it, { where });
  if (it.kind === 'sup-confirm')
    return `<div class="pcard p-decision need-item">
      <div class="pcard-head"><span class="ptag p-decision">Awen 请你确认</span>${where ? '<a class="pcard-where" href="#/">Awen 聊天</a>' : ''}<span class="pcard-time">${timeAgo(it.c.at)}</span></div>
      ${AwenCardMd.html(it.c.label)}${it.c.reason ? `<div class="muted small">原因：${esc(AwenCardMd.plain(it.c.reason))}</div>` : ''}
      <div class="pcard-do"><b>要你做：</b>点按钮即可直接执行，不用回聊天传话</div>
      <div class="pcard-actions"><button type="button" class="small-btn" data-action="sup-confirm" data-id="${esc(it.c.id)}" data-act="approve">同意，执行</button><button type="button" class="small-btn ghost" data-action="sup-confirm" data-id="${esc(it.c.id)}" data-act="reject">不用了</button>${where ? '<a class="small-btn ghost" href="#/">看上下文</a>' : ''}</div></div>`;
  if (it.kind === 'update') {
    const ms = it.ms;
    return `<div class="pcard p-decision need-item"><div class="pcard-head"><span class="ptag p-decision">电脑端要更新</span></div>
      <div class="pcard-do"><b>要你做：</b>${ms.length} 台电脑的 Awen 落后，点“全部更新”：拉最新代码，等手上的活做完自动重启</div>
      <ul class="upd-list">${ms
        .map((m) => `<li><b>${esc(m.name)}</b> <code>${esc(m.version?.commit?.slice(0, 7) ?? '?')}</code>${m.version?.behind ? ` 落后 ${m.version.behind} 个提交` : ' 落后'}${m.version?.dirty ? ' · <span class="warn">有没提交的改动，会更新失败</span>' : ''}${m.managed === 'manual' ? ' · 手动启动的，更新后要手动重启' : ''}</li>`)
        .join('')}</ul>
      <div class="pcard-actions"><button class="small-btn" data-action="update-agents" data-mids="${esc(ms.map((m) => m.id).join(','))}">全部更新</button><a class="small-btn ghost" href="#/settings/pcs">看看电脑</a></div></div>`;
  }
  if (it.kind === 'update-fail') {
    const m = it.m;
    const manual = m.update.phase === 'manual_restart';
    return `<div class="pcard p-${manual ? 'decision' : 'failed'} need-item"><div class="pcard-head"><span class="ptag p-${manual ? 'decision' : 'failed'}">${manual ? '要手动重启' : '更新失败'}</span><span class="pcard-where">${esc(m.name)}</span><span class="pcard-time">${timeAgo(m.update.at)}</span></div>
      <div class="pcard-do"><b>要你做：</b>${manual ? `在 ${esc(m.name)} 上重启 Awen 的 agent` : '看看原因，处理后再点更新'}</div>
      <div class="pcard-text">${esc(m.update.text)}</div>
      <div class="pcard-actions"><button class="small-btn ghost" data-action="update-seen" data-key="${esc(m.id + ':' + m.update.at)}">知道了</button></div></div>`;
  }
  // 秘书带按钮问你的事：秘书的话完整显示一次
  const ev = it.ev;
  return `<div class="pcard p-decision need-item">
    <div class="pcard-head"><span class="ptag p-decision">Awen 问你</span>${where ? '<a class="pcard-where" href="#/">Awen 聊天</a>' : ''}<span class="pcard-time">${timeAgo(ev.ts)}</span></div>
    ${AwenCardMd.html(supBody(ev))}<div class="pcard-do"><b>要你做：</b>点一个</div>
    ${supOptionsHtml(ev)}</div>`;
}

/** 事项列表（#/tasks，有秘书时；手机和电脑都是） */
function renderTaskHome() {
  updateBadge();
  const prevScroll = restoreScroll();
  const g = AwenQuiet.groups(S.tasks); // 在跑的摊开，别的收起来（quietlist.js）
  const showClosed = S.taskOpen.has('g:closed');
  const nameOf = AwenQuiet.namer();
  const closed = g.done.length ? `<button type="button" class="qt-fold" data-action="task-toggle" data-tid="g:closed" aria-expanded="${showClosed}"><span>已完成</span><i>${g.done.length}</i><span class="chev${showClosed ? ' open' : ''}">${ic('right')}</span></button>
      ${showClosed ? `<div class="list tlines closed">${g.done.map((t) => taskLineHtml(t, { as: AwenQuiet.state(t, 'done'), proj: nameOf(t) })).join('')}</div>` : ''}` : '';
  const nRun = g.run.length;
  const html = `
    <header class="bar main-bar">${AwenDrawer.btn()}${isDesk() ? '' : curMachineBar()}
      <div class="title wide-only">事项<small>${nRun ? `${nRun} 件在跑` : S.machines.some((m) => m.online) ? '电脑在线' : '电脑都不在线'}</small></div>
      <button class="icon-btn" data-action="addp-plus" aria-label="新建：新事项、添加项目" title="新事项 / 添加项目">${ic('plus')}</button>
      <button class="icon-btn narrow-only" data-action="main-more" aria-label="更多：全部会话、设置">${ic('more')}</button>${addpTip()}</header>
    <main class="page home task-home">
      ${isDesk() ? curMachineBar() : ''}
      ${AwenQuiet.listHtml(g, { tail: closed })}
      ${S.tasks.length ? '' : `<div class="empty-state">还没有事项。<br><a class="link" href="#/">跟 Awen 说</a>要做什么，或者直接新建事项。每个新事项都有一个会话，进度、问题和结果都在里面。</div>`}
      <a class="small-btn ghost all-sess" href="#/w">${ic('list')}全部会话${(() => {
        const loose = [...S.sessions.values()].filter((s) => !s.archivedAt && !taskOfSession(s.id)).length;
        return loose ? ` · 未归类 ${loose}` : '';
      })()}</a>
    </main>`;
  if (setView(html)) $('.page').scrollTop = prevScroll;
  if (S.supervisor) subscribe(S.supervisor.id); // 秘书带按钮问你的事也算“需要你”
}

// ---- 决策卡片：一句话说明 + 展开（背景、每个选项的后果、推荐、文件、工人原话）+ 和它聊 ----

S.briefOpen = new Set();
S.chatOpen = null; // 正在“和它聊”的会话

function briefHtml(s) {
  const b = s.pending?.brief;
  if (!b) return '';
  const open = S.briefOpen.has(s.id);
  const opts = s.pending.options ?? [];
  return `<div class="brief${open ? ' open' : ''}">
    <button class="brief-sum" data-action="brief-toggle" data-sid="${esc(s.id)}" aria-expanded="${open}"><span>推荐「${esc(AwenCardMd.plain(b.recommend))}」：${esc(AwenCardMd.plain(b.why))}</span><b>${open ? '收起' : '展开'}</b></button>
    ${open
      ? `<div class="brief-body">${AwenCardMd.html(b.context)}
        <ul class="brief-opts">${opts
          .map((o, i) => `<li class="${o === b.recommend ? 'rec' : ''}"><b>${esc(AwenCardMd.plain(o))}${o === b.recommend ? '<span class="rec-tag">推荐</span>' : ''}</b>${AwenCardMd.html(b.tradeoffs?.[i] ?? '')}</li>`)
          .join('')}</ul>
        ${b.files?.length ? `<div class="brief-files">${b.files.map((f) => `<code class="path-link" data-action="open-path" data-path="${esc(f)}" role="link" tabindex="0">${esc(f)}</code>`).join('')}</div>` : ''}
        ${b.lastWords ? `<details class="brief-words"><summary>事项里的原话</summary>${AwenCardMd.html(b.lastWords)}</details>` : ''}</div>`
      : ''}
  </div>`;
}

/** 决策卡片：等你处理的会话（首页“需要你”、事项页、电脑中栏）。chat：显示“和它聊” */
function decisionCard(s, { chat = true, where = true } = {}) {
  const base = pendingCard(s, !where);
  const extra = `${briefHtml(s)}${S.chatOpen === s.id ? inlineChatHtml(s) : ''}`;
  // 只留要点的按钮；说两句、看过程、不用管了收在下面一行小字里
  const talk = chat ? `<button type="button" data-action="chat-open" data-sid="${esc(s.id)}">说两句</button>${where ? '' : `<a href="#/s/${esc(s.id)}">看过程</a>`}` : '';
  return base.replace(/<div class="pcard-actions">/, `${extra}<div class="pcard-actions">`).replace('<div class="pcard-more">', `<div class="pcard-more">${talk}`).replace('<div class="pcard ', `<div data-dcard="${esc(s.id)}" class="pcard `);
}

/** 和它聊：在卡片下面展开（手机上是底部弹层），最近几条对话 + 输入框；回复就是你自己回复工人（会清掉待处理） */
function inlineChatHtml(s) {
  const evs = AwenReply.condense(S.events.get(s.id) ?? []).slice(-6);
  const line = (e) =>
    e.kind === 'user'
      ? `<div class="ic-msg me">${esc(e.text.slice(0, 600))}</div>`
      : e.kind === 'report'
        ? `<div class="ic-msg rep">${AwenCardMd.html(e.text)}</div>`
        : `<div class="ic-msg md-body">${markdown(e.text.slice(0, 2000))}</div>`;
  const draft = S.drafts['ic:' + s.id] ?? '';
  return `<div class="ichat" data-ichat="${esc(s.id)}">
    <div class="ichat-head"><b>${esc(shortTitle(s.title))}</b><small>${esc(projectLabel(s.projectId))}</small><button class="icon-btn" data-action="chat-close" aria-label="收起">${ic('down')}</button></div>
    <div class="ichat-log">${S.events.has(s.id) ? evs.map(line).join('') || '<div class="muted small">还没有对话</div>' : '<div class="muted small"><span class="spinner"></span>正在加载…</div>'}</div>
    <div class="composer-card ichat-card"><textarea rows="2" data-ichat-ta="${esc(s.id)}" placeholder="直接在这里回复 Awen（算你回答）">${esc(draft)}</textarea>
      <div class="composer-row"><span class="sp"></span><button class="send-btn" data-action="chat-send" data-sid="${esc(s.id)}" aria-label="发送">${ic('up')}</button></div></div>
  </div>`;
}

function openInlineChat(sid) {
  S.chatOpen = S.chatOpen === sid ? null : sid;
  if (S.chatOpen) subscribe(sid);
  refreshOrch();
  if (S.chatOpen)
    requestAnimationFrame(() => {
      const ta = document.querySelector(`[data-ichat-ta="${CSS.escape(sid)}"]`);
      ta?.focus({ preventScroll: !isDesk() });
      const log = ta?.closest('.ichat')?.querySelector('.ichat-log');
      if (log) log.scrollTop = log.scrollHeight;
    });
}

function sendInlineChat(sid) {
  const ta = document.querySelector(`[data-ichat-ta="${CSS.escape(sid)}"]`);
  const text = ta?.value.trim();
  if (!text) return;
  const s = S.sessions.get(sid);
  const m = machineOf(s?.projectId);
  if (!m?.online) return toast(`${m?.name ?? '电脑'} 离线，无法发送`, 'err');
  const now = canSteer(s);
  if (!wsSend({ t: 'send', sessionId: sid, text, now: true })) return toast('未连接到服务器', 'err');
  delete S.drafts['ic:' + sid];
  ta.value = '';
  if (s) s.pending = undefined;
  updateBadge();
  toast(now ? '发送中…等待 Awen 接收' : '消息已提交');
  refreshOrch();
}

document.addEventListener('input', (e) => {
  const sid = e.target.dataset?.ichatTa;
  if (sid) S.drafts['ic:' + sid] = e.target.value;
});
document.addEventListener('keydown', (e) => {
  const sid = e.target.dataset?.ichatTa;
  if (sid && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    sendInlineChat(sid);
  }
});

/** 编排的页面要跟着数据刷新（打字时不重画输入框所在的卡片） */
function refreshOrch() {
  const r = route();
  if (r.name === 'needs') renderNeeds();
  else if (r.name === 'task') renderTask(r.id);
  else if (r.name === 'tasks' && S.supervisor) render();
  else if (isSupView()) supChrome();
}

/** 需要你：等你处理的会话（按事项分组）+ 等你批准的计划 */
function renderNeeds() {
  const typing = document.activeElement?.dataset?.ichatTa ?? document.activeElement?.dataset?.askIn;
  const prevScroll = restoreScroll();
  // 和首页横幅同一个来源：按事项分组，每件都有“要你做什么”和能直接处理的按钮
  if (S.supervisor && !S.events.has(S.supervisor.id)) subscribe(S.supervisor.id); // 总管带按钮问你的事在总管聊天里
  const items = needsItems();
  const nameOf = AwenQuiet.namer();
  const key = route().id;
  const groups = []; // 顺序在 needsItems 里排好了（同一事项的挨着），这里只把挨着的归成一组
  for (const it of items) {
    if (groups.at(-1)?.[0] === it.taskId) groups.at(-1)[1].push(it);
    else groups.push([it.taskId, [it]]);
  }
  // 额度还没恢复的：只是状态，列在最后一行，不算件数
  const quota = pendingSessions().filter(sysWaiting);
  const html = `
    ${S.supervisor && window.AwenAskTab && !isDesk()
      ? `<header class="bar main-bar">${AwenDrawer.btn()}${curMachineBar()}
        <button class="icon-btn" data-action="settings" aria-label="设置">${ic('settings')}</button>
        <button class="icon-btn" data-action="main-more" aria-label="更多：全部会话、设置">${ic('more')}</button></header>${AwenAskTab.seg('needs', items.length)}`
      : `<header class="bar">${isDesk() ? '' : `<button class="back" data-action="back" aria-label="返回">${ic('back')}</button>`}
      <div class="title">待你处理<small>${items.length ? `${items.length} 件` : '都处理完了'}</small></div></header>`}
    <main class="page needs-page">
      ${key ? AwenAskTab.focusHtml(key) : `
      ${window.AwenTogether?.offers() ?? ''}
      ${items.length ? '<p class="muted small needs-sub">要你授权、拍板、动手、验收的都在这；处理一条消一条。</p>' : ''}
      ${groups
        .map(([tid, list]) => {
          const t = S.tasks.find((x) => x.id === tid);
          return `<h2>${t ? `<a href="#/t/${esc(t.id)}">${tnoHtml(t)}${esc(t.title)}</a>${nameOf(t) ? `<small class="qt-np">${esc(nameOf(t))}</small>` : ''}` : '不属于事项'}</h2>${list.map((it) => needsItemHtml(it, { where: !t || it.kind === 'session' })).join('')}`;
        })
        .join('')}
      ${items.length ? '' : '<div class="empty-state">都处理完了，没有要你管的事 👌<br><small class="muted">新的一来会提醒你</small></div>'}
      ${quota.length ? `<div class="needs-status muted small">${ic('clock')}${quota.length} 个事项被打断了，会自动继续或在等额度恢复（不用你管）：${quota.map((s) => `<a href="#/s/${esc(s.id)}">${esc(shortTitle(s.title))}</a><span class="ns-why">（${esc(sysText(s))}）</span>`).join('、')}</div>` : ''}
      ${S.machines
        .filter((m) => m.update && UPDATE_BUSY.includes(m.update.phase))
        .map((m) => `<div class="needs-status muted small"><span class="spinner"></span>${esc(m.name)}：${esc(m.update.text)}（不用你管）</div>`)
        .join('')}
      `}
    </main>`;
  if (!key && typing && document.activeElement?.isConnected) return; // 正在“和它聊”或问题卡片里打字：先不重画
  if (view.__html === html) return;
  const tok = S.sameView ? AwenScroll.save($('.page')) : null;
  view.innerHTML = view.__html = html;
  $('.page').scrollTop = key && !S.sameView ? 0 : prevScroll;
  if (tok?.key) AwenScroll.restore(tok, $('.page'));
}

// ---- 事项页 ----

/** 卡片和按钮上提到了会话、却没有一个在这个事项里（以前总管把不相干的消息归到事项里） */
function foreignSupMsg(ev, t) {
  if (ev.plan || ev.ask) return false;
  const ids = [...(ev.cards ?? []), ...(ev.options ?? []).flatMap((o) => (o.sessionId ? [o.sessionId] : o.sessionIds ?? []))];
  return ids.length > 0 && !ids.some((id) => t.sessionIds.includes(id));
}

/** 旧事项（改版前）在总管聊天里关于它的消息：只读显示在已关闭的旧事项页上 */
function taskChatHtml(t) {
  // 新消息由 relay 标 askedHere；老消息按顺序猜：你在这页说了话之后、到你那一轮结束前总管发的
  let askedHere = false;
  const list = (S.events.get(S.supervisor?.id) ?? []).filter((e) => {
    if (e.kind === 'user') askedHere = e.taskId === t.id;
    else if (e.kind === 'sup_round' && e.trigger === 'user') askedHere = false;
    if (e.taskId !== t.id) return false;
    return e.kind === 'user' || (e.kind === 'sup_msg' && (e.askedHere || askedHere || !foreignSupMsg(e, t)));
  });
  return list
    .slice(-30)
    .map((e) => (e.kind === 'user' ? supUserHtml(e) : supMsgHtml(e, { inTask: true })))
    .join('');
}

/** 旧计划（只读）：改版前总管的计划，迁移时存进 legacy */
function legacyPlanHtml(t) {
  const L = t.legacy;
  if (!L) return '';
  const steps = L.steps ?? [];
  const notes = [['进展', L.progress], ['下一步', L.nextStep], ['卡在', L.blocker]].filter(([, v]) => v);
  if (!steps.length && !notes.length) return '';
  return `${steps.length ? `<ol class="legacy-steps">${steps
    .map((x) => `<li><span class="ls-title">${esc(x.title)}</span><small class="ls-st st-${esc(x.state)}">${esc(LEGACY_STEP_LABEL[x.state] ?? x.state ?? '')}</small>${x.sessionId && S.sessions.get(x.sessionId) ? workerCard(x.sessionId) : ''}</li>`)
    .join('')}</ol>` : ''}
    ${L.approvedAt ? `<p class="muted small">你 ${esc(new Date(L.approvedAt).toLocaleString())} 批准过这个计划。</p>` : steps.length ? '<p class="muted small">这个计划当时还没批准。</p>' : ''}
    ${notes.map(([k, v]) => `<div class="tnote"><span>${k}</span><p>${esc(v)}</p></div>`).join('')}`;
}

function renderTask(id, force = false) {
  // 正在填表（新建 / 编辑）：数据变了也不打断输入；force 是换了页面
  if (id === 'new') return force || !$('#nt-text') ? renderNewTask() : lmNewSync(); // 新建事项：照新会话的样子（leadmodel.js）
  const t = S.tasks.find((x) => x.id === id);
  if (S.taskEdit === id && t) return force || !$('#task-form') ? renderTaskForm(t) : undefined;
  if (!t) {
    view.__html = null;
    view.innerHTML = `<header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>${AwenCalm.exitBtn()}<div class="title">事项</div></header>
      <main class="page"><div class="empty-state">${S.connected ? '这个事项不存在了' : '正在加载…'}</div></main>`;
    return;
  }
  boardSeeTask(t.id); // 在看这个事项：看板上它的“新”下次就不标了
  if (t.direct && t.sessionIds[0]) return renderSession(t.sessionIds[0]);
  AwenTaskRead.seeTask(t); // 它下面的会话都算看过（所有设备同步，taskread.js）
  if (t.leadId) return renderLeadTask(t, force);
  // 改版前就关闭了的旧事项：只读（旧计划、当时的工人、和总管的聊天）；重新打开就交给负责 AI
  if (S.supervisor) subscribe(S.supervisor.id);
  const ss = taskSessions(t);
  const chat = taskChatHtml(t);
  const body = `
      <div class="task-head">
        <h1 class="task-title">${tnoHtml(t)}${esc(t.title)}</h1>
        ${window.AwenTitles?.prevHtml(t) ?? ''}
        ${t.goal ? `<p class="task-goal">目标：${esc(t.goal)}</p>` : ''}
        <div class="task-st"><span class="sdot st-done"></span><span>${t.status === 'closed' ? '已关闭' : '旧事项'}</span></div>
      </div>
      <p class="muted small">这是改版前的旧事项，下面是当时的记录（只读）。要接着做请新开一个事项。</p>
      ${legacyPlanHtml(t) ? `<h2>旧计划（只读）</h2><div class="card legacy-card">${legacyPlanHtml(t)}</div>` : ''}
      ${ss.length ? `<h2>相关会话 <span class="h2-n">${ss.length}</span></h2><div class="wcards task-sess">${ss.map((s) => workerCard(s.id)).join('')}</div>` : ''}
      ${chat ? `<h2>当时和 Awen 的聊天</h2><div class="task-chat">${chat}</div>` : ''}`;
  const head = `<header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>${AwenDrawer.btn(true)}${AwenCalm.exitBtn()}
      <div class="title">事项<small>${t.status === 'closed' ? '已完成' : '旧事项'}</small></div>
      ${AwenCalm.splitBtn(`#/t/${t.id}`)}<button class="icon-btn" data-action="task-menu" data-tid="${esc(t.id)}" aria-label="更多" title="更多">${ic('more')}</button></header>`;
  const html = `${head}<main class="page task-page">${body}</main>`;
  if (!force && view.__html === html) return;
  view.innerHTML = view.__html = html;
  $('.page').scrollTop = force ? restoreScroll() : 0;
}

// ---- 事项的状态；旧流程（负责 AI）的事项：只读看当时的聊天 ----

/** 观察中（旧流程的负责 AI 标做完时带了观察期）：“观察中 · 还剩N天 · 复发M次” */
const taskWatching = (t) => !!t?.watch && t.status !== 'closed' && !t.watch.endedAt;
function watchLabel(w) {
  const left = w.checkAt || w.until <= Date.now() ? '到期核对中' : `还剩${Math.max(1, Math.ceil((w.until - Date.now()) / 86400000))}天`;
  return `观察中 · ${left} · 复发${w.relapses ?? 0}次`;
}

const takenText = (t) => `已由 ${t.takenOver.no ? '#' + t.takenOver.no : `「${t.takenOver.title}」`} 接手`;
function leadTaskState(t) {
  if (t.takenOver) return { dot: 'paused', text: takenText(t) };
  if (t.pauseState) return { dot: 'paused', text: '已暂停，等你恢复' };
  if (taskParked(t)) return { dot: 'paused', text: `先放着：${(taskAskGist(t) ?? '').split('\n')[0]}` };
  // relay 算的看板状态（和看板同一套分类）：等你 / 在等什么写明白
  const bg = t.board && AwenBoard.groupOf(t.board);
  if (bg === 'ask') return { dot: 'wait', warn: true, text: AwenBoard.stateLine(t.board, Date.now(), boardHhmm) };
  if (taskWatching(t)) return { dot: 'watch', text: watchLabel(t.watch) };
  if (bg === 'waiting') return { dot: 'paused', text: AwenBoard.stateLine(t.board, Date.now(), boardHhmm) };
  // 看板算“已停”：左栏 / 事项列表也标出来（以前落到灰点 + 现状，看不出停了）
  if (bg === 'stopped') return { dot: 'stall', warn: true, text: AwenBoard.stateLine(t.board, Date.now(), boardHhmm) };
  const ss = taskSessions(t).filter((s) => !s.archivedAt);
  const run = ss.find((s) => s.state === 'running');
  // 看板算“在干活”但没有工人在跑（马上自动续做 / 排着的活马上开始）：和看板一样算在干活
  if (bg === 'running' && !run) return { dot: 'run', text: AwenBoard.stateLine(t.board, Date.now(), boardHhmm) };
  // 有工人在干活：先用写好的现状（会跟着进展更新），没写过才用工人名（开工时起的，不会变）
  if (run) return { dot: 'run', text: t.statusText?.trim() ? t.statusText.trim().split('\n')[0] : `正在：${shortTitle(run.title)}` };
  const off = ss.find((s) => s.pending && sysWaiting(s));
  if (off) return { dot: 'paused', text: `⚠ ${sysText(off)}` };
  return { dot: 'idle', text: (t.statusText || t.goal || `${ss.length} 个会话`).split('\n')[0] };
}

/** leadfeed.js 没加载上（部署重启时正好打开页面）：照常显示，只是系统提示不分轻重、工人卡片没有进度条 */
const LEAD_FEED_FALLBACK = { sysClass: () => '', progressHtml: () => '', workerNow: (s) => ({ text: s?.activity?.text || '正在做…', done: 0, total: 0 }) };
const leadFeed = () => window.AwenLeadFeed ?? LEAD_FEED_FALLBACK;

/** 负责 AI 聊天里的一条。画某一条出错时只这一条显示“显示不了”，不能让整个聊天卡在“正在加载…” */
function leadEventHtml(ev) {
  try {
    return leadEventHtmlRaw(ev);
  } catch (err) {
    console.error('[lead] 这条显示不了', ev?.seq, err);
    return `<div class="lead-sys muted">${ic('alert')}<span>这条消息显示不了（${esc(err?.message ?? err)}）</span><time>${fmtClock(ev?.ts)}</time></div>`;
  }
}

function leadEventHtmlRaw(ev) {
  // 你回答了某个具体问题（点按钮或在问题挂着时打字）：上面一行小字标出回答的是哪个问题
  if (ev.kind === 'user' && ev.answer)
    return `<div class="lead-answer-of muted small">回答：${esc(String(ev.answer.q).replace(/[*_`#>~]+/g, ''))}</div>${supUserHtml(ev)}`;
  if (ev.kind === 'user') return supUserHtml(ev);
  if (ev.kind === 'notice') return `<div class="lead-sys${leadFeed().sysClass(ev.text)}">${ic('alert')}<span>${esc(ev.text)}</span><time>${fmtClock(ev.ts)}</time></div>`;
  if (ev.kind === 'sup_round') return ev.ok === false && ev.error ? `<div class="lead-sys muted tone-warn">${ic('alert')}<span>这一轮没跑完：${esc(ev.error)}</span><time>${fmtClock(ev.ts)}</time></div>` : '';
  if (ev.kind === 'deliver') return deliverHtml(ev);
  if (ev.kind !== 'lead_msg') return '';
  if (ev.migrated) return leadMigratedHtml(ev);
  // 秘书转来的：像一条消息那样完整显示，标明是秘书转来的（不是你在这里说的，也不算确认）
  const rel = ev.relayed || (ev.system && /^(用户让(?:秘书|Awen )转来|(?:秘书|Awen )转来)：/.test(ev.text) ? 'old' : '');
  if (rel) {
    const m = /^(用户让(?:秘书|Awen )转来|(?:秘书|Awen )转来)：/.exec(ev.text);
    const who = (m?.[1] ?? (ev.relayed === 'user' ? '用户让 Awen 转来' : 'Awen 转来')).replace(/^用户让(?:秘书|Awen )转来$/, '你让 Awen 转来').replace(/^秘书转来$/, 'Awen 转来');
    // 一起转来的附件（你在秘书聊天里发的图片）显示成缩略图
    const text = m ? ev.text.slice(m[0].length) : ev.text;
    const i = text.indexOf(ATT_MARK);
    const atts = i < 0 ? '' : userAttachments(text.slice(i));
    return `<div class="msg assistant md sup-msg lead-msg relayed" data-seq="${ev.seq}"><div class="sup-who">${ic('chat')}<span>Awen</span><time>${fmtClock(ev.ts)}</time><span class="sup-flag">${esc(who)}</span></div>
    <div class="md-body">${markdown(i < 0 ? text : text.slice(0, i))}</div>${atts}</div>`;
  }
  if (ev.system) return `<div class="lead-sys${leadFeed().sysClass(ev.text)}">${ic('alert')}<div class="md-body">${markdown(ev.text)}</div><time>${fmtClock(ev.ts)}</time></div>`;
  // 负责 AI 替你回答了工人的问题：负责 AI → 工人。标签、“看工人”、时间在上面一行小字，正文通栏
  if (ev.answered) return `<div class="msg lead-msg lead-ans role-lead" data-seq="${ev.seq}"><div class="sup-who">${roleTag('lead')}<a class="to-worker" href="#/s/${esc(ev.answered)}">${ic('tool')}看详情</a><time>${fmtClock(ev.ts)}</time></div>
    <div class="lead-ans-body">${esc(ev.text)}</div></div>`;
  const flag = ev.confirm ? '<span class="sup-flag act">要你确认</span>' : ev.awaitUser ? '<span class="sup-flag act">等你回答</span>' : '';
  return `<div class="msg assistant md sup-msg lead-msg role-lead${ev.confirm || ev.awaitUser ? ' lead-ask' : ''}" data-seq="${ev.seq}"><div class="sup-who">${roleTag('lead')}<time>${fmtClock(ev.ts)}</time>${flag}</div>
    <div class="md-body">${markdown(ev.text)}</div></div>`;
}

/** 从旧总管聊天迁移来的一条：按原来是谁说的显示成对话（你的话在右边，总管的话完整显示一次） */
function leadMigratedHtml(ev) {
  const m = /^(用户|总管|秘书|Awen)：/.exec(ev.text);
  const body = m ? ev.text.slice(m[0].length) : ev.text;
  const tag = '<span class="sup-flag">旧聊天</span>';
  if (m?.[1] === '用户') return supUserHtml({ ...ev, text: body });
  return `<div class="msg assistant md sup-msg lead-msg migrated" data-seq="${ev.seq}"><div class="sup-who">${ic('mark')}<span>Awen</span><time>${fmtClock(ev.ts)}</time>${tag}</div>
    <div class="md-body">${markdown(dedupeHead(body))}</div></div>`;
}

/** 旧流程（负责 AI）的事项：只读看当时的聊天（旧流程已经停了，这些事项都关了；要接着做请新开一个事项） */
function renderLeadTask(t, force = false) {
  subscribe(t.leadId);
  const evs = S.events.get(t.leadId) ?? [];
  const st = taskState(t);
  const chat = evs.map(leadEventHtml).join('');
  const body = `
      <div class="task-head">
        ${window.AwenTitles?.prevHtml(t) ?? ''}
        ${t.goal ? `<p class="task-goal">目标：${esc(t.goal)}</p>` : ''}
        ${t.acceptance ? `<p class="task-goal">验收 · ${esc(t.acceptance)}</p>` : ''}
        ${(t.related || []).map(id => S.tasks.find(x => x.id === id)).filter(Boolean).map(x => `<a class="link" href="#/t/${encodeURIComponent(x.id)}">关联 · ${esc(x.title)}</a>`).join(' ')}
        <div class="task-st"><span class="sdot st-${st.dot}"></span><span class="${st.warn ? 'warn' : ''}">${esc(plainLine(st.text))}</span></div>
        ${t.statusText ? `<p class="lead-status"><b>现状</b>${esc(t.statusText)}</p>` : ''}
        ${legacyPlanHtml(t) ? `<details class="lead-legacy"${S.taskOpen.has('lg:' + t.id) ? ' open' : ''} data-tid="${esc(t.id)}"><summary>旧计划（只读）</summary>${legacyPlanHtml(t)}</details>` : ''}
      </div>
      <p class="muted small lead-readonly">这是旧流程的事项，下面是当时的记录（只读）。要接着做请新开一个事项。</p>
      <div class="task-chat lead-chat">${chat || (evs.shown ? '' : '<div class="muted small">正在加载…</div>')}</div>`;
  const head = `<header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>${AwenDrawer.btn(true)}${AwenCalm.exitBtn()}
      <div class="title">${tnoHtml(t)}${esc(t.title)}${taskPulseHtml(t)}</div>
      ${AwenCalm.splitBtn(`#/t/${t.id}`)}<button class="icon-btn" data-action="task-menu" data-tid="${esc(t.id)}" aria-label="更多" title="更多">${ic('more')}</button></header>`;
  const page = $('.page.task-page');
  if (page && !force && page.dataset.leadTid === t.id) {
    if (page.__html !== body) {
      const nearBottom = page.scrollHeight - page.scrollTop - page.clientHeight < 80;
      // 不在底部：按视野里的消息锚点保持位置（新消息不把你拉走）
      const tok = nearBottom ? null : AwenScroll.save(page);
      page.innerHTML = page.__html = body;
      if (nearBottom) page.scrollTop = page.scrollHeight;
      else AwenScroll.restore(tok, page);
    }
    $('.bar').outerHTML = head;
    syncTaskWorkers(t);
    bindLeadWorkers();
    return;
  }
  view.__html = null;
  const workers = taskWorkersHtml(t);
  view.innerHTML = `${head}${workers}${window.artBarHtml?.('task', t.id) ?? ''}
    <main class="page task-page" data-lead-tid="${esc(t.id)}">${body}</main>`;
  $('.page').__html = body;
  $('#task-workers').__html = workers;
  bindLeadWorkers();
  // 打开时停在最新的消息；电脑上右栏随后才画出来，等这一帧排好版再贴到底一次
  const pg = $('.page');
  pg.scrollTop = pg.scrollHeight;
  requestAnimationFrame(() => pg.isConnected && (pg.scrollTop = pg.scrollHeight));
}

/** 工人栏、“更多”、“已归档”、旧计划的展开 / 收起：记住（重画时不跳回去） */
function bindLeadWorkers() {
  for (const d of document.querySelectorAll('#task-workers details[data-key]')) {
    d.ontoggle = () => (d.open ? S.taskOpen.add(d.dataset.key) : S.taskOpen.delete(d.dataset.key));
  }
  const g = $('.lead-legacy');
  if (g) g.ontoggle = () => (g.open ? S.taskOpen.add('lg:' + g.dataset.tid) : S.taskOpen.delete('lg:' + g.dataset.tid));
}

// ---- 事项页的工人：顶栏标题下面一行小字（默认收起），点了在顶栏下面原地展开工人列表，不随聊天滚走、不挤占聊天 ----

/** 工人栏里先列几个，剩下的收在“再显示 N 个”里 */
const TW_SHOW = 5;
/** 工人的状态分组（排序用：要注意的在前） */
const TW_ORDER = { attn: 0, run: 1, busy: 2, paused: 3, done: 4, idle: 5, arch: 6 };

/** 一个工人的状态：dot 状态点、key 分组、label 文字 */
function workerStatus(s) {
  if (s.archivedAt) return { dot: 'idle', key: 'arch', label: '已归档' };
  const st = sessStatus(s);
  const sys = sysText(s);
  const attn = (st === 'wait' || st === 'failed') && !sysWaiting(s);
  if (sys) return { dot: st, key: attn ? 'attn' : st === 'run' ? 'run' : 'paused', label: sys };
  if (st === 'wait') return { dot: st, key: attn ? 'attn' : 'paused', label: PENDING_SHORT[s.pending.kind] ?? '等你' };
  if (st === 'failed') return { dot: st, key: 'attn', label: '出错' };
  if (st === 'run') return { dot: st, key: 'run', label: '运行中' };
  if (st === 'queued') return { dot: st, key: 'busy', label: '排队中' };
  if (st === 'waiting') return { dot: st, key: 'busy', label: s.pending?.held ? '等 Awen 定' : '等外部' };
  if (st === 'done') return { dot: st, key: 'done', label: '做完了' };
  return { dot: 'idle', key: 'idle', label: s.state === 'stopped' ? '已停止' : '空闲' };
}

/** 工人所在的电脑和项目（总是带电脑名；电脑离线 / 已移除时注明） */
function workerWhere(s) {
  const m = machineOf(s.projectId);
  const p = S.projects.find((x) => x.id === s.projectId);
  const proj = p?.name ?? (String(s.projectId ?? '').split('/').slice(1).join('/') || s.projectId);
  return { text: `${m ? m.name : '电脑已移除'} · ${proj}`, offline: !m || !m.online };
}

/** 工人最近在做什么 / 最后的总结（一行） */
function workerActivity(s) {
  const first = (x) => plainLine(String(x ?? '').split('\n').find((l) => plainLine(l)) ?? '');
  const p = s.pending;
  if (p?.text && !p.sys) return first(p.text);
  if (s.state === 'running') return leadFeed().workerNow(s).text; // 中文短摘要（leadfeed.js），不再显示英文原文“最近：…”
  if (s.waiting?.reason) return `在等：${first(s.waiting.reason)}`;
  if (s.resWait?.cap) return s.resWait.reason;
  if (s.resWait?.reason) return `等资源：${first(s.resWait.reason)}`;
  const sum = s.done?.summary || lastReport(s);
  if (sum) return `总结：${first(sum)}`;
  return first(s.preview);
}

/** 一段时长的说法：刚刚 / N 分钟 / N 小时 / N 天 */
function spanText(ms) {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return '';
  if (m < 60) return `${m} 分钟`;
  if (m < 1440) return `${Math.floor(m / 60)} 小时`;
  return `${Math.floor(m / 1440)} 天`;
}

/** 负责 AI 和所有工人都停了多久算“都停了”（标橙色） */
const TASK_STALL_MS = 30 * 60_000;

/** 工人栏里的一行：标题 + 状态；电脑 · 项目；最后在做什么（或总结）· 时间。点了进它的会话 */
function taskWorkerRow(s) {
  const st = workerStatus(s);
  const w = workerWhere(s);
  const act = workerActivity(s);
  return `<a class="tw${s.archivedAt ? ' arch' : ''}" href="#/s/${esc(s.id)}" data-sid="${esc(s.id)}"><span class="sdot st-${st.dot}"></span>
    <span class="tw-main"><span class="tw-top"><b>${esc(shortTitle(s.title))}</b><span class="tw-st k-${st.key}">${esc(st.label)}</span></span>
      <small class="tw-where${w.offline ? ' off' : ''}">${esc(w.text)}${w.offline ? '（离线）' : ''}</small>
      <span class="tw-act">${act ? `<span class="tw-what">${esc(act)}</span><i>·</i>` : ''}<time>${esc(timeAgo(s.updatedAt))}</time></span>${leadFeed().progressHtml(s)}</span>${ic('right')}</a>`;
}

/**
 * 事项页标题下面那行小字（工人栏收起时）：几个工人、在跑 / 在等回答 / 最近什么时候有动静。
 * 所有工人都停了、事项还没做完、又有一阵子没动静：“都停了 · N 分钟没动静”（stall，标橙色）。
 * 在等你回答 / 确认、工人在等外部的事、额度用完会自动继续、还没有工人：都不算“都停了”
 */
function taskPulse(t, now = Date.now()) {
  const ws = taskSessions(t);
  const live = ws.filter((s) => !s.archivedAt);
  const run = live.filter((s) => s.state === 'running').length;
  const busy = live.some((s) => s.queued?.length && !s.queuePaused);
  const asking = live.filter((s) => s.pending && !s.pending.sys && !s.pending.held && !sysWaiting(s)).length;
  const external = live.filter((s) => s.waiting && !s.pending).length;
  const resuming = live.some((s) => sysWaiting(s));
  const evs = S.events.get(t.leadId) ?? [];
  const last = Math.max(t.updatedAt ?? 0, evs.at(-1)?.ts ?? 0, ...live.map((s) => s.updatedAt ?? 0));
  const quiet = spanText(now - last);
  const parts = [live.length ? `${live.length} 个会话` : ws.length ? '会话都归档了' : '还没有会话'];
  if (t.status === 'closed') return { dot: 'done', text: ['已完成', ...parts].join(' · ') };
  if (t.confirm) parts.push('要你确认');
  else if (t.awaiting) parts.push('等你回答');
  if (run) parts.push(`${run} 个在跑`);
  if (asking) parts.push(`${asking} 个在等回答`);
  if (external) parts.push(`${external} 个在等外部`);
  if (resuming) parts.push('有会话会自动继续');
  const moving = run || busy;
  const excused = t.confirm || t.awaiting || external || resuming || !live.length;
  if (!moving && !excused && now - last >= TASK_STALL_MS) return { dot: 'stall', stall: true, text: `都停了 · ${quiet}没动静` };
  // 手机上一行放得下：已经有两件以上要说的就不写时间
  if (last && parts.length <= 2) parts.push(quiet ? `${quiet}前有动静` : '刚刚有动静');
  // 橙色只留给“都停了”：在跑是蓝点，在等回答是深色点，其他灰点
  const dot = moving ? 'run' : t.confirm || t.awaiting || asking ? 'task' : 'idle';
  return { dot, text: parts.join(' · ') };
}

/** 事项页顶栏标题下面那行小字：点了在下面原地展开 / 收起工人列表 */
function taskPulseHtml(t) {
  const p = taskPulse(t);
  const open = S.taskOpen.has('w:' + t.id);
  return `<button class="tw-sum${p.stall ? ' stall' : ''}" data-action="tw-toggle" data-tid="${esc(t.id)}" aria-expanded="${open}" aria-controls="task-workers" title="${open ? '收起会话' : '看会话'}">
    <span class="sdot st-${p.dot}"></span><span class="tw-sum-text">${esc(p.text)}</span><span class="chev${open ? ' open' : ''}">${ic('right')}</span></button>`;
}

/** 展开的工人列表（在顶栏下面原地展开，自己滚动，不挤掉聊天）；收起时是空的 */
function taskWorkersHtml(t) {
  const tid = esc(t.id);
  if (!S.taskOpen.has('w:' + t.id)) return `<div id="task-workers" class="tw-panel" data-tid="${tid}" hidden></div>`;
  const ws = taskSessions(t);
  const live = ws.filter((s) => !s.archivedAt);
  const archived = ws.filter((s) => s.archivedAt);
  const sorted = [...live].sort((a, b) => TW_ORDER[workerStatus(a).key] - TW_ORDER[workerStatus(b).key] || b.updatedAt - a.updatedAt);
  const head = sorted.slice(0, TW_SHOW);
  const rest = sorted.slice(TW_SHOW);
  const sub = (key, label, list) =>
    `<details class="tw-more" data-key="${key}"${S.taskOpen.has(key) ? ' open' : ''}><summary>${label}<span class="chev">${ic('right')}</span></summary>${list.map(taskWorkerRow).join('')}</details>`;
  return `<div id="task-workers" class="tw-panel" data-tid="${tid}"><div class="tw-list">
      ${head.map(taskWorkerRow).join('') || `<div class="muted small tw-empty">${archived.length ? '会话都归档了' : '还没有会话'}</div>`}
      ${rest.length ? sub('wm:' + t.id, `再显示 ${rest.length} 个`, rest) : ''}
      ${archived.length ? sub('wa:' + t.id, `已归档 ${archived.length} 个`, archived) : ''}
    </div></div>`;
}

/** 点标题下面那行小字：展开 / 收起工人列表（记住，重画时不跳回去） */
function toggleTaskWorkers(tid) {
  const k = 'w:' + tid;
  S.taskOpen.has(k) ? S.taskOpen.delete(k) : S.taskOpen.add(k);
  const t = S.tasks.find((x) => x.id === tid);
  if (!t) return;
  const sum = $('.bar .tw-sum');
  if (sum) sum.outerHTML = taskPulseHtml(t);
  syncTaskWorkers(t);
}

/** 数据变了只换工人列表（展开的列表保持原来的滚动位置） */
function syncTaskWorkers(t) {
  const el = $('#task-workers');
  const html = taskWorkersHtml(t);
  if (!el || el.__html === html) return;
  const tok = AwenScroll.save(el.querySelector('.tw-list'));
  el.outerHTML = html;
  const nu = $('#task-workers');
  nu.__html = html;
  AwenScroll.restore(tok, nu.querySelector('.tw-list'));
  bindLeadWorkers();
}

/** 电脑右栏：事项涉及的项目、会话、计划批准情况 */
function taskRailHtml(t) {
  const projs = [...new Set([...(t.legacy?.steps ?? []).map((x) => x.projectId), ...taskSessions(t).map((s) => s.projectId)].filter(Boolean))];
  const ss = taskSessions(t);
  return `<div class="trail">
    <h3>涉及项目</h3>${projs.map((pid) => {
      const p = S.projects.find((x) => x.id === pid);
      return `<div class="trail-proj">${ic('folder')}<div><b>${esc(projectLabel(pid))}</b>${p?.desc ? `<small>${esc(p.desc)}</small>` : ''}</div></div>`;
    }).join('') || '<div class="muted small">还没有</div>'}
    <h3>会话</h3>${ss.map((s) => `<a class="trail-s" href="#/s/${esc(s.id)}"><span class="sdot st-${sessStatus(s)}"></span><span>${esc(shortTitle(s.title))}</span></a>`).join('') || '<div class="muted small">还没有</div>'}
    <h3>旧事项</h3><p class="small">${
      t.leadId
        ? '旧版流程的事项，只能看记录。要接着做请新开一个事项。'
        : '改版前就关闭了的旧事项（只读）。'
    }</p>
  </div>`;
}

/** 电脑左栏的事项：一行一个（状态点、标题、第几步），可以展开看它的会话 */
/** 左栏里算“当前”的事项：分栏开着的事项 / 工人优先（panel.js），否则看地址。渲染和点击都用它，口径一致 */
function sideCurTaskId() {
  const pf = panelFocus();
  if (pf) return pf.taskId;
  const r = route();
  const cs = curSession();
  return r.name === 'task' ? r.id : cs ? taskOfSession(cs.id)?.id ?? null : null;
}
/**
 * 左栏事项展开没展开：用户点过就按用户的（S.sideTaskExp 记 true / false）；没点过的，当前事项默认展开。
 * 换选中到另一个事项时，清掉它之前“收起”的记录，让新选中的照常自动展开。
 */
S.sideTaskExp = new Map();
S.sideMachOpen = new Map(); // “电脑和会话”里每台电脑展开没展开（用户点过才记）
function sideTaskExpanded(id, curTask) {
  if (curTask !== S.sideCurTask) {
    S.sideCurTask = curTask;
    if (curTask && S.sideTaskExp.get(curTask) === false) S.sideTaskExp.delete(curTask);
  }
  return S.sideTaskExp.get(id) ?? id === curTask;
}
function toggleSideTask(id) {
  S.sideTaskExp.set(id, !sideTaskExpanded(id, sideCurTaskId()));
  scheduleShell();
}
// 点事项行只负责选中（打开它），展开 / 收起只靠左边的箭头（.side-tn），两者分开

S.sideShut = new Set((() => { try { return JSON.parse(storage.get('awen.sideShut') || '[]'); } catch { return []; } })()); // 左栏里收起来的项目（记在这台设备上）

/** fill：下面没展开“工人和电脑”，事项列表占满左栏剩下的高度 */
function sideTasksHtml(fill) {
  const r = route();
  const cs = curSession();
  const pf = panelFocus(); // 分栏里开着的事项 / 执行 AI（panel.js）
  const curTask = sideCurTaskId();
  const curSid = pf ? pf.sessionId : cs?.id;
  let anyExp = false;
  const row = (t, as) => {
      const ss = t.direct ? [] : taskSessions(t).filter((s) => !s.archivedAt);
      const exp = ss.length > 0 && sideTaskExpanded(t.id, curTask);
      if (exp) anyExp = true;
      const active = t.direct ? curTask === t.id : pf ? !pf.sessionId && pf.taskId === t.id : r.name === 'task' && r.id === t.id;
      // 选中：实底 + 深绿竖条；展开：只转箭头；正看着它的某个工人：标题加深（anc）
      const anc = !active && !!curSid && ss.some((s) => s.id === curSid);
      return `<div class="side-t-row${active ? ' sel' : ''}${anc ? ' anc' : ''}">
        ${ss.length ? `<button class="side-tn" data-action="side-task-toggle" data-tid="${esc(t.id)}" aria-expanded="${exp}" title="${exp ? '收起会话' : '展开会话'}"><span class="chev${exp ? ' open' : ''}">${ic('right')}</span></button>` : '<span class="side-tn ph"></span>'}
        ${taskLineHtml(t, { side: true, active, as })}${exp ? '' : AwenSide.count(ss.map(sessStatus))}</div>
        ${exp ? `<div class="side-tkids">${ss.map((s) => { const st = sessStatus(s); return `<a class="side-s side-ts${s.id === curSid ? ' active' : ''}" href="#/s/${esc(s.id)}" title="${esc(STATUS_LABEL[st] ?? '')}"><span class="side-st">${esc(shortTitle(s.title))}</span>${AwenSide.chip(st, { compactDone: true })}</a>`; }).join('')}</div>` : ''}`;
  };
  // 按项目分（同一个仓库算一个项目，projside.js），点项目名进项目页
  // 在跑的、等你定的摊开；在盯着的、已暂停的收在自己项目下面（quietlist.js）
  const asked = new Set(needsItems().map((i) => i.taskId).filter(Boolean));
  const items = S.tasks.filter((t) => t.status !== 'closed').map((t) => ({ t, k: AwenQuiet.of(t, asked) }));
  const projRows = AwenProj.byProject(items, plocSideKeyOf()) // 同名的项目只列一次（projloc.js）
    .map((pg) => {
      const shut = S.sideShut.has(pg.key);
      // 收起就是全收起，选中的事项也不单独露出来；它在这个项目里就给项目行标一下（has-cur）
      const hasCur = shut && pg.items.some((x) => x.t.id === curTask);
      const body = shut ? '' : AwenQuiet.sideHtml(pg.key, pg.items, curTask, row);
      return plocSidePgRow({ key: pg.key, name: pg.name, counts: AwenProj.counts(pg.items), shut, hasCur }) + body;
    }).join('') + plocSideRows(); // 没有在做的事项的项目也常驻（projloc.js）
  // 已关闭的不在左栏列（只列正在跑的）；要找去「全部事项」
  const rows = projRows;
  return `<div class="side-sec">${S.supervisor ? `<a class="side-home side-sec-link${r.name === 'tasks' ? ' active' : ''}" href="#/tasks">全部事项</a>` : '<span>事项</span>'}${anyExp ? '<button class="side-new side-collapse" data-action="side-collapse-all" title="收起全部会话">全部收起</button>' : ''}${plocNewBtn()}<button class="side-new" data-action="task-new">${ic('plus')}新事项</button></div>
    <div class="side-tasks${fill ? ' fill' : ''}">${rows || '<div class="muted small side-empty">还没有事项</div>'}</div>`;
}

const ORCH_ACTIONS = {
  'ask-pin': () => {
    const el = route().name === 'session' ? $('#timeline > #pending-box') : supConfirmMsgEl();
    el?.scrollIntoView({ block: 'center', behavior: REDUCE_MOTION.matches ? 'auto' : 'smooth' });
  },
  'side-fold': (el) => {
    // 按现在看到的是展开还是收起来翻（正看着不属于事项的工人时是自动展开的，光翻存储收不回）
    const open = el.getAttribute('aria-expanded') === 'true';
    storage.set('rc_side_workers', open ? '0' : '1');
    S.sideWorkersShut = open ? el.dataset.cur || null : null;
    scheduleShell();
  },
  'main-more': () => mainMore(),
  'cur-machine': () => curMachineSheet(),
  'brief-toggle': (el) => {
    const id = el.dataset.sid;
    S.briefOpen.has(id) ? S.briefOpen.delete(id) : S.briefOpen.add(id);
    refreshOrch();
    if (['home', 'tasks', 'workers'].includes(route().name)) render();
  },
  'chat-open': (el) => openInlineChat(el.dataset.sid),
  'chat-close': () => {
    S.chatOpen = null;
    refreshOrch();
  },
  'chat-send': (el) => sendInlineChat(el.dataset.sid),
  'update-agents': (el) => updateAgents(el.dataset.mids.split(',').filter(Boolean), el),
  'wt-reclaim': (el) => wtReclaim(el.dataset.mid, el),
  'auto-resume-cancel': (el) => {
    const s = S.sessions.get(el.dataset.sid);
    if (!s || !wsSend({ t: 'auto_resume_cancel', sessionId: s.id })) return toast('未连接到服务器', 'err');
    if (s.autoResume) s.autoResume = { ...s.autoResume, at: undefined, off: 'cancelled' };
    updateBadge();
    route().name === 'session' ? updateSessionHeader() : refreshOrch();
    toast('不再自动继续：要接着做就点“继续”');
  },
  'update-seen': (el) => {
    S.updateSeen.add(el.dataset.key);
    updateBadge();
    refreshOrch();
  },
  'task-menu': (el) => {
    const t = S.tasks.find((x) => x.id === el.dataset.tid);
    if (!t) return;
    sheet(tnoText(t) + t.title, [
      { label: '编辑标题和目标', fn: () => ((S.taskEdit = t.id), renderTask(t.id)) },
      { label: '在这里开会话', fn: () => ((S.newTask = t.id), go('#/new')) },
      ...(window.AwenQuickFeedback ? [{ label: '反馈当前事项的问题', sub: '自动带脱敏现场和最近报错发给开发者', fn: () => window.AwenQuickFeedback.openForTask(t, t.leadId || t.sessionIds?.[0]) }] : []),
      t.status === 'closed' && !t.direct
        ? null
        : t.status === 'closed'
        ? { label: '重新打开', fn: () => BRAIN_ACTIONS['task-status']({ dataset: { tid: t.id, status: 'in_progress' } }) }
        : { label: '标成已完成（关闭）', danger: true, fn: () => BRAIN_ACTIONS['task-status']({ dataset: { tid: t.id, status: 'closed' } }) },
    ].filter(Boolean));
  },
  'side-collapse-all': () => {
    const cur = sideCurTaskId();
    for (const t of S.tasks) if (sideTaskExpanded(t.id, cur)) S.sideTaskExp.set(t.id, false);
    scheduleShell();
  },
  'side-mach': (el) => {
    S.sideMachOpen.set(el.dataset.mid, el.getAttribute('aria-expanded') !== 'true');
    scheduleShell();
  },
  'tl-ws': (el) => {
    const id = el.dataset.tid;
    if (id === '*') AwenSide.mExp.clear();
    else AwenSide.mExp.has(id) ? AwenSide.mExp.delete(id) : AwenSide.mExp.add(id);
    render();
  },
  'side-task-toggle': (el, e) => {
    e.preventDefault();
    toggleSideTask(el.dataset.tid);
  },
  'pg-tab': (el) => {
    S.pgTab = el.dataset.tab;
    if (S.pgTab === '规矩' && !S.mem.info) S.mem.error = ''; // 点回「规矩」再读一次
    render();
  },
  'side-pg': (el) => {
    const k = el.dataset.g;
    if (el.dataset.empty) {
      const set = (S.sideEmptyOpen ??= new Set());
      set.has(k) ? set.delete(k) : set.add(k);
    } else {
      S.sideShut.has(k) ? S.sideShut.delete(k) : S.sideShut.add(k);
      storage.set('awen.sideShut', JSON.stringify([...S.sideShut]));
    }
    scheduleShell();
  },
  'drawer-open': () => AwenDrawer.set(true),
  'drawer-close': () => AwenDrawer.set(false, { focus: true }),
  'side-closed': (el, e) => {
    e.preventDefault();
    S.taskOpen.add('g:closed');
    go('#/tasks');
    render();
  },
};

// ---- 记忆（设置 → 记忆和规则 → 背景笔记） ----

/** 秘书记下的条目的标记（和 relay 的 SUP_TAG 一样）；旧数据里是“（总管记）”，一样认 */
const SUP_MEM_TAG = '（Awen 记）';
const SUP_MEM_OLD_TAGS = ['（秘书记）', '（总管记）'];
const MEM_BY = { user: '你改的', supervisor: 'Awen 改的', consolidate: '夜里整理的', restore: '恢复的' };
S.mem = { info: null, texts: new Map(), diff: null };

async function loadMemory() {
  try {
    await waitConnected();
    S.mem.info = await request({ t: 'mem_get' });
    S.mem.error = '';
  } catch (err) {
    S.mem.error = err.message;
  }
  if (route().name === 'memory') renderMemory();
}

async function memText(id) {
  if (!S.mem.texts.has(id)) S.mem.texts.set(id, (await request({ t: 'mem_version', id })).text);
  return S.mem.texts.get(id);
}

/** 按行对比（最长公共子序列），返回 [{t:' '|'+'|'-', s}] */
function lineDiff(a, b) {
  const A = a ? a.split('\n') : [];
  const B = b ? b.split('\n') : [];
  if (A.length * B.length > 4e6) return [...A.map((s) => ({ t: '-', s })), ...B.map((s) => ({ t: '+', s }))];
  const n = A.length;
  const m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      out.push({ t: ' ', s: A[i] });
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: '-', s: A[i++] });
    else out.push({ t: '+', s: B[j++] });
  }
  while (i < n) out.push({ t: '-', s: A[i++] });
  while (j < m) out.push({ t: '+', s: B[j++] });
  return out;
}

function diffHtml(d) {
  if (!d.some((x) => x.t !== ' ')) return '<div class="muted small mem-same">和前一个版本一样</div>';
  return `<div class="patch mem-diff">${d
    .map((x) => `<div class="${x.t === '+' ? 'd-add' : x.t === '-' ? 'd-del' : ''}">${x.t === ' ' ? '  ' : x.t + ' '}${esc(x.s)}</div>`)
    .join('')}</div>`;
}

/** “记忆”页顶上的两个标签：记得的偏好（#/settings/prefs）/ 背景笔记（#/settings/memory）；切换不进历史 */
function memTabs(on) {
  return ''; // 偏好和学到的规矩合并进了“我的规矩”（一份短文），不再分页
  return `<div class="sg-seg" role="tablist">${[['prefs', '记得的偏好'], ['memory', '背景笔记']]
    .map(([k, t]) => `<button type="button" role="tab" aria-selected="${k === on}" class="${k === on ? 'on' : ''}" data-action="mem-tab" data-tab="${k}">${t}</button>`)
    .join('')}</div>`;
}

function renderMemory() {
  const info = S.mem.info;
  const ta = $('#mem-text');
  const fresh = !ta; // 输入框已经在：只更新别的部分
  const prevScroll = fresh ? restoreScroll() : $('.page.mem-page')?.scrollTop ?? 0;
  const versions = info?.versions ?? [];
  const run = !!S.supervisor?.running;
  const vrows = versions
    .map((v, i) => {
      const open = S.mem.diff?.id === v.id;
      return `<div class="mem-v${open ? ' open' : ''}">
        <div class="row"><div class="row-main"><div class="row-title">${fmtClock(v.at)}${i === 0 ? ' <span class="tag git">现在</span>' : ''}</div>
          <div class="row-meta"><span>${MEM_BY[v.by] ?? esc(v.by)}</span><span>${v.size} 字</span></div></div>
          <button class="small-btn ghost" data-action="mem-diff" data-vid="${esc(v.id)}">${open ? '收起' : '看改动'}</button>
          ${i === 0 ? '' : `<button class="small-btn ghost" data-action="mem-restore" data-vid="${esc(v.id)}">恢复</button>`}</div>
        ${open ? `<div class="mem-diff-box">${S.mem.diff.html ?? '<div class="muted small">加载中…</div>'}</div>` : ''}</div>`;
    })
    .join('');
  const consolidate = `<p class="small">有新内容的那天夜里 3:00（账号时区）整理一次：合并重复的、删掉过时的，一次最多去掉四分之一，“默认终点”不动。改了什么会在聊天里告诉你前后对比，不满意能改回原样，也能在下面恢复整个版本。</p>
        <p class="muted small">${info?.consolidatedAt ? `上次整理：${fmtClock(info.consolidatedAt)}` : '还没整理过'}${info?.dirty ? ' · 有新内容等整理' : ''}</p>
        <div class="set-actions"><button class="small-btn ghost" data-action="mem-consolidate"${run || !(S.supervisor?.memoryOnline ?? S.supervisor?.online) || !info?.dirty ? ' disabled' : ''}>${run ? 'Awen 正忙…' : info && !info.dirty ? '没有新内容' : '现在整理一次'}</button></div>`;
  const list = vrows || `<div class="proj-empty">${info ? '还没有版本' : '加载中…'}</div>`;
  if (!fresh) {
    // 已经在这一页：只更新整理和版本，不动输入框（可能正在编辑）
    $('#mem-cons').innerHTML = consolidate;
    $('#mem-versions').innerHTML = list;
    $('#mem-vn').textContent = versions.length;
    const t = $('#mem-text');
    if (info && t.value === (t.dataset.base ?? '') && t.value !== info.text) t.value = info.text; // 没在改：跟上最新内容
    if (info && t.value === info.text) { t.dataset.base=info.text; t.dataset.version=info.version??''; }
    t.oninput?.();
    memRulesPaint();
    return;
  }
  view.__html = null;
  view.innerHTML = settingsFrame('memory', '我的规矩', `
    <main class="page home settings mem-page">
      ${memTabs('memory')}${setHeading('我的规矩')}
      ${S.mem.error ? `<p class="err-text small">${esc(S.mem.error)}</p>` : ''}
      <p class="muted small mem-intro">Awen 和各个事项都照这份规矩办事。点一条就能改，改完自动存；“通用”对所有项目，“项目 xx”只对那个项目，项目里写一条“默认终点：上线 / 合进主分支 / 提 MR / 只在本地”，Awen 接手事项时就做到那一步。你在聊天里说的、以后都适用的做法，Awen 会记一条（带日期）；每次改动都存版本，下面一键恢复。</p>
      <div id="mem-rules" class="mem-rules"></div>
      <div class="card set-card" id="mem-raw-card" hidden>
        <textarea data-version="${esc(info?.version??'')}" id="mem-text" class="mem-text" rows="14" spellcheck="false" placeholder="# 通用&#10;- 先说结论，简短&#10;&#10;# 项目：我的网站&#10;- 默认终点：提 MR&#10;- 先不要动数据库">${esc(info?.text ?? '')}</textarea>
        <div class="mem-foot"><span id="mem-count" class="muted small"></span>
          <button class="small-btn ghost" data-action="mem-revert" id="mem-revert">撤销修改</button>
          <button class="small-btn" data-action="mem-save" id="mem-save">保存</button></div>
        <div id="mem-sup"></div>
      </div>
      <h2>夜里整理</h2>
      <div class="card set-card" id="mem-cons">${consolidate}</div>
      <h2>最近的版本 <span class="h2-n" id="mem-vn">${versions.length}</span></h2>
      <div class="list" id="mem-versions">${list}</div>
      <p class="hint muted small">保留最近 10 个版本。“看改动”显示那一次改了什么，“恢复”把规矩换回那个版本（现在的内容也会留一个版本）。</p>
    </main>`);
  $('.page').scrollTop = prevScroll;
  const t = $('#mem-text');
  t.dataset.base = info?.text ?? '';
  t.oninput = () => {
    const info = S.mem.info;
    const n = t.value.trim().length;
    const lim = info?.limit ?? 20000;
    const c = $('#mem-count');
    c.textContent = n > lim ? `${n} 字，超过 ${lim} 字的部分不会带给 Awen，建议整理` : `${n} / ${lim} 字`;
    c.classList.toggle('warn-text', n > lim);
    const changed = t.value !== (t.dataset.base ?? '');
    $('#mem-save').disabled = !changed || !info;
    // 总管记下的条目（还没经过你核对）单独列出来，高亮
    const sup = t.value.split('\n').filter((l) => [SUP_MEM_TAG, ...SUP_MEM_OLD_TAGS].some((g) => l.includes(g)));
    const tags = [SUP_MEM_TAG, ...SUP_MEM_OLD_TAGS].filter((g) => sup.some((l) => l.includes(g))).map((g) => `“${g}”`).join('或');
    const box = $('#mem-sup');
    const html = sup.length
      ? `<div class="mem-sup"><div class="mem-sup-head">${ic('bot')}Awen 记下的 ${sup.length} 条，核对一下：没问题就删掉${tags}标记，不对就整行删掉</div>${sup
          .map((l) => `<div class="mem-sup-line">${esc(l.replace(/^\s*[-*]\s*/, '').replace(SUP_MEM_TAG, '').replace(SUP_MEM_OLD_TAGS[0], '').replace(SUP_MEM_OLD_TAGS[1], ''))}</div>`)
          .join('')}</div>`
      : '';
    if (box.__html !== html) box.innerHTML = box.__html = html;
    $('#mem-revert').hidden = !changed;
  };
  t.oninput();
  memRulesPaint();
}

async function memSave() {
  const t = $('#mem-text');
  if (!t) return;
  $('#mem-save').disabled = true;
  try {
    S.mem.info = await request({ t: 'mem_set', text: t.value, version: t.dataset.version });
    t.value = t.dataset.base = S.mem.info.text;
    S.mem.diff = null;
    renderMemory();
    toast('已保存');
  } catch (err) {
    toast(err.message, 'err');
    $('#mem-save').disabled = false;
  }
}

async function memDiff(vid) {
  if (S.mem.diff?.id === vid) {
    S.mem.diff = null;
    return renderMemory();
  }
  const vs = S.mem.info?.versions ?? [];
  const i = vs.findIndex((v) => v.id === vid);
  if (i < 0) return;
  S.mem.diff = { id: vid };
  renderMemory();
  try {
    const cur = await memText(vid);
    const prev = vs[i + 1] ? await memText(vs[i + 1].id) : '';
    if (S.mem.diff?.id !== vid) return;
    S.mem.diff.html = diffHtml(lineDiff(prev, cur));
  } catch (err) {
    if (S.mem.diff?.id === vid) S.mem.diff.html = `<p class="err-text small">${esc(err.message)}</p>`;
  }
  renderMemory();
}

async function memRestore(vid) {
  const v = S.mem.info?.versions.find((x) => x.id === vid);
  if (!v || !confirm(`恢复到 ${fmtClock(v.at)} 的版本？现在的内容也会留一个版本，之后还能换回来。`)) return;
  try {
    S.mem.info = await request({ t: 'mem_restore', id: vid });
    S.mem.diff = null;
    const t = $('#mem-text');
    if (t) t.value = t.dataset.base = S.mem.info.text;
    renderMemory();
    toast('已恢复');
  } catch (err) {
    toast(err.message, 'err');
  }
}

// ---- 秘书记得的（设置 → 记忆和规则 → 记得的偏好）：你的偏好与约定，一条一句话 ----

const PREF_SRC = { user: '你说记住的', ask: 'Awen 问过你的', extract: '从聊天里提炼的', edit: '你加的', merge: '同主题合并的' };
S.prefs = { info: null, edit: null, filter: null };

async function loadPrefs() {
  try {
    await waitConnected();
    S.prefs.info = await request({ t: 'prefs_get' });
    S.prefs.error = '';
  } catch (err) {
    S.prefs.error = err.message;
  }
  if (route().name === 'prefs') renderPrefs();
}

function prefScopeSelect(id, selected = '') {
  const projects = S.projects.filter(p => !p.chat);
  const offline = selected && !projects.some(p => p.id === selected);
  return `<select id="${id}" aria-label="适用范围" class="pref-in pref-scope"><option value="">所有项目</option>
    ${offline ? `<option selected value="${esc(selected)}">${esc(selected)}</option>` : ''}
    ${projects.map(p => `<option value="${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)} · ${esc(p.machineId)}</option>`).join('')}</select>`;
}

function prefRow(p) {
  if (S.prefs.edit === p.id)
    return `<div class="row pref-row editing"><div class="row-main">
      <textarea class="pref-in" id="pref-edit-text" rows="3" maxlength="200">${esc(p.text)}</textarea>
      <input class="pref-in" id="pref-edit-topic" value="${esc(p.topic)}" maxlength="20" placeholder="主题" />
      ${prefScopeSelect('pref-edit-scope',p.projectId)}</div>
      <button class="small-btn" data-action="pref-save" data-pid="${esc(p.id)}">保存</button>
      <button class="small-btn ghost" data-action="pref-edit-cancel">取消</button></div>`;
  const origin = p.origin ? `<button class="habit-origin" data-action="habit-origin" data-pid="${esc(p.id)}">在事项中确认 · 查看原话</button>` : esc(PREF_SRC[p.source] || p.source);
  const b = (act, label) => `<button class="small-btn ghost" data-action="pref-act" data-act="${act}" data-pid="${esc(p.id)}">${label}</button>`;
  return `<div class="row pref-row"><div class="row-main"><div class="row-title pref-text">${esc(p.text)}</div>
    <div class="row-meta"><span class="tag">${esc(p.topic)}</span>${origin} · ${fmtClock(p.sourceAt ?? p.createdAt)}${p.pinned ? ' · 置顶' : ''}</div></div>
    <div class="pref-btns">${b(p.pinned?'unpin':'pin',p.pinned?'取消置顶':'置顶')}<button class="small-btn ghost" data-action="pref-edit" data-pid="${esc(p.id)}">修改</button>${b('delete','删除')}</div></div>`;
}

function renderPrefs() {
  const info = S.prefs.info;
  const groups = new Map();
  for (const p of (info?.items || []).filter(p => p.status === 'confirmed').sort((a,b) => Number(!!b.pinned)-Number(!!a.pinned))) {
    const key = p.projectId || (/^项目[:：]/.test(p.topic) ? '@legacy' : '');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const title = id => id === '@legacy' ? '旧项目约定 · 修改后选择适用项目' : id ? (S.projects.find(p=>p.id===id)?.name || id) : '通用';
  const ids = [...groups.keys()].sort((a,b)=>a.localeCompare(b));
  if (!groups.has(S.prefs.filter)) S.prefs.filter = null;
  const filter = (id,label) => `<button class="small-btn${S.prefs.filter===id?'':' ghost'}" data-action="pref-filter" ${id===null?'':`data-scope="${esc(id)}"`}>${esc(label)}</button>`;
  const prevScroll = $('.page.prefs-page')?.scrollTop ?? restoreScroll();
  view.__html = null;
  view.innerHTML = settingsFrame('prefs', '记得的偏好', `
    <main class="page home settings prefs-page">
      ${memTabs('prefs')}<h2 class="sg-heading">我的习惯<small>按适用范围分组</small></h2>
      <p class="muted small mem-intro">这里只记录你确认的习惯。Awen 在聊天里问你，点记住就会加到这里。你这次说的话优先。</p>
      ${S.prefs.error ? `<p class="err-text small">${esc(S.prefs.error)}</p>` : ''}
      ${ids.length>1?`<div class="pref-filters">${filter(null,'全部')}${ids.map(id=>filter(id,title(id))).join('')}</div>`:''}
      ${ids.filter(id=>S.prefs.filter===null||S.prefs.filter===id).map(id=>`<h2>${esc(title(id))} ${id && id!=='@legacy' ? `<small class="muted">${esc(id)}</small>` : ''}</h2><div class="list">${groups.get(id).map(prefRow).join('')}</div>`).join('')}
      ${!ids.length?`<div class="proj-empty">${info?'还没有记下习惯':'加载中…'}</div>`:''}
      <div class="card set-card pref-add">
        <input class="pref-in" id="pref-new-text" maxlength="200" placeholder="加一条，例如：汇报先说结论" />
        <input class="pref-in pref-topic" id="pref-new-topic" maxlength="20" placeholder="主题（可不填）" />
        ${prefScopeSelect('pref-new-scope',S.prefs.filter==='@legacy'?'':S.prefs.filter||'')}
        <button class="small-btn" data-action="pref-add">添加</button>
      </div>
    </main>`);
  $('.page').scrollTop = prevScroll;
  if (S.prefs.edit) $('#pref-edit-text')?.focus();
}

async function prefRequest(msg, okText) {
  try {
    S.prefs.info = await request(msg);
    if (msg.projectId != null) S.prefs.filter = null;
    S.prefs.edit = null;
    if (route().name === 'prefs') renderPrefs();
    if (okText) toast(okText);
    return true;
  } catch (err) {
    toast(err.message, 'err');
    return false;
  }
}

const PREF_ACTIONS = {
  'habit-reply': replyHabit,
  'habit-origin': async el => {
    const row = el.closest('.row-main');
    const prior = row.querySelector('.habit-quotes');
    if (prior) { prior.remove(); el.textContent = '在事项中确认 · 查看原话'; return; }
    el.disabled = true;
    try {
      const lines = await request({ t: 'habit_origin', id: el.dataset.pid });
      const quotes = document.createElement('div');
      quotes.className = 'habit-quotes';
      quotes.textContent = lines.map(x => (x.text.startsWith(x.title) ? '' : x.title + ' · ') + '“' + x.text + '”').join('\n') || '原会话已不可用';
      row.appendChild(quotes);
      el.textContent = '收起原话';
    } catch (err) { toast(err.message, 'err'); }
    finally { el.disabled = false; }
  },
  'pref-filter': el => { S.prefs.filter = el.dataset.scope ?? null; S.prefs.edit = null; renderPrefs(); },
  'pref-act': (el) => {
    const act = el.dataset.act;
    if (act === 'delete' && !confirm('删掉这一条？')) return;
    el.disabled = true;
    prefRequest({ t: 'pref_act', id: el.dataset.pid, act }, { confirm: '已确认', ignore: '已忽略，之后不再问', delete: '已删除', keep: '已保留' }[act]).then((ok) => {
      if (!ok) el.disabled = false;
    });
  },
  'pref-edit': (el) => {
    S.prefs.edit = el.dataset.pid;
    renderPrefs();
  },
  'pref-edit-cancel': () => {
    S.prefs.edit = null;
    renderPrefs();
  },
  'pref-save': (el) => prefRequest({ t: 'pref_act', id: el.dataset.pid, act: 'edit', projectId: $('#pref-edit-scope').value, text: $('#pref-edit-text')?.value ?? '', topic: $('#pref-edit-topic')?.value ?? '' }, '已保存'),
  'pref-add': () => {
    const text = $('#pref-new-text')?.value.trim();
    if (!text) return toast('先写一句', 'err');
    prefRequest({ t: 'pref_add', projectId: $('#pref-new-scope').value, text, topic: $('#pref-new-topic')?.value ?? '' }, '已添加');
  },
};

const BRAIN_ACTIONS = {
  'mem-tab': (el) => go(`#/settings/${el.dataset.tab}`, { replace: true, anim: 'none' }),
  'task-toggle': (el, e) => {
    e.preventDefault();
    const k = el.dataset.tid;
    if (!k) return;
    S.taskOpen.has(k) ? S.taskOpen.delete(k) : S.taskOpen.add(k);
    scheduleShell();
    if (isSupView()) supChrome();
    else if (['home', 'tasks', 'workers'].includes(route().name)) render();
  },
  'task-new': (el, e) => {
    e.preventDefault();
    go('#/t/new');
  },
  'task-edit': (el) => {
    S.taskEdit = el.dataset.tid;
    renderTask(el.dataset.tid);
  },
  'task-edit-cancel': () => {
    const id = S.taskEdit ?? route().id;
    S.taskEdit = null;
    view.__html = null;
    renderTask(id);
  },
  'task-status': async (el) => {
    const t = S.tasks.find((x) => x.id === el.dataset.tid);
    if (!t || t.status === el.dataset.status) return;
    try {
      const { task } = await request({ t: 'task_status', taskId: t.id, status: el.dataset.status });
      upsertTask(task);
      onTasksChanged();
    } catch (err) {
      toast(err.message, 'err');
    }
  },
  'task-unlink': (el) => taskLink(el.dataset.sid, null),
  'task-new-session': (el) => {
    S.newTask = el.dataset.tid;
    go('#/new');
  },
  ...ORCH_ACTIONS,
  ...AwenQuiet.ACTIONS,
  'mem-save': () => memSave(),
  'mem-revert': () => {
    const t = $('#mem-text');
    if (!t) return;
    t.value = t.dataset.base ?? '';
    t.oninput();
  },
  'mem-diff': (el) => memDiff(el.dataset.vid),
  ...PREF_ACTIONS,
  'mem-restore': (el) => memRestore(el.dataset.vid),
  'mem-consolidate': async (el) => {
    el.disabled = true;
    try {
      await request({ t: 'mem_consolidate' });
      toast('Awen 开始整理了，整理完会多一个版本');
    } catch (err) {
      toast(err.message, 'err');
      el.disabled = false;
    }
  },
};

// ============ 原生外壳接入点（[native-hook]，native.js 用） ============
// 事件：errand-state {pendingCount, sessions}（updateBadge 里发）、errand-logout {token}（logout 里发）
window.Awen = {
  api,
  toast,
  sheet, // 底部弹层（native.js 的确认用）
  go,
  goBack,
  histN,
  route,
  signedIn: () => !!S.token,
  currentSessionId: () => (route().name === 'session' ? route().id : panelFocus()?.sessionId ?? null),
  embed: EMBED, // 在右侧分栏里的那份（panel.js）：native.js 不接入
  panelOpen: () => !!panelCur(),
  /** 推送 tag 对应的事已经不等你了（数据还没到时一律 false，免得误清）；native.js 清安卓通知栏用 */
  pushHandled: (tag) => !!(S.connected && S.gotState) && pushHandled(String(tag ?? '')),
  openSession: (id) => go(`#/s/${id}`),
  openNew: () => go('#/new'),
  /** 把文件加到当前输入框（会话页或新会话页）的附件里，返回是否有输入框 */
  attachFilesToComposer(files) {
    if (!attKey()) return false;
    addFiles(files);
    return true;
  },
  /** 往当前输入框追加文字（会话页或新会话页） */
  appendComposerText(text) {
    const ta = $('#msg') ?? $('#new-text');
    if (!ta || !text) return false;
    ta.value = ta.value.trim() ? `${ta.value.trimEnd()}\n${text}` : text;
    S.sharedText = text; // 发给总管时标成 share
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  },
};

// ============ 启动 ============

if (!EMBED && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render();
connect();
