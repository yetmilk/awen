'use strict';
// 项目页（#/pg/<组 key>）：交互稿里的「事项 / 规矩 / 做过的事」。同一个仓库在几台电脑上算一个项目（projside.js 分组）。
// 只读页面：规矩在 设置 › 我的规矩 里改；“做过的事”就是这个项目已关闭的事项，一行一件。
// 用到 app.js 的全局函数（S、esc、ic、setView、taskGroup、taskLineHtml、AwenSide、loadMemory）。

/** 规矩里属于这个项目的那一节：按组名和各台电脑上的文件夹名认（不分大小写） */
function pgRuleLines(doc, names) {
  const want = names.map((n) => n.trim().toLowerCase());
  const general = [];
  const mine = [];
  let cur = general;
  for (const line of String(doc ?? '').split('\n')) {
    const h = /^#{1,3}\s*(.+?)\s*$/.exec(line);
    if (h) {
      const p = /^项目\s*[:：]?\s*(.+)$/.exec(h[1]);
      cur = p ? (want.includes(p[1].trim().toLowerCase()) ? mine : null) : /^通用/.test(h[1]) ? general : cur;
      continue;
    }
    if (cur && line.trim()) cur.push(line.trim().replace(/^[-*]\s*/, ''));
  }
  // Awen 记的带日期（“……（12-17）”），没带的是你写的
  const split = (ls) => ({ yours: ls.filter((l) => !/（\d{2}-\d{2}）$/.test(l)), awen: ls.filter((l) => /（\d{2}-\d{2}）$/.test(l)) });
  return { general: split(general), project: split(mine) };
}

function pgMembers(key) {
  return S.projects.filter((p) => !p.chat && AwenProj.groupOfProject(p).key === key);
}

function renderProjGroup(key) {
  const prevScroll = restoreScroll();
  const members = pgMembers(key);
  const name = key === AwenProj.OTHER.key ? AwenProj.OTHER.name : plocGroup(key)?.name ?? (members[0] ? AwenProj.groupOfProject(members[0]).name : '项目');
  // 换了项目就回到「事项」标签
  if (S.pgKey !== key) { S.pgKey = key; S.pgTab = '事项'; }
  const machines = [...new Set(members.map((p) => S.machines.find((m) => m.id === p.machineId)?.name).filter(Boolean))];
  const tasks = S.tasks.filter((t) => AwenProj.groupOfTask(t, S.sessions, S.projects).key === key).sort((a, b) => b.updatedAt - a.updatedAt);
  const tab = S.pgTab ?? '事项';
  const tabs = ['事项', '位置', '规矩', '做过的事']
    .map((n) => `<button role="tab" class="pg-tab${n === tab ? ' on' : ''}" aria-selected="${n === tab}" data-action="pg-tab" data-tab="${n}">${n}</button>`)
    .join('');
  let body = '';
  if (tab === '事项') {
    const g = { needs: [], in_progress: [], waiting: [], stale: [] };
    for (const t of tasks) if (t.status !== 'closed') (g[taskGroup(t)] ?? g.in_progress).push(t);
    const closed = tasks.filter((t) => t.status === 'closed').length;
    const group = (label, list) => (list.length ? `<div class="tgroup-h">${label}</div><div class="list tlines">${list.map((t) => AwenSide.taskItem(t)).join('')}</div>` : '');
    body = plocTaskBar(key) +
      group('需要你', g.needs) + group('进行中', g.in_progress) + group('等待中', g.waiting) + group('搁着 · 5 天没动静', g.stale) +
      (closed ? `<button class="small-btn ghost tclosed" data-action="pg-tab" data-tab="做过的事">已完成 ${closed} ›</button>` : '') +
      (tasks.length ? '' : '<div class="empty-state">这个项目还没有事项。跟 Awen 说要做什么就行。</div>');
  } else if (tab === '位置') {
    body = plocTabHtml(key, members); // projloc.js
  } else if (tab === '规矩') {
    // 读一次；失败了显示原因，不一直重试（回到这个标签或刷新页面再读）
    if (!S.mem.info && !S.mem.loading && !S.mem.error) {
      S.mem.loading = true;
      loadMemory().finally(() => { S.mem.loading = false; if (route().name === 'pg') render(); });
    }
    const r = pgRuleLines(S.mem.info?.text, [name, ...members.map((p) => p.name)]);
    const list = (ls, empty) => (ls.length ? `<ul class="pg-rules">${ls.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : `<p class="muted small">${empty}</p>`);
    body = S.mem.info
      ? `<section class="pg-card"><h3>这个项目 · 你定的<small>Awen 不会改</small></h3>${list(r.project.yours, '还没有。比如写一行“默认终点：上线”。')}
         <h3>这个项目 · Awen 记的<small>夜里整理，能撤销</small></h3>${list(r.project.awen, '还没有。你在聊天里说“以后……”她就会记。')}</section>
         <section class="pg-card"><h3>通用（所有项目都适用）</h3>${list([...r.general.yours, ...r.general.awen], '还没有。')}</section>
         <a class="small-btn ghost" href="#/settings/memory">去 我的规矩 里改</a>`
      : `<p class="muted small">${S.mem.error ? esc(S.mem.error) : '正在读规矩…'}</p>`;
  } else {
    const done = tasks.filter((t) => t.status === 'closed').sort((a, b) => (b.closedAt ?? b.updatedAt) - (a.closedAt ?? a.updatedAt));
    const day = (ms) => { const d = new Date(ms); return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const brief = (t) => String(t.closedResult || t.statusText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    body = done.length
      ? `<div class="pg-log">${done.slice(0, 100).map((t) => `<a class="pg-log-row" href="#/t/${esc(t.id)}"><span class="pg-log-d">${day(t.closedAt ?? t.updatedAt)}</span><span class="pg-log-t"><b>${esc(t.title)}</b>${brief(t) ? `<small>${esc(brief(t))}</small>` : ''}</span></a>`).join('')}</div>`
      : '<div class="empty-state">还没有做完的事项。</div>';
  }
  const html = `
    <header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
      <div class="title">${esc(name)}<small>${esc(plocSubtitle(key) || [members.find((p) => p.remote)?.remote, machines.join('、')].filter(Boolean).join(' · '))}</small></div></header>
    <main class="page pg-page">
      <div class="pg-tabs" role="tablist" aria-label="项目页">${tabs}</div>
      ${body}
    </main>`;
  if (setView(html)) $('.page').scrollTop = prevScroll;
}
