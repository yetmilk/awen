// Awen 转话时看得到选项和事项现状；聊天里刚说过的可以回 {"skip":true}（12-18）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVoice, voiceInput } from './voice';

test('交给她的输入带选项和事项现状', () => {
  const j = JSON.parse(voiceInput({ news: { title: '帮「云主机」做个决定', detail: '要不要改 .bashrc？', options: ['改', '不改'] }, state: '在等你：要不要改', rules: '', chat: [] }));
  assert.deepEqual(j.news.options, ['改', '不改']);
  assert.equal(j.state, '在等你：要不要改');
});

test('她可以说刚说过了', () => {
  assert.deepEqual(parseVoice('{"skip":true}'), { skip: true });
  assert.deepEqual(parseVoice('{"title":"好了","text":""}'), { title: '好了', text: '' });
});
