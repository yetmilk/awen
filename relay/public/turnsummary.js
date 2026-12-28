'use strict';
// 方案 A · 安静事项页：每轮干活过程默认折叠为圆角紧凑的执行摘要条，一键就地展开看原始命令 / 文件改动 / 测试 / 系统复核。
// turnreply.js 在 settle / setOpen 时调用这里的 decorateToggle / syncOpen；app.js 收到 result 事件时调用 setDuration。
(function (root) {
  const TEST_RE = /\b(vitest|jest|pytest|mocha|ava|playwright|cargo\s+test|go\s+test|npm\s+(?:run\s+)?test|pnpm\s+test|yarn\s+test|tsx\s+--test|node\s+--test)\b|测试/i;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const OK_SVG = '<svg class="ts-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>';
  const ERR_SVG = '<svg class="ts-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><circle cx="12" cy="16.5" r=".7" fill="currentColor" stroke="none"/></svg>';
  const CHEV_SVG = '<svg class="ts-svg ts-ch" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';

  /** 从 DOM 节点或纯测试对象提取本轮工具与复核统计 */
  function collect(parts) {
    const edited = new Set();
    let editOps = 0;
    let added = 0;
    let removed = 0;
    let cmds = 0;
    let testRuns = 0;
    let testErrs = 0;
    let otherSteps = 0;
    let errs = 0;
    let reviews = 0;

    const visitTool = (t) => {
      const icon = t.dataset?.icon ?? t.icon ?? '';
      const label = String(t.querySelector?.('.label')?.textContent ?? t.label ?? '').trim();
      const cmd = String(t.querySelector?.('pre.cmd')?.textContent ?? t.cmd ?? '').trim();
      const add = Number(t.dataset?.add ?? t.add ?? 0) || 0;
      const del = Number(t.dataset?.del ?? t.del ?? 0) || 0;
      const isErr = !!(t.classList?.contains('err') || t.err);
      if (isErr) errs++;
      added += add;
      removed += del;

      if (icon === 'edit' || icon === 'write') {
        editOps++;
        const p = label.replace(/^(?:编辑|写入)\s+/, '').trim();
        if (p && !/^报要改的：/.test(label)) edited.add(p);
      } else if (icon === 'terminal') {
        cmds++;
        if (TEST_RE.test(label) || TEST_RE.test(cmd)) {
          testRuns++;
          if (isErr) testErrs++;
        }
      } else {
        otherSteps++;
      }
    };

    for (const el of parts || []) {
      if (!el) continue;
      if (el.matches?.('.coordination') || el.kind === 'coordination') {
        reviews++;
        continue;
      }
      if (el.matches?.('.steps') || Array.isArray(el.tools)) {
        const tools = el.querySelectorAll ? [...el.querySelectorAll('.tool')] : el.tools;
        for (const t of tools) visitTool(t);
      } else if (el.matches?.('.tool') || el.kind === 'tool') {
        visitTool(el);
      }
    }

    return {
      files: edited.size || (editOps > 0 ? editOps : 0),
      added,
      removed,
      cmds,
      testRuns,
      testErrs,
      otherSteps,
      errs,
      reviews,
    };
  }

  /** 将统计拼成紧凑的一行摘要 */
  function format(stats, durationText) {
    const segs = [];
    if (stats.files > 0) {
      const diff = stats.added || stats.removed ? ` (+${stats.added} -${stats.removed})` : '';
      segs.push(`改了 ${stats.files} 个文件${diff}`);
    }
    if (stats.testRuns > 0) {
      segs.push(stats.testErrs > 0 ? `测试有 ${stats.testErrs} 处失败` : '测试通过');
      const extraCmds = stats.cmds - stats.testRuns;
      if (extraCmds > 0) segs.push(`另跑 ${extraCmds} 条命令`);
    } else if (stats.cmds > 0) {
      segs.push(`跑了 ${stats.cmds} 条命令`);
    } else if (!stats.files && stats.otherSteps > 0) {
      segs.push(`查了 ${stats.otherSteps} 步`);
    }
    if (stats.errs > 0 && stats.errs > stats.testErrs) segs.push(`${stats.errs} 步出错`);
    if (stats.reviews > 0) segs.push('含系统复核');
    if (durationText) segs.push(durationText);
    if (!segs.length) return '查看过程';
    return segs.join(' · ');
  }

  function summarize(parts, durationText) {
    const stats = collect(parts);
    return { stats, text: format(stats, durationText), hasErr: stats.errs > 0 };
  }

  /** 把 .run-toggle 渲染为方案 A 圆角胶囊摘要条 */
  function decorateToggle(toggle, parts, durationText, meta) {
    if (!toggle) return;
    toggle.__tsParts = parts || toggle.__tsParts || [];
    if (durationText !== undefined) toggle.__tsDuration = durationText;
    if (meta !== undefined) toggle.__tsMeta = meta;
    const info = summarize(toggle.__tsParts, toggle.__tsDuration || '');
    const open = toggle.getAttribute('aria-expanded') === 'true';
    toggle.classList.add('ts-bar');
    toggle.classList.toggle('ts-err', info.hasErr);
    toggle.innerHTML = `<span class="ts-ic" aria-hidden="true">${info.hasErr ? ERR_SVG : OK_SVG}</span><span class="ts-txt">${esc(info.text)}</span><span class="ts-act">${open ? '收起' : '展开细节'}</span><span class="ts-chev" aria-hidden="true">${CHEV_SVG}</span>`;
    const tip = toggle.__tsMeta ? `${info.text} · ${toggle.__tsMeta}` : info.text;
    toggle.title = tip;
    toggle.setAttribute('aria-label', `${open ? '收起' : '展开'}执行细节：${tip}`);
  }

  function syncOpen(toggle, open) {
    if (!toggle || !toggle.classList.contains('ts-bar')) return;
    const act = toggle.querySelector('.ts-act');
    if (act) act.textContent = open ? '收起' : '展开细节';
    const tip = toggle.title || '';
    if (tip) toggle.setAttribute('aria-label', `${open ? '收起' : '展开'}执行细节：${tip}`);
    // 只有一组步骤时，点开「展开细节」直接撑开步骤清单，避免嵌套二次点击
    if (open && Array.isArray(toggle.__parts)) {
      const stepGroups = toggle.__parts.filter((el) => el.matches?.('.steps'));
      if (stepGroups.length === 1) stepGroups[0].open = true;
    }
  }

  function setDuration(toggle, durationText, meta) {
    if (!toggle) return;
    decorateToggle(toggle, toggle.__tsParts || toggle.__parts || [], durationText || '', meta || '');
  }

  const api = { collect, format, summarize, decorateToggle, syncOpen, setDuration };
  root.AwenTurnSummary = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
