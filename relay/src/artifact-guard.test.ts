// 交互稿查看器的保底：保底脚本注入位置、看稿链接稳定（缓存用得上）、gzip、打不开时的提示页
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { ARTIFACT_LIMITS, artifactUrl, guardAt, sendArtifactError, sendArtifactPage, verifyArtifact, withBridge } from './artifacts';

test('保底脚本放在稿子自己的脚本之前：<head> 开头 / <html> 后 / doctype 后 / 最前', () => {
  const at = (s: string) => s.slice(0, guardAt(s));
  assert.equal(at('<!DOCTYPE html>\n<html lang="zh">\n<head>\n<meta charset="utf-8">'), '<!DOCTYPE html>\n<html lang="zh">\n<head>');
  assert.equal(at('<!doctype html><html><body><script>x()</script>'), '<!doctype html><html>');
  assert.equal(at('<!doctype html><canvas></canvas><script>1</script>'), '<!doctype html>');
  assert.equal(at('<header>标题</header><script>1</script>'), '', '<header> 不是 <head>');
  assert.equal(at('<script>var s="<head>"</script>'), '', '脚本里的字符串不算');
  assert.equal(at('<HEAD data-x="1"><title>t</title>'), '<HEAD data-x="1">');
});

test('注入后：doctype 还在最前（不进怪异模式），原文字节不变，中文不乱', () => {
  const src = '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>火炮</title></head><body><canvas></canvas><script>requestAnimationFrame(f)</script></body></html>';
  const out = withBridge(Buffer.from(src)).toString('utf8');
  assert.ok(out.startsWith('<!DOCTYPE html>\n<html><head><script data-errand="guard">'));
  assert.ok(out.indexOf('data-errand="guard"') < out.indexOf('requestAnimationFrame(f)'), '保底在稿子脚本之前');
  assert.ok(out.indexOf('data-errand="bridge"') > out.indexOf('requestAnimationFrame(f)'), '点选脚本在最后');
  const back = out.replace(/<script data-errand="guard">[\s\S]*?<\/script>/, '').replace(/\n<script data-errand="bridge">[\s\S]*?<\/script>\n/, '');
  assert.equal(back, src);
  assert.ok(!/<\/script/i.test(out.slice(out.indexOf('data-errand="guard"'), out.indexOf('</script>', out.indexOf('data-errand="guard"')))), '保底脚本里没有提前结束的 </script>');
});

test('看稿链接：几个小时内同一版拿到的链接一样（浏览器缓存才用得上），至少 24 小时有效', () => {
  const r = { acc: 'u', id: 'abcdefgh12' };
  const t0 = Date.UTC(2026, 11, 8, 1, 0, 0);
  const a = artifactUrl('k'.repeat(32), r, 1, t0);
  assert.equal(artifactUrl('k'.repeat(32), r, 1, t0 + 3600_000), a, '一小时后再取还是同一个链接');
  assert.notEqual(artifactUrl('k'.repeat(32), r, 1, t0 + ARTIFACT_LIMITS.linkStepMs), a, '换一段时间换新链接');
  for (const now of [t0, t0 + 3600_000, t0 + ARTIFACT_LIMITS.linkStepMs - 1]) {
    const sig = new URL(artifactUrl('k'.repeat(32), r, 1, now), 'http://x').searchParams.get('s')!;
    assert.ok(verifyArtifact('k'.repeat(32), r, 1, sig, now + ARTIFACT_LIMITS.linkMs - 1), '拿到后 24 小时内都有效');
  }
});

async function serve(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const srv = http.createServer(handler);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const get = (headers: Record<string, string>) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/', headers }, (res) => {
        const c: Buffer[] = [];
        res.on('data', (d) => c.push(d));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(c) }));
      }).on('error', reject);
    });
  return { get, close: () => srv.close() };
}

test('发稿子页面：浏览器收 gzip 就压缩；带沙箱 CSP、缓存一天', async () => {
  const html = Buffer.from('<!doctype html><title>稿</title>' + '<p>重复的内容</p>'.repeat(2000));
  const s = await serve((req, res) => sendArtifactPage(req, res, html, 'id/1/page', "sandbox allow-scripts"));
  try {
    const gz = await s.get({ 'accept-encoding': 'gzip, deflate, br' });
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.ok(gz.body.length < html.length / 5, `压缩后 ${gz.body.length} 字节`);
    assert.deepEqual(zlib.gunzipSync(gz.body), html);
    assert.match(String(gz.headers['cache-control']), /max-age=86400/);
    assert.equal(gz.headers['content-security-policy'], 'sandbox allow-scripts');
    const plain = await s.get({});
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.deepEqual(plain.body, html);
  } finally {
    s.close();
  }
});

test('链接过期 / 清理了：iframe 里是一句人话并告诉预览器（不是一行 JSON）；程序取的照旧 JSON', async () => {
  const s = await serve((req, res) => sendArtifactError(req, res, 403, '链接无效或已过期，请点「重新加载」', "sandbox allow-scripts"));
  try {
    const page = await s.get({ accept: 'text/html,application/xhtml+xml' });
    assert.equal(page.status, 403);
    assert.match(String(page.headers['content-type']), /text\/html/);
    const body = page.body.toString();
    assert.ok(body.includes('链接无效或已过期') && body.includes("t:'error'") && body.includes("kind:'load'"));
    assert.equal(page.headers['content-security-policy'], 'sandbox allow-scripts');
    const api = await s.get({ accept: '*/*' });
    assert.deepEqual(JSON.parse(api.body.toString()), { error: '链接无效或已过期，请点「重新加载」' });
  } finally {
    s.close();
  }
});
