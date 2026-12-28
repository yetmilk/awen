import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MORNING, WEEKLY, starterWakes } from './starterwakes';
import { REVIEW_WAKE } from './together';
import { TodoWakes, WAKE, WakeQuotaError, wakeQuotaInfo } from './todowake';
import { applyWakeOption, matchClickedWakeLabel, parseWakeOption, wakeQuotaHint } from './wakeconfirm';
import { cleanOptions } from './supervisor';

const NOW = Date.UTC(2026, 11, 25, 5, 0); // 2026-12-25 13:00 Asia/Shanghai
const TZ = 'Asia/Shanghai';

test('legacy / awen 定时归属可迁为用户定时，系统默认定时受保护不被降级', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-src-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'u.json'), JSON.stringify({
    wakes: [
      { id: MORNING, daily: '09:00', kind: 'todo', note: '早看待办', createdAt: NOW - 86400_000 },
      { id: WEEKLY, cron: '0 20 * * 0', kind: 'other', note: '周复盘', createdAt: NOW - 86400_000 },
      { id: REVIEW_WAKE, cron: '0 20 * * 0', kind: 'other', note: '过规矩', createdAt: NOW - 86400_000 },
      { id: 'old-fit', daily: '20:00', kind: 'other', note: '健身提醒', lastFired: NOW - 3600_000, createdAt: NOW - 86400_000 },
    ],
  }));
  const w = new TodoWakes(dir);
  assert.deepEqual(w.list('u').map(x => [x.id, x.source]), [
    [MORNING, 'system'],
    [WEEKLY, 'system'],
    [REVIEW_WAKE, 'system'],
    ['old-fit', 'legacy'],
  ]);
  assert.equal(w.quota('u').used, 1);
  assert.equal(w.quota('u').legacy, 1);

  // 系统定时不能改归属，编辑传 awen 也不会降级
  assert.throws(() => w.setSource('u', MORNING, 'user'), /系统默认定时/);
  assert.equal(w.set('u', { id: MORNING, daily: '09:30', note: '早看待办' }, NOW, { source: 'awen' }).source, 'system');

  // legacy 转为 user：释放自主名额且保留 lastFired、持久化生效
  const claimed = w.setSource('u', 'old-fit', 'user');
  assert.equal(claimed.source, 'user');
  assert.equal(claimed.lastFired, NOW - 3600_000);
  assert.equal(w.quota('u').used, 0);
  assert.equal(w.quota('u').legacy, 0);

  const reloaded = new TodoWakes(dir);
  assert.equal(reloaded.list('u').find(x => x.id === 'old-fit')?.source, 'user');

  // 满额时不允许把 user 改回 awen
  for (let i = 0; i < WAKE.maxWakes; i++) reloaded.set('u', { daily: `10:${String(i).padStart(2, '0')}`, note: `巡检 ${i}` }, NOW);
  assert.throws(() => reloaded.setSource('u', 'old-fit', 'awen'), WakeQuotaError);
});

test('撞限前/撞限时提供周期定时候选，一次性 at 定时触发或脏数据不残留名额', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-at-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 写入一条已触发的残留一次性定时 + 一条缺周期的脏数据，读盘即清理
  fs.writeFileSync(path.join(dir, 'u.json'), JSON.stringify({
    wakes: [
      { id: 'stale-at', at: NOW - 60_000, lastFired: NOW - 60_000, note: '旧一次', createdAt: NOW - 120_000 },
      { id: 'broken', note: '无时间', createdAt: NOW - 120_000 },
      { id: 'leg-daily', daily: '09:00', note: '旧日常', createdAt: NOW - 120_000 },
    ],
  }));
  const w = new TodoWakes(dir);
  starterWakes(w, 'u', NOW);
  assert.deepEqual(w.list('u').map(x => x.id), ['leg-daily', MORNING, WEEKLY]);

  // 挂 15 条自主定时（含 2 条周期、13 条一次性）→ 共 16 条（1 legacy + 15 awen）触发 near
  w.set('u', { cron: '0 */2 * * *', note: '每两小时看构建状态'.repeat(6) }, NOW);
  w.set('u', { daily: '14:00', note: '下午看告警' }, NOW);
  const oneshots = Array.from({ length: 13 }, (_, i) => w.set('u', { at: NOW + (i + 1) * 60_000, note: `临时复查 ${i}` }, NOW));
  const q1 = wakeQuotaInfo(w.list('u'));
  assert.equal(q1.used, WAKE.nearMax);
  assert.equal(q1.near, true);
  assert.equal(q1.full, false);
  assert.equal(q1.legacy, 1);
  assert.equal(q1.mergeCandidates.length, 3);
  assert.equal(q1.mergeCandidates[0].source, 'awen');
  assert.equal(q1.mergeCandidates[2].source, 'legacy');
  assert.ok(q1.mergeCandidates[0].note.length <= 50);
  assert.match(wakeQuotaHint(q1, false), /接近上限.*旧定时.*mergeCandidates/);

  // 一次性 at 定时：正常到点、超过 lateMs、被 skip 三种情况都会在 tick 里立刻移除并释放名额
  assert.ok(w.tick('u', oneshots[0].at! + 1000, TZ));
  assert.equal(w.list('u').some(x => x.id === oneshots[0].id), false);
  assert.equal(w.quota('u').used, WAKE.nearMax - 1);

  w.tick('u', oneshots[1].at! + 1000, TZ, () => true); // skipped
  assert.equal(w.list('u').some(x => x.id === oneshots[1].id), false);

  w.tick('u', oneshots[2].at! + WAKE.lateMs + 60_000, TZ); // late
  assert.equal(w.list('u').some(x => x.id === oneshots[2].id), false);

  // 重载磁盘后同样不残留
  const again = new TodoWakes(dir);
  assert.equal(again.list('u').some(x => [oneshots[0].id, oneshots[1].id, oneshots[2].id].includes(x.id)), false);
});

test('结构化 wake 选项：校验、透明预览时间、满额时点击直接落为用户定时', () => {
  const w = new TodoWakes(null);
  for (let i = 0; i < WAKE.maxWakes; i++) w.set('u', { daily: `11:${String(i).padStart(2, '0')}`, note: `满额 ${i}` }, NOW);
  assert.equal(w.quota('u').full, true);

  const opts = cleanOptions(
    [
      { label: '16:30 查全员数据', text: '不应保留隐藏文本', wake: { at: '2026-12-25 16:30', note: '查全员数据', to_user: true } },
      { label: '不用了' },
    ],
    () => true,
    raw => parseWakeOption(raw, {
      now: NOW,
      parseAt: s => (s === '2026-12-25 16:30' ? NOW + 3.5 * 3600_000 : undefined),
      fmtAt: () => '今天 16:30',
      hasTodo: () => false,
      findTask: () => undefined,
    }),
  );
  assert.equal(opts.length, 2);
  assert.equal(opts[0].text, undefined);
  assert.equal(opts[0].wake?.when, '今天 16:30');
  assert.equal(opts[0].wake?.note, '查全员数据');

  assert.throws(
    () => cleanOptions([{ label: 'x', sessionId: 's1', wake: { daily: '09:00', note: 'x' } }], () => true, () => opts[0].wake),
    /不能同时带 sessionId 和 wake/,
  );

  // 满额时用户点击确认按钮仍成功，且记为 source:'user'
  const res = applyWakeOption(w, 'u', opts[0].wake!, NOW + 60_000);
  assert.equal(res.wake.source, 'user');
  assert.equal(res.wake.user, true);
  assert.match(res.note, /今天 16:30/);
  assert.equal(w.quota('u').used, WAKE.maxWakes);

  // 已过期的一次性确认按钮拒绝执行
  assert.throws(() => applyWakeOption(w, 'u', opts[0].wake!, opts[0].wake!.at! + 1000), /已经过了/);
});

test('普通按钮点击授权：只认本轮肉眼可见且含定时语义的 label，每按钮限一次，拒绝普通按钮套壳', () => {
  const used = new Set<string>();
  const clicked = [
    { key: 'opt:10:0', label: '16:30 帮我查全员数据' },
    { key: 'opt:11:0', label: '好的，继续查一下' },
  ];
  // 普通无定时语义的按钮即使完全匹配原句也拒绝
  assert.equal(matchClickedWakeLabel(clicked, '好的，继续查一下', used), false);
  // 短于 4 字拒绝
  assert.equal(matchClickedWakeLabel(clicked, '16:30'.slice(0, 3), used), false);
  // 含明确时间语义的可见 label 允许一次
  assert.equal(matchClickedWakeLabel(clicked, '16:30 帮我查全员数据', used), true);
  // 同一按钮不能刷第二条定时
  assert.equal(matchClickedWakeLabel(clicked, '16:30 帮我查全员数据', used), false);
});
