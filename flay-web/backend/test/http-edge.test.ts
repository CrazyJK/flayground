import { Request, Response } from 'express';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { after, describe, it } from 'node:test';
import { config } from '../src/config';
import { isAllowedOrigin } from '../src/middleware/cors-origin';
import { errorHandler, HttpError } from '../src/middleware/error-handler';
import { todayisId } from '../src/routes/todayis.routes';
import { buildCurlArgs, fetchPageHtml } from '../src/services/crawling.service';
import { parseRange, pipeFile, sendFileWithRange } from '../src/services/stream-file';
import { imageSource, parseImageIdx } from '../src/sources/image-source';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flay-test-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** 상태 코드·헤더·본문을 모으는 가짜 응답 */
class FakeResponse extends Writable {
  status = 0;
  headers: Record<string, unknown> = {};
  chunks: Buffer[] = [];
  writeHead(status: number, headers: Record<string, unknown>) {
    this.status = status;
    this.headers = headers;
    return this;
  }
  _write(chunk: Buffer, _encoding: string, callback: () => void) {
    this.chunks.push(chunk);
    callback();
  }
}

describe('parseRange', () => {
  it('헤더가 없거나 형식이 잘못되면 무시한다', () => {
    for (const header of [undefined, 'items=0-1', 'bytes=abc', 'bytes=-', 'bytes=5-2']) assert.equal(parseRange(header, 10), null, String(header));
  });
  it('정상·접미·끝 초과 범위', () => {
    assert.deepEqual(parseRange('bytes=2-5', 10), { start: 2, end: 5 });
    assert.deepEqual(parseRange('bytes=2-', 10), { start: 2, end: 9 });
    assert.deepEqual(parseRange('bytes=-3', 10), { start: 7, end: 9 });
    assert.deepEqual(parseRange('bytes=-500', 10), { start: 0, end: 9 });
    assert.deepEqual(parseRange('bytes=0-999999999', 10), { start: 0, end: 9 });
  });
  it('파일 밖 범위는 unsatisfiable', () => {
    assert.equal(parseRange('bytes=10-', 10), 'unsatisfiable');
    assert.equal(parseRange('bytes=-0', 10), 'unsatisfiable');
    assert.equal(parseRange('bytes=0-', 0), 'unsatisfiable');
  });
});

describe('sendFileWithRange', () => {
  const file = path.join(tmp, 'movie.bin');
  fs.writeFileSync(file, '0123456789');

  /** 임시 파일을 요청하고 응답이 끝날 때까지 기다린다 */
  async function send(range?: string): Promise<FakeResponse> {
    const res = new FakeResponse();
    const done = new Promise((resolve) => res.on('finish', resolve));
    sendFileWithRange({ headers: { range } } as Request, res as unknown as Response, file, 'video/mp4');
    await done;
    return res;
  }

  it('Range 가 없으면 200 전체', async () => {
    const res = await send();
    assert.equal(res.status, 200);
    assert.deepEqual(res.headers, { 'Content-Length': 10, 'Content-Type': 'video/mp4' });
    assert.equal(Buffer.concat(res.chunks).toString(), '0123456789');
  });
  it('범위 요청은 206 과 해당 바이트', async () => {
    const res = await send('bytes=2-5');
    assert.equal(res.status, 206);
    assert.deepEqual(res.headers, { 'Content-Range': 'bytes 2-5/10', 'Accept-Ranges': 'bytes', 'Content-Length': 4, 'Content-Type': 'video/mp4' });
    assert.equal(Buffer.concat(res.chunks).toString(), '2345');
  });
  it('범위 밖은 416', async () => {
    const res = await send('bytes=20-');
    assert.equal(res.status, 416);
    assert.deepEqual(res.headers, { 'Content-Range': 'bytes */10' });
  });
  it('파일 열기에 실패해도 예외 없이 응답을 정리한다', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    const res = new FakeResponse();
    const closed = new Promise((resolve) => res.on('close', resolve));
    pipeFile(res as unknown as Response, path.join(tmp, 'missing.bin'));
    await closed;
    assert.equal(res.destroyed, true);
    assert.match(String(log.mock.calls[0]?.arguments[0]), /ENOENT/);
  });
});

describe('crawling 주소 검사', () => {
  it('http(s) 주소는 인자 하나로 넘긴다', () => {
    const url = 'https://example.com/jav/?order=new&type=jav&page=1';
    assert.deepEqual(buildCurlArgs(url), ['-s', '--compressed', '--', url]);
    const injected = 'http://example.com/x" & calc & "';
    assert.deepEqual(buildCurlArgs(injected), ['-s', '--compressed', '--', injected]);
  });
  it('http(s) 가 아니면 거절한다', async () => {
    for (const url of ['file:///C:/Windows/win.ini', 'x" & calc & "', '-o out', 'ftp://example.com']) assert.equal(buildCurlArgs(url), null, url);
    await assert.rejects(fetchPageHtml('file:///C:/Windows/win.ini'));
  });
});

describe('이미지 번호', () => {
  it('숫자로만 된 문자열만 번호가 된다', () => {
    assert.equal(parseImageIdx('12'), 12);
    for (const text of ['abc', '1abc', '-1', '1.5', ' ', '0x10']) assert.ok(Number.isNaN(parseImageIdx(text)), text);
  });
  it('NaN·음수·범위 밖 번호는 목록을 건드리지 않는다', () => {
    const dir = path.join(tmp, 'images');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'a.jpg'), 'a');
    fs.writeFileSync(path.join(dir, 'b.jpg'), 'b');
    config.flay.imagePaths = [dir];
    imageSource.load();

    for (const idx of [NaN, -1, 2, 0.5]) {
      assert.throws(() => imageSource.get(idx), String(idx));
      assert.throws(() => imageSource.deleteByIdx(idx), String(idx));
    }
    assert.equal(imageSource.size(), 2);
    assert.equal(fs.readdirSync(dir).length, 2);
  });
});

describe('todayisId', () => {
  it('같은 경로는 같은 값, 다른 경로는 다른 값', () => {
    assert.equal(todayisId('J:/a.mp4'), todayisId('J:/a.mp4'));
    assert.notEqual(todayisId('J:/a.mp4'), todayisId('J:/b.mp4'));
    assert.match(todayisId('J:/a.mp4'), /^[0-9a-f]{32}$/);
  });
});

describe('errorHandler', () => {
  /** 오류를 처리하고 응답 상태·본문을 돌려준다 */
  function handle(err: Error, originalUrl = '/api/v1/x') {
    const result = { status: 0, body: undefined as unknown };
    const res = {
      status(code: number) {
        result.status = code;
        return this;
      },
      json(body: unknown) {
        result.body = body;
      },
      sendFile(file: string) {
        result.body = file;
      },
    };
    const req = { method: 'GET', path: originalUrl, originalUrl, accepts: () => 'html' };
    errorHandler(err, req as unknown as Request, res as unknown as Response, () => {});
    return result;
  }

  it('HttpError·status·statusCode 의 상태 코드를 쓴다', (t) => {
    t.mock.method(console, 'error', () => {});
    assert.equal(handle(new HttpError(409, 'dup')).status, 409);
    assert.equal(handle(Object.assign(new Error('bad json'), { status: 400 })).status, 400);
    assert.equal(handle(Object.assign(new Error('too large'), { statusCode: 413 })).status, 413);
    assert.equal(handle(Object.assign(new Error('odd'), { status: 'x' })).status, 500);
    assert.equal(handle(new Error('boom')).status, 500);
  });
  it('/api 경로는 HTML 을 수락해도 JSON', (t) => {
    t.mock.method(console, 'error', () => {});
    const { body } = handle(new HttpError(404, 'Not Found'));
    assert.deepEqual(Object.keys(body as object), ['status', 'message', 'path', 'timestamp']);
  });
});

describe('isAllowedOrigin', () => {
  it('허용 목록만 통과한다', () => {
    for (const origin of [undefined, 'https://flay.kamoru.jk', 'https://ai.kamoru.jk:3000', 'http://localhost:8080', 'http://127.0.0.1:3000']) assert.equal(isAllowedOrigin(origin), true, String(origin));
    for (const origin of ['null', 'https://evil.com', 'https://evilkamoru.jk', 'https://kamoru.jk.evil.com', 'http://localhost.evil.com']) assert.equal(isAllowedOrigin(origin), false, origin);
  });
});
