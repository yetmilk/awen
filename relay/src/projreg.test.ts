import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjRegStore, applyOp, autoPlace, effectiveGroups, emptyReg, findGroup, findUser, folderGroups, groupAliasesOf, noLocation, normReg, userPlace, type ProjReg } from './projreg';

const list = [
  { id: 'mac/game', machineId: 'mac', name: 'game', remote: 'github.com/me/game' },
  { id: 'pc/g2', machineId: 'pc', name: '游戏项目', remote: 'github.com/me/game' },
  { id: 'pc/site', machineId: 'pc', name: 'site', remote: 'github.com/me/site' },
  { id: 'pc/notes', machineId: 'pc', name: 'notes' },
  { id: 'pc/_chat', machineId: 'pc', name: '普通对话', chat: true },
];
let n = 0;
const keyGen = () => `u:k${++n}`;
const op = (reg: ProjReg, msg: Parameters<typeof applyOp>[1]) => applyOp(reg, msg, list, 1000, keyGen);

test('没有用户项目时和自动分组一样', () => {
  const g = effectiveGroups(list, emptyReg());
  assert.equal(g.length, 3);
  const game = g.find((x) => x.key === 'r:github.com/me/game')!;
  assert.deepEqual(game.folders.sort(), ['mac/game', 'pc/g2']);
  assert.equal(game.name, 'game');
  assert.ok(!g.some((x) => x.folders.includes('pc/_chat')));
});

test('新建没有位置的项目：照样列出，名字、简介对', () => {
  const { reg, key } = op(emptyReg(), { op: 'create', name: '  写书  ', desc: '一本关于 AI 的书' });
  const g = effectiveGroups(list, reg).find((x) => x.key === key)!;
  assert.deepEqual(g, { key, name: '写书', desc: '一本关于 AI 的书', user: true, folders: [] });
  assert.throws(() => op(reg, { op: 'create', name: '写书' }), /已经有/);
  assert.throws(() => op(reg, { op: 'create', name: 'GAME' }), /已经有/);
  assert.throws(() => op(reg, { op: 'create', name: ' ' }), /名字/);
});

test('挂文件夹：覆盖自动分组；移出 / 删除项目后回到自动分组', () => {
  let { reg, key } = op(emptyReg(), { op: 'create', name: 'DemoApp' });
  reg = op(reg, { op: 'assign', key, folderId: 'pc/notes' }).reg;
  reg = op(reg, { op: 'assign', key, folderId: 'pc/site' }).reg;
  let g = effectiveGroups(list, reg);
  assert.deepEqual(g.find((x) => x.key === key)!.folders.sort(), ['pc/notes', 'pc/site']);
  assert.ok(!g.some((x) => x.key === 'r:github.com/me/site'), 'site 的自动组没了');
  assert.equal(folderGroups(g).get('pc/site')!.name, 'DemoApp');
  assert.deepEqual(groupAliasesOf(g, list, 'pc/site').sort(), ['DemoApp', 'notes', 'site'].sort());
  reg = op(reg, { op: 'unassign', folderId: 'pc/site' }).reg;
  g = effectiveGroups(list, reg);
  assert.equal(folderGroups(g).get('pc/site')!.key, 'r:github.com/me/site');
  reg = op(reg, { op: 'delete', key }).reg;
  assert.deepEqual(reg, emptyReg());
  assert.equal(effectiveGroups(list, reg).length, 3);
});

test('挂到别的自动组；挂回自己的组就是取消', () => {
  let { reg } = op(emptyReg(), { op: 'assign', key: 'r:github.com/me/game', folderId: 'pc/notes' });
  assert.equal(folderGroups(effectiveGroups(list, reg)).get('pc/notes')!.key, 'r:github.com/me/game');
  reg = op(reg, { op: 'assign', key: 'p:pc/notes', folderId: 'pc/notes' }).reg;
  assert.deepEqual(reg.assign, {});
  assert.throws(() => op(reg, { op: 'assign', key: 'u:nope', folderId: 'pc/notes' }), /不存在/);
  assert.throws(() => op(reg, { op: 'assign', key: 'r:github.com/me/game', folderId: 'pc/_chat' }), /文件夹不存在/);
});

test('改名、改简介只能改用户项目', () => {
  let { reg, key } = op(emptyReg(), { op: 'create', name: 'A', desc: 'x' });
  reg = op(reg, { op: 'update', key, name: 'B', desc: '' }).reg;
  assert.deepEqual(reg.projects[0], { key, name: 'B', createdAt: 1000, aliases: ['A'] });
  assert.throws(() => op(reg, { op: 'update', key: 'r:github.com/me/game', name: 'C' }), /只能改/);
  assert.throws(() => op(reg, { op: 'update', key, name: 'site' }), /已经有/);
});

test('按名字 / key / 文件夹名找项目；在电脑上找干活的地方', () => {
  let { reg, key } = op(emptyReg(), { op: 'create', name: '写书' });
  const b = op(reg, { op: 'create', name: 'DemoApp', folderId: 'pc/notes' });
  reg = b.reg;
  const g = effectiveGroups(list, reg);
  assert.equal(findGroup(g, list, '写书')!.key, key);
  assert.equal(findGroup(g, list, key)!.key, key);
  assert.equal(findGroup(g, list, 'demoapp')!.key, b.key);
  assert.equal(findGroup(g, list, 'NOTES')!.key, b.key, '按挂着的文件夹名也认');
  assert.equal(findGroup(g, list, '游戏项目')!.key, 'r:github.com/me/game');
  assert.equal(findGroup(g, list, '不存在'), undefined);
  assert.deepEqual(userPlace(g, list, 'pc', '写书'), { group: g.find((x) => x.key === key), chat: true });
  assert.equal(userPlace(g, list, 'pc', 'DemoApp')!.folderId, 'pc/notes');
  assert.throws(() => userPlace(g, list, 'mac', 'DemoApp'), /「mac」上没有项目「DemoApp」的文件夹/, '有位置但不在这台电脑上');
  assert.equal(userPlace(g, list, 'pc', 'game'), undefined, '不是用户项目：交给调用方按文件夹名找');
  assert.equal(autoPlace(g, list, 'pc', 'game')!.folderId, 'pc/g2', '自动分组按组名找');
  assert.equal(autoPlace(g, list, 'pc', '写书'), undefined);
});

test('1. 挂过的文件夹都找不到：不算没有位置，开事项报错；能移出', () => {
  let { reg, key } = op(emptyReg(), { op: 'create', name: 'U', folderId: 'pc/notes' });
  const gone = list.filter((p) => p.id !== 'pc/notes');
  const g = effectiveGroups(gone, reg);
  const u = g.find((x) => x.key === key)!;
  assert.deepEqual(u.folders, []);
  assert.deepEqual(u.missing, ['pc/notes']);
  assert.equal(noLocation(u), false);
  assert.throws(() => userPlace(g, gone, 'pc', 'U'), /位置都不在线 \/ 找不到/);
  reg = applyOp(reg, { op: 'unassign', folderId: 'pc/notes' }, gone).reg;
  const after = effectiveGroups(gone, reg).find((x) => x.key === key)!;
  assert.equal(noLocation(after), true, '移出后就是没有位置的项目');
});

test('2. 一台电脑上同一个项目有好几个文件夹：报错列出 id，让调用方指定', () => {
  const two = [...list, { id: 'pc/notes2', machineId: 'pc', name: 'notes2' }];
  let { reg, key } = applyOp(emptyReg(), { op: 'create', name: 'U', folderId: 'pc/notes' }, two, 1, keyGen);
  reg = applyOp(reg, { op: 'assign', key, folderId: 'pc/notes2' }, two).reg;
  assert.throws(() => userPlace(effectiveGroups(two, reg), two, 'pc', 'U'), /好几个文件夹，请用 id 指定：pc\/notes、pc\/notes2/);
});

test('3. 用户项目优先；名字不能和文件夹同名', () => {
  assert.throws(() => op(emptyReg(), { op: 'create', name: 'NOTES' }), /已经有/);
  assert.throws(() => op(emptyReg(), { op: 'create', name: '游戏项目' }), /文件夹/);
  // 自己挂着的文件夹同名可以
  let { reg, key } = op(emptyReg(), { op: 'create', name: 'X', folderId: 'pc/notes' });
  reg = op(reg, { op: 'update', key, name: 'notes' }).reg;
  const g = effectiveGroups(list, reg);
  assert.equal(findUser(g, 'NOTES')!.key, key);
  assert.equal(findUser(g, 'game'), undefined, 'findUser 只认用户项目');
});

test('5. 改名后旧名字留作别名：找得到、规矩别名里有、不能被别的项目占用', () => {
  let { reg, key } = op(emptyReg(), { op: 'create', name: '写书' });
  reg = op(reg, { op: 'update', key, name: '写书计划' }).reg;
  reg = op(reg, { op: 'update', key, name: '书' }).reg;
  reg = op(reg, { op: 'update', key, name: '写书' }).reg;
  assert.deepEqual(reg.projects[0].aliases, ['书', '写书计划'], '新的在前、去重、现在的名字不在别名里');
  for (let i = 0; i < 15; i++) reg = op(reg, { op: 'update', key, name: `n${i}` }).reg;
  assert.equal(reg.projects[0].aliases!.length, 10, '最多 10 个');
  reg = op(reg, { op: 'update', key, name: '写书' }).reg;
  const g = effectiveGroups(list, reg);
  assert.equal(findUser(g, 'n13')!.key, key);
  assert.equal(findGroup(g, list, 'n13')!.key, key);
  assert.throws(() => op(reg, { op: 'create', name: 'N13' }), /已经有/);
  reg = op(reg, { op: 'assign', key, folderId: 'pc/notes' }).reg;
  const aliases = groupAliasesOf(effectiveGroups(list, reg), list, 'pc/notes');
  assert.ok(aliases.includes('写书') && aliases.includes('n13') && aliases.includes('notes'), JSON.stringify(aliases));
  assert.deepEqual(normReg({ projects: [{ key: 'u:1', name: 'a', aliases: ['b', 3, ' c '] }] }).projects[0].aliases, ['b', 'c']);
});

test('6. 保留的名字', () => {
  for (const n of ['普通对话', '其他', 'chat', 'CHAT', '_chat']) assert.throws(() => op(emptyReg(), { op: 'create', name: n }), /保留/, n);
});

test('读坏了的文件也不出错；按账号存盘', () => {
  assert.deepEqual(normReg(null), emptyReg());
  assert.deepEqual(normReg({ projects: [{ key: 'x', name: 'n' }, { key: 'u:1', name: 'ok' }], assign: { a: 'u:1', b: 3 } }), { projects: [{ key: 'u:1', name: 'ok', createdAt: 0 }], assign: { a: 'u:1' } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projreg-'));
  const s = new ProjRegStore(dir);
  const { key } = s.request('acc1', { op: 'create', name: '写书' }, list);
  assert.ok(key?.startsWith('u:'));
  assert.equal(new ProjRegStore(dir).get('acc1').projects[0].name, '写书');
  assert.deepEqual(new ProjRegStore(dir).get('acc2'), emptyReg());
  assert.throws(() => s.get('../x'), /不合法/);
});

test('7. 文件坏了：改名留一份，照常从空的开始', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'projreg-'));
  fs.mkdirSync(path.join(dir, 'projreg'));
  fs.writeFileSync(path.join(dir, 'projreg', 'acc1.json'), '{oops');
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(new ProjRegStore(dir).get('acc1'), emptyReg());
  } finally { console.warn = warn; }
  const files = fs.readdirSync(path.join(dir, 'projreg'));
  assert.ok(files.some((f) => /^acc1\.json\.corrupt-\d+$/.test(f)) && !files.includes('acc1.json'), JSON.stringify(files));
  assert.equal(fs.readFileSync(path.join(dir, 'projreg', files.find((f) => f.includes('corrupt'))!), 'utf8'), '{oops');
});
