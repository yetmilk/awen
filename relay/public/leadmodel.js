'use strict';

// ============ 新建事项、事项默认模型 ============
// - 新建事项页（#/t/new）照“新会话”的样子：上面欢迎区，下面一排胶囊（项目 / 电脑、执行模型、思考强度）+ 输入框，直接说要做什么。
// - 设置里的“事项执行会话”默认模型（relay 的 models.lead / leadEffort；名字沿用旧流程的 lead）。
// 用到的 S、RT、request、esc、ic、toast、go、openModelPicker、mpResolve…都是全局的，调用时才取。

/** 设置里的事项默认模型（原始编号） */
const lmDefault = () => mpResolve(S.supervisor?.settings?.models?.lead || LEAD_DEFAULT_MODEL);
const lmIsCodex = (id) => mpProv(mpResolve(id || lmDefault())) === 'openai';
/** 事项默认模型的选模型（原始编号、全部列出） */
function lmPick(title, cur, onPick, def) {
  openModelPicker({
    title,
    cur: cur ?? '',
    providers: ['claude', 'openai', 'google'],
    def,
    hint: '列出在线电脑从接口拿到的全部型号（原始编号）。Claude 的用 Claude Code 跑，OpenAI 的用 Codex 跑，Gemini 的用 Antigravity CLI 跑；新开的事项用新的默认。',
    onPick,
  });
}

// ---------------- 新建事项页（#/t/new） ----------------

// 在 app.js 之前加载：S / storage 用到时才取
let LM_NT = null;
// 旧网页缓存的是上次新建时的输入，不能作为下一件事项的明确选择。
const lmNt = () => (LM_NT ??= { model: '', effort: '' });

/** 新建事项页：和新会话一样的布局 */
function renderNewTask() {
  view.__html = null;
  const pre = typeof addpTaskProject === 'function' ? addpTaskProject() : null;
  const pid = defaultProject(pre?.id);
  view.innerHTML = `
    <div class="session new-page nt-page">
      <header class="bar">
        <button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
        <div class="title">新事项</div>
      </header>
      <div class="timeline-wrap"><main class="timeline">
        <div class="hello">
          <div class="hello-mark">${ic('mark')}</div>
          <div class="hello-title">这件事要做什么？</div>
          <div class="hello-sub">选好项目和模型，消息会直接发进这个事项。进度、问题和结果都在这里看。</div>
        </div>
      </main></div>
      <footer class="composer">
        <label id="nt-disclosure" hidden><input type="checkbox" id="nt-agree"> <span><span id="nt-peer-scope"></span><span id="nt-peer-access"></span></span></label>
        <label id="nt-ask-row" class="nt-ask" hidden><input type="checkbox" id="nt-ask"> 每次动手前都问我</label>
        <div class="new-hints"><span id="nt-hint"></span></div>
        <div class="composer-actions">
          <label class="chip pick" title="在哪个项目 / 哪台电脑"><span>${ic('folder')}</span><span class="pick-text" id="nt-proj-text"></span><span class="caret"></span>
            <select id="nt-project" aria-label="项目">${projectOptions(pid)}</select></label>
          <label class="chip pick" hidden><span class="pick-text" id="nt-peer-label"></span><span class="caret"></span>
            <select id="nt-peer" aria-label="协作"></select></label>
          <span id="nt-chips" class="lm-chips"></span>
        </div>
        <div class="composer-card">
          <textarea id="nt-text" rows="2" placeholder="说要做什么，例如：登录页加短信验证码，手机和电脑都要" enterkeyhint="${ENTER_SENDS ? 'send' : 'enter'}">${esc(S.drafts.nt ?? '')}</textarea>
          <div class="composer-row"><span class="sp"></span><button class="send-btn" id="nt-send" data-action="lm-create" aria-label="开始执行" title="开始执行">${ic('up')}</button></div>
        </div>
      </footer>
    </div>`;
  const ta = $('#nt-text');
  const sel = $('#nt-project');
  sel.dataset.pre = pre?.id ?? '';
  sel.dataset.prev = sel.value;
  ta.oninput = () => {
    S.drafts.nt = ta.value;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 200) + 'px';
    lmNewSync();
  };
  $('#nt-agree').onchange = lmNewSync;
  sel.onchange = () => {
    $('#nt-agree').checked = false;
    if (sel.value.startsWith(ADD_OPT)) {
      const mid = sel.value.slice(ADD_OPT.length);
      sel.value = sel.dataset.prev || defaultProject();
      lmNewSync();
      return openAdd(mid);
    }
    sel.dataset.prev = sel.value;
    lmNewSync();
  };
  bindCtrlEnter(ta, lmCreate);
  lmNewSync();
  if (ENTER_SENDS) ta.focus();
}

/** 刷新新建事项页（选了项目 / 模型、电脑上下线） */
function lmNewSync() {
  const sel = $('#nt-project');
  if (!sel) return;
  // 刚打开时还没连上、项目列表是空的：连上后补上项目，选默认的
  if (!sel.value && S.projects.length) {
    sel.innerHTML = projectOptions(defaultProject(sel.dataset.pre || undefined));
    sel.dataset.prev = sel.value;
  }
  const p = S.projects.find((x) => x.id === sel.value);
  const m = p && machineOf(p.id);
  const pk = p && addpTaskKeyFor(p.id).projectKey ? addpTaskProject()?.groupName : ''; // 从项目页开的：写项目名（addproj.js）
  $('#nt-proj-text').textContent = p ? `${m?.name ?? ''} · ${pk || (p.chat ? '不选项目' : p.name)}` : '选择项目';
  const selected = mpResolve(lmNt().model || qsTaskModel(machineOf($('#nt-project').value)?.id));
  $('#nt-chips').innerHTML = `<button type="button" class="chip pick mp-btn lm-chip" data-action="lm-new-model" aria-label="执行模型">${mpDot(selected)}<span class="pick-text">${esc(lmNt().model ? modelName(selected) : '默认 · ' + modelName(selected))}</span><span class="caret"></span></button>` + mpEffortChip(selected, lmNt().effort, 'lm-new-effort');
  const hint = $('#nt-hint');
  if (!p) hint.innerHTML = '<span class="err-text">选择在哪个项目 / 哪台电脑做</span>';
  else if (!m?.online) hint.innerHTML = `<span class="err-text">${esc(m?.name ?? '电脑')} 离线，请切换电脑或等它上线</span>`;
  else hint.textContent = addpTaskHint(p.id) || (p.chat ? '普通对话' : '在「' + p.name + '」中执行'); // 从项目页开的写项目名（addproj.js）
  $('#nt-send').disabled = !peerNewSync(p, m) || !p || !m?.online || !$('#nt-text').value.trim() || !!sel.dataset.sending;
}

async function lmCreate() {
  const ta = $('#nt-text');
  const text = ta?.value.trim();
  const p = S.projects.find((x) => x.id === $('#nt-project')?.value);
  const sel = $('#nt-project');
  if (!text || !p || !machineOf(p.id)?.online || sel.dataset.sending) return;
  if (!peerNewSync(p, machineOf(p.id))) return;
  const peerId = $('#nt-peer').value;
  sel.dataset.sending = '1';
  const first = text.split('\n').find((l) => l.trim()) ?? text;
  const title = first.trim().slice(0, 30) + (first.trim().length > 30 ? '…' : '');
  $('#nt-send').disabled = true;
  try {
    const { task } = await request({
      t: 'task_create',
      title,
      text, projectId: p.id, machineId: p.machineId, ...addpTaskKeyFor(p.id), // 从项目页开的：带上项目 key（addproj.js）
      ...(peerId ? { peerId, ...peerNewScope() } : lmNt().model ? { model: mpResolve(lmNt().model) } : {}),
      ...(!peerId && lmNt().effort ? { effort: lmNt().effort } : {}),
    });
    if (typeof S.addpTask !== 'undefined') S.addpTask = null;
    delete S.drafts.nt;
    LM_NT = null;
    upsertTask(task);
    go(`#/t/${task.id}`, { replace: true, anim: 'none' });
  } catch (err) {
    toast(err.message, 'err');
    delete sel.dataset.sending;
    lmNewSync();
  }
}

// ---------------- 设置 ----------------

/** 设置 → AI 模型 → 角色默认模型：事项默认模型（Claude、OpenAI 都能选，原始编号） */
function lmPickDefault() {
  const cur = S.supervisor?.settings?.models?.lead ?? '';
  lmPick('事项默认模型', cur, async (id) => {
    if (id === cur) return;
    const eff = S.supervisor?.settings?.leadEffort ?? '';
    const fitted = mpFitEffort(id || LEAD_DEFAULT_MODEL, eff);
    try {
      await request({ t: 'set_supervisor', leadModel: id || null, leadEffort: fitted || null });
      toast('已保存，下轮生效');
    } catch (err) { toast('未保存：' + err.message, 'err'); }
  }, { get label() { return `默认（${mpResolve(LEAD_DEFAULT_MODEL)}）`; }, sub: '不设就用这个，跟着出新版自动换', dot: LEAD_DEFAULT_MODEL });
}
/** 设置里显示的事项默认模型 */
const lmDefaultLabel = () => (S.supervisor?.settings?.models?.lead ? mpResolve(S.supervisor.settings.models.lead) : `默认 · ${mpResolve(LEAD_DEFAULT_MODEL)}`);
// 仅用 relay 的运行快照显示本轮，下一轮按事项选择和账号默认重新计算。
function lmImpact() {
  const row = (task) => {
    const session = task && S.sessions.get(task.sessionIds[0]);
    const run = session?.state === 'running' ? { model: session.actualModel || session.model } : null;
    const chosen = session?.fixedModel ? session.model : '';
    const next = mpResolve(chosen || (task ? (session?.quotaFrom != null && session.model) || lmDefault() : qsTaskModel()));
    const id = task && esc(task.id);
    const name = task ? `<a href="#/t/${encodeURIComponent(task.id)}">${tnoHtml(task)}${esc(task.title)} ${ic('right')}</a>` : '新事项';
    const action = task ? `<a class="link" href="#/t/${encodeURIComponent(task.id)}">在会话里修改</a>` : '';
    return `<div class="lm-case" data-case="${id || 'new'}">
      <div class="lm-case-name"><b>${name}</b><small>${chosen ? '单独指定' : '跟随默认'}</small></div>
      <div>${action}</div>
      <div><small>本轮实际${run?.temporary ? ' · 临时接手' : ''}</small><code>${run ? esc(mpResolve(run.model)) : task ? '未运行' : '尚未开始'}</code></div>
      <div><small>${task ? '下轮首选' : '首轮首选'}</small><code>${esc(next)}</code></div>
    </div>`;
  };
  return setHeading('事项默认模型') + setGroup('', setActRow(esc(lmDefault()), '修改默认模型', '', 'lead-model-pick')) +
    '<p class="hint">本轮不会中断。跟随默认的事项下轮使用新值，单独指定的保持原选择。临时接手不改默认值。</p>' +
    setHeading('事项对照') + '<div class="list sg-list">' + row(null) + S.tasks.filter(t => t.status !== 'closed' && t.direct).map(row).join('') + '</div>';
}

const LEADMODEL_ACTIONS = {
  'light-model-pick': () => {
    const cur = S.supervisor?.settings?.models?.light || '';
    pickSupRoleModel('整理记忆的默认模型', cur, S.supervisor?.lightDefault || 'haiku', async id => {
      if (id === cur) return;
      try {
        await request({ t: 'set_supervisor', lightModel: id || null });
        toast('已保存，下次整理笔记或提炼偏好时生效');
      } catch (err) { toast('未保存：' + err.message, 'err'); }
    });
  },
  'lm-create': () => lmCreate(),
  'lm-new-model': () =>
    pickSessionModel(lmNt().model, machineOf($('#nt-project').value)?.name, (id) => {
      peerUnpick(); // 选了自己的型号：不再用别人授权的（collaboration.js）
      lmNt().model = id;
      lmNt().effort = mpFitEffort(mpResolve(id || qsTaskModel(machineOf($('#nt-project').value)?.id)), lmNt().effort);
      lmNewSync();
    }, true, peerPickerExtra()),
  'lm-new-effort': () =>
    openEffortPicker({
      title: '执行模型的思考强度',
      model: mpResolve(lmNt().model || qsTaskModel(machineOf($('#nt-project').value)?.id)),
      cur: lmNt().effort,
      onPick: (e) => {
        lmNt().effort = e;
        lmNewSync();
      },
    }),
};
