import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { createFlay, Flay } from '../src/domain/flay';
import { HttpError } from '../src/middleware/error-handler';
import { createOpusPattern, moveCoverDirectory, moveFileToDirectory, renameFlay, renameFlayActress } from '../src/services/flay-file-handler';
import { findByField, findByQuery, parseFieldQuery } from '../src/services/flay-search';
import { getFlay, renameFlaySvc } from '../src/services/flay.service';
import { resolveFlayFile } from '../src/sources/flay-file-resolver';
import { FlayStore, getArchiveFlay, getArchiveFlayMap, getInstanceFlay, getInstanceFlayList, getInstanceFlayMap, loadFlaySource, moveArchiveToInstance } from '../src/sources/flay-source';

// 파일은 임시 폴더 안에서만 다룬다. config 경로(실제 데이터)를 쓰는 함수(loadAllFlaySources, reload*, deleteFile, toInstance 등)는 호출하지 않는다.

const NAME = '[Stu][ABC-10][Title][Kim,Lee][2020.01.02]';
let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'flay-test-'));
});

afterEach(() => {
  getInstanceFlayMap().clear();
  getArchiveFlayMap().clear();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** 임시 폴더에 파일을 만들고 경로를 반환한다 */
function write(relativePath: string, content = relativePath): string {
  const filePath = path.join(tmp, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  return filePath;
}

/** 파일 내용을 읽는다 */
function read(filePath: string): string {
  return fs.readFileSync(filePath, 'utf-8');
}

/** NAME 에 해당하는 테스트용 Flay 를 만든다 */
function newFlay(values: Partial<Flay> = {}): Flay {
  return { ...createFlay(), studio: 'Stu', opus: 'ABC-10', title: 'Title', actressList: ['Kim', 'Lee'], release: '2020.01.02', ...values };
}

/** HttpError 상태 코드를 확인하는 검증 함수 */
function hasStatus(status: number): (err: unknown) => boolean {
  return (err) => err instanceof HttpError && err.status === status;
}

// ── 파일 이동 ──

test('moveFileToDirectory: 대소문자만 다른 같은 폴더로 옮기면 원본이 남는다', async (t) => {
  const file = write('Abc/movie.mp4', 'only copy');
  if (!fs.existsSync(path.join(tmp, 'ABC'))) return t.skip('대소문자를 구분하는 파일 시스템');

  await moveFileToDirectory(file, path.join(tmp, 'ABC'));
  await moveFileToDirectory(file, path.join(tmp, 'Abc'));

  assert.equal(read(file), 'only copy');
});

test('moveFileToDirectory: 대상이 같거나 크면 소스를 지우고, 작으면 대상을 바꾼다', async () => {
  const small = write('a/x.mp4', '1');
  const big = write('b/x.mp4', '12345');
  await moveFileToDirectory(small, path.dirname(big));
  assert.equal(fs.existsSync(small), false);
  assert.equal(read(big), '12345');

  const bigger = write('c/x.mp4', '1234567890');
  await moveFileToDirectory(bigger, path.dirname(big));
  assert.equal(fs.existsSync(bigger), false);
  assert.equal(read(big), '1234567890');
});

test('Archive → Instance: 파일을 옮긴 뒤 두 맵과 경로가 새 위치를 가리킨다', async () => {
  const flay = newFlay({ archive: true });
  flay.files.cover = [write(`Archive/${NAME}.jpg`, 'cover')];
  getArchiveFlayMap().set(flay.opus, flay);
  const coverDir = path.join(tmp, 'Cover');

  await moveCoverDirectory(flay, coverDir);
  moveArchiveToInstance(flay.opus);

  assert.throws(() => getArchiveFlay(flay.opus), hasStatus(404));
  const moved = getInstanceFlay(flay.opus);
  assert.equal(moved.archive, false);
  assert.deepEqual(moved.files.cover, [path.join(coverDir, `${NAME}.jpg`)]);
  assert.equal(read(moved.files.cover[0]), 'cover');
  assert.equal(moved.length, 5);
});

test('Archive → Instance: 이미 있는 Instance Flay 의 영상 경로를 잃지 않는다', () => {
  const instance = newFlay();
  instance.files.movie = [write('Storage/a.mp4')];
  const archive = newFlay({ archive: true });
  archive.files.cover = [write('Cover/a.jpg')];
  getInstanceFlayMap().set(instance.opus, instance);
  getArchiveFlayMap().set(archive.opus, archive);

  moveArchiveToInstance('ABC-10');

  assert.equal(getInstanceFlay('ABC-10'), instance);
  assert.equal(instance.files.movie.length, 1);
  assert.deepEqual(instance.files.cover, archive.files.cover);
});

// ── 파일명 정규화 ──

test('resolveFlayFile: 정규화 대상 이름이 이미 있으면 덮어쓰지 않는다', () => {
  const dashed = write('[Stu][ABC-10][Title][Kim][2020-01-02].mp4', 'dashed');
  const dotted = write('[Stu][ABC-10][Title][Kim][2020.01.02].mp4', 'dotted');

  const result = resolveFlayFile(dashed);

  assert.equal(result.valid, true);
  assert.equal(result.filePath, dashed);
  assert.equal(read(dashed), 'dashed');
  assert.equal(read(dotted), 'dotted');
});

test('resolveFlayFile: 충돌이 없으면 정규화하고, 확장자 대소문자만 달라도 정규화한다', () => {
  const dashed = write('[Stu][ABC-10][Title][Kim][2020-01-02].mp4', 'dashed');
  assert.equal(path.basename(resolveFlayFile(dashed).filePath), '[Stu][ABC-10][Title][Kim][2020.01.02].mp4');

  resolveFlayFile(write(`${NAME}.MP4`));
  assert.ok(fs.readdirSync(tmp).includes(`${NAME}.mp4`));
});

test('resolveFlayFile: 여섯 번째 대괄호와 번호 꼬리표를 보존한다', () => {
  for (const tail of ['[1080p]', '[1080p][x265]', '1']) {
    const file = write(`${NAME}${tail}.mp4`);
    assert.equal(resolveFlayFile(file).filePath, file);
    assert.ok(fs.existsSync(file));
  }
});

// ── 이름 변경 ──

test('renameFlay: 번호 파일 11개가 이름순으로 들어와도 서로 덮지 않고 번호를 유지한다', () => {
  const flay = newFlay();
  flay.files.movie = Array.from({ length: 11 }, (_, i) => write(`${NAME}${i + 1}.mp4`, `part${i + 1}`)).sort();
  assert.equal(path.basename(flay.files.movie[1]), `${NAME}10.mp4`);

  renameFlay(flay, { title: 'New' });

  assert.equal(fs.readdirSync(tmp).length, 11);
  flay.files.movie.forEach((file, i) => {
    assert.equal(path.basename(file), `[Stu][ABC-10][New][Kim,Lee][2020.01.02]${i + 1}.mp4`);
    assert.equal(read(file), `part${i + 1}`);
  });
});

test('renameFlay: 앞 번호가 빠져 새 이름이 다른 파일과 겹쳐도 내용이 섞이지 않는다', () => {
  const flay = newFlay();
  // 1번이 지워지고 후보 파일이 더해진 상태 → 2번이 1번, 3번이 2번, 후보가 3번이 된다
  flay.files.movie = [write(`${NAME}2.mp4`, 'two'), write(`${NAME}3.mp4`, 'three'), write('abc-10.mp4', 'candidate')];

  renameFlay(flay);

  assert.deepEqual(flay.files.movie.map(read), ['two', 'three', 'candidate']);
  assert.deepEqual(
    fs.readdirSync(tmp).sort(),
    [1, 2, 3].map((n) => `${NAME}${n}.mp4`)
  );
});

test('renameFlay: 다른 파일과 충돌하면 409 로 거절하고 앞서 바꾼 이름과 객체를 되돌린다', () => {
  const flay = newFlay();
  flay.files.movie = [write(`${NAME}.mp4`, 'movie')];
  flay.files.cover = [write(`${NAME}.jpg`, 'cover')];
  const other = write('[Stu][ABC-10][New][Kim,Lee][2020.01.02].jpg', 'other');
  const before = structuredClone(flay);

  assert.throws(() => renameFlay(flay, { title: 'New' }), hasStatus(409));

  assert.deepEqual(flay, before);
  assert.deepEqual([flay.files.movie[0], flay.files.cover[0], other].map(read), ['movie', 'cover', 'other']);
  assert.equal(fs.readdirSync(tmp).length, 3);
});

test('renameFlay: 묶음 중 하나가 없어 실패하면 전부 되돌린다', () => {
  const flay = newFlay();
  flay.files.movie = [write(`${NAME}1.mp4`), write(`${NAME}2.mp4`)];
  flay.files.cover = [path.join(tmp, `${NAME}.jpg`)];
  const before = structuredClone(flay);

  assert.throws(() => renameFlay(flay, { title: 'New' }), /이름 변경 실패/);

  assert.deepEqual(flay, before);
  assert.deepEqual(fs.readdirSync(tmp).sort(), [`${NAME}1.mp4`, `${NAME}2.mp4`]);
});

test('renameFlayActress: 같은 배우 이름은 한 번만 들어간다', () => {
  const flay = newFlay();
  flay.files.movie = [write(`${NAME}.mp4`)];

  renameFlayActress(flay, ['Lee', 'Lee']);

  assert.deepEqual(flay.actressList, ['Lee']);
  assert.deepEqual(fs.readdirSync(tmp), ['[Stu][ABC-10][Title][Lee][2020.01.02].mp4']);
});

test('renameFlaySvc: 누락·타입 오류·금지 문자·경로 이탈은 400, 파일과 객체는 그대로다', () => {
  const flay = newFlay();
  flay.files.movie = [write(`${NAME}.mp4`)];
  getInstanceFlayMap().set(flay.opus, flay);
  const before = structuredClone(flay);
  const valid = { studio: 'S', opus: 'ABC-10', title: 'T', actressList: ['A'], release: '2021.01.01' };

  const invalids: Record<string, unknown>[] = [
    { opus: 'ABC-10' },
    { ...valid, opus: 'ABC-11' },
    { ...valid, studio: undefined },
    { ...valid, title: '  ' },
    { ...valid, release: 20210101 },
    { ...valid, actressList: 'A' },
    { ...valid, actressList: [1] },
    { ...valid, actressList: ['A/B'] },
    { ...valid, title: '\\..\\..\\x' },
    ...[...'\\/:*?"<>|'].map((char) => ({ ...valid, title: `a${char}b` })),
  ];
  for (const body of invalids) {
    assert.throws(() => renameFlaySvc('ABC-10', body as unknown as Flay), hasStatus(400), JSON.stringify(body));
  }
  assert.deepEqual(flay, before);
  assert.deepEqual(fs.readdirSync(tmp), [`${NAME}.mp4`]);

  renameFlaySvc('ABC-10', valid as Flay);
  assert.equal(flay.title, 'T');
  assert.deepEqual(fs.readdirSync(tmp), ['[S][ABC-10][T][A][2021.01.01].mp4']);
});

// ── 조회·검색 ──

test('createOpusPattern: 뒤에 숫자가 이어지는 다른 품번과는 일치하지 않는다', () => {
  const pattern = createOpusPattern('ABC-10');
  for (const name of ['abc-10.mp4', 'site@ABC-10-C.mp4', 'abc10.mp4', 'abc0010.smi', 'abc-100_abc-10.mp4']) assert.ok(pattern.test(name), name);
  for (const name of ['abc-100.mp4', 'abc100.mp4', 'abc00100.mp4', 'abc-1.mp4']) assert.ok(!pattern.test(name), name);
  assert.ok(!createOpusPattern('A.C-10').test('abc-10.mp4'));
});

test('getFlay: Instance 에 없으면 Archive 에서 찾고, 둘 다 없으면 404', () => {
  const archive = newFlay({ archive: true });
  getArchiveFlayMap().set(archive.opus, archive);
  assert.equal(getFlay('ABC-10'), archive);
  assert.throws(() => getFlay('NONE-1'), hasStatus(404));
});

test('flay-search: 필드 검색·검색어·정렬이 목록 종류와 무관하게 같다', () => {
  const video = (rank: number, tagId: number) => ({ ...createFlay().video, rank, play: rank, comment: `c${rank}`, tags: [{ id: tagId } as Flay['video']['tags'][number]] });
  const make = (archive: boolean) => [newFlay({ archive, opus: 'A-1', release: '2020.01.01', video: video(1, 7) }), newFlay({ archive, opus: 'A-2', release: '2021.01.01', video: video(2, 7) }), newFlay({ archive, opus: 'A-3', release: '2021.01.01', video: video(2, 8), studio: 'Other', actressList: ['Park'] })];
  const expected: [string, string, string[]][] = [
    ['studio', 'Stu', ['A-2', 'A-1']],
    ['title', 'itl', ['A-2', 'A-3', 'A-1']],
    ['ACTRESS', 'Park', ['A-3']],
    ['release', '2021', ['A-2', 'A-3']],
    ['rank', '2', ['A-2', 'A-3']],
    ['play', '1', ['A-1']],
    ['comment', 'c2', ['A-2', 'A-3']],
    ['tag', '7', ['A-2', 'A-1']],
  ];
  for (const archive of [false, true]) {
    const list = make(archive);
    for (const [field, value, opusList] of expected) {
      assert.deepEqual(
        findByField(list, field, value).map((f) => f.opus),
        opusList,
        `${field} archive=${archive}`
      );
    }
    assert.deepEqual(
      findByQuery(list, 'PARK').map((f) => f.opus),
      ['A-3']
    );
    assert.deepEqual(
      list.map((f) => f.opus),
      ['A-1', 'A-2', 'A-3']
    );
  }
  assert.throws(() => findByField([], 'nope', '1'), /알 수 없는 검색 필드/);
});

test('parseFieldQuery: 세 가지 형식과 예약어', () => {
  const expected = { field: 'actress', value: 'Kim' };
  assert.deepEqual(parseFieldQuery({ field: 'actress', value: 'Kim', count: 'true' }, ['count']), expected);
  assert.deepEqual(parseFieldQuery({ key: 'actress', value: 'Kim' }, []), expected);
  assert.deepEqual(parseFieldQuery({ count: 'true', actress: 'Kim' }, ['count']), expected);
  assert.equal(parseFieldQuery({ count: 'true' }, ['count']), null);
});

// ── 소스 적재 ──

test('loadFlaySource: 겹쳐 실행해도 파일이 두 배가 되지 않고, 적재 중에는 이전 맵이 보인다', async () => {
  write(`src/${NAME}.mp4`);
  write(`src/${NAME}.jpg`);
  const old = new Map([['OLD-1', newFlay({ opus: 'OLD-1' })]]);
  // 정보 소스(실제 JSON 파일)를 건드리지 않도록 Flay 생성 함수를 대신 넣는다
  const store: FlayStore = { label: 'Test', map: old, loading: null, createFlay: (result) => newFlay({ opus: result.opus }) };
  const paths = [path.join(tmp, 'src')];
  const seen: number[] = [];

  const first = loadFlaySource(store, paths, async () => void seen.push(store.map.size));
  const second = loadFlaySource(store, paths, async () => {});
  assert.equal(store.map, old);
  await Promise.all([first, second]);

  assert.deepEqual(seen, [1, 1]);
  assert.deepEqual([...store.map.keys()], ['ABC-10']);
  assert.equal(store.map.get('ABC-10')!.files.movie.length, 1);
  assert.equal(store.map.get('ABC-10')!.files.cover.length, 1);

  // 끝난 뒤 다시 실행하면 새로 읽는다
  write(`src/${NAME}.srt`);
  await loadFlaySource(store, paths, async () => {});
  assert.equal(store.map.get('ABC-10')!.files.subtitles.length, 1);
  assert.equal(getInstanceFlayList().length, 0);
});

test('loadFlaySource: 적재가 실패하면 이전 맵을 유지하고 다음 적재가 가능하다', async () => {
  write(`src/${NAME}.mp4`);
  const old = new Map<string, Flay>();
  const store: FlayStore = {
    label: 'Test',
    map: old,
    loading: null,
    createFlay: () => {
      throw new Error('적재 실패');
    },
  };
  const paths = [path.join(tmp, 'src')];

  await assert.rejects(
    loadFlaySource(store, paths, async () => {}),
    /적재 실패/
  );
  assert.equal(store.map, old);

  store.createFlay = (result) => newFlay({ opus: result.opus });
  await loadFlaySource(store, paths, async () => {});
  assert.equal(store.map.size, 1);
});
