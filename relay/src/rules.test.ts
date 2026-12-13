// 规则的删改、项目关联（同一个产品在几台电脑上的仓库共用一份规则）、一次性迁移（可重复执行）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { LESSONS, LessonStore, SECRETARY_SCOPE, projectScope, rulesText, shortId, type Rule } from './lessons';
import { normRemote } from '../../shared/gitremote';
import { DUP_SECRETARY_RULE, migrateLessons } from './lessonmigrate';
import { ruleTool, secretaryRules } from './rulehub';
import { SUP_TOOL_ROUNDS, supToolAllowed } from '../../shared/protocol';
import { secretaryRulesSection } from './secretary';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
const P = (name: string) => projectScope(name);

test('normRemote：ssh / https / 大小写 / .git / token / 端口 都归一成同一个；本地路径不算', () => {
  const want = 'github.com/yetmilk/awen';
  for (const u of [
    'git@github.com:yetmilk/awen.git',
    'https://github.com/yetmilk/awen',
    'https://user:ghp_secret@github.com/yetmilk/awen.git/',
    'ssh://git@github.com:22/yetmilk/awen.git',
    'git://github.com/yetmilk/awen.git',
    'github.com/yetmilk/awen',
  ])
    assert.equal(normRemote(u), want, u);
  assert.ok(!normRemote('https://user:ghp_secret@github.com/a/b')!.includes('secret'));
  for (const u of ['', 'C:\\repos\\x.git', '/srv/git/x.git', 'file:///srv/x.git', '../x', 'not a url']) assert.equal(normRemote(u), undefined, u);
  assert.notEqual(normRemote('git@github.com:yetmilk/awen.git'), normRemote('git@github.com:someone/Errand.git'));
});

test('按 id 删改：短 id 能用，删掉的记下来、系统自动记的同一句不再加回来；秘书当场记的照记', () => {
  const s = new LessonStore(tmp());
  const a = s.add('acc', SECRETARY_SCOPE, '秘书', { rule: '规则甲：先查再答', by: 'secretary' }).rule!;
  const b = s.add('acc', P('Foo'), 'Foo', { rule: '规则乙：部署前看锁', problem: '锁被占', by: 'lead' }).rule!;
  assert.equal(s.find('acc', shortId(a))!.rule.id, a.id);
  assert.equal(s.find('acc', `[r:${shortId(b)}]`)!.key, P('Foo'));
  const up = s.update('acc', shortId(b), { rule: '规则乙：部署前先 --status 看锁' });
  assert.equal(up.rule.rule, '规则乙：部署前先 --status 看锁');
  assert.equal(up.rule.problem, '锁被占', '不写 problem 就不改');
  assert.throws(() => s.update('acc', shortId(b), { rule: '' }), /不能为空/);
  assert.throws(() => s.update('acc', shortId(b), { rule: 'x'.repeat(LESSONS.ruleMax + 1) }), /最多/);
  s.removeById('acc', shortId(a));
  assert.equal(s.scope('acc', SECRETARY_SCOPE), undefined);
  assert.throws(() => s.removeById('acc', shortId(a)), /找不到/);
  // 复盘提案（by user）/ 事项沉淀（by lead）一模一样的不再加回来
  assert.equal(s.add('acc', SECRETARY_SCOPE, '秘书', { rule: '规则甲：先查再答', by: 'user' }).result, 'skipped');
  assert.equal(s.add('acc', SECRETARY_SCOPE, '秘书', { rule: '规则甲：先查再答', by: 'secretary' }).result, 'added');
  // 持久化
  const s2 = new LessonStore(path.dirname(s['dir']));
  assert.equal(s2.scope('acc', P('foo'))!.rules[0].rule, '规则乙：部署前先 --status 看锁');
  assert.ok(s2.wasRemoved('acc', '规则甲：先查再答'));
});

test('rulesText：放不下时先省起因，还放不下写明还有几条，不悄悄丢', () => {
  const rules: Rule[] = Array.from({ length: 12 }, (_, i) => ({ id: `id${i}-xxxxxxxx`, rule: `规则${i} ${'字'.repeat(60)}`, problem: '起因'.repeat(20), createdAt: i, at: i, hits: 1, by: 'lead' }));
  const t = rulesText(rules, 700);
  assert.ok(t.length <= 700);
  assert.match(t, /还有 \d+ 条放不下/);
  const lines = t.split('\n');
  assert.ok(!lines.at(-2)!.includes('起因'), '放不下时省掉起因');
  assert.ok(rulesText(rules, 1300).split('\n')[0].includes('起因') && !rulesText(rules, 1300).includes('放不下'), '省掉后面的起因就放得下：前面的留着起因、一条不少');
  const all = rulesText(rules, 100000, { ids: true });
  assert.equal(all.split('\n').length, 12);
  assert.ok(all.includes('[r:id0-xxxx]'));
});

test('两台电脑上名字不同、远程地址一样的项目：自动关联成一份，两边看到同一份、删改一次两边生效；无关项目不受影响', () => {
  const s = new LessonStore(tmp());
  s.add('acc', P('Remote Claude'), 'Remote Claude', { rule: '工作树里不要用 junction', by: 'lead' });
  s.add('acc', P('errand'), 'errand', { rule: '部署前看锁', by: 'lead' });
  s.add('acc', P('errand'), 'errand', { rule: '改按钮要真的点一下', by: 'lead' });
  s.add('acc', P('Other'), 'Other', { rule: '无关项目的规则', by: 'lead' });
  s.add('acc', P('Fork'), 'Fork', { rule: '别人的 fork', by: 'lead' });
  // 家里台式机（老名字）和 MacBook（新名字）各自上报；另一个仓库、fork、没远程的都不并
  assert.deepEqual(s.noteProjects('acc', [{ name: 'Remote Claude', remote: 'https://github.com/yetmilk/awen.git' }, { name: 'Other', remote: 'git@github.com:yetmilk/Other.git' }]), []);
  const linked = s.noteProjects('acc', [
    { name: 'errand', remote: 'git@github.com:yetmilk/awen.git' },
    { name: 'Fork', remote: 'git@github.com:someone/Errand.git' },
    { name: '普通对话', chat: true },
  ]);
  assert.equal(linked.length, 1);
  assert.equal(linked[0].to, 'errand', '规则多的做正名');
  // 电脑端上报的是归一化后的“主机/路径”：也认
  assert.equal(s.noteProjects('acc', [{ name: 'Newname', remote: 'github.com/yetmilk/awen' }]).length, 1);
  assert.ok(s.aliasNames('acc', P('errand')).includes('Newname'));
  const a = s.projectText('acc', 'Remote Claude');
  assert.equal(a, s.projectText('acc', 'errand'));
  assert.ok(a.includes('junction') && a.includes('部署前看锁') && a.includes('真的点'));
  assert.ok(!a.includes('无关') && !a.includes('fork'));
  assert.equal(s.projectText('acc', 'Other'), '- 无关项目的规则');
  assert.equal(s.projectText('acc', 'Fork'), '- 别人的 fork');
  // 任一边新记的两边都看得到
  s.add('acc', P('Remote Claude'), 'Remote Claude', { rule: '台式机上新记的', by: 'lead' });
  assert.ok(s.projectText('acc', 'errand').includes('台式机上新记的'));
  // 删改一次两边生效
  const id = s.scope('acc', P('errand'))!.rules.find((r) => r.rule === '部署前看锁')!.id;
  s.update('acc', id, { rule: '部署前先看锁' });
  assert.ok(s.projectText('acc', 'Remote Claude').includes('部署前先看锁'));
  s.removeById('acc', id);
  assert.ok(!s.projectText('acc', 'Remote Claude').includes('看锁'));
  // 秘书看到的：一份，标着别名
  const sec = secretaryRules(s, 'acc');
  const mine = sec.projects.filter((p) => /errand|Remote Claude/i.test(p.project));
  assert.equal(mine.length, 1);
  assert.equal(mine[0].project, 'errand（另一台电脑上叫 Remote Claude、Newname）');
  // 再上报一次不重复关联；重启 relay 后关联还在（老版电脑端不上报远程地址也照样读同一份）
  assert.deepEqual(s.noteProjects('acc', [{ name: 'Remote Claude', remote: 'git@github.com:yetmilk/awen' }]), []);
  const s2 = new LessonStore(path.dirname(s['dir']));
  assert.equal(s2.projectText('acc', 'Remote Claude'), s2.projectText('acc', 'errand'));
  // 删空了再记：还是正名那份、正名的名字
  for (const r of [...s2.scope('acc', P('errand'))!.rules]) s2.removeById('acc', r.id);
  s2.add('acc', P('Remote Claude'), 'Remote Claude', { rule: '删空后再记', by: 'lead' });
  assert.equal(s2.scope('acc', P('errand'))!.name, 'errand');
  assert.ok(s2.projectText('acc', 'errand').includes('删空后再记'));
  // 别的账号不受影响
  assert.equal(s2.projectText('other', 'errand'), '');
});

test('关联时规则数超过每份上限也不丢', () => {
  const s = new LessonStore(tmp());
  const uniq = (_i: number) => crypto.randomUUID().replace(/-/g, '');
  const s0 = s.scope.bind(s);
  for (let i = 0; i < LESSONS.perScopeMax; i++) s.add('acc', P('A'), 'A', { rule: `A${uniq(i)}`, by: 'lead' }, i);
  for (let i = 0; i < 5; i++) s.add('acc', P('B'), 'B', { rule: `B${uniq(i + 40)}`, by: 'lead' }, i);
  const nA = s0('acc', P('A'))!.rules.length;
  const nB = s0('acc', P('B'))!.rules.length;
  assert.equal(nA, LESSONS.perScopeMax);
  assert.equal(nB, 5);
  s.link('acc', { key: P('B'), name: 'B' }, { key: P('A'), name: 'A' });
  assert.equal(s.scope('acc', P('B'))!.rules.length, nA + 5);
});

function seedProd(dir: string) {
  // 线上数据的样子（2026-12-08 读到的：Remote Claude 3 条、errand 9 条、秘书 3 条，另有无关项目）
  const s = new LessonStore(dir);
  const mk = (id: string, rule: string, problem?: string): Rule => ({ id: `${id}-0000-4000-8000-000000000000`, rule, ...(problem ? { problem } : {}), createdAt: 1, at: 1, hits: 1, by: 'lead' });
  const data = {
    'project:remote claude': { key: 'project:remote claude', name: 'Remote Claude', rules: [mk('83105fe4', '合并冲突不问用户'), mk('0a7c01f2', 'SSH 只读查'), mk('c949d12a', '不要 junction')] },
    'project:mygame': { key: 'project:mygame', name: 'MyGame', rules: [mk('08bceb3f', '清理 worktree 前先查改动')] },
    'project:errand': {
      key: 'project:errand',
      name: 'errand',
      rules: [mk('77bb5d10', '部署前点以后不用问'), mk('fd8a311b', '改安卓原生代码时同时把 versionCode 加 1', 'versionCode 没加'), mk('8f1d6ce8', '被 versionCode 拦住用 --skip-apk', '只能 --skip-apk'), mk('d307e870', '入口要醒目')],
    },
    secretary: { key: 'secretary', name: '秘书', rules: [mk('5045d321', '查事要读事项聊天'), { ...mk('cd027696', DUP_SECRETARY_RULE, '秘书：求助经常被退回 / 没人接'), by: 'user' as const }] },
  };
  fs.writeFileSync(path.join(dir, 'lessons', 'acc1.json'), JSON.stringify(data));
  // 另一个账号：只有 errand，没有 Remote Claude；有同一句秘书规则
  fs.writeFileSync(path.join(dir, 'lessons', 'acc2.json'), JSON.stringify({ 'project:errand': { key: 'project:errand', name: 'errand', rules: [mk('aaaaaaaa', '别的账号的规则')] } }));
  return s;
}

test('迁移：不再删别人记下的秘书规则、关联 Remote Claude 和 errand、versionCode 两条并成一条；再跑一遍不改东西；别的账号不受影响', () => {
  const dir = tmp();
  seedProd(dir);
  const s = new LessonStore(dir);
  const log = migrateLessons(s);
  assert.equal(log.length, 3, log.join('\n'));
  assert.match(log[2], /acc1：加了 \d+ 条初始秘书规则/);
  assert.equal(s.scope('acc2', SECRETARY_SCOPE), undefined, '别的账号不加初始秘书规则');
  // 用户自己记下的秘书规则不再被迁移悄悄删掉（以前按我们账号的情况删，对所有账号都跑）
  assert.ok(s.text('acc1', SECRETARY_SCOPE).includes('求助时写清'));
  assert.ok(s.text('acc1', SECRETARY_SCOPE).includes('查事要读事项聊天'));
  const e = s.scope('acc1', P('errand'))!;
  assert.equal(e.rules.length, 3 + 4 - 1);
  const vc = e.rules.filter((r) => r.rule.includes('versionCode'));
  assert.equal(vc.length, 1);
  assert.ok(vc[0].rule.includes('加 1') && vc[0].rule.includes('--skip-apk') && vc[0].rule.includes('leftover'));
  assert.equal(vc[0].hits, 2);
  assert.equal(s.projectText('acc1', 'Remote Claude'), s.projectText('acc1', 'errand'));
  assert.equal(s.scope('acc1', P('MyGame'))!.rules.length, 1);
  const before = fs.readFileSync(path.join(dir, 'lessons', 'acc1.json'), 'utf8');
  // 再跑（同一进程 / 重启后）：不改东西
  assert.deepEqual(migrateLessons(s), []);
  assert.deepEqual(migrateLessons(new LessonStore(dir)), []);
  assert.equal(fs.readFileSync(path.join(dir, 'lessons', 'acc1.json'), 'utf8'), before);
  // 已经有这一句：再记不会重复
  assert.notEqual(s.add('acc1', SECRETARY_SCOPE, '秘书', { rule: DUP_SECRETARY_RULE, by: 'user' }).result, 'added');
  // 别的账号：没有 Remote Claude，不动
  assert.equal(s.scope('acc2', P('errand'))!.rules.length, 1);
  assert.equal(s.aliasNames('acc2', P('errand')).length, 0);
});

test('秘书工具：删改只认用户这一轮亲口打的字；只在用户轮有；list_rules 带 id', () => {
  const s = new LessonStore(tmp());
  const r = s.add('acc', P('Foo'), 'Foo', { rule: '要删的规则', by: 'lead' }).rule!;
  const listed = ruleTool(s, 'acc', 'list_rules', {}, undefined) as { scopes: { scope: string; rules: { id: string }[] }[] };
  assert.equal(listed.scopes[0].rules[0].id, shortId(r));
  assert.throws(() => ruleTool(s, 'acc', 'forget_rule', { id: shortId(r) }, undefined), /只有用户自己/);
  assert.throws(() => ruleTool(s, 'acc', 'update_rule', { id: shortId(r), rule: 'x' }, '  '), /只有用户自己/);
  assert.ok(s.find('acc', shortId(r)), '没删');
  const up = ruleTool(s, 'acc', 'update_rule', { id: shortId(r), rule: '改过的规则' }, '把那条改成…') as { note: string };
  assert.match(up.note, /已改成（Foo）/);
  const del = ruleTool(s, 'acc', 'forget_rule', { id: shortId(r) }, '删掉那条') as { note: string };
  assert.match(del.note, /已删掉/);
  for (const t of ['list_rules', 'forget_rule', 'update_rule'] as const) {
    assert.equal(SUP_TOOL_ROUNDS[t], 'user');
    assert.equal(supToolAllowed(t, 'user'), true);
    for (const tr of ['relay', 'report', 'extract', 'consolidate'] as const) assert.equal(supToolAllowed(t, tr), false, `${t} ${tr}`);
  }
});

test('秘书输入：能删改的那一轮规则带 [r:id] 和用法说明；后台协调轮没有', () => {
  const s = new LessonStore(tmp());
  const r = s.add('acc', SECRETARY_SCOPE, '秘书', { rule: '转话当场转', by: 'secretary' }).rule!;
  const withIds = secretaryRulesSection({ rules: secretaryRules(s, 'acc', { ids: true }), nonce: 'n', trigger: 'user', canLesson: true, canEditRules: true });
  assert.ok(withIds.includes(`[r:${shortId(r)}]`) && withIds.includes('forget_rule'));
  const relay = secretaryRulesSection({ rules: secretaryRules(s, 'acc'), nonce: 'n', trigger: 'relay', canLesson: true, canEditRules: false });
  assert.ok(!relay.includes('[r:') && !relay.includes('forget_rule'));
});
