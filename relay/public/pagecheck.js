// 页面自检（首页倒数第二个脚本，在 boot.js 前面）：页面的脚本有没有都加载上。
//
// 为什么要有：部署时服务器要停十几秒再起来。手机正好在这时打开 / 刷新网页，有的脚本请求会失败（502），
// 或者首页是旧版本、脚本却拿到了新版本（新 app.js 用到的 leadfeed.js 旧首页里没有）。以前缺一个脚本，
// app.js 一画事项聊天就报错，聊天一直“正在加载…”，换别的页面也画不出来，只有手动刷新才好（2026-12-12）。
// 现在：发现缺了，自动重新加载一次（这时页面刚打开，不会打断什么）；一分钟内已经重新加载过还缺，就不再自动刷，
// 在底部提示“网页没加载完整”，用户点了再刷新。
(function (root) {
  /**
   * 首页里每个脚本加载成功后一定会有的全局名字（脚本 → 名字）。null：可有可无，缺了也不影响用（不检查）。
   * 首页加了新脚本，这里也要加一行（relay/src/pagecheck.test.ts 会核对）。
   */
  const SCRIPTS = {
    '/artifact/artifact.js': 'AwenArtifact',
    '/artifact/rebase.js': 'AwenRebase',
    '/board.js': 'AwenBoard',
    '/scrollkeep.js': 'AwenScroll',
    '/quick.js': 'awenQuick',
    '/cardmap.js': 'awenCardMap',
    '/supread.js': 'awenSupRead',
    '/taskread.js': 'AwenTaskRead',
    '/pageecho.js': 'AwenEcho',
    '/wakecheck.js': 'AwenWakeCheck',
    '/netstate.js': 'netBad',
    '/collaboration.js': 'peerSettings',
    '/peerswitch.js': 'AwenPeerSwitch',
    '/peerneeds.js': 'AwenPeerNeeds',
    '/settings.js': 'setRow',
    '/installhelp.js': 'AwenInstallHelp',
    '/pairing.js': 'pairFromHash',
    '/apply.js': 'AwenApply',
    '/rules.js': 'rulesLoad',
    '/modelpick.js': 'openModelPicker',
    '/routing.js': 'rtLoad',
    '/connect.js': 'cnLoad',
    '/storage.js': 'storagePage',
    '/voicewait.js': 'AwenVoiceWait',
    '/voice.js': 'AwenVoice',
    '/gemini.js': 'gmSection',
    '/mdview.js': 'AwenMdView',
    '/localpath.js': 'AwenLocalPath',
    '/pathref.js': 'AwenPathRef',
    '/atmention.js': 'AwenAtMention',
    '/feedback-quick.js': 'AwenQuickFeedback',
    '/feedback.js': 'fbClient',
    '/feedback-quick.js': 'AwenQuickFeedback',
    '/releasenotes.js': 'rnSettingsRow',
    '/queue.js': 'queueItemHtml',
    '/addproj.js': 'addpBlock',
    '/switching.js': 'swCard',
    '/leadmodel.js': 'renderNewTask',
    '/leadfeed.js': 'AwenLeadFeed',
    '/panel.js': 'panelable',
    '/splitview.js': 'AwenSplit',
    '/authsync.js': 'AwenAuth',
    '/navplan.js': 'navPlan',
    '/navanim.js': 'navDir',
    '/setmobile.js': 'settingsMobileHome',
    '/awenmodels.js': 'awenJobsHtml',
    '/quotaswitch.js': 'qsTag',
    '/claudecap.js': 'claudeCapHtml',
    '/awenpeer.js': 'awenPeerModelName',
    '/splitter.js': 'splitGet',
    '/mediaprep.js': 'MediaPrep',
    '/mediashare.js': 'awenMediaShare',
    '/chatfile.js': 'AwenChatFile',
    '/sidetree.js': 'AwenSide',
    '/projside.js': 'AwenProj',
    '/projpage.js': 'renderProjGroup',
    '/projloc.js': 'plocTabHtml',
    '/sidedrawer.js': 'AwenDrawer',
    '/homecalm.js': 'AwenCalm',
    '/quietlist.js': 'AwenQuiet',
    '/artbar.js': 'artBarHtml',
    '/turnsummary.js': 'AwenTurnSummary',
    '/turnreply.js': 'AwenReply',
    '/taskhere.js': 'AwenTaskHere',
    '/taskdetail.js': 'AwenTaskDetail',
    '/chatweight.js': 'AwenWeight',
    '/memrules.js': 'MemRules',
    '/quota.js': 'AwenQuota',
    '/tasktitles.js': 'AwenTitles',
    '/app.js': 'Awen',
    '/wakes.js': 'wkSettingsPage',
    '/mine.js': 'AwenMine',
    '/pairhere.js': 'AwenPairHere',
    '/shellstale.js': 'AwenShellStale',
    '/unbind.js': 'AwenUnbind',
    '/delegates.js': 'AwenDelegates',
    '/learned.js': 'AwenLearned',
    '/together.js': 'AwenTogether',
    '/inbox.js': 'AwenInbox',
    '/acceptgate.js': 'awenAccept',
    '/todos.js': 'AwenTodo',
    '/asktab.js': 'AwenAskTab',
    '/chatask.js': 'AwenChatAsk',
    '/cardmd.js': 'AwenCardMd',
    '/needsfilter.js': 'AwenNeedsFilter',
    '/needsorder.js': 'AwenNeedsOrder',
    '/quote.js': 'AwenQuote',
    '/typebase.js': 'AwenTypeBase',
    '/onboard-models.js': 'AwenOnboardModels',
    '/onboard.js': 'AwenOnboard',
    '/imgviewer.js': 'awenImageViewer',
    '/datadir.js': 'settingsDataDir',
    '/native.js': null, // 只在有 app.js 时才挂东西，缺了只是少了安卓 App 的返回键等，不刷新
    '/pagecheck.js': null,
    '/autoreload.js': 'AwenAutoReload',
    '/boot.js': null,
  };
  const KEY = 'rc_pagecheck_reload_at';
  const AGAIN_MS = 60_000;

  /**
   * 全局名字在不在。只看 window 上的属性：挂在 window 上的对象，或者脚本顶层的 function 声明（会自动挂上去）。
   * 顶层 const 不在 window 上、CSP 又不让 eval，所以表里只写这两种。
   */
  const has = (name) => name in root;

  /** 缺了哪些脚本（按脚本地址，去掉 ?v=） */
  function missing() {
    const out = [];
    for (const [src, name] of Object.entries(SCRIPTS)) if (name && !has(name)) out.push(src);
    return out;
  }

  function showBar(lost) {
    if (!root.document || document.getElementById('pagecheck-bar')) return;
    const bar = document.createElement('div');
    bar.id = 'pagecheck-bar';
    bar.className = 'reload-bar must';
    bar.setAttribute('role', 'alert');
    bar.innerHTML = '<span>网页没加载完整（可能正好赶上服务器更新），刷新一下就好</span><button class="small-btn" type="button">刷新</button>';
    bar.title = `没加载上：${lost.join('、')}`;
    bar.querySelector('button').addEventListener('click', () => location.reload());
    document.body.appendChild(bar);
  }

  /** 检查；缺了就重新加载一次（一分钟内重新加载过就只提示）。返回缺了的脚本 */
  function run(now = Date.now()) {
    const lost = missing();
    if (!lost.length) return lost;
    console.error('[pagecheck] 脚本没加载上：', lost.join(', '));
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(KEY)) || 0;
    } catch {}
    if (now - last > AGAIN_MS) {
      try {
        sessionStorage.setItem(KEY, String(now));
        // app.js 在：用它的刷新（保留没发的字、滚动位置）；不在：直接刷新
        if (typeof root.reloadKeepingPlace === 'function') root.reloadKeepingPlace();
        else location.reload();
        return lost;
      } catch {}
    }
    showBar(lost);
    return lost;
  }

  root.AwenPageCheck = { SCRIPTS, missing, run };
  if (root.document && !root.__pagecheckManual) run();
})(typeof window !== 'undefined' ? window : globalThis);
