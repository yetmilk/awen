import type { Delivery, VerifyResult } from '../../shared/protocol';

// 秘书可以拆分多件事，但不能从“不要部署”里截出“部署”作为执行依据。
export function routedWords(raw: string | undefined, part: string) {
  const full = raw?.trim();
  if (!full || !part) return '';
  if (full === part) return full;
  const at = full.indexOf(part);
  if (at < 0) return '';
  const boundary = /[。；;！!\n]/;
  if ((at && !boundary.test(full[at - 1])) ||
      (at + part.length < full.length && !boundary.test(full[at + part.length]))) return '';
  return part;
}

// “如果确认就直接修”包含执行指令。“能修吗”只询问能力，不据此发布。
export function repairOrder(words: string) {
  const s = words.trim().replace(/^#?\d+[，, ]+/, '').replace(/[。！!？?\s]+$/, '');
  const directive = s.replace(/^(?:如果|要是|若)?(?:能|可以|已经|已)?(?:确认|确定|定位|复现|查明|查清)(?:了|到)?(?:这个|是)?(?:问题|原因|故障|bug)?(?:的话|之后|以后|后|了)?[，, ]*/i, '');
  if (directive === s && /[？?]$/.test(words.trim())) return false;
  return /^(?:那|你|请|麻烦你|帮我|就)*(?:直接|马上|立刻)(?:把(?:这个)?问题)?(?:修复|修好|修掉|修了|修一下|修吧|改好|改掉|改了)(?:它|吧|了)?[，, ]*(?:行不行|可以吗|好不好|好吗|行吗|可不可以)?$/.test(directive);
}

// 条件成立要有这一轮的修复与测试证据。不能只凭 done、上一次只读排查或“尚未部署”放行。
export function repairProven(summary: string, tests = '') {
  const evidence = summary + ' ' + tests;
  if (/(?:^|\D)[1-9]\d*\s*(?:项|个|条|tests?)?\s*(?:失败|未通过|failed)|未全部通过|部分失败|not passed/i.test(evidence)) return false;
  if (/(?:未能|尚未|无法|不能|没有|没能|未)(?:确认|定位|复现|修复|修改|验证|测试)|(?:测试|检查|验证).{0,8}(?:未通过|没过|失败)|未运行|未执行测试|仅排查|只读排查/.test(evidence)) return false;
  return /已(?:经)?(?:完成)?(?:修复|修好|修正|修掉|解决)|修复完成/.test(summary) &&
    /(?:测试|验证|检查|回归|用例).{0,24}(?:通过|成功|全绿)|\d+\s*(?:项|个)?\s*通过|\bpassed\b/i.test(evidence);
}

// 只传用户原话。标题、秘书补充、项目记忆和工人的总结都不能决定上线范围。
export function agreement(prev: Delivery | undefined, words: string, awen: boolean): Delivery | undefined {
  const s = words.trim().replace(/^#\d+[，, ]*/, '').replace(/[。！!\s]+$/g, '')
    .replace(/[，, ]*(?:部署前|上线前)?(?:不用|不要|不需要|别)再?(?:问我|等我确认|向我确认)$/, '');
  if (/^(?:已|已经)?(?:上线|部署)(?:成功|完成|完了)$/.test(s)) return prev;
  const discuss = /只读|仅分析|仅讨论|不动代码|不要执行|只(?:讨论|聊|看|出方案|设计)|先(?:讨论|聊|看方案|出方案|给.{0,5}方案)|先别做|先不做|不要动代码|先不要做|暂时不做|先不动|先别动/.test(s);
  if (/只(?:在)?本地|仅本地|不要提交|不许提交|禁止提交|不推送|不要推送|不合并|不要合并/.test(s))
    return { phase: discuss ? 'plan' : 'local', noPublish: true };
  // 仅提合并请求也会撤销先前约定的自动发布；允许的分支操作另按实际权限核对。
  if (/(?:只|仅)(?:需要|要|需)?(?:提(?:交)?|发起|开|创建)\s*(?:合并请求|拉取请求|[mp]r\b)/i.test(s))
    return { phase: 'local', ...(prev?.noPublish ? { noPublish: true } : {}) };
  // 范围限制优先于同一句里的动作词，就算之前已经决定发布也可以收窄。
  if (/只(?:改代码|跑测试|做本地|提交|合并|推送)|(?:不要|不需要|不用|不准|禁止|暂缓|取消|别|先不|暂不|不)(?:再|自动|直接|做|去)?(?:上线|部署|发布|推送|合并|提交)|(?:部署|上线)前.{0,6}(?:问我|等我|确认)|等我确认|先问我|不(?:是|想|用|用再|打算|着急|允许|可以|必|同意).{0,4}(?:部署|上线)|没(?:说|让|同意).{0,6}(?:部署|上线)/.test(s))
    return { phase: discuss ? 'plan' : 'local', ...(discuss ? { release: false } : {}), ...(prev?.noPublish ? { noPublish: true } : {}) };
  if (discuss) {
    // 继续讨论不能把仅限本地的约定升级为发布；开做时仍沿用原限制。
    if (prev?.phase === 'local' || prev?.noPublish || prev?.phase === 'plan' && prev.release === false)
      return { phase: 'plan', release: false, ...(prev.noPublish ? { noPublish: true } : {}) };
    return { phase: 'plan', release: awen || /上线|部署/.test(s) || pendingDelivery(prev) || !!prev?.release };
  }
  if (prev?.phase === 'plan' && (!prev.release || prev.noPublish) && repairOrder(s))
    return prev.noPublish ? { phase: 'local', noPublish: true } : { phase: 'local' };
  if (awen && repairOrder(s) && prev?.phase !== 'local' && !pendingDelivery(prev))
    return { phase: 'repair' };
  // 提及动作、问进度、引用示例和有额外条件的操作都不能直接触发写入。
  if (/[?？“”「」"`]|只读|仅讨论|仅分析|举例|模拟|文案|脚本|流程|机制|文档|不动代码|不要执行|别动|怎么|是否|能不能|如何|如果|假如|要不要|可不可以|吗$|了吗|等我|等到|等通知|不要|先别|别急|暂时不|仅限|测试环境|预发|灰度|分支/.test(s)) return prev;
  const start = /^(?:好[的啊]?[,， ]*)?(?:就?按(?:照)?(?:这个|该|上面|刚才的|确认的|原|这套|定好[的]?|第?[一二三123AB])?(?:方案|思路|版)?[一二三123AB]?[,， ]*|就这[样么][,， ]*|方案(?:确定|确认|没问题|就这样)[了]?[，, ]*)?(?:你|直接|现在|可以|就|去|请)*(?:开做|开工|开干|开始(?:做|实施|实现|开发)?|动手|做|实施|实现|执行|改|来)(?:吧|了|起来|下去)?$/.test(s);
  const order = /^(?:请|直接)?部署上线吧?$/.test(s) || /(?:^|[，,。\s]|并|然后|之后|通过后|完成后|修好后|改好后|再|直接|做完|改完|做到|给我|帮我|请|你|需要|要)(?:直接|自动|继续|去|把它)?(?:部署|上线)(?:到线上|到生产环境|完成|成功|吧|并验证|验证|并核对|一下|完成并验证|成功并验证|完验证)?$/.test(s);
  if (prev?.phase === 'verified' && !/新增|修改|再改|修复|补充|再做|新需求/.test(s)) return prev;
  if (order || start && (prev?.phase === 'plan' && prev.release || awen && /方案/.test(s) && !prev)) {
    if (prev && pendingDelivery(prev)) return prev;
    return { phase: 'ready' };
  }
  if (start && prev?.phase === 'plan') return prev.noPublish ? { phase: 'local', noPublish: true } : { phase: 'local' };
  return prev;
}

export function pendingDelivery(d?: Delivery) {
  return !!d && d.phase !== 'verified' && d.phase !== 'plan' && d.phase !== 'local';
}

export function routineQuestion(text: string) {
  return /(?:要不要|是否|可以|需要|确认|同意|请问|等你|等您|要我|现在|继续).{0,22}(?:部署|上线|合并|推送|关闭|结项|验收)|(?:部署|上线|合并|关闭|结项)(?:吗|么|吧|[?？])/.test(text)
    && !/冲突|失败|锁|权限|密钥|风险|异常|强推|不一致|回滚|不干净|哪个|无法|缺少/.test(text);
}

export function deliveryNote(d?: Delivery) {
  if (!d) return '';
  if (d.phase === 'plan') return '尚在讨论方案。只分析和出方案，不实施产品改动，不提交或发布，等用户明确开做。';
  if (d.noPublish) return '仅按用户限定的本地范围处理，禁止自动提交、合并、推送或部署。';
  if (d.phase === 'local') return '用户限定范围，不要部署或自动扩展到上线。';
  if (d.phase === 'repair') return '用户要求确认问题后直接修复。只修已确认的问题，修复后在 done 里说明已修复的内容和测试结果，系统接着发布并核验。未确认或测试未通过时说明具体原因，不发布。';
  if (d.phase === 'verified') return '已核验上线，不重复部署。';
  return '本事项已约定做到部署成功并核验。仅本地完成不能结项，不重复询问是否上线或关闭。' +
    (d.phase === 'ready' ? '本地工作测试通过后由系统处理发布。' :
    '先核实远端和线上实际状态，禁止重复提交、推送或部署。阶段 ' + d.phase + '，目标 ' + (d.commit || '本会话提交')) +
    ' 如需等待，用 waiting_for 声明具体条件。';
}
