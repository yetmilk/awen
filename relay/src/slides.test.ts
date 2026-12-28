import { test, after } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { presentation, slidePage, slides } from './slides';
import { mediaType } from '../../shared/media';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'slides-test-'));
const previous = process.env.DATA_DIR;
process.env.DATA_DIR = data;
after(() => {
  if (previous === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previous;
  fs.rmSync(data, { recursive: true, force: true });
});

function capture() {
  const result = { status: 0, body: '' };
  const response = {
    writeHead(status: number) {
      result.status = status;
    },
    end(body: string) {
      result.body = body;
    },
  } as unknown as ServerResponse;
  return { response, result };
}

test('电脑和服务端识别大小写混排的 PPT，排除双后缀', () => {
  for (const name of ['deck.PpT', '演示.PPTX']) {
    assert.ok(presentation(name));
    assert.ok(mediaType(name));
  }
  assert.ok(!presentation('deck.pptx.html'));
});

test('无效的逐页链接不允许读取文件', async () => {
  const { response, result } = capture();
  await slidePage(response, new URL('http://localhost/api/slide?ticket=unknown&page=1'));
  assert.equal(result.status, 403);
});

test('冷启动恢复页数和页图，按修改时间淘汰超限缓存并清掉中断的转换', async () => {
  const cache = path.join(data, 'slides-cache');
  const job = path.join(cache, 'job-abandoned');
  fs.mkdirSync(job, { recursive: true });
  const bytes = Buffer.from('504b03040000abcd', 'hex');
  const key = createHash('sha256').update(bytes).digest('hex');
  const old = path.join(cache, key + '-2.jpg');
  fs.writeFileSync(old, '');
  fs.truncateSync(old, 256 * 1024 * 1024);
  fs.utimesSync(old, 1, 1);
  fs.writeFileSync(path.join(cache, key + '-2.pdf'), 'cached');
  fs.writeFileSync(path.join(cache, key + '-1.jpg'), 'first');
  const { response, result } = capture();
  await slides(response, 'deck.pptx', (async function* () { yield bytes; })());
  const { pages, hit, token } = JSON.parse(result.body);
  assert.equal(hit, true);
  assert.equal(pages, 2);
  assert(!fs.existsSync(old) && !fs.existsSync(job));
  await slidePage(response, new URL('http://localhost/api/slide?page=1&ticket=' + token));
  assert.equal(result.body.toString(), 'first');
});

test('缺少转换器和损坏文件都给出下载提示', async () => {
  const original = process.env.PATH;
  try {
    process.env.PATH = '/nonexistent';
    for (const bytes of [Buffer.from('text'), Buffer.from('504b03040000', 'hex')]) {
      const { response, result } = capture();
      await slides(
        response,
        '演示.pptx',
        (async function* () {
          yield bytes;
        })(),
      );
      assert.equal(result.status, 503);
      assert.match(JSON.parse(result.body).error, /下载原文件/);
    }
  } finally {
    process.env.PATH = original;
  }
});
