// 公开仓导出 / 同步的测试：node --test scripts/oss-lib.test.mjs
// 前半是 oss-lib.mjs 的纯函数；后半在临时目录里建一个“私有仓”和一个本地裸仓库当“公开仓”，真跑 oss-sync.mjs（不连 GitHub）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isPrivatePath, unknownRootEntries, parseSanitizeMap, sanitizeText, scanText, parseNameStatus, suspiciousNewFiles,
  trailers, findSyncPoint, parseLog, buildCommitMessage, releaseNoteItems, checkReleaseConfig, exportTree, dedupeHints,
} from './oss-lib.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

test('私有文件和目录：内部记录、聊天记录、内部文档都不公开', () => {
  for (const p of ['CLAUDE.md', 'takeover-notes.md', 'REQUIREMENTS.md', 'deploy/instance.env', 'deploy/oss-sanitize.tsv', 'chats/abc/1.json', 'chats', 'out/a.png', '.claude/settings.json', 'docs/ux-review.md', 'docs/proposals/x/README.md']) {
    assert.equal(isPrivatePath(p), true, p);
  }
  for (const p of ['README.md', 'docs/self-hosting.md', 'relay/src/server.ts', 'deploy/deploy.sh', 'scripts/oss-sync.mjs']) {
    assert.equal(isPrivatePath(p), false, p);
  }
});

test('根目录白名单：新冒出来的文件 / 目录要先归类', () => {
  assert.deepEqual(unknownRootEntries(['README.md', 'relay', 'CLAUDE.md', 'chats', 'out', 'handover-notes.md', 'tmp']), ['handover-notes.md', 'tmp']);
});

test('替换表：长的先换、不分大小写、保持大小写形态', () => {
  const map = parseSanitizeMap('# 注释\nsecret.example.org\tawen.example.com\nsecret\tPLACE\nMyRealGame\tMyGame\n');
  assert.equal(map[0][0], 'secret.example.org');
  assert.equal(sanitizeText('连 secret.example.org 和 secret', map), '连 awen.example.com 和 place');
  assert.equal(sanitizeText('myrealgame MYREALGAME MyRealGame', map), 'mygame MYGAME MyGame');
});

test('扫描：替换表真实值、密钥、本机路径', () => {
  const map = parseSanitizeMap('realhost.io\texample.com\n');
  const r = scanText('relay/src/a.ts', [
    'const u = "https://REALHOST.io/x"',
    'const k = "sk-ant-abcdefghijklmnopqrstuvwxyz"',
    'const p = "/Users/zhangsan/project"',
    'const e = "/Users/alice/project"',
    'const ip = "192.168.31.5"',
    'const doc = "-----BEGIN PRIVATE KEY-----\\nMIGT…\\n-----END PRIVATE KEY-----"',
  ].join('\n'), { map });
  assert.equal(r.leaks.length, 2);
  assert.match(r.leaks[0], /a\.ts:1 .*替换表/);
  assert.match(r.leaks[1], /a\.ts:2 .*Anthropic/);
  assert.deepEqual(r.hints.map((h) => h.value), ['/Users/zhangsan', '192.168.31.5']);
  // 真的 PEM：头单独一行，或者后面跟着长 base64
  assert.equal(scanText('x.pem', '-----BEGIN PRIVATE KEY-----\nMIIE').leaks.length, 1);
  assert.equal(scanText('a.json', `"key":"-----BEGIN PRIVATE KEY-----\\n${'A'.repeat(64)}"`).leaks.length, 1);
  // 测试文件里的假密钥 / 假路径不算，但替换表真实值照样拦
  const t = scanText('relay/test/e2e-x.mjs', 'sk-ant-abcdefghijklmnopqrstuvwxyz /Users/zhangsan realhost.io', { map });
  assert.equal(t.leaks.length, 1);
  assert.equal(t.hints.length, 0);
  // 额外拦截词（本机家目录）
  assert.equal(scanText('a.md', '在 /Users/me2/x 下', { block: ['/Users/me2'] }).leaks.length, 1);
});

test('提示去重：同一个值只报一次、记次数', () => {
  const d = dedupeHints([{ kind: '内网地址', value: '10.0.0.1', at: 'a:1' }, { kind: '内网地址', value: '10.0.0.1', at: 'b:2' }]);
  assert.equal(d.length, 1);
  assert.equal(d[0].count, 2);
  assert.equal(d[0].at, 'a:1');
});

test('差异解析和可疑新文件', () => {
  const d = parseNameStatus('A\tnew.md\nM\trelay/a.ts\nD\told.ts\nR087\tx.mjs\ty.mjs\nT\tlink\n');
  assert.deepEqual(d, { added: ['new.md'], modified: ['relay/a.ts', 'link'], deleted: ['old.ts'], renamed: [['x.mjs', 'y.mjs']] });
  assert.deepEqual(suspiciousNewFiles(['handover-notes.md', 'relay/src/release-notes/2026-12-21-x.json', 'relay/src/a.ts', 'site/incident-1216.md']), ['handover-notes.md', 'site/incident-1216.md']);
});

test('同步位点：取 main 上最近一次带 Private-Commit 的提交，之后的算外来提交', () => {
  const log = `aaa\x00修个错字\n\x1e\nbbb\x00同步 Awen v2026.12.21.3\n\nPrivate-Commit: 1234567890abcdef\nAwen-Version: 2026.12.21.3\n\x1e\nccc\x00同步 更早的\n\nPrivate-Commit: 0000000\n\x1e`;
  const sp = findSyncPoint(parseLog(log));
  assert.equal(sp.publicSha, 'bbb');
  assert.equal(sp.privateCommit, '1234567890abcdef');
  assert.equal(sp.version, '2026.12.21.3');
  assert.deepEqual(sp.foreign.map((e) => e.sha), ['aaa']);
  const none = findSyncPoint(parseLog(`x\x00a\x1ey\x00b\x1e`));
  assert.equal(none.privateCommit, '');
  assert.equal(none.foreign.length, 2);
});

test('同步位点：merge 方式合并的合并提交算同步点本身，不算外来提交', () => {
  const log = `zzz\x00mmm\x00人家的修改\n\x1emmm\x00base sss\x00Merge pull request #3 from yetmilk/sync/x\n\x1esss\x00base\x00同步\n\nPrivate-Commit: abc\n\x1ebase\x00\x00首次\n\x1e`;
  const sp = findSyncPoint(parseLog(log));
  assert.equal(sp.publicSha, 'mmm');
  assert.equal(sp.privateCommit, 'abc');
  assert.deepEqual(sp.foreign.map((e) => e.sha), ['zzz']);
});

test('提交说明：带更新说明和位点尾注，尾注能读回来', () => {
  const notes = releaseNoteItems([
    '{ "group": "少打扰你", "items": ["A"] }',
    '{ "group": "少打扰你", "items": ["B", ""] }',
    '{ "items": ["C"] }',
    '坏的 json',
  ]);
  assert.deepEqual(notes, [{ group: '少打扰你', items: ['A', 'B'] }, { group: '其他', items: ['C'] }]);
  const msg = buildCommitMessage({ commit: 'abcdef1234567890', version: '2026.12.21.3', commitCount: 5, since: '1111111222', notes });
  assert.match(msg.split('\n')[0], /^同步 Awen v2026\.12\.21\.3（私有仓 abcdef1，5 个提交）$/);
  assert.match(msg, /- 少打扰你：B/);
  assert.deepEqual(trailers(msg), { 'Private-Commit': 'abcdef1234567890', 'Awen-Version': '2026.12.21.3' });
  const plain = buildCommitMessage({ commit: 'abcdef1234567890', date: '2026-12-21' });
  assert.match(plain, /^同步 Awen 2026-12-21（私有仓 abcdef1）/);
  assert.equal(trailers(plain)['Awen-Version'], undefined);
});

test('发版配置：缺服务器地址算错误，缺安卓签名只警告', () => {
  assert.deepEqual(checkReleaseConfig(['AWEN_SERVER_URL'], ['ANDROID_KEYSTORE_B64', 'ANDROID_SIGNING_PROPERTIES']), { errors: [], warnings: [] });
  const c = checkReleaseConfig([], ['ANDROID_KEYSTORE_B64']);
  assert.equal(c.errors.length, 1);
  assert.match(c.errors[0], /AWEN_SERVER_URL/);
  assert.match(c.warnings[0], /ANDROID_SIGNING_PROPERTIES/);
});

// ---------- 用临时仓库真跑 ----------
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function write(root, files) {
  for (const [f, c] of Object.entries(files)) {
    const p = path.join(root, f);
    if (c == null) { fs.rmSync(p, { force: true }); continue; }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, c);
  }
}
function commitAll(root, msg) {
  g(root, 'add', '-A');
  g(root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg);
  return g(root, 'rev-parse', 'HEAD');
}
/** 临时私有仓：带上要测的脚本和一份替换表 */
function makePrivate(tmp) {
  const root = path.join(tmp, 'private');
  fs.mkdirSync(root);
  g(root, 'init', '-q', '-b', 'main');
  write(root, {
    'scripts/oss-lib.mjs': fs.readFileSync(path.join(HERE, 'oss-lib.mjs'), 'utf8'),
    'scripts/oss-sync.mjs': fs.readFileSync(path.join(HERE, 'oss-sync.mjs'), 'utf8'),
    'deploy/oss-sanitize.tsv': 'real-server.internal\tawen.example.com\n',
    'deploy/instance.env': 'DEPLOY_HOST=root@real-server.internal\n',
    'CLAUDE.md': '内部规则\n',
    'takeover-notes.md': '换机记录\n',
    'chats/1.json': '{}\n',
    'docs/self-hosting.md': '自建说明\n',
    'docs/internal-review.md': '内部复盘\n',
    'README.md': '服务器 https://real-server.internal/\n',
    'relay/src/a.ts': 'export const a = 1;\n',
    'relay/src/old.ts': 'export const old = 1;\n',
  });
  return root;
}

test('exportTree：删私有文件、替换、扫描通过；根目录多出不认识的文件会报出来', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oss-lib-test-'));
  try {
    const root = makePrivate(tmp);
    commitAll(root, 'base');
    const dest = path.join(tmp, 'out');
    const r = exportTree({ root, dest, block: [] });
    assert.deepEqual(r.files, ['README.md', 'docs/self-hosting.md', 'relay/src/a.ts', 'relay/src/old.ts', 'scripts/oss-lib.mjs', 'scripts/oss-sync.mjs']);
    for (const p of ['CLAUDE.md', 'takeover-notes.md', 'chats/1.json', 'docs/internal-review.md', 'deploy/instance.env', 'deploy/oss-sanitize.tsv']) assert.ok(r.removed.includes(p), p);
    assert.equal(fs.existsSync(path.join(dest, 'chats')), false);
    assert.equal(fs.readFileSync(path.join(dest, 'README.md'), 'utf8'), '服务器 https://awen.example.com/\n');
    assert.deepEqual(r.leaks, []);
    assert.deepEqual(r.unknownRoot, []);

    write(root, { 'handover-notes.md': '新的内部记录\n' });
    commitAll(root, 'oops');
    const r2 = exportTree({ root, dest: path.join(tmp, 'out2'), block: [] });
    assert.deepEqual(r2.unknownRoot, ['handover-notes.md']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('oss-sync：dry-run 列出差异不留痕迹；真同步推分支、带位点；合并后 --status 算落后数、--release 打标签', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oss-sync-test-'));
  try {
    const priv = makePrivate(tmp);
    const c1 = commitAll(priv, 'base');
    // 公开仓：c1 的导出，作为“上次同步”
    const bare = path.join(tmp, 'public.git');
    g(tmp, 'init', '-q', '--bare', '-b', 'main', bare);
    const seed = path.join(tmp, 'seed');
    exportTree({ root: priv, dest: seed, block: [] });
    g(seed, 'init', '-q', '-b', 'main');
    g(seed, 'add', '-A');
    g(seed, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', `首次\n\nPrivate-Commit: ${c1}\n`);
    g(seed, 'push', '-q', bare, 'main');

    // 私有仓新改动：加、改、删各一个，加一条更新公告
    write(priv, {
      'relay/src/b.ts': 'export const b = "real-server.internal";\n',
      'relay/src/a.ts': 'export const a = 2;\n',
      'relay/src/old.ts': null,
      'relay/src/release-notes/2026-12-21-x.json': '{ "group": "其他", "items": ["新功能 X"] }\n',
    });
    const c2 = commitAll(priv, 'feat');
    const env = { ...process.env, OSS_REPO: 'test/awen', OSS_REMOTE_URL: bare, OSS_CLONE: path.join(tmp, 'clone'), OSS_NO_GH: '1', HOME: tmp };
    const sync = (...a) => spawnSync('node', ['scripts/oss-sync.mjs', ...a], { cwd: priv, env, encoding: 'utf8' });

    const dry = sync('--dry-run', '--version', '2026.12.21.5');
    assert.equal(dry.status, 0, dry.stderr + dry.stdout);
    assert.match(dry.stdout, /新增 2、修改 1、删除 1 个文件/);
    assert.match(dry.stdout, /私有仓这之后有 1 个提交/);
    assert.match(dry.stdout, /- 其他：新功能 X/);
    assert.match(dry.stdout, new RegExp(`Private-Commit: ${c2}`));
    assert.match(dry.stdout, /--dry-run：没有提交、推送，也没开 PR/);
    assert.doesNotMatch(dry.stdout, /real-server\.internal/);
    assert.equal(g(bare, 'branch', '--list', 'sync/*'), '', 'dry-run 不推分支');
    assert.equal(g(path.join(tmp, 'clone'), 'worktree', 'list').split('\n').length, 1, '临时工作树清掉了');

    const st0 = sync('--status', '--brief');
    assert.match(st0.stdout, new RegExp(`同步到私有仓 ${c1.slice(0, 7)}，落后私有仓 main 1 个提交`));

    const real = sync('--version', '2026.12.21.5');
    assert.equal(real.status, 0, real.stderr + real.stdout);
    const branch = g(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/sync/');
    assert.match(branch, /^sync\/\d{8}-[0-9a-f]{7}$/);
    const msg = g(bare, 'log', '-1', '--format=%B', branch);
    assert.match(msg, new RegExp(`Private-Commit: ${c2}`));
    assert.match(msg, /Awen-Version: 2026\.12\.21\.5/);
    assert.equal(g(bare, 'show', `${branch}:relay/src/b.ts`), 'export const b = "awen.example.com";');
    assert.equal(spawnSync('git', ['cat-file', '-e', `${branch}:relay/src/old.ts`], { cwd: bare }).status !== 0, true, '删掉的文件公开仓也删');
    assert.equal(g(bare, 'rev-list', '--count', `main..${branch}`), '1', '在公开仓现有历史上加一个提交');

    // 没合并前打标签：位点还是旧的、没版本号 → 失败
    const early = sync('--release');
    assert.notEqual(early.status, 0);

    // 模拟 PR 合并（快进），再看状态、打标签
    g(bare, 'update-ref', 'refs/heads/main', g(bare, 'rev-parse', branch));
    const st1 = sync('--status', '--brief');
    assert.match(st1.stdout, /版本 2026\.12\.21\.5.*和私有仓 main 一样新/);
    const rel = sync('--release');
    assert.equal(rel.status, 0, rel.stderr + rel.stdout);
    assert.equal(g(bare, 'rev-parse', 'v2026.12.21.5^{commit}'), g(bare, 'rev-parse', 'main'));
    const again = sync('--release');
    assert.match(again.stdout, /已经有标签 v2026\.12\.21\.5.*不用再打/);

    // 拿比上次同步还旧的提交同步：拒绝（会把公开仓倒回去）
    const back = sync('--dry-run', '--ref', c1);
    assert.equal(back.status, 1);
    assert.match(back.stderr, /还旧.*倒回去/);

    // 再同步一次：没有新改动
    const none = sync('--dry-run');
    assert.match(none.stdout, /公开仓已经和这个提交一样，不用同步/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('oss-sync：导出里有泄露就不同步', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oss-sync-leak-'));
  try {
    const priv = makePrivate(tmp);
    write(priv, { 'relay/src/k.ts': 'const k = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";\n' });
    commitAll(priv, 'leak');
    const bare = path.join(tmp, 'public.git');
    g(tmp, 'init', '-q', '--bare', '-b', 'main', bare);
    const seed = path.join(tmp, 'seed');
    fs.mkdirSync(seed);
    g(seed, 'init', '-q', '-b', 'main');
    write(seed, { 'README.md': 'x\n' });
    commitAll(seed, 'init');
    g(seed, 'push', '-q', bare, 'main');
    const r = spawnSync('node', ['scripts/oss-sync.mjs', '--dry-run'], { cwd: priv, encoding: 'utf8', env: { ...process.env, OSS_REMOTE_URL: bare, OSS_CLONE: path.join(tmp, 'clone'), OSS_NO_GH: '1', HOME: tmp } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /relay\/src\/k\.ts:1 .*GitHub token/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
