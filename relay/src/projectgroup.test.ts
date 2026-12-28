import test from 'node:test';
import assert from 'node:assert/strict';
import { groupAliases, groupsOf } from './projectgroup';

const list = [
  { id: 'default/rc', machineId: 'default', name: 'Remote Claude', remote: 'github.com/yetmilk/awen', errand: true },
  { id: 'mbp/errand', machineId: 'mbp', name: 'errand', remote: 'github.com/yetmilk/awen', errand: true },
  { id: 'default/ng', machineId: 'default', name: 'mygame', remote: 'github.com/yetmilk/mygame' },
  { id: 'mbp/ng', machineId: 'mbp', name: 'mygame', remote: 'github.com/yetmilk/mygame' },
  { id: 'mbp/bw', machineId: 'mbp', name: 'demoapp-workflow' },
  { id: 'mbp/_chat', machineId: 'mbp', name: '普通对话', chat: true },
];

test('同一个仓库在几台电脑上算一个项目；没远程的一个文件夹一个', () => {
  const g = groupsOf(list);
  assert.equal(g.get('default/rc')!.key, g.get('mbp/errand')!.key);
  assert.equal(g.get('mbp/errand')!.name, 'Awen');
  assert.equal(g.get('mbp/ng')!.name, 'mygame');
  assert.equal(g.get('mbp/bw')!.name, 'demoapp-workflow');
  assert.ok(!g.has('mbp/_chat'));
  assert.deepEqual(groupAliases(list, 'mbp/errand').sort(), ['Awen', 'Remote Claude', 'errand'].sort());
});
