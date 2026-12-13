// Awen 自己的仓库 vs 用户的项目（ownrepo.ts）：部署指令、负责 AI 的“上线方式”、复盘按钮、替求助更新重启要不要确认、主分支名不写死。
// npx tsx --test src/ownrepo.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { autoMachineOps, deploySection, deployText, isAwenDev, remoteMain, reviewCanOpen } from './ownrepo';
import { buildLeadPrompt, conflictFixText, manualConfirmText, type LeadPromptInput } from './lead';
import { CONFIRM_EFFECT } from './secretary';

const strip = (t: string) => t;
const D = (t: unknown) => String(t);

test('开发 Awen 的账号：电脑上有 Awen 源码仓库才算（聊天项目不算）', () => {
  assert.equal(isAwenDev([]), false);
  assert.equal(isAwenDev([{ errand: false }, {}]), false);
  assert.equal(isAwenDev([{}, { errand: true }]), true);
  assert.equal(isAwenDev([{ errand: true, chat: true }]), false);
  assert.equal(autoMachineOps(true), true);
  assert.equal(autoMachineOps(false), false);
});

test('部署指令：Awen 自己照旧用 deploy/deploy.sh；别的项目按自己的方式，不提 deploy.sh、不写死 main', () => {
  const own = deployText('上线新功能', true, { errand: true, base: 'main', strip });
  assert.match(own, /deploy\/deploy\.sh --status/);
  assert.match(own, /刚才已经一键提交、合并、推送到 origin\/main/);
  assert.match(own, /relay\/、shared\//);
  assert.match(own, /负责 AI 的说明：上线新功能/);

  const other = deployText('上线新首页', false, { errand: false, base: 'master', strip });
  assert.doesNotMatch(other, /deploy\.sh|relay\/|自动回滚/);
  assert.match(other, /origin\/master/);
  assert.match(other, /按这个项目自己的部署方式/);
  assert.match(other, /不要猜，不要部署，用 report_status 的 blocked/);
  assert.match(other, /负责 AI 的说明：上线新首页/);

  const unknown = deployText('x', false, { errand: false, strip });
  assert.doesNotMatch(unknown, /origin\/main 的最新提交/);
  assert.match(unknown, /symbolic-ref/);
  assert.equal(remoteMain('develop'), 'origin/develop');
});

test('负责 AI 的“上线方式”：Awen 项目写 deploy.sh 和线上核对，别的项目不要求“已上线”核对', () => {
  const mixed = deploySection([{ name: 'errand', errand: true }, { name: 'errand', errand: true }, { name: 'MyGame' }], D);
  assert.match(mixed, /项目 「errand」 是 Awen自己的源码：部署只能用 deploy\/deploy\.sh/);
  assert.equal(mixed.match(/「errand」/g)?.length, 1);
  assert.match(mixed, /其他项目：系统没有可核对的线上版本/);

  const plain = deploySection([{ name: 'shop' }], D);
  assert.doesNotMatch(plain, /deploy\.sh|Awen自己的源码/);
  assert.match(plain, /这些项目：系统没有可核对的线上版本，合并推送后也不会自动部署/);
  assert.match(plain, /先 say\(awaitUser\) 问用户怎么上线/);
  // 还没有项目：也给通用说法
  assert.match(deploySection([], D), /这些项目：/);
});

const now = 1_700_000_000_000;
const task: TaskInfo = { id: 'T', title: '事项', status: 'in_progress', sessionIds: [], createdAt: now, updatedAt: now } as unknown as TaskInfo;
const input = (projects: LeadPromptInput['projects']): LeadPromptInput => ({
  trigger: 'relay',
  now,
  tz: 'UTC',
  nonce: 'n0nce',
  task,
  chat: [],
  userAfter: 0,
  workers: [],
  batch: [],
  relays: [],
  projects,
  memory: '',
  answersWorkers: true,
 
});

test('负责 AI 的输入带“上线方式”，按项目是不是 Awen 自动区分', () => {
  const dev = buildLeadPrompt(input([{ id: 'm/errand', name: 'errand', machine: 'Mac', online: true, errand: true }]));
  assert.match(dev, /## 上线方式/);
  assert.match(dev, /deploy\/deploy\.sh/);
  const user = buildLeadPrompt(input([{ id: 'm/shop', name: 'shop', machine: 'Mac', online: true }]));
  assert.match(user, /## 上线方式/);
  assert.doesNotMatch(user, /deploy\/deploy\.sh/);
});

test('复盘提案：项目类的谁都能开事项；秘书类 / 系统类只有开发 Awen 的账号才开事项', () => {
  assert.equal(reviewCanOpen('project', false), true);
  assert.equal(reviewCanOpen('secretary', false), false);
  assert.equal(reviewCanOpen('system', false), false);
  assert.equal(reviewCanOpen('secretary', true), true);
  assert.equal(reviewCanOpen('system', true), true);
});

test('确认卡片的结果说明：不再承诺“自动回滚”“线上要另外部署”', () => {
  for (const v of Object.values(CONFIRM_EFFECT)) assert.doesNotMatch(v, /自动回滚|另外部署/);
});

test('手动合并 / 解冲突：知道目标分支照旧；不知道时先查，不默认 main；不再说“部署由系统另外安排”', () => {
  const known = manualConfirmText({ action: 'ship', text: 'x' }, { branch: 'errand/a', base: 'main', owner: 'w', self: true });
  assert.doesNotMatch(known, /symbolic-ref/);
  assert.match(known, /origin\/main/);
  assert.doesNotMatch(known, /部署由系统另外安排/);
  const unknown = manualConfirmText({ action: 'ship', text: 'x' }, { branch: 'errand/a', owner: 'w', self: true });
  assert.match(unknown.split('\n')[1], /symbolic-ref refs\/remotes\/origin\/HEAD/);
  const fixKnown = conflictFixText({ action: 'ship', error: 'CONFLICT (content)' }, { branch: 'b', base: 'master' });
  assert.match(fixKnown, /origin\/master/);
  assert.doesNotMatch(fixKnown, /symbolic-ref/);
  const fixUnknown = conflictFixText({ action: 'ship', error: 'CONFLICT (content)' }, { branch: 'b' });
  assert.match(fixUnknown.split('\n')[1], /symbolic-ref/);
});
