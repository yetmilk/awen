'use strict';

// ============ 设置 → AI 模型 → Awen 那行下面：后台几类活各用哪个模型 ============
// 跟你聊天就是上面 Awen 那一行；后台四类活（事项有动静时看一眼 / 判断要不要你验收 / 替系统转告你 / 回看你的话改规矩）
// 默认跟聊天一样，点“后台的活”展开后能各自单独选。你在聊天里让 Awen 改的（set_my_model）标“你在聊天里说的 + 日期”。
// 保存走 set_awen_models（relay/src/awenmodels.ts）。用到的 S、esc、ic、mpDot、mpLabel、openModelPicker、request、toast、renderSettings 都是全局的。

const AWM = { open: false };
const AWM_JOBS = [
  ['manager', '事项有动静时看一眼', '执行 AI 交了结果、卡住、在等你时'],
  ['accept', '判断要不要你验收', '事项到终点前'],
  ['voice', '替系统转告你', '提醒、做完了这类话用它自己的话说'],
  ['habits', '回看你的话、改规矩', '整理你的习惯'],
];

const awmSaidTag = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  return `<span class="awm-said">你在聊天里说的 ${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}</span>`;
};

/** 聊天那一行现在的型号（原始编号） */
const awmChatName = () => mpLabel(S.supervisor?.settings?.model ?? '', SEC_DEFAULT_MODEL).replace(/^默认 · /, '');

/** Awen 那行下面的部分（settings.js 的角色默认模型里调用） */
function awenJobsHtml() {
  const st = S.supervisor?.settings ?? {};
  const own = st.awenModels ?? {};
  const said = st.awenModelsSaid ?? {};
  const chat = st.model || SEC_DEFAULT_MODEL;
  const n = AWM_JOBS.filter(([k]) => own[k]).length;
  const open = AWM.open;
  const head = `<div class="row sg-row awm-head" role="button" tabindex="0" data-action="awen-jobs-toggle" aria-expanded="${open}">
    <div class="row-main"><div class="sg-title">Awen 后台的活</div><div class="sg-sub">${n ? `${n} 类单独设了，其他跟聊天一样` : '都跟聊天一样'}</div></div>
    <span class="awm-more">${open ? '收起' : '分开设'}${ic('right')}</span></div>`;
  if (!open) return head;
  const rows = AWM_JOBS.map(([k, label, note]) => {
    const value = own[k] ? mpLabel(own[k]) : `跟聊天一样 · ${awmChatName()}`;
    return `<div class="row sg-row lm-role awm-job"><div class="row-main"><div class="sg-title">${esc(label)}</div><div class="sg-sub">${esc(note)}</div>${awmSaidTag(said[k])}</div>
      <button type="button" class="mp-field" data-action="awen-job-pick" data-job="${k}" aria-label="${esc(label)}的模型，${esc(value)}">${mpDot(own[k] || chat)}<code class="mp-field-t">${esc(value)}</code>${ic('right')}</button></div>`;
  }).join('');
  return head + rows;
}

/** Awen 聊天那一行的“你在聊天里说的”标记（settings.js 放在那行说明下面） */
const awenChatSaidHtml = () => awmSaidTag(S.supervisor?.settings?.awenModelsSaid?.chat);

function awenJobPick(job) {
  const st = S.supervisor?.settings ?? {};
  const cur = st.awenModels?.[job] ?? '';
  const chat = st.model || SEC_DEFAULT_MODEL;
  const label = AWM_JOBS.find(([k]) => k === job)?.[1] ?? job;
  openModelPicker({
    title: `Awen「${label}」用的模型`,
    cur,
    def: { label: `跟聊天一样（${awmChatName()}）`, sub: '不单独设就跟着聊天那一行换', dot: chat },
    providers: ['claude', 'openai', 'google'],
    fit: (model) => {
      if (model.kind !== 'text') return '不是文字模型';
      if (mpProv(model.id) === 'openai' && !S.machines.some(m => m.online && m.secretaryCodex && model.machines?.includes(m.name))) return '请更新支持该型号的电脑端';
      if (mpProv(model.id) === 'google' && !S.machines.some(m => m.online && m.secretaryGemini && model.machines?.includes(m.name))) return '请更新支持该型号的电脑端';
      return true;
    },
    hint: '只管这一类活，下一轮生效。OpenAI 型号由已接入的电脑通过 Codex 运行，Gemini 型号通过 Antigravity CLI 运行。',
    onPick: async (id) => {
      if (id === cur) return;
      try {
        await request({ t: 'set_awen_models', models: { [job]: id || null } });
        toast('已保存，下一轮生效');
      } catch (err) { toast('未保存：' + err.message, 'err'); }
    },
  });
}

const AWEN_MODELS_ACTIONS = {
  'awen-jobs-toggle': () => {
    AWM.open = !AWM.open;
    renderSettings();
  },
  'awen-job-pick': (el) => awenJobPick(el.dataset.job),
};
