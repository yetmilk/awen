// 自动推进不设轮数上限后的规则测试：npx tsx --test src/autocontinue.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO, moreNote, progressFp, spinStep, stallsForContinue, type SpinState } from './autocontinue';
import { LEAD } from './lead';
import { SUP_REPORT_TOOLS, SUP_TOOL_ROUNDS, LEAD_TOOL_ROUNDS, leadToolAllowed } from '../../shared/protocol';
import { askKind, taskAsk, taskStateText } from './secretary';
import { deriveTaskState } from './taskstate';
import type { TaskInfo } from '../../shared/protocol';

test('没有轮数上限了：LEAD 里没有 autoRoundsPerHour，秘书也没有 continue_task', () => {
  assert.equal('autoRoundsPerHour' in LEAD, false);
  assert.equal('continue_task' in SUP_TOOL_ROUNDS, false);
  assert.equal((SUP_REPORT_TOOLS as readonly string[]).includes('continue_task'), false);
});

test('派活的工具在所有轮次都有（只有 close_task 要用户发消息的那一轮）', () => {
  for (const trig of ['worker', 'relay', 'stall', 'watch', 'user'] as const)
    for (const tool of ['create_worker', 'send_to_worker', 'request_confirm', 'mark_done', 'say'] as const) assert.equal(leadToolAllowed(tool, trig), true, `${tool} @ ${trig}`);
  const userOnly = Object.entries(LEAD_TOOL_ROUNDS).filter(([, v]) => v === 'user').map(([k]) => k);
  assert.deepEqual(userOnly, ['close_task']);
});

test('拦下“这一轮没派活工具 / 回我一句继续”', () => {
  // 线上真实的那句（归尘“均衡”事项，催办轮）
  assert.ok(stallsForContinue('均衡内容（含裴定川、渔婆）已合并推送 origin/main（930001035，已核对在主分支）。剩下合并后全量测试和改前/改后录屏，这一轮系统没给我派活的工具，回我一句“继续”我再派工人去做。'));
  assert.ok(stallsForContinue('这一轮没有派活的工具，等你说继续'));
  assert.ok(stallsForContinue('派活工具这轮用不了'));
  assert.ok(stallsForContinue('测试做完了，回我一句继续我就去部署'));
  assert.ok(stallsForContinue('你说“继续”我就接着做下一只怪物'));
  assert.match(stallsForContinue('这一轮系统没给我派活的工具')!, /每一轮都有/);
});

test('真要用户的不拦：登录 / 付费 / 密钥这类“弄好了回我一句继续”、正常的问题和告知', () => {
  assert.equal(stallsForContinue('需要你先在手机上登录 App Store 账号，登录好了回我一句继续'), undefined);
  assert.equal(stallsForContinue('要你给一个 OpenAI 的 key，给了回我一句继续'), undefined);
  assert.equal(stallsForContinue('要继续做第二只怪物，还是先停下来看看第一只？'), undefined);
  assert.equal(stallsForContinue('工人继续在跑测试，做完我再看'), undefined);
  assert.equal(stallsForContinue('已经合并推送了，接下来继续录屏'), undefined);
});

test('原地打转：连续 N 轮没进展先让负责 AI 换办法，2N 轮告诉用户；各只一次；用户说话清零', () => {
  const cfg = { ...AUTO, spinRounds: 3 };
  const t = { statusText: '在跑测试', sessionIds: ['w1'] } as TaskInfo;
  const fp = progressFp(t, 1);
  let st: SpinState | undefined;
  const step = (over: Partial<{ trigger: string; fp: string; ok: boolean; error: string }> = {}) => {
    const r = spinStep(st, { trigger: 'worker', fp, ok: true, ...over }, cfg);
    st = r.next;
    return r;
  };
  assert.equal(step().note, undefined);
  assert.equal(step().note, undefined);
  const third = step();
  assert.match(third.note!, /原地打转/);
  assert.match(third.note!, /不要只让用户回“继续”/);
  assert.equal(third.tell, undefined);
  assert.equal(step().note, undefined); // 只提醒一次
  assert.equal(step().tell, undefined);
  const sixth = step();
  assert.match(sixth.tell!, /原地打转/);
  assert.match(sixth.tell!, /不用回“继续”/);
  assert.equal(step().tell, undefined); // 只告诉一次
  // 有进展（现状变了）：重新算
  const moved = step({ fp: progressFp({ ...t, statusText: '测试过了，在录屏' } as TaskInfo, 1) });
  assert.equal(moved.next?.n, 1);
  // 用户说话：清零
  assert.equal(step({ trigger: 'user' }).next, undefined);
});

test('原地打转：每轮同样报错也算，报错不同不算', () => {
  const cfg = { ...AUTO, spinRounds: 2 };
  let st: SpinState | undefined;
  const fp = 'x';
  st = spinStep(st, { trigger: 'stall', fp, ok: false, error: '额度用完' }, cfg).next;
  const r = spinStep(st, { trigger: 'stall', fp, ok: false, error: '额度用完' }, cfg);
  assert.match(r.note!, /同样的错（额度用完）/);
  st = undefined;
  st = spinStep(st, { trigger: 'stall', fp, ok: false, error: 'A' }, cfg).next;
  assert.equal(spinStep(st, { trigger: 'stall', fp, ok: false, error: 'B' }, cfg).note, undefined);
});

test('自动再开一轮的说明', () => {
  assert.match(moreNote('cap', 1), /每轮的上限/);
  assert.match(moreNote('continue', 2), /工具每一轮都齐/);
});

test('旧数据里还挂着 leadHold：不再算“在等你”、不推送、看板不显示“回一句就继续”', () => {
  const now = Date.now();
  const t = { id: 'T', title: '做新敌人', status: 'open', leadId: 'L', sessionIds: [], createdAt: now, updatedAt: now, leadHold: { since: now, reason: '这一小时自动跑了 12 轮' } } as unknown as TaskInfo;
  assert.equal(taskAsk(t), undefined);
  assert.equal(askKind(t), undefined);
  assert.doesNotMatch(taskStateText(t), /暂停/);
  const b = deriveTaskState({ now, task: t, workers: [], leadQueued: false, leadOnline: true, lastRoundAt: now });
  assert.notEqual(b?.on, 'user');
});
