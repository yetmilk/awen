'use strict';

// ============ 设置 → 记忆和规则 → 学到的规矩（#/settings/rules） ============
// 秘书规则（秘书记给自己的）和项目规则（事项收尾时沉淀的）：查看、展开看起因 / 来源、行内改写、删除（可撤销）；
// 项目规则按项目折叠成卡片，同一个产品在几台电脑上的仓库共用一份（自动认定 / 手动关联，能解除）。
// 数据走 WebSocket：rules_get / rule_update / rule_delete / rule_restore / rule_link / rule_unlink（relay/src/rulehub.ts）。
// 本文件在 settings.js 之后、app.js 之前加载；用到的 S、$、esc、ic、request、toast、sheet、setConfirm… 都是全局的。

const RULES = { data: null, loading: false, err: '', tab: '', q: '', open: new Set(), groups: new Set(), editing: null, tries: 0 };
const RULE_BY = { lead: '负责 AI', secretary: 'Awen', user: '你' };
const LINK_HOW = { auto: '自动认定：git 远程地址相同', manual: '手动关联', migrate: '部署时迁移关联' };
const RULES_HINT_KEY = 'rules_hint_seen';

function rulesLoad(quiet) {
  if (RULES.loading) return;
  RULES.loading = true;
  request({ t: 'rules_get' })
    .then((d) => {
      RULES.data = d;
      RULES.err = '';
      RULES.tries = 0;
    })
    .catch((err) => {
      RULES.err = err.message;
      // 刚打开页面还没连上：过一会儿再试
      if (/未连接/.test(err.message) && RULES.tries++ < 15) setTimeout(() => rulesLoad(true), 1000);
    })
    .finally(() => {
      RULES.loading = false;
      if (!quiet || RULES.data) rulesPaint();
      // 设置首页那一行的条数
      const r = route();
      if (RULES.data && r.name === 'settings' && (!r.sub || r.sub === 'mem')) renderSettings();
    });
}

const rulesSec = () => (RULES.data?.scopes ?? []).find((s) => s.secretary);
const rulesProj = () => (RULES.data?.scopes ?? []).filter((s) => !s.secretary);
const rulesCount = () => ({ sec: rulesSec()?.rules.length ?? 0, proj: rulesProj().reduce((n, s) => n + s.rules.length, 0) });
const ruleRank = (a, b) => b.hits - a.hits || b.at - a.at;

/** 规则页（renderSettings 调用；之后的变化只重画 #rules-body，不冲掉搜索框和正在改写的字） */
function settingsRules(pid) {
  if (pid) {
    RULES.tab = 'proj';
    RULES.q = '';
    RULES.focus = pid;
    RULES.focusOpened = false;
  } else RULES.focus = '';

  RULES.tab ||= storage.get('rules_tab') === 'proj' ? 'proj' : 'sec'; // storage 在 app.js 里定义，这里用时才读
  if (!RULES.data && !RULES.loading) setTimeout(() => rulesLoad(), 0);
  return `<div class="rl-stick">
      <div class="rl-seg" role="tablist">
        ${rulesTab('sec', 'Awen 规则')}${rulesTab('proj', '项目规则')}
      </div>
      <label class="rl-search">${ic('search')}<input id="rules-q" type="search" placeholder="搜索规则内容" aria-label="搜索规则" value="${esc(RULES.q)}" /></label>
    </div>
    <div id="rules-body">${rulesBody()}</div>`;
}

function rulesTab(tab, label) {
  const on = RULES.tab === tab;
  const n = RULES.data ? ` ${rulesCount()[tab]}` : '';
  return `<button type="button" role="tab" data-action="rules-tab" data-tab="${tab}" id="rl-tab-${tab}" class="${on ? 'on' : ''}" aria-selected="${on}">${label}${n}</button>`;
}

function rulesPaint() {
  const b = $('#rules-body');
  if (!b) return;
  const keep = $('#settings-page')?.scrollTop;
  b.innerHTML = rulesBody();
  const seg = $('.rl-seg');
  if (seg) seg.innerHTML = rulesTab('sec', 'Awen 规则') + rulesTab('proj', '项目规则');
  if (keep != null) $('#settings-page').scrollTop = keep;
  const ta = $('#rl-ed-rule');
  if (ta && !ta.dataset.focused) {
    ta.dataset.focused = '1';
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
}

const rulesHit = (r) => !RULES.q || `${r.rule} ${r.problem ?? ''} ${r.taskTitle ?? ''}`.toLowerCase().includes(RULES.q.toLowerCase());
function rulesMark(t) {
  const s = esc(t);
  if (!RULES.q) return s;
  const q = esc(RULES.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return s.replace(new RegExp(q, 'gi'), (m) => `<mark>${m}</mark>`);
}
const rulesDate = (ts) => {
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`;
};
/** 别名在哪台电脑上（在线的项目里找同名的） */
const rulesMachineOf = (name) => {
  const p = S.projects.find((x) => !x.chat && x.name.toLowerCase() === String(name).toLowerCase());
  return p ? S.machines.find((m) => m.id === p.machineId)?.name ?? '' : '';
};

function rulesBody() {
  if (!RULES.data) return RULES.err ? `<p class="err-text small sg-empty">读不到规则：${esc(RULES.err)} <button class="small-btn ghost" data-action="rules-reload">重试</button></p>` : '<p class="muted small sg-empty">正在读取规则…</p>';
  const hint = storage.get(RULES_HINT_KEY)
    ? ''
    : `<div class="rl-hint"><span>Awen 规则每一轮对话都会用到；项目规则会自动带给这个项目的执行 AI、负责 AI 和 Awen。点一条展开，能改写、删除。</span><button type="button" data-action="rules-hint-x">知道了</button></div>`;
  if (RULES.tab === 'sec') {
    const rs = [...(rulesSec()?.rules ?? [])].sort(ruleRank).filter(rulesHit);
    return `${hint}${setHeading('Awen 规则')}${rs.length ? `<div class="card rl-card">${rs.map((r) => ruleHtml(r, null)).join('')}</div>` : `<p class="muted small sg-empty">${RULES.q ? '没有匹配的 Awen 规则' : '还没有 Awen 规则'}</p>`}`;
  }
  const groups = rulesProj();
  if (RULES.focus) {
    const name = S.projects.find(p => p.id === RULES.focus)?.name;
    const key = RULES.data.projects?.find(p => p.name === name)?.scope;
    if (key) {
      groups.sort((a, b) => Number(b.key === key) - Number(a.key === key));
      if (!RULES.focusOpened) RULES.groups.add(key);
      RULES.focusOpened = true;
    }
  }
  let any = false;
  const cards = groups
    .map((g) => {
      const rs = [...g.rules].sort(ruleRank).filter(rulesHit);
      if (RULES.q && !rs.length) return '';
      any = true;
      const open = RULES.groups.has(g.key) || !!RULES.q;
      const chips = (g.aliases ?? [])
        .map((a) => {
          const m = rulesMachineOf(a.name);
          return `<span class="rl-chip rl-link">也叫 ${esc(a.name)}${m ? ` · ${esc(m)}` : ''}</span>`;
        })
        .join('');
      const linked = (g.aliases ?? []).length > 0;
      const links = linked
        ? `<div class="rl-links">${ic('git')}<div class="rl-links-t"><b>${(g.aliases ?? []).length + 1} 个项目共用这一份，删改一次都生效</b>${g.aliases
            .map(
              (a) =>
                `<div class="rl-alias"><span>${esc(a.name)}${rulesMachineOf(a.name) ? ` · ${esc(rulesMachineOf(a.name))}` : ''}<small class="rl-how rl-how-${esc(a.how)}">${esc(LINK_HOW[a.how] ?? a.how)}</small></span><button type="button" class="small-btn ghost" data-action="rules-unlink" data-key="${esc(a.key)}" data-name="${esc(a.name)}" data-to="${esc(g.name)}">解除</button></div>`,
            )
            .join('')}</div></div>`
        : '';
      return `<div class="card rl-card rl-grp${open ? ' open' : ''}">
        <button type="button" class="rl-grp-h" data-action="rules-group" data-key="${esc(g.key)}" aria-expanded="${open}">
          <span class="rl-cv">${ic('right')}</span>
          <span class="rl-grp-n"><b>${esc(g.name)}</b>${chips}</span>
          <span class="rl-ct">${RULES.q ? `${rs.length}/` : ''}${g.rules.length} 条</span>
        </button>
        ${open ? `<div class="rl-grp-b">${links}${rs.length ? rs.map((r) => ruleHtml(r, g)).join('') : '<p class="muted small rl-empty">这个项目还没有规则</p>'}
          <button type="button" class="rl-linkbtn" data-action="rules-link" data-key="${esc(g.key)}" data-name="${esc(g.name)}">${ic('git')}关联别的电脑上的同一个项目</button></div>` : ''}
      </div>`;
    })
    .join('');
  if (!groups.length) return `${hint}${setHeading('项目规则', 'project')}<p class="muted small sg-empty">还没有项目规则：事项收尾时负责 AI 会记下学到的规则。</p>`;
  return `${hint}${setHeading('项目规则', 'project')}${any ? cards : '<p class="muted small sg-empty">没有匹配的项目规则</p>'}`;
}

function ruleHtml(r, g) {
  const open = RULES.open.has(r.id) || RULES.editing === r.id;
  const meta = `${r.hits > 1 ? `<span class="rl-chip rl-hit">印证 ${r.hits} 次</span>` : ''}<span class="rl-chip${r.by === 'user' ? ' rl-you' : ''}">${esc(RULE_BY[r.by] ?? r.by)}</span><span class="rl-date">${rulesDate(r.at)}</span>`;
  const shared = g && (g.aliases ?? []).length ? `<p class="rl-note">${(g.aliases ?? []).length + 1} 个项目共用这一份，改了都生效。</p>` : '';
  let detail = '';
  if (RULES.editing === r.id)
    detail = `<form class="rl-edit" data-id="${esc(r.id)}">
      <label class="rl-lbl" for="rl-ed-rule">规则（最多 200 字）</label>
      <textarea id="rl-ed-rule" class="rl-field" maxlength="200" rows="3">${esc(r.rule)}</textarea>
      <div class="rl-cnt"><span id="rl-ed-n">${r.rule.length}</span>/200</div>
      <label class="rl-lbl" for="rl-ed-why">起因（可不填）</label>
      <input id="rl-ed-why" class="rl-field" maxlength="200" value="${esc(r.problem ?? '')}" />
      ${shared}
      <div class="rl-acts"><button type="button" class="small-btn ghost" data-action="rules-edit-cancel">取消</button><button type="submit" class="small-btn">保存</button></div>
    </form>`;
  else if (open)
    detail = `<div class="rl-det">
      ${r.problem ? `<div><b>起因</b>${rulesMark(r.problem)}</div>` : ''}
      <div><b>来源</b>${esc(RULE_BY[r.by] ?? r.by)}${r.taskTitle ? ` · 「${esc(r.taskTitle)}」` : ''}</div>
      <div><b>时间</b>${rulesDate(r.createdAt)} 记下${r.at !== r.createdAt ? ` · ${rulesDate(r.at)} 最近一次${r.by === 'user' ? '改写' : '印证'}` : ''} · 印证 ${r.hits} 次</div>
    </div>
    <div class="rl-acts"><button type="button" class="small-btn ghost" data-action="rules-edit" data-id="${esc(r.id)}">改写</button><button type="button" class="small-btn rl-del" data-action="rules-del" data-id="${esc(r.id)}">删除</button></div>`;
  return `<div class="rl-rule${open ? ' open' : ''}" data-rid="${esc(r.id)}">
    <button type="button" class="rl-main" data-action="rules-toggle" data-id="${esc(r.id)}" aria-expanded="${open}"><span class="rl-text">${rulesMark(r.rule)}</span><span class="rl-meta">${meta}</span></button>
    ${detail}</div>`;
}

const ruleFind = (id) => {
  for (const s of RULES.data?.scopes ?? []) {
    const r = s.rules.find((x) => x.id === id);
    if (r) return { s, r };
  }
  return null;
};

function rulesDelete(id) {
  const f = ruleFind(id);
  if (!f) return;
  const shared = (f.s.aliases ?? []).length;
  const desc = f.s.secretary
    ? '删除后 Awen 之后每一轮都不会再用它。'
    : `删除后${shared ? `${shared + 1} 个共用这份规则的项目` : '这个项目'}的执行 AI、负责 AI、Awen 都不会再收到它。`;
  setConfirm('删除这条规则？', '删除', `「${f.r.rule.length > 40 ? f.r.rule.slice(0, 39) + '…' : f.r.rule}」${desc}`, async () => {
    try {
      await request({ t: 'rule_delete', id });
      f.s.rules = f.s.rules.filter((x) => x.id !== id);
      RULES.open.delete(id);
      rulesPaint();
      toast('已删除', '', {
        label: '撤销',
        fn: async () => {
          try {
            await request({ t: 'rule_restore', id });
            toast('已恢复');
          } catch (err) {
            toast(err.message, 'err');
          }
          RULES.data = null;
          rulesLoad();
        },
      });
    } catch (err) {
      toast(err.message, 'err');
    }
  });
}

async function rulesSave(form) {
  const id = form.dataset.id;
  const rule = $('#rl-ed-rule').value.trim();
  if (!rule) return toast('规则不能为空', 'err');
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    const d = await request({ t: 'rule_update', id, rule, problem: $('#rl-ed-why').value.trim() });
    const f = ruleFind(id);
    if (f) Object.assign(f.r, d.rule);
    RULES.editing = null;
    RULES.open.add(id);
    rulesPaint();
    toast('已保存');
  } catch (err) {
    btn.disabled = false;
    toast(err.message, 'err');
  }
}

/** 关联：选一个项目，它的规则并进这一份（以后两边读写同一份） */
function rulesLinkPick(key, name) {
  const d = RULES.data;
  const seen = new Set();
  const cands = [];
  const add = (n, scope, extra) => {
    const k = String(n).trim().toLowerCase();
    if (!k || seen.has(k) || scope === key) return;
    seen.add(k);
    cands.push({ name: n, scope, extra });
  };
  for (const p of d.projects ?? []) {
    const s = d.scopes.find((x) => x.key === p.scope);
    const m = rulesMachineOf(p.name);
    add(p.name, p.scope, [m, s ? (s.key !== p.key ? `已和 ${s.name} 共用` : `${s.rules.length} 条规则`) : '还没有规则'].filter(Boolean).join(' · '));
  }
  for (const s of rulesProj()) add(s.name, s.key, `${s.rules.length} 条规则（电脑没连着）`);
  if (!cands.length) return toast('没有别的项目可以关联（电脑连上后会列出它的项目）');
  sheet(`把哪个项目和「${name}」关联？`, [
    { label: '关联后两边共用一份规则，删改一次都生效；对方已有的规则并进来，一条不丢', info: true, disabled: true },
    ...cands.map((c) => ({
      label: c.name,
      sub: c.extra,
      fn: () =>
        setConfirm(`关联「${c.name}」和「${name}」？`, '关联', `「${c.name}」的规则并进「${name}」，以后两边的执行 AI、负责 AI、Awen 看到同一份。之后可以解除，但已经并进来的规则会留在「${name}」。`, async () => {
          try {
            const r = await request({ t: 'rule_link', from: c.name, to: name });
            toast(`已关联${r.moved ? `，并进来 ${r.moved} 条` : ''}`);
            RULES.groups.add(key);
            RULES.data = null;
            rulesLoad();
          } catch (err) {
            toast(err.message, 'err');
          }
        }),
    })),
  ]);
}

Object.assign(SETTINGS_UI_ACTIONS, {
  'rules-reload': () => ((RULES.data = null), (RULES.err = ''), rulesPaint(), rulesLoad()),
  'rules-tab': (el) => {
    RULES.tab = el.dataset.tab;
    storage.set('rules_tab', RULES.tab); // 刷新、下次进来还在这个标签
    RULES.editing = null;
    rulesPaint();
  },
  'rules-hint-x': () => {
    storage.set(RULES_HINT_KEY, '1');
    rulesPaint();
  },
  'rules-group': (el) => {
    const k = el.dataset.key;
    if (RULES.groups.has(k)) RULES.groups.delete(k);
    else RULES.groups.add(k);
    rulesPaint();
  },
  'rules-toggle': (el) => {
    const id = el.dataset.id;
    if (RULES.editing === id) return;
    if (RULES.open.has(id)) RULES.open.delete(id);
    else RULES.open.add(id);
    rulesPaint();
  },
  'rules-edit': (el) => {
    RULES.editing = el.dataset.id;
    rulesPaint();
  },
  'rules-edit-cancel': () => {
    RULES.editing = null;
    rulesPaint();
  },
  'rules-del': (el) => rulesDelete(el.dataset.id),
  'rules-link': (el) => rulesLinkPick(el.dataset.key, el.dataset.name),
  'rules-unlink': (el) =>
    setConfirm(`解除「${el.dataset.name}」的关联？`, '解除关联', `以后「${el.dataset.name}」单独一份规则（从空的开始），已经并进「${el.dataset.to}」的规则留在那边；也不会再按 git 远程地址自动关联回去。`, async () => {
      try {
        await request({ t: 'rule_unlink', key: el.dataset.key });
        toast('已解除关联');
        RULES.data = null;
        rulesLoad();
      } catch (err) {
        toast(err.message, 'err');
      }
    }),
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'rules-q') {
    RULES.q = e.target.value.trim();
    rulesPaint();
  } else if (e.target.id === 'rl-ed-rule') {
    const n = $('#rl-ed-n');
    if (n) n.textContent = e.target.value.length;
  }
});
document.addEventListener('submit', (e) => {
  if (e.target.matches?.('.rl-edit')) {
    e.preventDefault();
    rulesSave(e.target);
  }
});
