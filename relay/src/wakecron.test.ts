// 自动唤醒的 cron 周期：解析、翻中文、跨周跨月跨年、时区、夏令时、同一时间点不重复叫、重启不丢、改了不补、防刷屏
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CRON, cronAt, cronText, parseCron, zoned } from './cron';
import { TodoWakes, lastDaily, nextAt, repeatText } from './todowake';
import { wakeBoard } from './wakeboard';

const SH = 'Asia/Shanghai';
const NY = 'America/New_York';
// 2026-12-21 是周一；sh(d, h, m)：上海 12 月 d 日 h:m
const sh = (d: number, h: number, m = 0) => Date.UTC(2026, 11, d, h - 8, m);
const txt = (e: string) => cronText(parseCron(e));
const next = (e: string, now: number, tz = SH) => cronAt(parseCron(e), now, tz, 1);

test('解析：范围、列表、步长、英文名、周日 0/7、@ 简写；写错的报清楚', () => {
  const c = parseCron('0,30 9-11 * * mon-fri');
  assert.deepEqual(c.min, [0, 30]);
  assert.deepEqual(c.hour, [9, 10, 11]);
  assert.deepEqual(c.dow, [1, 2, 3, 4, 5]);
  assert.deepEqual(parseCron('0 9 * * 7').dow, [0]);
  assert.deepEqual(parseCron('0 9 * * 0,7').dow, [0]);
  assert.deepEqual(parseCron('0 */6 * * *').hour, [0, 6, 12, 18]);
  assert.deepEqual(parseCron('0 9 1 jan,jul *').mon, [1, 7]);
  assert.deepEqual(parseCron('0 3/8 * * *').hour, [3, 11, 19]);
  assert.equal(parseCron('@weekly').hour[0], 0);
  assert.throws(() => parseCron('0 9 * *'), /5 段/);
  assert.throws(() => parseCron('60 9 * * *'), /「分」认不出/);
  assert.throws(() => parseCron('0 9 * * 8'), /「周」认不出/);
  assert.throws(() => parseCron('0 18-9 * * *'), /写反了/);
  assert.throws(() => parseCron('0 9 30 2 *'), /永远不会到点/);
});

test('防刷屏：相邻两次至少隔 30 分钟', () => {
  assert.equal(CRON.minGapMin, 30);
  assert.throws(() => parseCron('* * * * *'), /至少隔 30 分钟/);
  assert.throws(() => parseCron('*/10 * * * *'), /至少隔 30 分钟/);
  assert.throws(() => parseCron('0,15 9 * * *'), /至少隔 30 分钟/);
  parseCron('*/30 * * * *');
  parseCron('0 * * * *');
});

test('翻成中文：常见的写人话，复杂的给原式', () => {
  assert.equal(txt('0 18 * * 1'), '每周一 18:00');
  assert.equal(txt('30 9 * * 1-5'), '工作日 09:30');
  assert.equal(txt('0 10 1 * *'), '每月 1 号 10:00');
  assert.equal(txt('0 */2 * * *'), '每 2 小时');
  assert.equal(txt('0 9 * * *'), '每天 09:00');
  assert.equal(txt('0 9,18 * * *'), '每天 09:00、18:00');
  assert.equal(txt('0 18 * * 1,3,5'), '每周一、三、五 18:00');
  assert.equal(txt('0 10 * * 6,0'), '每周末 10:00');
  assert.equal(txt('0 10 * * 0'), '每周日 10:00');
  assert.equal(txt('0 10 1,15 * *'), '每月 1、15 号 10:00');
  assert.equal(txt('0 9 1 1 *'), '每年 1 月 1 号 09:00');
  assert.equal(txt('0 9 1 1,4,7,10 *'), '每年 1、4、7、10 月 1 号 09:00');
  assert.equal(txt('0 * * * *'), '每小时整点');
  assert.equal(txt('15 * * * *'), '每小时第 15 分');
  assert.equal(txt('*/30 * * * *'), '每 30 分钟');
  assert.equal(txt('*/30 9-17 * * 1-5'), '工作日 9 点到 17 点每 30 分钟');
  assert.equal(txt('0 9-18/3 * * *'), '每天 09:00、12:00、15:00、18:00');
  assert.equal(txt('0 8-20/2 * * 1-5'), '工作日 08:00 到 20:00 每 2 小时');
  assert.equal(txt('30 1/4 * * *'), '每 4 小时（01:30 起）');
  assert.equal(txt('0 9 13 * 5'), '每月 13 号和每周五 09:00');
  assert.equal(txt('0 9 */2 * 1'), '按 cron「0 9 */2 * 1」');
  assert.equal(txt('0 9 1-31 * 1'), '每天 09:00');
  assert.equal(txt('0 9 * * 1-5'), '工作日 09:00');
  assert.equal(txt('7,47 1,5,9,13,22 * * *'), '按 cron「7,47 1,5,9,13,22 * * *」');
  // 存着的 daily 一样
  assert.equal(repeatText({ daily: '09:00' }), '每天 09:00');
  assert.equal(repeatText({ cron: '0 18 * * 1' }), '每周一 18:00');
});

test('下一次：当天没到是今天，正点算到点；跨周、跨月、跨年、闰年', () => {
  assert.equal(next('0 18 * * 1', sh(21, 10)), sh(21, 18));
  assert.equal(next('0 18 * * 1', sh(21, 18)), sh(28, 18));
  assert.equal(cronAt(parseCron('0 18 * * 1'), sh(21, 18), SH, -1), sh(21, 18));
  assert.equal(cronAt(parseCron('0 18 * * 1'), sh(21, 17, 59), SH, -1), sh(14, 18));
  // 每月 1 号：12-21 → 1-1（跨年）
  assert.equal(next('0 10 1 * *', sh(21, 10)), Date.UTC(2027, 0, 1, 2));
  // 每月 31 号：跳过没有 31 号的月份
  assert.equal(next('0 10 31 * *', Date.UTC(2027, 1, 1)), Date.UTC(2027, 2, 31, 2));
  // 2 月 29 号：下一次在 2028 年
  assert.equal(next('0 9 29 2 *', sh(21, 10)), Date.UTC(2028, 1, 29, 1));
  // 工作日：周五 10:00 之后是下周一
  assert.equal(next('30 9 * * 1-5', sh(25, 10)), sh(28, 9, 30));
  // 每 2 小时：10:00 正点之后 12:00
  assert.equal(next('0 */2 * * *', sh(21, 10)), sh(21, 12));
  // 跨日：23:30 之后的每 2 小时是第二天 00:00
  assert.equal(next('0 */2 * * *', sh(21, 23, 30)), sh(22, 0));
  // 日和周都写：按“或”
  assert.equal(next('0 9 13 * 5', sh(21, 10)), sh(25, 9));
  assert.equal(next('0 9 1 * 3', sh(21, 10)), sh(23, 9));
  // 每天的老算法
  assert.equal(lastDaily('09:00', sh(21, 10), SH), sh(21, 9));
  assert.equal(lastDaily('21:00', sh(21, 10), SH), sh(20, 21));
  assert.equal(nextAt({ daily: '09:00' }, sh(21, 10), SH), sh(22, 9));
});

test('时区：按账号时区算，周几 / 几号看的是当地日期', () => {
  assert.equal(next('0 18 * * 1', Date.UTC(2026, 11, 21, 12), NY), Date.UTC(2026, 11, 21, 23));
  assert.equal(next('0 8 * * 1', Date.UTC(2026, 11, 20, 16, 30), SH), sh(21, 8)); // 上海已是周一，UTC 还是周日
  assert.equal(next('0 18 * * 1', Date.UTC(2026, 11, 21, 0), 'Asia/Kathmandu'), Date.UTC(2026, 11, 21, 12, 15));
  // 每月 1 号 00:30：上海 1-1 00:30 = UTC 12-31 16:30
  assert.equal(next('30 0 1 * *', sh(21, 10)), Date.UTC(2026, 11, 31, 16, 30));
});

test('夏令时：切换前后都是当地同一个钟点；跳过的顺延，重复的只叫第一次', () => {
  assert.equal(next('0 9 * * 0', Date.UTC(2026, 2, 7, 12), NY), Date.UTC(2026, 2, 8, 13));
  assert.equal(next('0 1 * * 1', Date.UTC(2026, 2, 3, 12), NY), Date.UTC(2026, 2, 9, 5));
  assert.equal(cronAt(parseCron('0 1 * * 1'), Date.UTC(2026, 2, 8, 12), NY, -1), Date.UTC(2026, 2, 2, 6));
  assert.equal(zoned(2026, 3, 8, 150, NY), Date.UTC(2026, 2, 8, 7, 30));
  assert.equal(zoned(2026, 11, 1, 90, NY), Date.UTC(2026, 10, 1, 5, 30));
  assert.equal(lastDaily('01:00', Date.UTC(2026, 2, 8, 16), NY), Date.UTC(2026, 2, 8, 6));
  // 回拨那天每小时整点：01:00 只叫一次
  const w = new TodoWakes(null);
  w.set('u', { cron: '0 * * * 0', note: '每小时' }, Date.UTC(2026, 9, 30));
  const fired: number[] = [];
  for (let t = Date.UTC(2026, 10, 1, 4, 30); t <= Date.UTC(2026, 10, 1, 8, 30); t += 60_000) {
    w.tick('u', t, NY);
    for (const d of w.pending('u')) { fired.push(d.at); w.end('u', [d.id], true); }
  }
  // 00:00 EDT(04Z，两小时内补叫)、01:00 EDT(05Z)、02:00 EST(07Z)、03:00 EST(08Z)；01:00 EST(06Z) 不再叫
  assert.deepEqual(fired, [Date.UTC(2026, 10, 1, 4), Date.UTC(2026, 10, 1, 5), Date.UTC(2026, 10, 1, 7), Date.UTC(2026, 10, 1, 8)]);
});

test('夏令时拨快那天钟点挤到一起：不连着叫（01:59 和 03:00 只隔 1 分钟）', () => {
  const w = new TodoWakes(null);
  w.set('u', { cron: '0,59 1,3 * * *', note: '挤' }, Date.UTC(2026, 2, 7));
  const fired: number[] = [];
  for (let t = Date.UTC(2026, 2, 8, 5); t <= Date.UTC(2026, 2, 8, 9); t += 60_000) {
    w.tick('u', t, NY);
    for (const d of w.pending('u')) { fired.push(d.at); w.end('u', [d.id], true); }
  }
  // 01:00 EST(06:00Z)、01:59 EST(06:59Z)、03:00 EDT(07:00Z 太近，跳过)、03:59 EDT(07:59Z)
  assert.deepEqual(fired, [Date.UTC(2026, 2, 8, 6), Date.UTC(2026, 2, 8, 6, 59), Date.UTC(2026, 2, 8, 7, 59)]);
});

test('只改备注：不丢正好到点那次，也不重复叫', () => {
  const w = new TodoWakes(null);
  const x = w.set('u', { daily: '09:00', note: '看待办' }, sh(1, 8));
  w.tick('u', sh(20, 9, 0), SH);
  w.end('u', w.pending('u').map(d => d.id), true);
  // 09:00:20 改了备注，09:00:40 才 tick
  w.set('u', { id: x.id, daily: '09:00', note: '看待办（改了备注）' }, sh(21, 9, 0) + 20_000);
  w.tick('u', sh(21, 9, 0) + 40_000, SH);
  assert.equal(w.pending('u').length, 1);
  w.end('u', w.pending('u').map(d => d.id), true);
  w.set('u', { id: x.id, daily: '09:00', note: '再改一次' }, sh(21, 9, 5));
  w.tick('u', sh(21, 9, 6), SH);
  assert.equal(w.pending('u').length, 0, '改备注不会让今天那次再叫');
});

test('tick：到点叫一次、同一时间点不重复、不是那天不叫；新挂和改过的不补已经过了的', () => {
  const w = new TodoWakes(null);
  const x = w.set('u', { cron: '0 18 * * 1', note: '周报提醒' }, sh(21, 18, 30));
  assert.equal(x.cron, '0 18 * * 1');
  w.tick('u', sh(21, 18, 31), SH);
  assert.equal(w.pending('u').length, 0);
  for (let d = 22; d <= 27; d++) w.tick('u', sh(d, 18, 0), SH);
  assert.equal(w.pending('u').length, 0);
  for (let m = 0; m < 30; m++) w.tick('u', sh(28, 18, m), SH);
  assert.equal(w.pending('u').length, 1);
  assert.equal(w.pending('u')[0].at, sh(28, 18));
  w.end('u', [w.pending('u')[0].id], true);
  for (let m = 30; m < 60; m++) w.tick('u', sh(28, 18, m), SH);
  assert.equal(w.pending('u').length, 0);
  assert.ok(w.list('u').some(y => y.id === x.id), '重复的叫过还在');
  // 挂了很久的每天 09:00 在周一 18:30 改成每周一 18:00：不补今天 18:00
  const old = w.set('u', { daily: '09:00', note: '旧的' }, sh(1, 8));
  const y = w.set('u', { id: old.id, cron: '0 18 * * 1', note: '改成每周' }, sh(28, 18, 30));
  assert.equal(y.daily, undefined);
  w.tick('u', sh(28, 18, 31), SH);
  assert.equal(w.pending('u').length, 0, '改过的不补');
  assert.equal(y.createdAt, sh(1, 8), '改了保留创建时间');
  // 就是每天某个钟点的 cron 存成 daily；三个只能写一个；at 照旧
  assert.equal(w.set('u', { cron: '0 9 * * *', note: 'x' }, sh(21, 10)).daily, '09:00');
  assert.throws(() => w.set('u', { daily: '09:00', cron: '0 18 * * 1', note: 'x' }, sh(21, 10)), /只能写一个/);
  assert.throws(() => w.set('u', { note: 'x' }, sh(21, 10)), /cron/);
  assert.throws(() => w.set('u', { cron: '*/5 * * * *', note: 'x' }, sh(21, 10)), /至少隔/);
  // 每 2 小时：一天叫 12 次，不多不少
  const v = new TodoWakes(null);
  v.set('u', { cron: '0 */2 * * *', note: '每 2 小时' }, sh(21, 23, 59));
  let n = 0;
  for (let t = sh(22, 0); t < sh(23, 0); t += 60_000) { v.tick('u', t, SH); for (const d of v.pending('u')) { n++; v.end('u', [d.id], true); } }
  assert.equal(n, 12);
});

test('重启：存盘读回后照样到点叫，已经叫过的不再叫；停太久不补', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wkc-'));
  const a = new TodoWakes(dir);
  a.set('u', { cron: '0 18 * * 1,3', note: '周一三' }, sh(21, 10));
  a.tick('u', sh(21, 18, 1), SH);
  assert.equal(a.pending('u').length, 1);
  a.end('u', [a.pending('u')[0].id], true);
  const b = new TodoWakes(dir);
  assert.equal(b.list('u')[0].cron, '0 18 * * 1,3');
  b.tick('u', sh(21, 18, 5), SH);
  assert.equal(b.pending('u').length, 0, '重启后同一时间点不再叫');
  b.tick('u', sh(23, 18, 10), SH);
  assert.equal(b.pending('u').length, 1, '周三照样叫');
  b.end('u', [b.pending('u')[0].id], true);
  const c = new TodoWakes(dir);
  c.tick('u', sh(28, 21, 0), SH);
  assert.equal(c.pending('u').length, 0);
  assert.equal(c.list('u')[0].lastFired, sh(28, 18));
  // 老数据（只有 daily、没有 setAt）照常
  fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ wakes: [{ id: 'a', daily: '09:00', note: '早 9 点看待办', createdAt: sh(1, 0) }], due: [], changes: [], events: { day: '', n: 0 }, seq: 1 }));
  const d = new TodoWakes(dir);
  d.tick('old', sh(21, 9, 1), SH);
  assert.equal(d.pending('old').length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('设置页那张表：cron 的带人话周期和下一次，排在每天的后面、只叫一次的前面', () => {
  const w = new TodoWakes(null);
  w.set('u', { at: sh(22, 9), note: '一次' }, sh(21, 10));
  w.set('u', { cron: '0 17 * * 5', note: '周五' }, sh(21, 10));
  w.set('u', { cron: '0 18 * * 1', note: '周一' }, sh(21, 10));
  w.set('u', { daily: '09:00', note: '每天' }, sh(21, 10));
  const v = wakeBoard({ tz: SH, now: sh(21, 10), wakes: w.list('u'), todos: [], tasks: [] });
  assert.deepEqual(v.map(x => x.note), ['每天', '周一', '周五', '一次']);
  assert.equal(v[1].repeat, '每周一 18:00');
  assert.equal(v[1].cron, '0 18 * * 1');
  assert.equal(v[1].next, sh(21, 18));
  assert.equal(v[2].next, sh(25, 17));
  assert.equal(v[0].repeat, '每天 09:00');
  assert.equal(v[0].next, sh(22, 9));
});
