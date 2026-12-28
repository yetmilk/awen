// 系统核对“要你验收”的依据：npx tsx --test src/acceptbasis.test.ts（在 relay 目录下）。使用示例验收条件
import assert from 'node:assert/strict';
import test from 'node:test';
import { asksToSee, decidedNeed, decidedRules, dropDecidedRules, isDecidedRule, generalFor, keywordAccept, ownSaid, verifyAccept, type AcceptSources } from './acceptbasis';
import { choices, defaults } from './rulelayers';

const GENERAL = ['通用：', '- 确定方案后执行到约定终点。',
  '- 调整目标或申请权限时再联系我。',
  '- 完成时附上测试结果。',
  '- 收尾前要不要我亲自看：规矩里写了、或者我在这个事项里说了才要；拿不准就不用。',
  '- MyGame 改了游戏内容或表现的事项要录验收视频给我确认；只拉代码等没改游戏画面的不用录。（12-20）',
  '- 新功能需求我说得笼统时，先说清你的理解或出稿，我确认了再动手。',
  '- 聊天只留咱俩日常对话、事项最终交差和只在聊天里才有的内容（如验收视频），一件事只发一条。',
  '- 事项 AI 找我的事，要你本人授权、动手、拍板、验收的才挂进“待你处理”。',
  '- 需要先出交互稿或方案的事：出稿、出方案只是中途让我确认，不单独算终点；我确认定稿后直接接着落正式版。',
  '- 事项已验收上线的，Awen 直接关掉，不用问我。',
  '- 完成后通知即可。'].join('\n');
const at = (own: string, said: string[] = [], project = ''): AcceptSources => ({ general: GENERAL, project, said, own: [own], others: ['errand', 'MyGame', 'proj'].filter(x => x !== own) });
const need = (basis: string) => ({ kind: 'check' as const, basis });

test('通用规矩里只有 MyGame 那条在要求你看，而且只管 MyGame', () => {
  for (const l of GENERAL.split(/[\n。；]/)) assert.equal(asksToSee(l), l.includes('录验收视频给我确认'), l);
  assert.equal(keywordAccept(at('errand')), undefined);
  assert.equal(keywordAccept(at('MyGame'))?.kind, 'video');
  assert.ok(!generalFor(GENERAL, ['errand'], ['MyGame']).includes('录验收视频'));
  assert.ok(generalFor('- MyGameX 要录视频', ['errand'], ['MyGame']), '名字只是另一个词的一部分不算点名');
  assert.ok(generalFor('- 改了 App 界面要录视频给我看', ['errand'], ['app']), '拿不准的留着');
});

test('线上那 7 次误弹的依据：都不算要你验收（#295 #308 #311×3 #318 #363）', () => {
  for (const b of ['把排查结论、改法方案和交互稿交出来让用户挑选定版',
    '先出多方案并排交互稿让他挑；做好后把交互稿作为可预览产物交回，等用户挑好方案再另行改代码上线。',
    '出改版交互稿给用户挑选；现在的文案都太死板了，希望页面展示尽量都展示我们的实际页面',
    '“出改版交互稿给用户挑选”；“等用户挑定宣传页方案后一起落地”',
    '出改版交互稿给用户挑选；改好后用同一个标题「Awen 宣传页改版（电脑端）」再交，就是新版本 v4',
    '等用户挑定方案后再动手改正式版；方便用户挑稿时一并拍板',
    '调整目标或申请权限时再联系我。'])
    // 就算这句真是你说的，也不是要验收
    assert.equal(verifyAccept(need(b), at('errand', [b])), undefined, b);
});

test('依据要能在规矩或你的话里找到：Awen 写的说明、别的项目的规矩不算', () => {
  assert.equal(verifyAccept(need('用户要亲自看视频验收'), at('errand', ['修一下漏洞'])), undefined);
  assert.equal(verifyAccept(need('MyGame 改了游戏内容或表现的事项要录验收视频给我确认'), at('errand')), undefined);
  assert.deepEqual(ownSaid(['用户在 Awen 聊天里先让 Awen 做了一次只读快速查询（在「Mac」上）…录视频给我看', '（Awen 回你交来的「x」）录视频给用户看', '做完给我看']), ['做完给我看']);
});

test('真要你看的照常弹：规矩原文、转述带引号、转述得不准、口语、亲口说自己试', () => {
  const rule = 'MyGame 改了游戏内容或表现的事项要录验收视频给我确认';
  assert.deepEqual(verifyAccept({ kind: 'video', basis: rule + '；只拉代码等没改游戏画面的不用录。' }, at('MyGame')), { kind: 'video', basis: rule });
  assert.equal(verifyAccept(need('规矩要求改表现的事项需用户确认'), at('MyGame'))?.basis, rule);
  assert.equal(verifyAccept(need('用户说“我直接验收去”，且规矩要求需用户确认'), at('errand', ['我直接验收去']))?.basis, '我直接验收去');
  for (const w of ['做完发个录屏我瞧瞧再算完', '能不能给我新开一个unity，让我玩一下，我看看最近的篝火改动啥的，我去体验一下', '不用录制了，合并推送，我自己试一下',
    '把现在的怪物拉一个列表出来，录一个视频吧，每个怪的全套动作展示一下', '做完照常交截图给我看。', '#1565 我来审', '上线前给我过一眼', '做好了我要亲眼看看效果', '我点头了再关', '不用再问我，做完录视频给我看', '做完先让我确认再上线', '做完先给我过目', '改了表现必须有验收视频', '录视频给我看，其他情况不用找我', '等我看过了再关', '等我确认了再结束', '交互稿出好了验收要我亲自看'])
    assert.ok(verifyAccept(need(w), at('errand', [w])), w);
});

test('你说了不用看、只是说到“看”：不算', () => {
  for (const w of ['这次验收不用给我看视频', '别等我确认，直接合', '我看应该是没支持 markdown 格式', '这个就不用再找我确认了', '帮我看看这个截图为什么报错', '我试了一下还是不行', '发的视频打不开']) assert.equal(verifyAccept(need(w), at('errand', [w])), undefined, w);
});

test('替你定的什么时候要你验收：只认那一条；有等你看的才留着，她引它、没有能判断的电脑时都算数', () => {
  const old = 'Awen 替我定的决定还不稳定时，我验收过才往下走或结项；定稳了结项时提一句替我定了什么就行。';
  assert.deepEqual(Object.entries({ ...defaults, ...choices }).filter(([, t]) => isDecidedRule(t)).map(([id]) => id), ['P10']);
  assert.ok(isDecidedRule(old));
  assert.equal(GENERAL.split('\n').some(isDecidedRule), false);
  const doc = GENERAL + '\n- ' + defaults.P10 + '\n- ' + old;
  assert.equal(dropDecidedRules(doc, true), GENERAL);
  assert.equal(dropDecidedRules(doc, false), GENERAL + '\n- ' + old, '他自己写的只要替他定过就留着照字面判断');
  assert.deepEqual(decidedRules(doc), { dflt: true, own: [old] });
  assert.ok(isDecidedRule('Awen 替我决定的事，我验收过再结项。') && isDecidedRule('替我拍板的事做完给我验收再关掉。'));
  assert.ok(!isDecidedRule('做完录视频给我验收再收尾，别替我定。') && !isDecidedRule('替我定的，录个视频给我验收再收尾'));
  const src = { ...at('errand'), general: doc };
  assert.equal(verifyAccept(need(defaults.P10.slice(0, 40)), src)?.basis, defaults.P10.split('；')[0]);
  assert.equal(verifyAccept(need(defaults.P10.slice(0, 40)), at('errand')), undefined, '拿掉以后引它不算');
  assert.equal(decidedNeed(doc)?.basis, defaults.P10.split('；')[0]);
  assert.equal(decidedNeed(GENERAL), undefined);
});
