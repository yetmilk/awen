// npx tsx --test src/rulecheck.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RuleUnsaid, checkAsk, checkText, knownRule, nearSaid, unsaid } from './rulecheck';
import { writeRule } from './rulewrite';
import { TODO, todoAdd } from './awentodo';

const APP = 'App 业务单不用上线后复验，跟着版本出去就行；也别为了安排复验去问 PM 版本时间，App 版本周期长，每张单都问会让 PM 答不过来。';
const DOC = `# 通用\n- 先说结论\n- 部署前不用问我\n\n# 项目：工单系统\n- ${APP}（12-24）\n- 同时等我拍板的最多 3 件\n\n# 项目：官网\n- 截图都发手机版的\n\n# 关于你\n- 常在晚上看手机\n`;
const P = ['工单系统'];

test('同样意思、说法不同的认得出（#598 执行 AI 当时写的两句）', () => {
  assert.equal(knownRule(DOC, 'App 业务单不做上线后复验，跟着版本出去就行；也不要向 PM 追问版本时间（App 版本周期长，每张单都问 PM 就都得回答）', P)?.text, APP);
  assert.equal(knownRule(DOC, 'App 业务单不做上线后复验，也不向 PM 追问版本时间', P)?.text, APP);
});

test('说反了、换了数字、多了条件的不算已有', () => {
  assert.equal(knownRule(DOC, 'App 业务单要做上线后复验', P), undefined);
  assert.equal(knownRule(DOC, '部署前先问我', P), undefined);
  assert.equal(knownRule(DOC, '同时等我拍板的最多 5 件', P), undefined);
  assert.equal(knownRule(DOC, 'App 业务单不用上线后复验，涉及支付退款时除外', P), undefined);
});

test('别的项目的、“关于你”的不告诉执行 AI', () => {
  assert.equal(knownRule(DOC, '截图都发手机版的', P), undefined);
  assert.equal(knownRule(DOC, '常在晚上看手机', P), undefined);
});

test('执行 AI 记：已有的排在原话核对前面；没有又对不上原话的是 RuleUnsaid', () => {
  const w = { project: '工单系统', by: 'worker' as const, day: '2026-12-24', userTyped: '看下进度' };
  const r = writeRule(DOC, { ...w, text: 'App 业务单不做上线后复验，也不向 PM 追问版本时间' });
  assert.ok(r.dup); assert.equal(r.saved, APP);
  assert.throws(() => writeRule(DOC, { ...w, text: '发版前都要录一段视频' }), RuleUnsaid);
  assert.throws(() => writeRule(DOC, { ...w, text: '长'.repeat(201) }), (e) => !(e instanceof RuleUnsaid));
});

test('原话核对：同一处连着的几句合起来看；执行 AI 编的对不上', () => {
  const said = [{ at: 1, where: 'Awen 聊天', text: '以后发版前都录一段视频给我看' }, { at: 2, where: 'Awen 聊天', text: '好的' }];
  assert.equal(unsaid('发版前都要录一段视频', said), undefined);
  assert.equal(unsaid('每次改完直接推到主分支', said), '每次改完直接推到主分支');
  assert.equal(unsaid('发版前先录一段视频给用户看，用户点头后才能发版', said), '用户点头后才能发版');
  assert.equal(unsaid('发版前先录一段视频给用户看，用户点头后才能发版', said, '# 通用\n- 用户点头后才发版\n'), undefined);
  assert.deepEqual(nearSaid('发版前都要录一段视频', said).map((x) => x.at), [1]);
  assert.match(checkAsk({ said: 'x', section: '通用' }, []), /没找到/);
});

test('等核对的不挤掉别的交办，自己满了就不收', () => {
  const add = (l: ReturnType<typeof todoAdd>, id: string, rule?: string) => todoAdd(l, { id, text: rule ? checkText({ said: rule, section: '通用' }) : id, at: 1, ...(rule ? { rule: { said: rule, section: '通用' } } : {}) });
  let l: ReturnType<typeof todoAdd> = [];
  for (let i = 0; i < TODO.max; i++) l = add(l, 'a' + i);
  for (let i = 0; i < TODO.max; i++) l = add(l, 'r' + i, '规矩' + i);
  assert.equal(l.length, TODO.max * 2);
  assert.equal(add(l, 'r9', '规矩九'), l);
  assert.deepEqual(add(l, 'a9').map((x) => x.id).sort(), ['a1', 'a2', 'a9', 'r0', 'r1', 'r2']);
});
