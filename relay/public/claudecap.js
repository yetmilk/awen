'use strict';

// ============ Claude 并发上限：设置 → AI 模型 里的一行（relay/src/claudecap.ts） ============
// 用到的 S、esc、request、toast、setHeading 都是全局的。

function claudeCapHtml() {
  const cur = S.supervisor?.settings?.claudeMax || 0;
  const list = [0, 1, 2, 3, 4, 5, 6, 8, 10, 15, 20];
  if (!list.includes(cur)) list.push(cur);
  const options = list.sort((a, b) => a - b).map((n) => `<option value="${n}"${n === cur ? ' selected' : ''}>${n ? `${n} 个` : '不限'}</option>`).join('');
  return `${setHeading('Claude 同时跑几个')}<div class="card set-card sg-form"><label class="sg-field">同一个 Claude 账号最多同时跑<select id="claude-max">${options}</select>
    <small>算事项和快速查询，几台电脑登录同一个账号的合在一起；和 Awen 聊天、通话不算。满了以后新开的事项换到额度够的 Codex 或 Gemini，没得换就排队，有空位自动开始。</small></label></div>`;
}

document.addEventListener('change', async (e) => {
  if (e.target.id !== 'claude-max') return;
  const el = e.target;
  el.disabled = true;
  try {
    await request({ t: 'set_supervisor', claudeMax: Number(el.value) });
    toast(Number(el.value) ? `Claude 最多同时跑 ${el.value} 个，在跑的不受影响` : 'Claude 不限个数了');
  } catch (err) {
    el.value = String(S.supervisor?.settings?.claudeMax || 0);
    toast('未保存：' + err.message, 'err');
  } finally { el.disabled = false; }
});
