import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaults, migrate, choices, starters } from './rulelayers';
import { withDefaults, AWEN_DEFAULTS } from './awendefaults';
import { MemoryStore } from './memory';
import { resultGate } from './resultquiet';
import { actionPromise } from './roundtext';
import { deliveryEvidence } from './manager';
import { userAskFrom } from './awenasks';
import type { SessionEvent } from '../../shared/protocol';

test('新账号只带通用起点，不带项目名、作息和外部操作授权', () => {
  const a = migrate('', [], []);
  assert.equal(Object.keys(defaults).length, 29);
  // 只对做 Awen 自己的人有意思的两条不写，留在“可添加”
  assert.ok(Object.entries(defaults).every(([id, d]) => a.doc.includes(d) !== ['G02', 'G13'].includes(id)));
  assert.equal(a.layers.entries.G13.state, 'available');
  // 待办排期、收件箱怎么处理：默认就有（12-22）
  assert.ok(starters.every((id) => a.doc.includes('- ' + choices[id])));
  assert.doesNotMatch(a.doc, /9:00|21:00|不用等空闲|deploy.sh|90 秒|验收看证据/);
  assert.deepEqual(migrate(a.doc, [], [], a.layers), a);
});
test('历史可重放且来源确定才收起原文，删除与改写不补，未知来源不碰', () => {
  const text = withDefaults('').trim();
  const v = { by: 'restore', text };
  const a = migrate(text, [v], [true]);
  assert.equal(a.layers.archived.length, 3);
  assert.equal(a.layers.entries['1C'].state, 'follow');
  const b = migrate(text, [{ ...v, by: 'user' }], [true]);
  assert.equal(b.doc, text + ['P07', 'P08', 'P09', 'P10'].map((id) => '\n- ' + defaults[id]).join(''), '只多出所有账号都补的那几条');
  assert.equal(b.layers.entries['1C'].state, 'custom');
  const changed = text.replace(AWEN_DEFAULTS[2], '每次让我定').replace('- ' + AWEN_DEFAULTS[3], '');
  const c = migrate(changed, [{ text: changed, by: 'user' }, v], [true]);
  assert.ok(c.doc.includes('每次让我定'));
  assert.ok(!c.doc.includes(AWEN_DEFAULTS[3]));
  for (const doc of [text + '\n- ' + AWEN_DEFAULTS[1], '# 项目：同名\n' + text])
    assert.ok(migrate(doc, [{ text: doc, by: 'user' }, v], [true]).doc.includes(AWEN_DEFAULTS[1]));
});
test('替我定的什么时候要我验收：自己写过同一件事的老账号也补上默认那条，旧的不动', () => {
  const own = '- Awen 在某个事项里替我做过决定的，收尾时要逐条告诉我替我定了什么：前期决定还不稳定时，必须我验收看过、没问题才往下走或结项；等决定稳定了，结项时提一句替我定了什么就行。';
  const a = migrate('# 通用\n' + own + '\n\n# 项目：官网\n- 乙', [], [true]);
  assert.ok(a.doc.includes(own) && a.doc.includes('- ' + defaults.P10));
  assert.ok(a.doc.indexOf(defaults.P10) < a.doc.indexOf('# 项目'));
  const cut = a.doc.replace('- ' + defaults.P10 + '\n', '');
  assert.ok(!migrate(cut, [], [true], a.layers).doc.includes(defaults.P10), '删了不再加');
});
test('跟随更新按条重放，移节、改写、删除和新增项都不会被悄悄覆盖', () => {
  const a = migrate('', [], []);
  const doc =
    a.doc
      .replace(defaults.G10, '我的约定')
      .replace('- ' + defaults.G03, '')
      .replace('- ' + defaults.G11, '') +
    '\n# 项目：同名\n- ' +
    defaults.G11;
  const cat = { ...defaults, G03: '新版名称', G10: '新版短报', G11: '新版数字', G26: '新版型号', G99: '新建议' };
  const b = migrate(doc, [], [], a.layers, cat);
  assert.match(b.doc, /新版型号/);
  assert.doesNotMatch(b.doc, /新版名称|新版短报|新版数字|新建议/);
  assert.equal(b.layers.entries.G99.state, 'available');
  assert.deepEqual(migrate(b.doc, [], [], b.layers, cat), b);
});
test('个人选择隔离、拒收、恢复和并发保存重启后生效，旧账号留快照', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'layers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const m = new MemoryStore(root);
  m.set('old', '# 通用\n- 自己的', 'user');
  m.initialize('old', [true]);
  m.initialize('new', []);
  assert.ok(fs.existsSync(path.join(root, 'memory/old.json.pre-layers')));
  const before = m.layerInfo('old');
  m.layerAction('old', 'decline', 'G26');
  assert.throws(() => m.checkVersion('old', before.version));
  m.layerAction('old', 'choose', '7A');
  assert.equal(m.selfInboxAuto('old'), true);
  assert.equal(m.selfInboxAuto('new'), true, '新账号默认就看');
  assert.ok(m.text('old').includes(choices['7A']));
  const next = new MemoryStore(root);
  next.initialize('old', [true]);
  assert.equal(next.layerInfo('old').layers?.entries.G26.state, 'declined');
  next.layerAction('old', 'follow', 'G26');
  assert.ok(next.text('old').includes(defaults.G26));
  next.set('old', '', 'user');
  next.initialize('old', [true]);
  assert.equal(next.text('old'), '');
});
test('最终交差同段同结果防重，重开后可交新结果', () => {
  const a = resultGate(undefined, '结论', 'd', 1, true, 1);
  assert.ok(a.send);
  assert.equal(resultGate(a.next, '结论', 'd', 2, true, 1).send, false);
  assert.equal(resultGate(a.next, '结论', 'd', 2, true, 2).send, true);
});
test('回执核对只识别明确行动承诺', () => {
  assert.ok(actionPromise('我现在去查一下。'));
  for (const s of ['我去查了日志', '要我去做吗？', '已安排', '如果我去查']) assert.ok(!actionPromise(s));
});
test('验收分开呈现本次的测试和提交，不复用上次结果', () => {
  const events = [
    { kind: 'report', ts: 1, commit: 'old' },
    { kind: 'report', ts: 3, tests: '通过', commit: 'new' },
  ] as SessionEvent[];
  const facts = deliveryEvidence(events, { createdAt: 2 });
  assert.deepEqual(facts.tests, ['通过']);
  assert.deepEqual(facts.commits, ['new']);
  assert.equal(facts.verified, null);
});
test('动手卡默认有回执按钮', () => {
  const r = userAskFrom({ title: '解锁', kind: 'act' }, undefined, 'awen', 's', 't', 1);
  assert.ok('options' in r);
  assert.deepEqual(r.options, ['我已做好']);
});

import { explicitEnd } from './closeask';
import { deliveryZip } from './deliveryzip';
import { ArtifactStore } from './artifacts';
import { DeliverStore } from './deliver';
import { unzipSync } from 'fflate';
test('只认明示停止或有效的接手事项，不把暂停和提问当成放弃', () => {
  for (const v of ['暂停', '先停一下', '停掉吗', '不要停掉', '由 #8 接手', '由 #9 接手'])
    assert.equal(
      explicitEnd(v, 8, (n) => n === 8),
      '',
    );
  assert.ok(explicitEnd('停掉这个事项', 8, () => false));
  assert.ok(explicitEnd('已经由 #9 接手', 8, (n) => n === 9));
});
test('打包限定账号、成品版本与文件名，解压核对原文', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zip-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const art = new ArtifactStore(root),
    media = new DeliverStore(root);
  const { rec } = art.add({ acc: 'owner', sessionId: 's', title: '../稿件', html: '<p>内容</p>', now: Date.now() });
  const items = [{ id: rec.id, version: 1 }];
  const files = unzipSync(deliveryZip('owner', items, media, art));
  assert.equal(Buffer.from(files['1-稿件-v1.html']).toString(), '<p>内容</p>');
  assert.throws(() => deliveryZip('other', items, media, art));
  assert.throws(() => deliveryZip('owner', [{ id: rec.id, version: 2 }], media, art));
});
