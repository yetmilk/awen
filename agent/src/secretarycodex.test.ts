import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentToRelay, SupTrigger } from '../../shared/protocol';
import type { AgentConfig } from './config';
import { Supervisor } from './supervisor';
import { codexArgs } from './codexrun';
import { codexRunEnv } from './providers';

test('只读查询不会沿用可写线程、画图工具和用户配置', () => {
  const args = codexArgs({ readOnly: true, cwd: '/project', resume: 'old', imageModel: 'gpt-image-2', model: 'gpt-6' }, 'schema.json');
  assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
  assert.ok(args.includes('--ignore-user-config') && args.includes('--ephemeral'));
  assert.doesNotMatch(args.join(' '), /bypass|resume|errand_image/);
});

test('自动接手与手动选择的普通 Codex 工人权限相同，查询仍只读', () => {
  for (const resume of [undefined, 'existing']) {
    const opt = { cwd: '/project', model: 'gpt-6', resume };
    const args = codexArgs({ ...opt, fallback: true }, 'schema.json');
    assert.deepEqual(args, codexArgs(opt, 'schema.json'));
    assert.ok(args.includes('--dangerously-bypass-approvals-and-sandbox'));
    const query = codexArgs({ ...opt, fallback: true, readOnly: true }, 'schema.json');
    assert.ok(query.includes('read-only') && !query.includes('resume'));
    assert.doesNotMatch(query.join(' '), /bypass/);
  }
});

test('只允许订阅时，启动前掉登录也不用 Key', () => {
  assert.throws(() => codexRunEnv({} as AgentConfig, { apiKey: 'fake', chatgpt: false }, true), /只允许用订阅/);
  const env = codexRunEnv({} as AgentConfig, { apiKey: 'fake', chatgpt: true }, true);
  assert.equal(env.CODEX_API_KEY, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
});

test('Awen 和后台整理走 Codex 的工具桥，按轮次隔离工具，无需 Claude 登录', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-sup-'));
  const fake = path.join(dir, 'codex.mjs');
  fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'fake' } }));
  fs.writeFileSync(fake, `
    const args = process.argv;
    const get = key => JSON.parse(args.find(a => a.startsWith('mcp_servers.errand.env.' + key + '=')).split('=')[1]);
    const list = await fetch(get('ERRAND_LEAD_URL') + '/list', { method: 'POST', headers: { authorization: 'Bearer ' + get('ERRAND_LEAD_TOKEN') } });
    const text = (await list.json()).tools.map(t => t.name).join(',');
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
  `);
  const cfg = { claude: false, openai: { codexHome: dir, codexPath: fake } } as AgentConfig;
  const run = (trigger: SupTrigger) => new Promise<string>((resolve, reject) => {
    const sup = new Supervisor(cfg, {} as never, (m: AgentToRelay) => {
      if (m.t === 'sup_done') m.ok ? resolve(m.text ?? '') : reject(new Error(m.error));
    });
    sup.onMessage({ t: 'sup_run', trigger, roundId: trigger, model: 'gpt-6', prompt: 'test', claudeFallback: 'subscription' });
  });
  try {
    const user = await run('user');
    assert.match(user, /create_task/);
    assert.doesNotMatch(user, /create_worker|submit_memory|submit_prefs/);
    assert.equal(await run('extract'), '', '提炼偏好已停用：那一轮没有工具');
    assert.equal(await run('manager'), '', 'Awen 的判断轮只读、不带工具');
    assert.equal(await run('consolidate'), 'submit_memory');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
