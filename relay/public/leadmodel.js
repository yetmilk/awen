'use strict';

// ============ 事项负责 AI 的模型 ============
// - 新建事项页（#/t/new）照“新会话”的样子：上面欢迎区，下面一排胶囊（项目 / 电脑、负责 AI 的模型、思考强度）+ 输入框，直接说要做什么。
// - 事项页输入框里同样的模型胶囊：随时换，下一轮生效（relay 在事项聊天里记一条，上下文照常带上）。
// - 选模型只列原始型号编号、每家全部列出（modelpick.js 的 raw 模式）；OpenAI 那页顶上写明哪台电脑能用 Codex 跑负责 AI、哪台连不上。
// - Codex 连不上时：按设置“自动用 Claude 顶上”或“停下来问我”（relay/src/leadmodel.ts）；问你时事项聊天里那条提示下有【改用 Claude】【这一轮先用 Claude】【等连上】。
// 用到的 S、RT、request、esc、ic、toast、go、openModelPicker、mpResolve…都是全局的，调用时才取。

/** 设置里的负责 AI 默认模型（原始编号） */
const lmDefault = () => mpResolve(S.supervisor?.settings?.models?.lead || LEAD_DEFAULT_MODEL);
/** Codex 连不上时顶上的 Claude 型号 */
function lmClaudeFb() {
  const d = S.supervisor?.settings?.models?.lead;
  return mpResolve(d && mpProv(mpResolve(d)) === 'claude' ? d : LEAD_DEFAULT_MODEL);
}
/** 显示用：原始编号；'' = 默认（带上默认的编号） */
const lmLabel = (id) => (id ? mpResolve(id) : `默认 · ${lmDefault()}`);
const lmIsCodex = (id) => mpProv(mpResolve(id || lmDefault())) === 'openai';
/** 这个事项的负责 AI 现在用的模型 / 思考强度（'' = 跟默认） */
const lmTaskModel = (t) => t?.leadModel ?? '';
const lmTaskEffort = (t) => (t?.leadModel ? (t.leadEffort ?? '') : (t?.leadEffort ?? S.supervisor?.settings?.leadEffort ?? ''));

/** 在线、能跑负责 AI 的电脑里，哪些能用 Codex 跑（why 是不能的原因） */
function lmCodexState() {
  const lists = (RT.data?.lists ?? []).filter((g) => g.provider === 'openai');
  const ok = [];
  const bad = [];
  for (const m of S.machines.filter((x) => x.online && x.lead)) {
    const e = m.net?.engines?.find((x) => x.engine === 'openai');
    const why = !m.leadCodex
      ? '电脑上的 Awen 要更新后才能用 Codex 跑负责 AI'
      : RT.data && !lists.some((g) => g.machines?.includes(m.name))
        ? '没接入 ChatGPT / OpenAI'
        : e && !e.ok
          ? e.reason || '连不上 OpenAI'
          : '';
    (why ? bad : ok).push({ name: m.name, why });
  }
  return { ok, bad };
}
const lmFbText = () => (S.supervisor?.settings?.leadFallback === 'ask' ? '停下来问你' : `自动用 ${lmClaudeFb()} 顶上，连上后换回`);

/** 选型号面板 OpenAI 那页顶上的提示 */
function lmBanner(tab) {
  if (tab !== 'openai') return null;
  const { ok, bad } = lmCodexState();
  const badTxt = bad.map((x) => `${esc(x.name)}：${esc(x.why)}`).join('；');
  if (!ok.length) return { cls: 'err', html: `现在没有能用 Codex 跑负责 AI 的在线电脑${badTxt ? `（${badTxt}）` : ''}。还是可以选：跑的时候连不上就${esc(lmFbText())}（设置 → 秘书和负责 AI 里改）。` };
  if (bad.length) return { cls: 'warn', html: `${badTxt}。负责 AI 会在 ${esc(ok.map((x) => x.name).join('、'))} 上跑。` };
  return { cls: '', html: `用 Codex 跑负责 AI（在 ${esc(ok.map((x) => x.name).join('、'))} 上）。` };
}

/** 一句话说明负责 AI 用什么、在哪跑（新建事项页输入框上方） */
function lmRunHint(id) {
  const model = mpResolve(id || lmDefault());
  if (!lmIsCodex(id)) return { cls: '', text: `负责 AI 用 ${model}` };
  const { ok, bad } = lmCodexState();
  if (!ok.length) return { cls: 'warn', text: `${model} 要用 OpenAI（Codex），现在没有能连上的电脑${bad.length ? `（${bad.map((x) => `${x.name}：${x.why}`).join('；')}）` : ''}：跑的时候${lmFbText()}` };
  if (bad.length) return { cls: 'warn', text: `${bad.map((x) => `${x.name}：${x.why}`).join('；')}；负责 AI（${model}）在 ${ok[0].name} 上跑` };
  return { cls: '', text: `负责 AI 用 ${model}（Codex，在 ${ok[0].name} 上跑）` };
}

/** 负责 AI 的选模型（原始编号、全部列出） */
function lmPick(title, cur, onPick, def) {
  openModelPicker({
    title,
    cur: cur ?? '',
    raw: true,
    providers: ['claude', 'openai'],
    def: def ?? { get label() { return `默认（${lmDefault()}）`; }, sub: '设置里的“负责 AI 默认模型”；秘书替你开事项也用它', dot: S.supervisor?.settings?.models?.lead || LEAD_DEFAULT_MODEL },
    banner: lmBanner,
    hint: '列出在线电脑从接口拿到的全部型号（原始编号）。Claude 的用 Claude Code 跑，OpenAI 的用 Codex 跑；换了下一轮生效，事项聊天、现状、工作笔记照常带给新模型。',
    onPick,
  });
}

/** 模型胶囊 + 思考强度胶囊 */
function lmChips(model, effort, act) {
  const shown = model || lmDefault();
  const warn = lmIsCodex(model) && !lmCodexState().ok.length;
  const chip = `<button type="button" class="chip pick mp-btn lm-chip${model ? '' : ' dim'}${warn ? ' lm-bad' : ''}" data-action="${act}-model" title="负责 AI 的模型（原始编号）" aria-label="负责 AI 的模型：${esc(lmLabel(model))}">${mpDot(shown)}<span class="pick-text"><code>${esc(lmLabel(model))}</code></span><span class="caret"></span></button>`;
  return chip + mpEffortChip(mpResolve(shown), effort, `${act}-effort`);
}

// ---------------- 新建事项页（#/t/new） ----------------

// 在 app.js 之前加载：S / storage 用到时才取
let LM_NT = null;
const lmNt = () => (LM_NT ??= { model: storage.get('rc_nt_model') ?? '', effort: storage.get('rc_nt_effort') ?? '' });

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
          <div class="hello-title">要交给负责 AI 办什么？</div>
          <div class="hello-sub">选好负责 AI 的模型和项目，直接说要做成什么样。它会自己派工人，提交、合并、上线自动做，拿不准的才问你。</div>
        </div>
      </main></div>
      <footer class="composer">
        <div class="new-hints"><span id="nt-hint"></span></div>
        <div class="composer-actions">
          <label class="chip pick" title="在哪个项目 / 哪台电脑"><span>${ic('folder')}</span><span class="pick-text" id="nt-proj-text"></span><span class="caret"></span>
            <select id="nt-project" aria-label="项目">${projectOptions(pid)}</select></label>
          <span id="nt-chips" class="lm-chips"></span>
        </div>
        <div class="composer-card">
          <textarea id="nt-text" rows="2" placeholder="说要做什么，例如：登录页加短信验证码，手机和电脑都要" enterkeyhint="${ENTER_SENDS ? 'send' : 'enter'}">${esc(S.drafts.nt ?? '')}</textarea>
          <div class="composer-row"><span class="sp"></span><button class="send-btn" id="nt-send" data-action="lm-create" aria-label="交给负责 AI" title="交给负责 AI">${ic('up')}</button></div>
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
  sel.onchange = () => {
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
  $('#nt-proj-text').textContent = p ? `${m?.name ?? ''} · ${p.chat ? '不选项目' : p.name}` : '选择项目';
  $('#nt-chips').innerHTML = lmChips(lmNt().model, lmNt().effort, 'lm-new');
  const h = lmRunHint(lmNt().model);
  const hint = $('#nt-hint');
  if (!p) hint.innerHTML = '<span class="err-text">选择在哪个项目 / 哪台电脑做</span>';
  else if (!m?.online) hint.innerHTML = `<span class="err-text">${esc(m?.name ?? '电脑')} 离线：事项会开好，电脑连上后工人才能开始</span>`;
  else hint.innerHTML = `<span class="${h.cls === 'warn' ? 'warn-text' : ''}">${esc(h.text)}${p.chat ? '' : ` · 在「${esc(p.name)}」里做`}</span>`;
  $('#nt-send').disabled = !p || !$('#nt-text').value.trim();
}

async function lmCreate() {
  const ta = $('#nt-text');
  const text = ta?.value.trim();
  const p = S.projects.find((x) => x.id === $('#nt-project')?.value);
  if (!text || !p) return;
  const m = machineOf(p.id);
  const first = text.split('\n').find((l) => l.trim()) ?? text;
  const title = first.trim().slice(0, 30) + (first.trim().length > 30 ? '…' : '');
  $('#nt-send').disabled = true;
  try {
    const { task } = await request({
      t: 'task_create',
      title,
      text: p.chat ? text : `${text}\n\n（在项目「${p.name}」里做：${m?.name ?? p.machineId} 上的 ${p.path}）`,
      ...(p.machineId ? { machineId: p.machineId } : {}),
      ...(lmNt().model ? { leadModel: mpResolve(lmNt().model) } : {}),
      ...(lmNt().effort ? { leadEffort: lmNt().effort } : {}),
    });
    if (typeof S.addpTask !== 'undefined') S.addpTask = null;
    delete S.drafts.nt;
    upsertTask(task);
    go(`#/t/${task.id}`, { replace: true, anim: 'none' });
  } catch (err) {
    toast(err.message, 'err');
    $('#nt-send').disabled = false;
  }
}

// ---------------- 事项页：输入框里的模型胶囊、Codex 连不上时的按钮 ----------------

/** 事项页输入框里的胶囊（放进 composerInput 的 tools） */
const lmTaskChipsHtml = (t) => `<span id="lm-chips" class="lm-chips" data-tid="${esc(t.id)}">${lmChips(lmTaskModel(t), lmTaskEffort(t), 'lm-task')}</span>`;
/** 事项变了（换了模型 / 网络状态）：只刷新胶囊 */
function lmTaskSync(t) {
  const el = $('#lm-chips');
  if (!el || el.dataset.tid !== t.id) return;
  const html = lmChips(lmTaskModel(t), lmTaskEffort(t), 'lm-task');
  if (el.__html !== html) el.innerHTML = el.__html = html;
}

/** 事项状态：负责 AI 因为 Codex 连不上停着等你（leadTaskState 用） */
const lmWaitState = (t) => (t?.engineWait ? { dot: 'wait', warn: true, text: `等你决定：${t.engineWait.model} 连不上 OpenAI，负责 AI 停着` } : null);

/** 事项聊天里“Codex 连不上、停下来问你”那条：事项还在等就带按钮（只给最后一条） */
function lmAskHtml(ev) {
  const t = S.tasks.find((x) => x.leadId && (S.events.get(x.leadId) ?? []).includes(ev));
  if (!t?.engineWait) return '';
  const last = [...(S.events.get(t.leadId) ?? [])].reverse().find((e) => e.kind === 'notice' && e.engineAsk);
  if (last !== ev) return '';
  const id = esc(t.id);
  const fb = esc(t.engineWait.fallback);
  return `<div class="lm-ask-acts"><button class="small-btn" data-action="lm-engine" data-act="switch" data-tid="${id}">这个事项改用 ${fb}</button><button class="small-btn ghost" data-action="lm-engine" data-act="once" data-tid="${id}">这一轮先用 ${fb}</button><button class="small-btn ghost" data-action="lm-engine" data-act="wait" data-tid="${id}">等连上再跑</button></div>`;
}

async function lmSetTask(tid, patch) {
  try {
    const { task } = await request({ t: 'task_lead_model', taskId: tid, ...patch });
    upsertTask(task);
    if (route().name === 'task') lmTaskSync(task);
  } catch (err) {
    toast(err.message, 'err');
  }
}

/** 设置 → 秘书和负责 AI：负责 AI 默认模型（Claude、OpenAI 都能选，原始编号） */
function lmPickDefault() {
  const cur = S.supervisor?.settings?.models?.lead ?? '';
  lmPick('负责 AI 的默认模型', cur, (id) => {
    if (id === cur) return;
    const eff = S.supervisor?.settings?.leadEffort ?? '';
    const fitted = mpFitEffort(id || LEAD_DEFAULT_MODEL, eff);
    if (!wsSend({ t: 'set_supervisor', leadModel: id || null, ...(fitted !== eff ? { leadEffort: fitted || null } : {}) })) return toast('未连接到服务器', 'err');
    toast(`新事项的负责 AI 默认用 ${id ? mpResolve(id) : mpResolve(LEAD_DEFAULT_MODEL)}；已经单独选过模型的事项不变`);
  }, { get label() { return `默认（${mpResolve(LEAD_DEFAULT_MODEL)}）`; }, sub: '不设就用这个，跟着出新版自动换', dot: LEAD_DEFAULT_MODEL });
}
/** 设置里显示的负责 AI 默认模型 */
const lmDefaultLabel = () => (S.supervisor?.settings?.models?.lead ? mpResolve(S.supervisor.settings.models.lead) : `默认 · ${mpResolve(LEAD_DEFAULT_MODEL)}`);
/** 设置里的“OpenAI（Codex）连不上时” */
const lmFallbackField = (sel) =>
  sel('lead-fallback-set', '负责 AI 用 Codex、OpenAI 连不上时', `<option value="claude"${S.supervisor?.settings?.leadFallback === 'ask' ? '' : ' selected'}>自动用 Claude 顶上，连上后换回</option><option value="ask"${S.supervisor?.settings?.leadFallback === 'ask' ? ' selected' : ''}>停下来问我</option>`, `顶上用的是 ${esc(lmClaudeFb())}（负责 AI 默认模型是 Claude 时就用它）。停下来问我：事项聊天里给你【改用 Claude】【这一轮先用 Claude】【等连上】`);
function lmBindSettings() {
  const fb = $('#lead-fallback-set');
  if (fb)
    fb.onchange = () => {
      if (!wsSend({ t: 'set_supervisor', leadFallback: fb.value === 'ask' ? 'ask' : 'claude' })) toast('未连接到服务器', 'err');
      else toast('已保存');
    };
}

const LEADMODEL_ACTIONS = {
  'lm-create': () => lmCreate(),
  'lm-new-model': () =>
    lmPick('负责 AI 的模型', lmNt().model, (id) => {
      lmNt().model = id;
      lmNt().effort = mpFitEffort(mpResolve(id || lmDefault()), lmNt().effort);
      storage.set('rc_nt_model', id);
      storage.set('rc_nt_effort', lmNt().effort);
      lmNewSync();
    }),
  'lm-new-effort': () =>
    openEffortPicker({
      title: '负责 AI 的思考强度',
      model: mpResolve(lmNt().model || lmDefault()),
      cur: lmNt().effort,
      onPick: (e) => {
        lmNt().effort = e;
        storage.set('rc_nt_effort', e);
        lmNewSync();
      },
    }),
  'lm-task-model': (el) => {
    const t = S.tasks.find((x) => x.id === el.closest('[data-tid]')?.dataset.tid);
    if (!t) return;
    const cur = lmTaskModel(t);
    lmPick('换负责 AI 的模型', cur, (id) => {
      if (id === cur) return;
      const eff = mpFitEffort(mpResolve(id || lmDefault()), lmTaskEffort(t));
      lmSetTask(t.id, { model: id || null, effort: eff || null });
    });
  },
  'lm-task-effort': (el) => {
    const t = S.tasks.find((x) => x.id === el.closest('[data-tid]')?.dataset.tid);
    if (!t) return;
    openEffortPicker({
      title: '负责 AI 的思考强度',
      model: mpResolve(lmTaskModel(t) || lmDefault()),
      cur: lmTaskEffort(t),
      onPick: (e) => lmSetTask(t.id, { effort: e || null }),
    });
  },
  'lm-engine': async (el) => {
    el.disabled = true;
    try {
      const { task } = await request({ t: 'lead_engine', taskId: el.dataset.tid, action: el.dataset.act });
      upsertTask(task);
      if (route().name === 'task') renderTask(task.id);
    } catch (err) {
      toast(err.message, 'err');
      el.disabled = false;
    }
  },
};
