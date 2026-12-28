'use strict';

// ============ 按额度自动换模型：设置 → AI 模型 各行上的“暂用 / 已固定”标记（relay/src/quotaswitch.ts） ============
// 首选还是那一行选的型号；额度不足时系统临时用另一家，恢复后自动换回。用到的 S、esc、request、toast 都是全局的。

const qsState = () => S.supervisor?.settings?.quotaSwitch ?? {};
const qsRaw = (slot) => (slot === 'task' ? S.supervisor?.settings?.models?.lead : S.supervisor?.settings?.awenModels?.[slot]) ?? '';
const qsPinned = (slot) => qsState().pins?.[slot] === qsRaw(slot);
/** 这一类临时用的型号（没有返回 undefined） */
const qsTemp = (slot) => (qsPinned(slot) ? undefined : qsState().slots?.[slot]);
/** 不另选型号时，在这台电脑上新开的事项实际用的（临时型号只对按它的额度换的那台电脑算数；不给电脑就按当前的） */
const qsTaskModel = (machineId) => {
  const t = qsTemp('task');
  return (t && (!machineId || t.machine.endsWith(':' + machineId)) && t.to) || lmDefault();
};

function qsTag(slot) {
  const btn = (act, text) => `<button type="button" class="qs-btn" data-action="quota-switch" data-job="${slot}" data-act="${act}">${text}</button>`;
  const t = qsTemp(slot);
  if (t) return `<div class="qs-tag"><span>${esc(t.why)}。暂用 <code>${esc(t.to)}</code>，${t.login ? '登录好后' : '恢复后'}自动换回</span>${btn('back', '现在换回')}${btn('pin', '固定不换')}</div>`;
  if (qsPinned(slot)) return `<div class="qs-tag"><span>已固定，额度不足也不自动换</span>${btn('unpin', '取消固定')}</div>`;
  return '';
}

const QUOTA_SWITCH_ACTIONS = {
  'quota-switch': async (el) => {
    el.disabled = true;
    try {
      await request({ t: 'quota_switch', job: el.dataset.job, act: el.dataset.act });
      toast({ back: '已换回首选，等额度恢复过再自动换', pin: '已固定，不再自动换', unpin: '已取消固定' }[el.dataset.act]);
    } catch (err) {
      el.disabled = false;
      toast('未保存：' + err.message, 'err');
    }
  },
};
