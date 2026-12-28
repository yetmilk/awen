// 设置 → 模型账号：在这台电脑上接入 OpenAI（见 shared/connect.ts）。relay 转来 openai_connect（手机上点的操作），
// 状态变了就上报 connect_state，并重新上报 providers（含型号列表）。
// 安全：API Key 是手机用这台电脑的公钥加密过的，这里解开、先测一遍再存（secrets.ts）；Key 不写日志、不回显，只报末 4 位。
import type { AgentToRelay } from '../../shared/protocol';
import { OPENAI_KEY_RE, type ConnectAction, type ConnectState } from '../../shared/connect';
import type { ModelList, ProviderId } from '../../shared/routing';
import type { AgentConfig } from './config';
import type { ClaudeAccounts } from './accounts';
import { chatgptLoggedIn, codexEnv, codexVersion, findCodex, installCodex, runCodex, startDeviceLogin, type DeviceLoginHandle } from './codex';
import { MODELS_REFRESH_MS, anthropicModels, claudeOauthToken, codexModels, openAiModels, subscriptionModels } from './models';
import { codexHome, openAiAuth } from './providers';
import { connectKeys, decryptFromPhone, deleteOpenAiKey, keyTail, writeOpenAiKey } from './secrets';
import { GEMINI_CODE_RE, type GeminiConnectState, type GeminiQuota } from '../../shared/gemini';
import { checkGeminiLogin, findGemini, geminiAccount, geminiLoggedIn, geminiLogout, geminiModels, geminiVersion, installGemini, setGeminiLoginCache, startGeminiLogin, type GeminiLoginHandle } from './gemini';
import { fetchGeminiQuota } from './geminiquota';
import { fetchCodexUsage } from './codexquota';
import { LOGIN_WATCH, codexMark, geminiMark, type LoginChange, type LoginTarget } from './loginwatch';
import type { PlanUsage } from '../../shared/protocol';

/** Gemini 额度多久查一次 */
export const GEMINI_QUOTA_MS = 10 * 60_000;

type Send = (msg: AgentToRelay) => void;

/** OpenAI 接口的报错换成手机上看得懂的话 */
export function keyError(message: string): string {
  if (/^401\b/.test(message) || /invalid.*api key|incorrect api key/i.test(message)) return 'Key 无效（401）：检查是不是复制全了，或者在 OpenAI 后台被删了';
  if (/insufficient_quota|exceeded your current quota|billing/i.test(message)) return '这个 Key 的账户没有余额（429）：先到 platform.openai.com 的 Billing 充值';
  if (/^429\b/.test(message)) return '请求太频繁（429），稍后再测';
  if (/^403\b/.test(message)) return '这个 Key 没有权限（403）：创建 Key 时权限选 All';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timeout|aborted|network/i.test(message)) return '这台电脑连不上 api.openai.com：可能要开代理';
  return message.slice(0, 200);
}

export class OpenAiConnect {
  state: ConnectState = { codex: { installed: false }, chatgpt: false };
  private login?: DeviceLoginHandle;
  private lists: Partial<Record<ProviderId, ModelList[]>> = {};
  private timer?: NodeJS.Timeout;
  private refreshing?: Promise<void>;
  private gemLogin?: GeminiLoginHandle;
  private gemQuota?: GeminiQuota;
  private quotaTimer?: NodeJS.Timeout;
  private quotaBusy?: Promise<void>;
  private oaUsage?: PlanUsage;
  private oaOwner?: string;
  private oaBusy?: Promise<void>;
  /** Codex / Gemini 最近一次发现凭据变了、而且登录着的时间（providers 上报用） */
  readonly loginAt: Partial<Record<ProviderId, number>> = {};
  private gemMisses = 0;
  /** 上次复查 Gemini 登录的结果。不用全局缓存比：重连、手动刷新会先把它更新掉 */
  private gemSeen?: { loggedIn: boolean; account?: string };

  constructor(
    private cfg: AgentConfig,
    private accounts: Pick<ClaudeAccounts, 'active'>,
    private send: Send,
    /** 型号列表 / 登录状态变了：重新上报 providers */
    private onProviders: () => void,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  /** 各家型号列表（providers 上报用） */
  models() {
    return this.lists;
  }

  /** Gemini 的额度（providers 上报用） */
  geminiQuota() {
    return this.gemQuota;
  }

  /** 重新查 Gemini 额度（Gemini 跑完一轮后也调） */
  refreshGeminiQuota(): Promise<void> {
    this.quotaBusy ??= (async () => {
      const c = findGemini(this.cfg);
      if (!c || !geminiLoggedIn()) {
        if (this.gemQuota) (this.gemQuota = undefined), this.onProviders();
        return;
      }
      this.gemQuota = await fetchGeminiQuota(c);
      this.onProviders();
    })().finally(() => (this.quotaBusy = undefined));
    return this.quotaBusy;
  }

  /** OpenAI（Codex，ChatGPT 订阅）的额度窗口（providers 上报用） */
  codexUsage() {
    try {
      return this.oaOwner && this.oaOwner === codexMark(codexHome(this.cfg)).who ? this.oaUsage : undefined;
    } catch { return undefined; }
  }

  /** 重新查 Codex 额度（只在 ChatGPT 账号登录时有；Codex 跑完一轮后也调） */
  refreshCodexUsage(): Promise<void> {
    this.oaBusy ??= (async () => {
      const c = findCodex(this.cfg);
      let owner: string | undefined;
      try { owner = codexMark(codexHome(this.cfg)).who; } catch { /* 登录文件正在更新 */ }
      const u = owner && c && !this.cfg.openai?.disabled && chatgptLoggedIn(codexHome(this.cfg), true) ? await fetchCodexUsage(c, codexEnv(this.cfg)).catch(() => undefined) : undefined;
      if (!u && !this.oaUsage) return;
      this.oaOwner = owner;
      this.oaUsage = u;
      this.onProviders();
    })().finally(() => (this.oaBusy = undefined));
    return this.oaBusy;
  }

  private gem(): GeminiConnectState {
    return this.state.gemini ?? { installed: false, loggedIn: false };
  }

  private setGem(patch: Partial<GeminiConnectState>) {
    this.set({ gemini: { ...this.gem(), ...patch } });
  }

  /** 连上 relay 后：报一次状态，刷新型号列表，之后每 6 小时刷新 */
  start() {
    void this.refreshState().then(() => this.publish());
    void this.refreshModels();
    clearInterval(this.timer);
    this.timer = setInterval(() => void this.refreshModels(), MODELS_REFRESH_MS);
    this.timer.unref?.();
    clearInterval(this.quotaTimer);
    void this.refreshCodexUsage();
    this.quotaTimer = setInterval(() => void (this.refreshGeminiQuota(), this.refreshCodexUsage()), GEMINI_QUOTA_MS);
    this.quotaTimer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    clearInterval(this.quotaTimer);
  }

  publish() {
    this.send({ t: 'connect_state', state: this.state });
  }

  private set(patch: Partial<ConnectState>) {
    this.state = { ...this.state, ...patch };
    this.publish();
  }

  async refreshState() {
    let pubKey: string | undefined;
    try {
      pubKey = connectKeys().publicKey;
    } catch {}
    const c = findCodex(this.cfg);
    const version = c ? await codexVersion(c, codexEnv(this.cfg)) : undefined;
    const o = openAiAuth(this.cfg);
    const g = this.cfg.gemini?.disabled ? undefined : findGemini(this.cfg);
    const gVersion = g ? await geminiVersion(g) : undefined;
    if (g) await checkGeminiLogin(g).catch(() => false);
    const account = g ? geminiAccount() : undefined;
    this.state = {
      ...this.state,
      gemini: this.cfg.gemini?.disabled ? undefined : { ...this.gem(), installed: !!g, ...(gVersion ? { version: gVersion } : {}), loggedIn: !!g && geminiLoggedIn(), account },
      ...(pubKey ? { pubKey } : {}),
      codex: { ...this.state.codex, installed: !!c, ...(version ? { version } : {}) },
      chatgpt: chatgptLoggedIn(codexHome(this.cfg)),
      apiKey: o.apiKey && o.keyFrom ? { tail: keyTail(o.apiKey), from: o.keyFrom } : undefined,
    };
  }

  /** 重新拿各家型号列表（并发调用合并成一次） */
  refreshModels(): Promise<void> {
    this.refreshing ??= (async () => {
      const lists: Partial<Record<ProviderId, ModelList[]>> = {};
      if (this.cfg.claude !== false) {
        const env = (this.accounts.active.id !== 'default' && this.accounts.active.env) || {};
        const apiKey = env.ANTHROPIC_API_KEY;
        const oauthToken = apiKey ? undefined : await claudeOauthToken(env.CLAUDE_CONFIG_DIR);
        lists.claude = [await anthropicModels({ apiKey, oauthToken }, this.fetchImpl)];
      }
      const o = openAiAuth(this.cfg);
      const oa: ModelList[] = [];
      if (o.apiKey) oa.push(await openAiModels(o.apiKey, this.fetchImpl));
      if (o.chatgpt) {
        const c = findCodex(this.cfg);
        oa.push(await subscriptionModels(codexHome(this.cfg), c ? await codexVersion(c, codexEnv(this.cfg)) : undefined, this.fetchImpl));
      }
      if (oa.length) lists.openai = oa;
      const g = this.cfg.gemini?.disabled ? undefined : findGemini(this.cfg);
      if (g && (await checkGeminiLogin(g).catch(() => false))) {
        lists.google = [await geminiModels(g)];
        this.gemQuota = await fetchGeminiQuota(g);
      } else this.gemQuota = undefined;
      this.lists = lists;
      this.gemSeen ??= { loggedIn: geminiLoggedIn(), account: geminiAccount() };
      this.onProviders();
    })().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  /** 要盯的 Codex / Gemini 登录（loginwatch.ts） */
  loginTargets(): LoginTarget[] {
    const out: LoginTarget[] = [];
    if (!this.cfg.openai?.disabled) out.push({ key: 'openai', mark: () => codexMark(codexHome(this.cfg)), check: (c) => this.recheckCodex(c) });
    if (!this.cfg.gemini?.disabled)
      out.push({ key: 'google', mark: () => geminiMark(), check: (c) => this.recheckGemini(c), every: () => (geminiLoggedIn() && !this.gemMisses ? LOGIN_WATCH.recheckMs : LOGIN_WATCH.downMs) });
    return out;
  }

  /** 正在拿的型号 / 额度可能还是旧登录的：等它完再拿一遍 */
  private async reload(provider: 'openai' | 'google' | 'claude') {
    if (provider === 'openai') this.oaUsage = undefined;
    if (provider === 'google') this.gemQuota = undefined;
    await Promise.all([this.refreshing, provider === 'openai' ? this.oaBusy : provider === 'google' ? this.quotaBusy : undefined].map((p) => p?.catch(() => {})));
    if (provider === 'openai') this.oaUsage = undefined;
    await Promise.all([this.refreshModels(), provider === 'openai' ? this.refreshCodexUsage() : undefined]);
  }

  /** 型号列表上次没拿到（多半是旧登录失效了） */
  private listBroken(provider: ProviderId) {
    return !!this.lists[provider]?.some((l) => l.error);
  }

  /** Claude 的登录查过了：状态变了、或者型号列表之前没拿到，就重新拿 */
  claudeLoginChecked(changed: boolean, credChanged: boolean) {
    if (!changed && !(credChanged && this.listBroken('claude'))) return;
    void this.reload('claude').catch(() => {});
  }

  /** Codex 的凭据变了：换号 / 登录 / 退出就全部重查；只是令牌变了（重新登录同一个号、自动续期）报一声就行 */
  private async recheckCodex(change?: LoginChange): Promise<boolean> {
    if (this.login) return false; // Awen 里的登录还没走完
    const on = chatgptLoggedIn(codexHome(this.cfg));
    if (on) this.loginAt.openai = Date.now();
    if (change === 'who') {
      console.log(`[connect] Codex 登录状态已自动刷新：${on ? '已登录' : '未登录'}`);
      await this.refreshState();
      const { test, login } = this.state;
      this.set({ test: test?.which === 'subscription' && !(on && test.ok) ? undefined : test, login: this.login ? login : undefined }); // 等的时候可能又点了登录
      this.onProviders(); // 登录状态先报，型号和额度拿到再补
      await this.reload('openai');
    } else {
      this.onProviders();
      if (this.listBroken('openai')) await this.reload('openai');
    }
    return true;
  }

  /** 复查 Gemini 登录：登录状态或账号变了就全部重查 */
  private async recheckGemini(change?: LoginChange): Promise<boolean> {
    if (this.gemLogin) return false;
    const cached = { loggedIn: geminiLoggedIn(), account: geminiAccount() };
    const was = this.gemSeen ?? cached;
    const on = await checkGeminiLogin(findGemini(this.cfg)).catch(() => false);
    // agy 偶尔超时也算“没登录”：凭据没变的话，连着两次才信
    if (cached.loggedIn && !on && !change && ++this.gemMisses < 2) {
      setGeminiLoginCache(cached);
      return true;
    }
    this.gemMisses = 0;
    const account = geminiAccount();
    const changed = was.loggedIn !== on || was.account !== account;
    this.gemSeen = { loggedIn: on, account };
    if (on && (changed || change)) this.loginAt.google = Date.now();
    if (changed) {
      console.log(`[connect] Gemini 登录状态已自动刷新：${on ? '已登录' : '未登录'}`);
      await this.refreshState();
      if (!this.gemLogin) this.setGem({ login: undefined });
      else this.publish();
      this.onProviders();
      await this.reload('google');
    } else if (on && change) {
      this.onProviders();
      // agy 没报是哪个账号时分不清换没换号：型号也重拿；报了就只补查额度
      if (!account || this.listBroken('google')) await this.reload('google');
      else await this.refreshGeminiQuota();
    }
    return true;
  }

  /** 手机上点的操作；返回给手机的结果（不含任何凭据） */
  async handle(action: ConnectAction, enc?: string): Promise<Record<string, unknown>> {
    switch (action) {
      case 'install_codex': {
        if (this.state.codex.installing) return { started: false, note: '正在装' };
        this.set({ codex: { ...this.state.codex, installing: true, error: undefined } });
        void installCodex()
          .then(async () => {
            await this.refreshState();
            this.set({ codex: { ...this.state.codex, installing: false } });
          })
          .catch((err) => this.set({ codex: { ...this.state.codex, installing: false, error: (err as Error).message } }));
        return { started: true };
      }
      case 'login_start': {
        const c = findCodex(this.cfg);
        if (!c) throw new Error('这台电脑还没装 Codex：先点“在电脑上安装 Codex”');
        if (this.login && this.state.login && ['starting', 'code'].includes(this.state.login.phase)) return { login: this.state.login };
        this.set({ login: { phase: 'starting' } });
        this.login = startDeviceLogin(
          c,
          codexEnv(this.cfg),
          ({ url, code, minutes }) => this.set({ login: { phase: 'code', url, code, expiresAt: Date.now() + (minutes ?? 15) * 60_000 } }),
          (err) => {
            this.login = undefined;
            if (err) return this.set({ login: { phase: 'failed', error: err } });
            this.set({ login: { phase: 'done' }, chatgpt: true });
            void this.handle('test_subscription').catch(() => {});
          },
        );
        return { started: true };
      }
      case 'login_cancel':
        this.login?.cancel();
        this.login = undefined;
        this.set({ login: undefined });
        return {};
      case 'logout': {
        const c = findCodex(this.cfg);
        if (c) await runCodex(c, ['logout'], codexEnv(this.cfg));
        this.set({ chatgpt: chatgptLoggedIn(codexHome(this.cfg)), login: undefined, test: undefined });
        void this.refreshModels();
        return {};
      }
      case 'set_key': {
        const key = decryptFromPhone(String(enc ?? '')).trim();
        if (!OPENAI_KEY_RE.test(key)) throw new Error('这不像 OpenAI 的 API Key（应以 sk- 开头）');
        this.set({ busy: '正在测试 Key…' });
        const list = await openAiModels(key, this.fetchImpl);
        if (list.error) {
          const msg = keyError(list.error.replace(/^拿型号列表失败：/, ''));
          this.set({ busy: undefined, test: { which: 'key', ok: false, at: Date.now(), message: msg } });
          throw new Error(`没保存：${msg}`);
        }
        writeOpenAiKey(key);
        console.log(`[connect] 已保存 OpenAI API Key …${keyTail(key)}`);
        const n = list.models.filter((m) => m.kind !== 'other').length;
        await this.refreshState();
        this.set({ busy: undefined, test: { which: 'key', ok: true, at: Date.now(), message: `连接正常，拿到 ${list.models.length} 个型号（能选的 ${n} 个）。注意：这一步查不出余额，没充值的 Key 干活时会报 429` } });
        await this.refreshModels();
        return { tail: keyTail(key), models: list.models.length };
      }
      case 'remove_key': {
        if (this.state.apiKey && this.state.apiKey.from !== 'secrets') throw new Error(`这个 Key 写在这台电脑的${this.state.apiKey.from === 'env' ? '环境变量 OPENAI_API_KEY' : ' config.json'}里，要在电脑上删`);
        deleteOpenAiKey();
        await this.refreshState();
        this.set({ test: undefined });
        await this.refreshModels();
        return {};
      }
      case 'test_key': {
        const o = openAiAuth(this.cfg);
        if (!o.apiKey) throw new Error('这台电脑还没有 API Key');
        this.set({ busy: '正在测试 Key…' });
        const list = await openAiModels(o.apiKey, this.fetchImpl);
        const ok = !list.error;
        this.set({ busy: undefined, test: { which: 'key', ok, at: Date.now(), message: ok ? `连接正常，拿到 ${list.models.length} 个型号` : keyError(list.error!.replace(/^拿型号列表失败：/, '')) } });
        if (ok) await this.refreshModels();
        return { ok };
      }
      case 'test_subscription': {
        const c = findCodex(this.cfg);
        if (!c) throw new Error('这台电脑还没装 Codex');
        this.set({ busy: '正在测试登录…' });
        const r = await runCodex(c, ['login', 'status'], codexEnv(this.cfg), 30_000);
        const ok = r.code === 0 && !/not logged in/i.test(r.out);
        const cached = codexModels(codexHome(this.cfg));
        this.set({
          busy: undefined,
          chatgpt: chatgptLoggedIn(codexHome(this.cfg)),
          test: {
            which: 'subscription',
            ok,
            at: Date.now(),
            message: ok ? `Codex 已登录${cached.models.length ? `，能用 ${cached.models.length} 个型号` : '（型号列表在第一次使用时生成）'}` : '没有登录或登录已失效：重新用设备码登录一次',
          },
        });
        await this.refreshModels();
        return { ok };
      }
      case 'refresh_models':
        await this.refreshState();
        this.publish();
        await this.refreshModels();
        return {};
      case 'gemini_install': {
        if (this.gem().installing) return { started: false, note: '正在装' };
        this.setGem({ installing: true, error: undefined });
        void installGemini()
          .then(async () => {
            await this.refreshState();
            this.setGem({ installing: false });
          })
          .catch((err) => this.setGem({ installing: false, error: (err as Error).message }));
        return { started: true };
      }
      case 'gemini_login_start': {
        const c = findGemini(this.cfg);
        if (!c) throw new Error('这台电脑还没装 Antigravity CLI：先点“在电脑上安装 Antigravity CLI”');
        const cur = this.gem().login;
        if (this.gemLogin && cur && ['starting', 'url', 'checking'].includes(cur.phase)) return { login: cur };
        this.setGem({ login: { phase: 'starting' } });
        this.gemLogin = startGeminiLogin(
          c,
          (url) => this.setGem({ login: { phase: 'url', url, expiresAt: Date.now() + 5 * 60_000 } }),
          (err) => {
            this.gemLogin = undefined;
            if (err) return this.setGem({ login: err === '已取消' ? undefined : { phase: 'failed', error: err } });
            console.log('[connect] Gemini 已登录');
            this.setGem({ login: { phase: 'done' }, loggedIn: true, account: geminiAccount() });
            void this.refreshModels();
          },
        );
        return { started: true };
      }
      case 'gemini_login_code': {
        const code = String(enc ?? '').trim();
        if (!GEMINI_CODE_RE.test(code)) throw new Error('这不像 Google 给的授权码：把登录完页面上显示的那串完整复制过来');
        if (!this.gemLogin || this.gem().login?.phase !== 'url') throw new Error('登录已经结束了：重新点“用 Google 账号登录”');
        this.setGem({ login: { ...this.gem().login!, phase: 'checking' } });
        this.gemLogin.submit(code);
        return {};
      }
      case 'gemini_login_cancel':
        this.gemLogin?.cancel();
        this.gemLogin = undefined;
        this.setGem({ login: undefined });
        return {};
      case 'gemini_logout':
        await geminiLogout(findGemini(this.cfg));
        this.setGem({ loggedIn: false, account: undefined, login: undefined });
        await this.refreshModels();
        return {};
      case 'gemini_refresh':
        await this.refreshState();
        this.publish();
        await this.refreshModels();
        return {};
    }
    throw new Error('不认识的操作');
  }
}
