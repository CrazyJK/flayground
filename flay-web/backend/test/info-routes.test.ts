import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { createVideo } from '../src/domain/video';
import historyRouter from '../src/routes/history.routes';
import { findLatestByOpusPrefix } from '../src/routes/studio.routes';
import videoRouter from '../src/routes/video.routes';
import { removeTag } from '../src/services/video-info.service';
import { historyRepository } from '../src/sources/history-repository';
import { InfoSource } from '../src/sources/info-source';
import { videoInfoSource } from '../src/sources/info-sources';
import { callRoute } from './route-handler';

process.env.TZ = 'Asia/Seoul';

// 실제 info JSON 은 로드하지 않으며, 저장이 호출되면 실패시킨다
mock.method(videoInfoSource, 'save', () => {
  throw new Error('실제 video.json 저장 금지');
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flay-test-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('태그 삭제', () => {
  it('한 번만 저장하고 lastAccess 를 바꾸지 않는다', () => {
    const tag = { id: 1, name: 't', group: '', description: '', lastModified: -1 };
    const source = new InfoSource(
      path.join(dir, 'video.json'),
      (v) => v.opus,
      createVideo,
      () => {}
    );
    for (const opus of ['A-1', 'A-2', 'A-3']) {
      const video = source.getOrNew(opus);
      video.lastAccess = 100;
      video.tags = opus === 'A-3' ? [] : [tag, { ...tag, id: 2 }];
    }
    const save = mock.method(source, 'save');

    removeTag(tag, source);
    assert.equal(save.mock.callCount(), 1);
    assert.deepEqual(
      source.getList().map((v) => [v.lastAccess, v.tags.map((t) => t.id)]),
      [
        [100, [2]],
        [100, [2]],
        [100, []],
      ]
    );

    removeTag(tag, source);
    assert.equal(save.mock.callCount(), 1);
  });
});

describe('rank·comment 검증', () => {
  const put = (route: string, body: object) => () => callRoute(videoRouter, 'put', `/info/videos/:opus/${route}`, { params: { opus: 'NONE-1' }, body });

  it('잘못된 값은 400', () => {
    for (const rank of [undefined, null, '3', 1.5, -2, 6, {}]) {
      assert.throws(put('rank', { rank }), { status: 400 });
    }
    for (const comment of [undefined, 1, null]) {
      assert.throws(put('comment', { comment }), { status: 400 });
    }
  });

  it('알맞은 값은 검증을 통과해 Video 조회(404)까지 간다', () => {
    for (const rank of [-1, 0, 5]) {
      assert.throws(put('rank', { rank }), { status: 404 });
    }
    assert.throws(put('comment', { comment: '' }), { status: 404 });
  });
});

describe('스튜디오 품번 접두 일치', () => {
  const flay = (opus: string, lastModified: number) => ({ opus, lastModified }) as never;
  const flays = [flay('AB-001', 1), flay('AB-002', 2), flay('CAB-001', 3), flay('ABC-001', 4)];

  it('접두어가 정확히 같은 것 중 최신을 고른다', () => {
    assert.equal(findLatestByOpusPrefix(flays, 'AB-123')?.opus, 'AB-002');
    assert.equal(findLatestByOpusPrefix(flays, 'B-1'), undefined);
    assert.equal(findLatestByOpusPrefix(flays, 'AB'), undefined);
  });
});

describe('History days', () => {
  it('기준일을 로컬 시각으로 계산한다', () => {
    // KST 12-26 01:00 (UTC 로는 12-25)
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T01:00:00+09:00') });
    const row = (date: string) => ({ date, opus: 'A-1', action: 'PLAY', desc: '' });
    historyRepository.list().push(row('2026-12-24 23:00:00'), row('2026-12-25 00:00:00'), row('2026-12-26 00:30:00'));

    const { body } = callRoute(historyRouter, 'get', '/info/histories', { query: { action: 'PLAY', days: '1' } });
    mock.timers.reset();

    assert.deepEqual(
      (body as { date: string }[]).map((h) => h.date),
      ['2026-12-26 00:30:00', '2026-12-25 00:00:00']
    );
  });
});
