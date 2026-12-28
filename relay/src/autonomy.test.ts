import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { SupervisorSettings } from '../../shared/protocol';
import {
  autonomySummaryLine,
  cleanAutonomy,
  formatAutoNotifyNotice,
  inferDefaultAutonomy,
  mergeNotifyEntries,
  resolveAutonomy,
  uncoveredNotifyEntries,
  type AutoNotifyEntry,
} from './autonomy';
import { diffModelNotifyEntries, modelSnapshot, planSetMyModel } from './awenmodels';
import { MemoryStore } from './memory';
import { allowEndpoint } from './taskedit';

const AV = ['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-6.2-sol', 'gemini-4-carbon-low'];

test('autonomy：三档预设、单项微调与默认档位推断', () => {
  // 新号默认平衡
  assert.deepEqual(inferDefaultAutonomy('# 通用\n- 产品名用 Awen。'), { preset: 'balanced' });
  // 规矩正文已有放权偏好：初始化为放权知会
  assert.deepEqual(
    inferDefaultAutonomy('# 通用\n- 我倾向放权给 Awen：可逆的配置调整和日常推进直接办，办完知会我一声即可。（12-22）'),
    { preset: 'delegate' },
  );

  assert.equal(resolveAutonomy({ preset: 'strict' }, 'model_config'), 'ask');
  assert.equal(resolveAutonomy({ preset: 'strict' }, 'claude_account'), 'ask');
  assert.equal(resolveAutonomy({ preset: 'balanced' }, 'model_config'), 'auto_notify');
  assert.equal(resolveAutonomy({ preset: 'balanced' }, 'update_policy'), 'auto_notify');
  assert.equal(resolveAutonomy({ preset: 'balanced' }, 'switch_machine'), 'ask');
  assert.equal(resolveAutonomy({ preset: 'balanced' }, 'claude_account'), 'ask');
  assert.equal(resolveAutonomy({ preset: 'balanced' }, 'task_goal_bg'), 'ask');
  assert.equal(resolveAutonomy({ preset: 'delegate' }, 'claude_account'), 'auto_notify');
  assert.equal(resolveAutonomy({ preset: 'delegate' }, 'task_goal_bg'), 'auto_notify');

  // 单项微调优先于预设，且与预设一致的覆盖会自动清理
  const c = cleanAutonomy({ preset: 'balanced', overrides: { claude_account: 'auto_notify', model_config: 'auto_notify' } });
  assert.deepEqual(c, { preset: 'balanced', overrides: { claude_account: 'auto_notify' } });
  assert.equal(resolveAutonomy(c, 'claude_account'), 'auto_notify');
  assert.match(autonomySummaryLine(c), /平衡（balanced）/);
});

test('diffModelNotifyEntries / mergeNotifyEntries / uncoveredNotifyEntries / formatAutoNotifyNotice', () => {
  const s0: SupervisorSettings = {};
  const s1: SupervisorSettings = { awenModels: { background: 'gemini-4-carbon-low' } };
  const s2: SupervisorSettings = { awenModels: { background: 'gpt-6.2-sol', manager: 'claude-sonnet-5-5' } };
  const snap0 = modelSnapshot(s0, 'claude-opus-5-5', { model: 'claude-opus-5-5', isDefault: true });
  const snap1 = modelSnapshot(s1, 'claude-opus-5-5', { model: 'claude-opus-5-5', isDefault: true });
  const snap2 = modelSnapshot(s2, 'claude-opus-5-5', { model: 'claude-opus-5-5', isDefault: true });

  const e1 = diffModelNotifyEntries(snap0, snap1, planSetMyModel({ job: 'background', model: 'gemini-4-carbon-low' }, AV), '按 #433 验收切后台模型');
  assert.equal(e1.length, 1);
  assert.equal(e1[0].before, '跟聊天一样（claude-opus-5-5）');
  assert.equal(e1[0].after, 'gemini-4-carbon-low');

  // 无变化不产出
  assert.deepEqual(diffModelNotifyEntries(snap1, snap1, planSetMyModel({ job: 'background', model: 'gemini-4-carbon-low' }, AV)), []);

  // 同轮先改 A 再改 B：保留最初 before 与最终 after
  const e2 = diffModelNotifyEntries(snap1, snap2, planSetMyModel({ job: 'background', model: 'gpt-6.2-sol' }, AV), '改为 gpt');
  const e3 = diffModelNotifyEntries(snap1, snap2, planSetMyModel({ job: 'manager', model: 'claude-sonnet-5-5' }, AV), '改为 gpt');
  const merged = mergeNotifyEntries(mergeNotifyEntries(e1, e2), e3);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].before, '跟聊天一样（claude-opus-5-5）');
  assert.equal(merged[0].after, 'gpt-6.2-sol');

  // 改回原样自动抵消
  const back = diffModelNotifyEntries(snap2, snap0, planSetMyModel({ job: 'background', model: 'same' }, AV));
  const afterBack = mergeNotifyEntries(merged, back);
  assert.deepEqual(afterBack.map((x) => x.key), ['model:manager']);

  // 去重：聊天里已写明 gpt-6.2-sol，只补发 manager
  const left = uncoveredNotifyEntries(merged, ['已将后台回传切到 gpt-6.2-sol']);
  assert.deepEqual(left.map((x) => x.key), ['model:manager']);
  assert.deepEqual(uncoveredNotifyEntries(merged, ['已切到 gpt-6.2-sol 和 claude-sonnet-5-5']), []);

  // 单条格式化
  const one = formatAutoNotifyNotice(e1);
  assert.match(one.title, /已调整模型：后台回传和定时唤醒 → gemini-4-carbon-low/);
  assert.match(one.detail, /跟聊天一样（claude-opus-5-5） → gemini-4-carbon-low/);
  assert.match(one.detail, /原因：按 #433 验收切后台模型/);
  assert.match(one.detail, /设置 › AI 模型/);

  // 多项跨能力合并
  const acct: AutoNotifyEntry = {
    key: 'claude_account:mac',
    cap: 'claude_account',
    kind: 'claude_account',
    label: '「Mac」的 Claude 账号',
    before: '主号',
    after: '备用号',
    matchTokens: ['备用号'],
    reason: '主号额度用完',
  };
  const multi = formatAutoNotifyNotice([...e1, acct]);
  assert.equal(multi.title, '已自动调整 2 项配置');
  assert.match(multi.detail, /gemini-4-carbon-low/);
  assert.match(multi.detail, /主号 → 备用号/);
});

test('allowEndpoint：支持解包待你处理卡片标题中的终点授权', () => {
  assert.equal(allowEndpoint('deploy', 'local', 'local', '（待你处理）「是否将终点放到部署上线？」：同意'), 'deploy');
  assert.equal(allowEndpoint('main', 'local', 'local', '（待你处理）「合进主分支并推送？」：按推荐的'), 'main');
  // 用户点“不用了”不放宽
  assert.equal(allowEndpoint('deploy', 'local', 'local', '（待你处理）「是否将终点放到部署上线？」：用户说不用了'), 'local');
  // 没提到 deploy 不放宽
  assert.equal(allowEndpoint('deploy', 'local', 'local', '（待你处理）「继续推进本地验证？」：同意'), 'local');
});

test('MemoryStore：规矩分层保存与读取授权档位和单项微调', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autonomy-mem-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const m = new MemoryStore(dir);
  m.initialize('fresh', []);
  assert.equal(m.autonomy('fresh').preset, 'balanced');

  m.set('owner', '# 通用\n- 我倾向放权给 Awen：可逆的配置调整和日常推进直接办，办完知会我一声即可。（12-22）', 'user');
  m.initialize('owner', []);
  assert.equal(m.autonomy('owner').preset, 'delegate');

  m.layerAction('fresh', 'autonomy_preset', 'strict');
  assert.equal(m.autonomy('fresh').preset, 'strict');
  m.layerAction('fresh', 'autonomy_cap', 'model_config:auto_notify');
  assert.deepEqual(m.autonomy('fresh'), { preset: 'strict', overrides: { model_config: 'auto_notify' } });
  m.layerAction('fresh', 'autonomy_cap', 'model_config:default');
  assert.deepEqual(m.autonomy('fresh'), { preset: 'strict' });

  // 重启后持久化保留
  const m2 = new MemoryStore(dir);
  m2.initialize('fresh', []);
  m2.initialize('owner', []);
  assert.equal(m2.autonomy('fresh').preset, 'strict');
  assert.equal(m2.autonomy('owner').preset, 'delegate');
});
