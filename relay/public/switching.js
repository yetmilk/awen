// 只在用户点选时保存；不会因打开设置而迁移旧账号。
const swLabels = { ask: '先问我', auto: '允许自动接手', wait: '等原模型' };
function swOptions(mode) {
  return Object.entries(swLabels).map(([key, title]) =>
    '<option value="'+key+'"'+(mode===key?' selected':'')+'>'+title+'</option>').join('');
}
function swSettings(sup, sel) {
  const cfg = sup.settings || {};
  const rules = cfg.switching;
  let html = setHeading('用不了时怎么办') + '<div class="card set-card sg-form">';
  if (!rules) {
    const forward = cfg.claudeFallback === 'off' ? '等 Claude 恢复' : '自动用 Codex 接手';
    html += '<div class="sg-field">当前沿用旧版设置<small>Claude 用不了时'+forward+'。更改下方任意一项后，两个方向都适用于秘书和跟随分工的执行 AI。</small></div>';
  }
  html += sel('sw-from-claude','Claude 用不了时',swOptions(rules?.claude || (cfg.claudeFallback==='off'?'wait':'ask')),
    '先在同一台电脑上尝试已授权的 Claude 账号，再决定是否交给 Codex。');
  html += sel('sw-from-codex','ChatGPT 用不了时',swOptions(rules?.codex || 'ask'),
    '可交给 Claude。手动固定的角色保持原型号，事项也可单独设置。');
  html += sel('sw-from-gemini','Gemini 用不了时',swOptions(rules?.gemini || 'ask'),
    '额度用完、登录失效、连不上时。Gemini 只跑事项，Awen 聊天还不用它。');
  const ord = (rules?.order || []).join(',');
  const orders = [['', '默认：Claude 和 ChatGPT 互相接手，Gemini 用不了时交给 Claude'],
    ['claude,google,openai','Claude › Gemini › ChatGPT'],['claude,openai,google','Claude › ChatGPT › Gemini'],
    ['google,claude,openai','Gemini › Claude › ChatGPT'],['google,openai,claude','Gemini › ChatGPT › Claude'],
    ['openai,claude,google','ChatGPT › Claude › Gemini'],['openai,google,claude','ChatGPT › Gemini › Claude']];
  html += sel('sw-order','谁先接手',orders.map(([k,name])=>'<option value="'+k+'"'+(ord===k?' selected':'')+'>'+name+'</option>').join(''),
    '原来那家用不了时，按顺序找第一个这台电脑能用的（跳过原来那家）；只换一次，不连环换。');
  html += '</div>' + setHeading('换过去以后') + '<div class="card set-card sg-form">';
  for (const [provider, field, title] of [['openai','toCodex','换到 ChatGPT 时用哪个型号'],['claude','toClaude','换到 Claude 时用哪个型号'],['google','toGemini','换到 Gemini 时用哪个型号']]) {
    const selected = rules?.[field] || '';
    const models = new Set(mpLists().filter(l=>l.provider===provider).flatMap(l=>l.models.filter(m=>m.kind==='text').map(m=>m.id)));
    if (selected) models.add(selected);
    const options = [...models].map(id => '<option '+(id===selected?'selected ':'')+'value="'+esc(id)+'">'+esc(id)+'</option>').join('');
    html += sel('sw-'+field,title,'<option value="">按电脑可用型号选择</option>'+options);
  }
  const billing = cfg.claudeFallback || 'subscription';
  html += sel('sw-billing','换到 ChatGPT 时怎么计费', [['subscription','仅 ChatGPT 订阅'],['openai','订阅或 API Key 计费'],['off','禁止 Codex 接手']]
    .map(([k,name])=>'<option value="'+k+'"'+(billing===k?' selected':'')+'>'+name+'</option>').join(''),
    '跨服务会把必要的对话、附件与工具结果交给接手方。接手不改默认模型。负责 AI 和 Awen 下轮重新检查首选，执行 AI 保留当前会话。');
  return `<fieldset id="sw-settings"${swSaving ? ' disabled' : ''}>${html}</div></fieldset>
    <p class="hint">选了就生效，不用再点保存。某件事项可以在事项页单独改。</p>`;
}

// 一次写入完整策略。只以服务器广播的数据为准，重新进页也不能用旧值覆盖正在提交的更改。
let swSaving = false;
function bindSwitchSettings() {
  const form = $('#sw-settings');
  if (!form) return;
  form.onchange = async () => {
    if (swSaving) return;
    const order = $('#sw-order')?.value;
    const switching = { claude: $('#sw-from-claude').value, codex: $('#sw-from-codex').value,
      toCodex: $('#sw-toCodex').value, toClaude: $('#sw-toClaude').value,
      gemini: $('#sw-from-gemini')?.value || 'ask', toGemini: $('#sw-toGemini')?.value || '', ...(order ? { order: order.split(',') } : {}) };
    swSaving = form.disabled = true;
    try {
      await request({ t: 'set_supervisor', switching, claudeFallback: $('#sw-billing').value }, 15000);
      toast('已保存');
    } catch (err) {
      toast('接手设置未保存：' + err.message, 'err');
    } finally {
      swSaving = false;
      if (route().name === 'settings' && route().sub === 'swap') renderSettings();
    }
  };
}

function swProfileActions(machine, profile) {
  const info = machine.claudeAccounts;
  if (!info.rotation || info.active === profile.id) return [];
  const ids = info.rotation.filter(id => id !== profile.id);
  const save = async next => {
    try {
      await request({ t: 'manage_claude_account', machineId: machine.id, action: 'rotation', ids: next });
      toast('已更新这台电脑的轮换顺序');
    } catch (e) { toast(e.message, 'err'); }
  };
  const enabled = info.rotation.includes(profile.id);
  const actions = [{ label: enabled ? '暂停参与轮换' : '加入自动轮换',
    sub: '影响这台电脑的所有角色。现有执行不中断。', fn: () => save(enabled ? ids : [...ids,profile.id]) }];
  if(enabled && info.rotation.filter(id=>id!==info.active)[0] !== profile.id)
    actions.push({label:'移到备用账号首位',fn:()=>save([profile.id,...ids])});
  return actions;
}

function swCard(entity, role) {
  const wait = entity.switchWait;
  const data = 'data-session="'+esc(entity.id)+'"';
  const button = (action, title) => '<button type="button" class="link" data-sw="'+action+'" '+data+
    (wait?' data-ticket="'+esc(wait.id)+'"':'')+'>'+esc(title)+'</button>';
  const pieces = [];
  if (role==='worker') {
    const profile = machineOf(entity.projectId)?.claudeAccounts?.profiles.find(p=>p.id===(entity.fixedAccount || entity.claudeAccountId));
    const label = entity.fixedAccount?'固定账号':entity.fixedModel?'固定型号':'跟随分工';
    pieces.push(button('worker', label+(profile ? ' · '+profile.label : '')));
  }
  if (wait) {
    const details = ['<b>'+esc(mpResolve(wait.model) || '默认 Claude')+' 暂不可用</b>'+esc(wait.reason)];
    if(wait.backup) {
      const fee = lmIsCodex(wait.backup) ? (S.supervisor?.settings?.claudeFallback==='openai'?' · 可能使用 API 计费':' · 仅订阅') : '';
      details.push('接手会转交必要记录'+fee, '<div class="sw-actions">'+button('once','仅这次用 '+mpResolve(wait.backup))+button('wait','等首选恢复')+'</div>');
    }
    pieces.push('<div class="sw-alert">'+details.join('<br>')+'</div>');
  } else if(entity.takeoverModel) {
    pieces.push(esc(mpResolve(entity.takeoverModel))+' 接手中');
    if(role!=='secretary')pieces.push(button('back','下一步优先尝试首选'));
  }
  return pieces.join('　');
}

document.addEventListener('click', e=>{
  const el = e.target.closest('[data-sw]');
  if(!el)return;
  e.preventDefault();
  const {sw,session,task,ticket}=el.dataset;
  const change=async(action,extra={})=>{
    try{
      await request({ t:'switch_policy',taskId:task,sessionId:session,action,waitId:ticket,...extra });
      toast('已更新，当前运行的步骤不会中断');
    }catch(err){toast(err.message,'err')}
  };
  if(sw==='worker'){
    const s=S.sessions.get(session);
    if(!s)return;
    const info=machineOf(s.projectId)?.claudeAccounts;
    const items=[{label:'跟随分工',sub:'保留首选型号，允许按接手设置切换。',fn:()=>change('follow')},
      {label:'固定当前首选型号',sub:'只允许同型号换账号。',fn:()=>change('pin')}];
    if(info?.rotation && (!s.model || mpProv(mpResolve(s.model)) === 'claude')) for(const p of info.profiles)
      items.push({label:'固定 Claude · '+p.label,sub:'仅此执行 AI，保留首选型号，不修改电脑默认账号。',fn:()=>change('pin',{accountId:p.id})});
    return sheet('执行 AI · '+(s.model||'默认 Claude'),items);
  }
  change(sw);
});
