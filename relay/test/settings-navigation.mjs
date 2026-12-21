// node relay/test/ui-settings.mjs relay --navigation。复用隔离 relay、测试电脑和 Chrome。
export async function checkSettings({ categories, setup, cmd, ev, shot, tap, nav, check, hash, sleep, events, waitFor, running }) {
  const paths = {
    model: ['impact', 'models', 'swap'], models: ['models/mac'],
    mem: ['prefs', 'memory', 'rules'], pcs: ['m/mac', 'add'], 'm/mac': ['dd/mac'],
    projects: ['p/mac%2Fgame'], version: ['feedback'],
  };
  const expected = {
    model: ['角色默认模型', 'Awen', '负责 AI', '查看影响', '思考强度', '工人默认模型', '整理记忆', '调研', '恢复出厂推荐'],
    impact: ['负责 AI 默认模型', '本轮不会中断', '新事项', '跟随默认', '首轮首选'],
    'models/mac': ['额度用了多少', 'Claude 账号', 'ChatGPT'],
    swap: ['Claude 用不了时', 'ChatGPT 用不了时', '换到 ChatGPT 时怎么计费'],
    work: ['合并、上线前', '技术问题', 'Awen 在哪台电脑', '改进建议'],
    prefs: ['已确认'], memory: ['整理背景笔记'], rules: ['Awen 规则', '项目规则'],
    'm/mac': ['Awen 电脑端版本', '内存', '硬盘和文件位置', '模型账号和额度', '远程终端、接入令牌'],
    'dd/mac': ['硬盘空间', '文件放在哪个盘', '清理没建完的工作目录'],
    add: ['配对码', '一行命令', '手动生成接入令牌'], projects: ['添加项目'],
    'p/mac%2Fgame': ['这个项目是做什么的', '几个工人', '代码库', '从列表移除这个项目', '学到的规矩'],
    notify: ['能收到通知的手机', '发一条试试'], security: ['用户名', '时区', '改密码', '允许远程开电脑终端', '接入令牌'],
    members: ['待处理的申请', '申请使用', '邀请成员'], version: ['反馈问题', '网页版本'],
  };
  const url = key => '#/settings' + (key ? '/' + key : '');
  for (const desktop of [false, true]) {
    const tag = desktop ? 'desktop' : 'phone';
    await cmd('Emulation.setDeviceMetricsOverride', desktop
      ? { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }
      : { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await setup(desktop ? 'desktop' : 'new', url(''));
    const visit = async key => {
      const result = await ev(`(() => {
        const p = document.querySelector('#view .page');
        const over = [...document.querySelectorAll('#view,.sg-layout,.page,.bar,.sg-nav')].filter(e=>e.scrollWidth>e.clientWidth+1).map(e=>e.className);
        return { text:p?.innerText, over, nav:!!document.querySelector('.sg-nav [aria-current]')?.offsetWidth };
      })()`);
      const missing = (expected[key] || []).filter(t => !result?.text?.includes(t));
      check(!!result?.text && !result.over.length && !missing.length && result.nav === !!(desktop && key),
        tag + ' 布局和内容 ' + (key || '首页'), JSON.stringify({ missing, ...result }).slice(0, 400));
      if (['', 'model', 'pcs'].includes(key)) await shot('settings-' + tag + '-' + (key || 'home'));
      if (key === 'model') {
        check(await ev(`document.querySelectorAll('.lm-role').length===3 && document.querySelectorAll('[data-action=rt-pick]').length===4 && !document.querySelector('[data-action=rt-pick]:is([data-role=secretary],[data-role=lead],[data-role=light])')`), tag + ' 每个角色只有一个默认模型，保留四类工人');
      }
      if (key === 'impact') {
        const pick = async (selector, model) => {
          await tap(selector);
          await tap(`dialog[open] .mpc-raw[data-id="${model}"]`);
        };
        const ids = await ev("Array.from(document.querySelectorAll('.lm-case:not([data-case=new])'), e => e.dataset.case)");
        check(ids.length >= 2, tag + ' 显示已有事项');
        const pinned = `[data-case="${ids.find(id => id !== running.taskId)}"]`;
        const following = `[data-case="${running.taskId}"]`;
        const next = selector => ev(`document.querySelector('${selector} > :last-child code')?.textContent`);
        const original = 'claude-sonnet-5-5', changed = 'claude-opus-5-5';
        await pick(pinned + ' [data-action=lm-task-model]', original);
        await pick('[data-action=lead-model-pick]', changed);
        check(await next('[data-case=new]') === changed && await next(following) === changed &&
          await next(pinned) === original, tag + ' 新事项与已有事项跟随，单独指定的保留');
        check(await ev(`document.querySelector('${following} code')?.textContent === '${original}'`), tag + ' 本轮仍用原型号');
        await waitFor("!document.querySelector('#toasts .toast')");
        await shot('settings-' + tag + '-impact');
        await tap(pinned + ' [data-sw=follow]');
        const restored = await waitFor(`!!document.querySelector('${pinned} [data-action=lm-task-model]')`);
        check(restored && await next(pinned) === changed, tag + ' 恢复跟随',
          await ev(`[document.querySelector('${pinned}')?.innerText, document.querySelector('#toasts')?.innerText]`));
        await pick('[data-action=lead-model-pick]', '');
        check(await next(pinned) === original && await next(following) === original, tag + ' 再改默认时一起跟随');
      }
      if (key === 'swap') {
        const select = async (id, value) => {
          await ev(`(() => { const e=document.getElementById('${id}');e.value='${value}';e.dispatchEvent(new Event('change',{bubbles:true}));return true })()`);
          await sleep(350);
        };
        const mode = desktop ? 'auto' : 'wait';
        await select('sw-from-claude', mode);
        check(await ev(`S.supervisor.settings.switching.claude==='${mode}' && !document.querySelector('#sw-settings').disabled && !document.querySelector('[data-sw=save]')`), '选择后服务器广播新值');
        for (const [id,value] of [['from-codex', desktop ? 'wait' : 'auto'], ['toCodex', 'gpt-6.2-sol'], ['toClaude', 'claude-sonnet-5-5'], ['billing', desktop ? 'subscription' : 'openai']]) {
          await select('sw-' + id, value);
          const path = id === 'billing' ? 'claudeFallback' : 'switching.' + (id === 'from-codex' ? 'codex' : id);
          // 仅订阅是默认计费，服务器不存默认字段。
          const saved = await ev(`S.supervisor.settings.${path}`);
          check((saved ?? (id === 'billing' ? 'subscription' : null)) === value &&
            await ev(`document.getElementById('sw-${id}').value==='${value}' && !document.querySelector('#sw-settings').disabled`), '自动保存 ' + id);
        }
        await ev(`document.querySelector('#sw-toClaude').add(new Option('非法型号','gpt-6.2-sol'));1`);
        await select('sw-toClaude', 'gpt-6.2-sol');
        check(await ev(`document.querySelector('#sw-toClaude').value==='claude-sonnet-5-5' && document.querySelector('#toasts').innerText.includes('未保存') && document.querySelector('#sw-from-claude').value==='${mode}'`), '服务器拒绝后提示并恢复上次成功值');
      }
      if (desktop && (key === 'models/mac' || key === 'version')) {
        const section = key === 'version' ? 'update' : 'key';
        await tap('[data-section=' + section + ']');
        check(await ev(`window.opened==='${section}'`), '打开本机窗口 ' + section);
      }
      if (key === 'm/mac') {
        check(await ev(`!!document.querySelector('[data-local-auto]') === ${desktop}`), '仅本机桌面外壳出现开机开关');
        for (const dest of ['models/mac', 'security']) {
          await tap(`.sg-related a[href="${url(dest)}"]`);
          check(await hash() === url(dest), '电脑相关链接 ' + dest);
          await tap('.bar .back');
          check(await hash() === url(key), '相关链接返回同一台电脑');
        }
        if (desktop) {
          await tap('[data-local-auto]');
          check(await ev("document.querySelector('[data-local-auto]').checked === false"), '本机开机启动开关读取外壳返回值');
          await tap('[data-section=env]');
          check(await ev("window.opened==='env'"), '转到本机的运行环境');
        }
      }
      if (key === 'p/mac%2Fgame') {
        await tap('.sg-related a');
        check(await hash() === url('rules/mac%2Fgame') && await ev("!!document.querySelector('#rl-tab-proj.on')"), '项目相关链接打开项目规则');
        await tap('.bar .back');
        check(await hash() === url(key), '从规则返回原项目');
      }
      if (key === 'security') {
        await tap('a[href="#/settings/add/token"]');
        check(await ev("!!document.querySelector('.pair-legacy[open] #m-id')"), '生成令牌直接展开手动表单');
        await tap('.bar .back');
      }
      const children = key ? paths[key] || [] : categories.map(([, id]) => id);
      for (const child of children) {
        const hit = await tap(`#settings-page a[href="${url(child)}"]`);
        check(hit && !hit.covered && await hash() === url(child), tag + ' 进入 ' + child, await hash());
        if (!hit || await hash() !== url(child)) continue;
        await visit(child);
        await tap('.bar .back');
        check(await hash() === url(key), tag + ' 返回 ' + (key || '首页'), await hash());
      }
    };
    await visit('');
    if (desktop) {
      await nav(url('model'));
      for (const [, key] of categories) {
        await tap(`.sg-nav a[href="${url(key)}"]`);
        check(await hash() === url(key), '左栏切换 ' + key);
      }
      await ev('window.errandDesktop={isDesktopApp:true,setBadge(){}};1');
      await nav(url('m/mac'));
      check(await ev("!document.querySelector('[data-local-auto],[data-action=local-settings]')"), '旧外壳不显示无效操作');
    }
    for (const [key, selector] of [['account','#pw-form'], ['ai','[data-action=sup-model]'], ['security','[data-term-switch]'],
      ['models','[href="#/settings/models/mac"]'], ['routing','#rt-body'], ['version','#errand-ver'], ['dd/mac','#dd-root']]) {
      await nav(url(key));
      check(await ev(`!!document.querySelector('${selector}')`), tag + ' 旧链接 ' + key);
    }
  }
  const errors = events.filter(e => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error');
  check(!errors.length, '控制台没有错误', JSON.stringify(errors).slice(0, 500));
}
