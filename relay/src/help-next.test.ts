// 求助被退回 / 办不成时写明下一步：npx tsx --test src/help-next.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { HELP, HELP_FAILED_NEXT, helpAskBlocked } from './help';
import { buildLeadPrompt, type LeadPromptInput } from './lead';
import { buildSecretaryPrompt, type SecretaryPromptInput } from './secretary';

const now = 1_800_000_000_000;
const task = (id: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id,
  title: `事项${id}`,
  status: 'in_progress',
  sessionIds: [],
  createdAt: now - 1000,
  updatedAt: now - 1000,
  createdBy: 'supervisor',
  leadId: `lead-${id}`,
  ...extra,
});
const title = (id: string) => `事项${id}`;

test('退回：已有求助在等 → 请等待、不要重复求助、补充用 tell_secretary、有结果会通知', () => {
  const t = helpAskBlocked(task('A', { helpWait: { text: 'x', since: now - 60_000, inboxId: 'i', by: 'B' } }), now, [], title) ?? '';
  assert.match(t, /同一时间只能有一个求助/);
  assert.match(t, /下一步：请等待，不要重复求助/);
  assert.match(t, /tell_secretary/);
  assert.match(t, /有结果系统会通知你/);
});

test('退回：第 2 层 → 不要再调用 ask_for_help，用 finish_help(ok: false) 回报，上一层接着处理，只有用户能解决的才问用户', () => {
  const t = helpAskBlocked(task('A', { helpDepth: HELP.maxDepth }), now, [], title) ?? '';
  assert.match(t, new RegExp(`第 ${HELP.maxDepth} 层`));
  assert.match(t, /不要再调用 ask_for_help/);
  assert.match(t, /finish_help\(ok: false\) 回报卡在哪.*还需要什么/);
  assert.match(t, /上一层的负责 AI 会接着处理/);
  assert.match(t, /只有用户本人才能解决的.*say\(awaitUser\)/);
});

test('退回：一天次数用完 → 不再求助，say(awaitUser) 告诉用户', () => {
  const asks = Array.from({ length: HELP.asksPerDay }, (_, i) => now - i * 1000);
  const t = helpAskBlocked(task('A'), now, asks, title) ?? '';
  assert.match(t, new RegExp(`一天最多 ${HELP.asksPerDay} 次`));
  assert.match(t, /不要再调用 ask_for_help/);
  assert.match(t, /say\(awaitUser\) 告诉用户/);
});

test('finish_help(ok: false) 附的下一步：自己换办法、再求助写清上次为什么没成、要用户动手说哪台电脑', () => {
  assert.match(HELP_FAILED_NEXT, /换个办法自己做/);
  assert.match(HELP_FAILED_NEXT, /上次为什么没办成.*不要原样再发/);
  assert.match(HELP_FAILED_NEXT, /哪台电脑、要他做什么/);
});

const leadInput = (t: TaskInfo, extra: Partial<LeadPromptInput> = {}): LeadPromptInput => ({
  trigger: 'relay',
  now,
  tz: 'Asia/Shanghai',
  nonce: 'n0nce',
  task: t,
  chat: [],
  userAfter: 0,
  workers: [],
  batch: [],
  relays: [],
  projects: [],
  memory: '',
  answersWorkers: true,
 
  ...extra,
});

test('负责 AI 输入：第 2 层帮忙事项一开始就写明不能再求助、怎么回报；第 1 层、普通事项、旧版电脑端不写', () => {
  const deep = buildLeadPrompt(leadInput(task('H', { helpFor: ['A'], helpDepth: HELP.maxDepth }), { helping: [{ title: 'A', ask: 'x' }] }));
  assert.match(deep, /## 注意：这个事项不能再求助/);
  assert.match(deep, /finish_help\(ok: false\)/);
  // 写在前面：在“现状”之前
  assert.ok(deep.indexOf('不能再求助') < deep.indexOf('## 现状'));
  assert.doesNotMatch(buildLeadPrompt(leadInput(task('H', { helpFor: ['A'], helpDepth: 1 }))), /这个事项不能再求助/);
  assert.doesNotMatch(buildLeadPrompt(leadInput(task('A'))), /这个事项不能再求助/);
  assert.doesNotMatch(buildLeadPrompt(leadInput(task('H', { helpDepth: HELP.maxDepth }), { oldMachine: '旧Mac' })), /这个事项不能再求助/);
});

test('秘书提示：求助这一轮就分派；第 1 层的照样开新事项、信息写全；卡着的事项不交；最后一定给结果', () => {
  const p: SecretaryPromptInput = {
    trigger: 'relay',
    now,
    tz: 'Asia/Shanghai',
    nonce: 'n0nce',
    chat: [],
    userAfter: 0,
    memory: '',
    tasks: [task('A', { helpDepth: 1, helpWait: { text: '更新 Mac', since: now, inboxId: 'h1' } })],
    workersOf: () => 0,
    looseWaiting: [],
    projects: [],
    machines: [],
    notes: [],
    inbox: [{ id: 'h1', at: now, taskId: 'A', taskTitle: '事项A', text: '更新 Mac', help: true }],
    brainTools: false,
  };
  const s = buildSecretaryPrompt(p);
  assert.match(s, /第 1 层帮忙事项/);
  assert.match(s, /这一轮就分派，不要拖到下一轮/);
  assert.match(s, /照样开新事项办：新开的是第 2 层，它不能再求助/);
  assert.match(s, /自己也卡着.*不要交给它/);
  assert.match(s, /最后一定要给它一个结果/);
});
