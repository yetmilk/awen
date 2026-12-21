import assert from 'node:assert/strict';
import test from 'node:test';
import { decideSwitch, recording, resolveSwitch, type Route } from './switching';
import type { SwitchState, Switching } from '../../shared/protocol';

const claude = { model:'opus',machine:'one' }, codex = { model:'gpt-6',machine:'one' };
const policy: Switching = { claude:'ask',codex:'auto' };
function decide(state: SwitchState, primary?: Route, override?: 'auto'|'ask'|'wait', alternate = codex) {
  return decideSwitch({state,primary,preferred:claude.model,policy,override,alternate,reason:'quota'});
}
test('固定优先于事项策略，原服务恢复能继续，旧选择卡失效', () => {
  for (const choice of [{fixedModel:true},{fixedAccount:'a'}]) {
    const d=decide(choice,undefined,'auto');
    assert.ok('wait' in d && !d.wait.backup);
    assert.deepEqual(decide(choice,claude,'auto'),{run:claude,backup:false});
  }
  const waiting=recording(decide({}));
  assert.equal(waiting.switchWait?.backup,codex.model);
  assert.equal(recording(decide(waiting)).switchWait?.id,waiting.switchWait?.id);
  assert.throws(()=>resolveSwitch(waiting,'once','old'));
  const once = resolveSwitch(waiting,'once',waiting.switchWait?.id);
  const accepted = decide(once);
  assert.ok('run' in accepted && accepted.temporary);
  const next=recording(accepted);
  assert.ok(!next.takeoverModel && !next.switchOnce);
  assert.throws(()=>resolveSwitch(next,'once',waiting.switchWait?.id));
});
test('同一会话恢复后不抢回，首选和备用均不能用时等待',()=>{
  const taken=recording(decide({},undefined,'auto'));
  assert.equal(taken.takeoverModel,codex.model);
  const resumed=decide(JSON.parse(JSON.stringify(taken)),claude,'auto');
  assert.ok('run' in resumed && resumed.backup);
  const fresh=decide({},claude,'auto');
  assert.ok('run' in fresh && !fresh.backup);
  const neither=decideSwitch({state:taken,policy,preferred:'opus',reason:'offline',override:'auto'});
  assert.ok('wait' in neither && !neither.wait.backup);
  const revoked=decide(taken,claude,'wait');
  assert.ok('run' in revoked && !revoked.backup);
});
test('两个方向独立配置，等首选不重复询问',()=>{
  const reverse = decideSwitch({state:{},policy,preferred:codex.model,alternate:claude,reason:'quota'});
  assert.ok('run' in reverse && reverse.run.model==='opus');
  const w=recording(decide({}));
  const hold=resolveSwitch(w,'wait',w.switchWait?.id);
  const after=decide(hold);
  assert.ok('wait' in after && !after.wait.backup);
  assert.ok('run' in decide(hold,claude));
});
