// 设置 → 规则（手机界面）的后端：读、删（可撤销）、改写、手动关联 / 解除关联；解除后自动关联和迁移都不再并回去
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LessonStore, SECRETARY_SCOPE, projectScope as P } from './lessons';
import { rulesRequest } from './rulehub';
import { migrateLessons } from './lessonmigrate';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rulesui-'));
type View = { scopes: { key: string; name: string; secretary: boolean; aliases: { key: string; name: string; how: string }[]; remotes: string[]; rules: { id: string; rule: string; problem?: string; by: string }[] }[]; projects: { name: string; key: string; scope: string }[] };
const get = (s: LessonStore, names: string[] = []) => rulesRequest(s, 'acc', { t: 'rules_get' }, names) as View;

test('rules_get：Awen 规则、项目规则分开，带别名和怎么关联的；在线项目各自读哪一份', () => {
  const s = new LessonStore(tmp());
  s.add('acc', SECRETARY_SCOPE, 'Awen', { rule: 'Awen 规则一', by: 'secretary' });
  s.add('acc', P('errand'), 'errand', { rule: '项目规则一', by: 'lead' });
  s.noteProjects('acc', [{ name: 'errand', remote: 'git@github.com:x/errand.git' }]);
  s.noteProjects('acc', [{ name: 'Remote Claude', remote: 'https://github.com/x/errand' }]);
  const v = get(s, ['errand', 'Remote Claude', 'Other']);
  assert.equal(v.scopes.find((x) => x.secretary)!.rules.length, 1);
  const e = v.scopes.find((x) => x.key === P('errand'))!;
  assert.deepEqual(e.aliases.map((a) => [a.name, a.how]), [['Remote Claude', 'auto']]);
  assert.deepEqual(e.remotes, ['github.com/x/errand']);
  assert.equal(v.projects.find((p) => p.name === 'Remote Claude')!.scope, P('errand'));
  assert.equal(v.projects.find((p) => p.name === 'Other')!.scope, P('other'));
});

test('rule_delete + rule_restore：删了记进“用户删过的”，撤销放回原处并拿掉记录；关联过的放回正名那份', () => {
  const s = new LessonStore(tmp());
  const r = s.add('acc', P('B'), 'B', { rule: '要删的规则', problem: '起因', by: 'lead' }).rule!;
  s.add('acc', P('B'), 'B', { rule: '另一条完全不一样的东西', by: 'lead' });
  rulesRequest(s, 'acc', { t: 'rule_delete', id: r.id });
  assert.equal(s.scope('acc', P('B'))!.rules.length, 1);
  assert.ok(s.wasRemoved('acc', '要删的规则'));
  rulesRequest(s, 'acc', { t: 'rule_restore', id: r.id });
  const back = s.scope('acc', P('B'))!.rules.find((x) => x.id === r.id)!;
  assert.equal(back.problem, '起因');
  assert.ok(!s.wasRemoved('acc', '要删的规则'));
  assert.throws(() => rulesRequest(s, 'acc', { t: 'rule_restore', id: r.id }), /撤销不了/);
  // 删了的那一份被删空、又被关联：撤销时放进正名那份
  const only = s.add('acc', P('C'), 'C', { rule: '唯一一条', by: 'lead' }).rule!;
  rulesRequest(s, 'acc', { t: 'rule_delete', id: only.id });
  s.add('acc', P('D'), 'D', { rule: 'D 的规则', by: 'lead' });
  rulesRequest(s, 'acc', { t: 'rule_link', from: 'C', to: 'D' });
  rulesRequest(s, 'acc', { t: 'rule_restore', id: only.id });
  assert.ok(s.scope('acc', P('D'))!.rules.some((x) => x.id === only.id));
  // 别的账号的 id 撤销不了
  assert.throws(() => rulesRequest(s, 'other', { t: 'rule_restore', id: only.id }));
});

test('rule_update：行内改写规则和起因，来源记成“你”', () => {
  const s = new LessonStore(tmp());
  const r = s.add('acc', SECRETARY_SCOPE, 'Awen', { rule: '旧说法', problem: '旧起因', by: 'secretary' }).rule!;
  const d = rulesRequest(s, 'acc', { t: 'rule_update', id: r.id, rule: '新说法', problem: '' }) as { rule: { rule: string; problem?: string; by: string } };
  assert.equal(d.rule.rule, '新说法');
  assert.equal(d.rule.problem, undefined);
  assert.equal(d.rule.by, 'user');
  assert.throws(() => rulesRequest(s, 'acc', { t: 'rule_update', id: r.id, rule: '  ' }), /不能为空/);
});

test('手动关联 / 解除：关联后两边同一份、标“手动”；解除后各自一份，远程地址一样也不再自动并回去，迁移也不并；再手动关联可以', () => {
  const s = new LessonStore(tmp());
  s.add('acc', P('home'), 'home', { rule: '家里的规则', by: 'lead' });
  s.add('acc', P('mac'), 'mac', { rule: 'mac 的规则', by: 'lead' });
  s.add('acc', P('unrelated'), 'unrelated', { rule: '无关项目的规则', by: 'lead' });
  const r = rulesRequest(s, 'acc', { t: 'rule_link', from: 'home', to: 'mac' }) as { moved: number };
  assert.equal(r.moved, 1);
  assert.equal(s.resolve('acc', P('home')), P('mac'));
  assert.deepEqual(get(s).scopes.find((x) => x.key === P('mac'))!.aliases.map((a) => a.how), ['manual']);
  assert.throws(() => rulesRequest(s, 'acc', { t: 'rule_link', from: 'home', to: 'mac' }), /已经共用/);
  assert.equal(s.scope('acc', P('unrelated'))!.rules.length, 1);

  rulesRequest(s, 'acc', { t: 'rule_unlink', key: P('home') });
  assert.equal(s.resolve('acc', P('home')), P('home'));
  assert.equal(s.scope('acc', P('mac'))!.rules.length, 2); // 并进去的留在那边
  assert.throws(() => rulesRequest(s, 'acc', { t: 'rule_unlink', key: P('home') }), /没有关联/);
  assert.throws(() => rulesRequest(s, 'acc', { t: 'rule_unlink', key: SECRETARY_SCOPE }), /只能/);
  // 远程地址一样：不再自动关联
  s.noteProjects('acc', [{ name: 'home', remote: 'github.com/x/y' }]);
  s.noteProjects('acc', [{ name: 'mac', remote: 'git@github.com:x/y.git' }]);
  assert.equal(s.resolve('acc', P('home')), P('home'));
  // 手动再关联：清掉“解除过”
  rulesRequest(s, 'acc', { t: 'rule_link', from: 'home', to: 'mac' });
  assert.equal(s.resolve('acc', P('home')), P('mac'));
  assert.ok(!s.isUnlinked('acc', P('home'), P('mac')));
});

test('迁移关联的 Remote Claude / errand：解除后重启（再跑迁移）不会再并回去', () => {
  const s = new LessonStore(tmp());
  s.add('acc', P('Remote Claude'), 'Remote Claude', { rule: '台式机的规则', by: 'lead' });
  s.add('acc', P('errand'), 'errand', { rule: 'mac 上的规则', by: 'lead' });
  migrateLessons(s, ['acc']);
  assert.equal(s.resolve('acc', P('Remote Claude')), P('errand'));
  assert.equal(get(s).scopes.find((x) => x.key === P('errand'))!.aliases[0].how, 'migrate');
  rulesRequest(s, 'acc', { t: 'rule_unlink', key: P('Remote Claude') });
  s.add('acc', P('Remote Claude'), 'Remote Claude', { rule: '解除后新记的', by: 'lead' });
  migrateLessons(s, ['acc']);
  assert.equal(s.resolve('acc', P('Remote Claude')), P('Remote Claude'));
  // 重新读文件（模拟重启）也一样
  const s2 = new LessonStore((s as unknown as { dir: string }).dir.replace(/\/lessons$/, ''));
  migrateLessons(s2, ['acc']);
  assert.equal(s2.resolve('acc', P('Remote Claude')), P('Remote Claude'));
});

test('老数据（别名没记怎么关联的）：远程地址一样算自动，否则算手动', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'lessons'));
  fs.writeFileSync(path.join(dir, 'lessons', 'acc.json'), JSON.stringify({ [P('errand')]: { key: P('errand'), name: 'errand', rules: [{ id: 'x1', rule: 'r', createdAt: 1, at: 1, hits: 1, by: 'lead' }] } }));
  fs.writeFileSync(path.join(dir, 'lessons', 'acc.links.json'), JSON.stringify({ alias: { [P('remote claude')]: P('errand') }, remotes: {}, names: { [P('remote claude')]: 'Remote Claude' }, removed: [] }));
  const s = new LessonStore(dir);
  assert.deepEqual(get(s).scopes[0].aliases, [{ key: P('remote claude'), name: 'Remote Claude', how: 'manual' }]);
});
