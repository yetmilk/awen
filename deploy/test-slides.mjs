// Runs as the service user against staged code, with a disposable test file only.
import assert from 'node:assert/strict';
import { slides, slidePage } from './src/slides.ts';

let result;
const res = {
  writeHead(status) {
    assert.equal(status, 200);
  },
  end(data) {
    result = data;
  },
};
await slides(res, 'sample.pptx', process.stdin);
const { pages, token } = JSON.parse(result);
assert(pages > 0);
await slidePage(res, new URL('http://localhost/api/slide?page=1&ticket=' + token));
assert(Buffer.isBuffer(result) && result.readUInt16BE() === 0xffd8);
console.log('PPT 预览验证通过，页数', pages, '，首页 JPEG 字节数', result.length);
