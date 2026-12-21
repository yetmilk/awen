import assert from 'node:assert/strict';
import test from 'node:test';
import { ClaudeAccounts } from './accounts';
import type { AgentConfig } from './config';
function setup() {
  return new ClaudeAccounts({ claudeAccounts:['b','c','d'].map(id=>({id,configDir:'/example/'+id})),
    claudeSelection:{active:'default',rotation:['c','b']} } as AgentConfig);
}
const signal=new AbortController().signal;
test('按用户选择的顺序换号，不改变新工人默认账号，不调用停用的备用',async()=>{
  const ca=setup();
  const tried:string[]=[];
  await assert.rejects(ca.run('opus',signal,async(a,t)=>{
    tried.push(a.id);
    t.observe({type:'assistant',error:'rate_limit'} as any);
    throw new Error('quota');
  }));
  assert.deepEqual(tried,['default','c','b']);
  assert.equal(ca.active.id,'default');
  assert.deepEqual(ca.info().rotation,['c','b']);
});
test('同一工人保留可用的上次账号，固定账号只影响此工人',async()=>{
  const ca=setup();
  const resolve=(pin?:string,previous?:string)=>ca.run('sonnet',signal,async a=>a.id,undefined,pin,previous);
  assert.equal(await resolve(undefined,'c'),'c');
  assert.equal(await resolve('d','c'),'d');
  assert.equal(await resolve(undefined,'d'),'default');
  await assert.rejects(resolve('missing'),/找不到/);
  assert.equal(await resolve(),'default');
});
test('执行过工具后不重放同一轮，固定账号限额不能改用别的账号',async()=>{
  for (const pin of [undefined,'b']) {
    const ca=setup(), tried:string[]=[];
    await assert.rejects(ca.run('opus',signal,async(a,t)=>{
      tried.push(a.id);
      t.didWork=true;
      t.observe({type:'assistant',error:'rate_limit'} as any);
      throw new Error('quota');
    },undefined,pin));
    assert.deepEqual(tried,[pin||'default']);
  }
});
