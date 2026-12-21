// npx tsx --test src/voice.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VOICE, applyVoice, parseVoice, voiceInput, voiceVerdict } from './voice';

test('她回的 JSON：对的用上，不对的退回模板', () => {
  assert.deepEqual(parseVoice('{"title":"#1630 好了","text":"卡在评审，跟下午 #1660 一个毛病"}'), { title: '#1630 好了', text: '卡在评审，跟下午 #1660 一个毛病' });
  assert.deepEqual(parseVoice('好的\n{"title":"好了"}'), { title: '好了', text: '' });
  assert.equal(parseVoice(''), undefined);
  assert.equal(parseVoice('没有 JSON'), undefined);
  assert.equal(parseVoice('{"title":""}'), undefined);
  // 标题长了截短（以前整段丢掉换回模板，12-19 #295）；正文 2000 字以内都用她的
  assert.equal((parseVoice(JSON.stringify({ title: 'x'.repeat(VOICE.titleMax + 1) })) as { title: string }).title.length, VOICE.titleMax);
  assert.equal((parseVoice(JSON.stringify({ title: '好了', text: 'y'.repeat(1500) })) as { text: string }).text.length, 1500);
  assert.equal(parseVoice(JSON.stringify({ title: '好了', text: 'y'.repeat(VOICE.textMax + 1) })), undefined);
  assert.match((voiceVerdict(JSON.stringify({ title: '好了', text: 'y'.repeat(VOICE.textMax + 1) })) as { why: string }).why, /正文太长/);
  assert.deepEqual(voiceVerdict(''), { why: '空回复' });
});

test('事项结果：完整汇报（full）交给她，不只给两句摘要', () => {
  const j = JSON.parse(voiceInput({ news: { title: '「X」做完了', detail: '两句', full: '完整汇报\n测试 16 项全过' }, rules: '', chat: [] }));
  assert.equal(j.news.full, '完整汇报\n测试 16 项全过');
  assert.equal(JSON.parse(voiceInput({ news: { title: 't', full: '  ' }, rules: '', chat: [] })).news.full, undefined);
});

test('换上她的话：按钮、卡片不动，keep 原样接在后面', () => {
  const body = { kind: 'sup_msg' as const, text: '「查日志」有结果了\n\n找到了\n\n建议下一步：…', title: '「查日志」有结果了', detail: '找到了\n\n建议下一步：…', taskCards: ['t1'], options: [{ label: '开事项去做：X' }] as any, alert: true, result: 't1' };
  const v = applyVoice(body, { title: '日志查到了', text: '是连接超时' }, ['建议下一步：…']);
  assert.equal(v.title, '日志查到了');
  assert.equal(v.text, '日志查到了\n\n是连接超时\n\n建议下一步：…');
  assert.deepEqual(v.taskCards, ['t1']);
  assert.equal(v.options, body.options);
  assert.equal(v.result, 't1');
  assert.equal(v.voiced, true);
  assert.equal(applyVoice(body, { title: '好了', text: '' }).text, '好了');
});

test('输入：原话、要保留的、规矩、最近聊天', () => {
  const j = JSON.parse(voiceInput({ news: { title: 'T', detail: 'D' }, keep: ['K'], task: '查日志', rules: 'R', chat: ['你：在吗'], ledger: ['L'] }));
  assert.deepEqual(j, { news: { title: 'T', detail: 'D' }, keep: ['K'], task: '查日志', ledger: ['L'], rules: 'R', chat: ['你：在吗'] });
});
