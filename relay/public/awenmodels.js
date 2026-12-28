'use strict';

// ============ 设置 → AI 模型 → Awen 那行下面：后台几类活各用哪个模型 ============
// 跟你聊天就是上面 Awen 那一行；后台各类活（回传和定时唤醒 / 事项有动静时看一眼 / 判断要不要你验收 / 替系统转告你 / 回看你的话改规矩）
// 默认跟聊天一样，点“后台的活”展开后能各自单独选。你在聊天里让 Awen 改的（set_my_model）标“你在聊天里说的 + 日期”。
// 保存走 set_awen_models（relay/src/awenmodels.ts）。用到的 S、esc、ic、mpDot、mpLabel、openModelPicker、request、toast、renderSettings 都是全局的。

const AWM = { open: false };
const AWM_CALL = ['call', '语音通话', '打电话时用，出厂默认走低档快模型'];
const AWM_JOBS = [
  ['quick_query', '快速查询', 'Awen 只读快查时用，出厂默认走低档快模型'],
  ['background', '后台回传和定时唤醒', '没有新消息时处理查询、事项结果、待办和收件箱'],
  ['manager', '事项有动静时看一眼', '事项交了结果、卡住、在等你时'],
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

const awmDisplay = (val) => (val === 'same' ? `跟聊天一样 · ${awmChatName()}` : val ? mpLabel(val) : '默认省流（同厂低档）');

/** Awen 那行下面的部分（settings.js 的角色默认模型里调用） */
function awenJobsHtml() {
  const st = S.supervisor?.settings ?? {};
  const own = st.awenModels ?? {};
  const said = st.awenModelsSaid ?? {};
  const chat = st.model || SEC_DEFAULT_MODEL;
  const n = AWM_JOBS.filter(([k]) => own[k]).length;
  const temps = AWM_JOBS.filter(([k]) => qsTemp(k)).length;
  const open = AWM.open;
  const callValue = awmDisplay(own.call);
  const callDot = own.call && own.call !== 'same' ? own.call : chat;
  const callRow = `<div class="row sg-row lm-role awm-call"><div class="row-main"><div class="sg-title">${esc(AWM_CALL[1])}</div><div class="sg-sub">${esc(AWM_CALL[2])}</div>${awmSaidTag(said.call)}</div>
    <button type="button" class="mp-field" data-action="awen-job-pick" data-job="call" aria-label="${esc(AWM_CALL[1])}的模型，${esc(callValue)}">${mpDot(callDot)}<code class="mp-field-t">${esc(callValue)}</code>${ic('right')}</button>${qsTag('call')}</div>`;
  const head = `<div class="row sg-row awm-head" role="button" tabindex="0" data-action="awen-jobs-toggle" aria-expanded="${open}">
    <div class="row-main"><div class="sg-title">Awen 辅助与后台活</div><div class="sg-sub">${n ? `${n} 类单独设了，其余默认走同厂低档` : '出厂默认走同厂低档省额度'}${temps ? `；${temps} 类额度不足，暂时换了模型` : ''}</div></div>
    <span class="awm-more">${open ? '收起' : '分开设'}${ic('right')}</span></div>`;
  if (!open) return callRow + head;
  const rows = AWM_JOBS.map(([k, label, note]) => {
    const value = awmDisplay(own[k]);
    const dot = own[k] && own[k] !== 'same' ? own[k] : chat;
    return `<div class="row sg-row lm-role awm-job"><div class="row-main"><div class="sg-title">${esc(label)}</div><div class="sg-sub">${esc(note)}</div>${awmSaidTag(said[k])}</div>
      <button type="button" class="mp-field" data-action="awen-job-pick" data-job="${k}" aria-label="${esc(label)}的模型，${esc(value)}">${mpDot(dot)}<code class="mp-field-t">${esc(value)}</code>${ic('right')}</button>${qsTag(k)}</div>`;
  }).join('');
  return callRow + head + rows;
}

/** Awen 聊天那一行的“你在聊天里说的”标记（settings.js 放在那行说明下面） */
const awenChatSaidHtml = () => awmSaidTag(S.supervisor?.settings?.awenModelsSaid?.chat);

function awenJobPick(job) {
  const st = S.supervisor?.settings ?? {};
  const cur = st.awenModels?.[job] ?? '';
  const chat = st.model || SEC_DEFAULT_MODEL;
  const label = job === 'call' ? '语音通话' : (AWM_JOBS.find(([k]) => k === job)?.[1] ?? job);
  openModelPicker({
    title: `Awen「${label}」用的模型`,
    cur,
    def: { label: '默认省流（自动选同厂低档快模型）', sub: `不单独设时按「${awmChatName()}」所在厂家自动用低档快模型`, dot: chat },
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
