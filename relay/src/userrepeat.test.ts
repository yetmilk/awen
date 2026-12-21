// 用户在秘书聊天里重复交代：只比亲口说的字（附件路径不算）、秘书输入里的提示。npx tsx --test src/userrepeat.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionEvent } from '../../shared/protocol';
import { findUserRepeat, repeatHint, spokenText } from './userrepeat';
import { newMessagesSection } from './secretary';

const H = 3600_000;
const T0 = 1_000 * H;
const user = (seq: number, ts: number, text: string, extra: Record<string, unknown> = {}) => ({ seq, ts, kind: 'user', text, ...extra }) as unknown as Extract<SessionEvent, { kind: 'user' }>;
const sup = (seq: number, ts: number, text: string) => ({ seq, ts, kind: 'sup_msg', text }) as unknown as SessionEvent;
const img = (p: string) => `\n\n📎 附件：\n- 图片 \`${p}\``;

test('去掉附件段和附件行，只留亲口说的字', () => {
  assert.equal(spokenText('出现了两个刷新' + img('/Users/x/errand/agent/.local/uploads/2026-12-13/114936-image.jpg')), '出现了两个刷新');
  assert.equal(spokenText('看这个\n- 视频 `D:\\a\\b.mp4`（时长 3 秒）'), '看这个');
  assert.equal(spokenText(img('/a/b.jpg')), '');
  assert.equal(spokenText('普通的话'), '普通的话');
});

test('线上的两次误报：两条不同的短反馈各带一张截图，不算重复交代', () => {
  const mac = (n: string) => img(`/Users/alice/errand/agent/.local/uploads/2026-12-13/${n}-image.jpg`);
  assert.equal(findUserRepeat('出现了两个刷新' + mac('114936'), [{ at: T0, text: '这个icon有问题' + mac('113223') }], T0 + H), undefined);
  const win = (n: string) => img(`D:\\work\\app\\agent\\.local\\uploads\\2026-12-12\\${n}.jpg`);
  assert.equal(
    findUserRepeat('为什么我打开一个11点才开始加载中，包括我点开一个具体功能也是显示一直在加载中。' + win('183940-1000044548'), [{ at: T0, text: '我觉得这个页面设计不太好' + win('181807-1000044547') }], T0 + H),
    undefined,
  );
  // 只发了图（没说话）的也不比
  assert.equal(findUserRepeat(win('1'), [{ at: T0, text: win('2') }], T0 + H), undefined);
});

test('真的又说了一遍（带不带图都一样）：认得出；超过时间窗口的不算', () => {
  const earlier = [{ at: T0, text: '事项页一直显示正在加载，点进去也加载不出来' + img('/a/1.jpg') }];
  assert.equal(findUserRepeat('事项页一直显示正在加载，点进去也还是加载不出来', earlier, T0 + H)?.at, T0);
  assert.equal(findUserRepeat('事项页一直显示正在加载，点进去也还是加载不出来', earlier, T0 + 48 * H), undefined);
});

test('Awen 输入：重复的那条后面带上次的原话和 Awen 那次的回复，要求先查上次办到哪、不另开事项', () => {
  const chat: SessionEvent[] = [
    user(1, T0, '事项页一直显示正在加载，点进去也加载不出来'),
    sup(2, T0 + 1000, '开了事项「修事项页加载」去查'),
    user(3, T0 + H, '别的事'),
    user(4, T0 + 2 * H, '事项页一直显示正在加载，点进去也还是加载不出来' + img('/a/2.jpg')),
  ];
  const h = repeatHint(chat, chat[3] as Extract<SessionEvent, { kind: 'user' }>, 'Asia/Taipei');
  assert.match(h, /像是在重复/);
  assert.match(h, /开了事项「修事项页加载」去查/);
  assert.match(h, /read_task/);
  assert.match(h, /不要另开重复的事项/);
  const s = newMessagesSection([chat[3]], { tz: 'Asia/Taipei', chat });
  assert.ok(s.includes('像是在重复'));
  // 不像的不标；系统转来的 / 分享进来的不标
  assert.equal(repeatHint(chat, chat[2] as Extract<SessionEvent, { kind: 'user' }>, 'Asia/Taipei'), '');
  assert.equal(repeatHint(chat, user(5, T0 + 3 * H, chat[3].kind === 'user' ? chat[3].text : '', { source: 'share' }), 'Asia/Taipei'), '');
  // 那次之后秘书没回
  const chat2: SessionEvent[] = [user(1, T0, '事项页一直显示正在加载，点进去也加载不出来'), user(2, T0 + H, '事项页一直显示正在加载，点进去也还是加载不出来')];
  assert.match(repeatHint(chat2, chat2[1] as Extract<SessionEvent, { kind: 'user' }>, 'Asia/Taipei'), /那次之后你没有回复/);
});
