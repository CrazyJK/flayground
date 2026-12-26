import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { InfoSource } from '../src/sources/info-source';

interface Item {
  id: string;
  v: number;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flay-test-'));
const file = path.join(dir, 'item.json');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** 임시 파일에 연결된 소스를 만들고 로드한다 */
const open = () => {
  const source = new InfoSource<Item, string>(
    file,
    (i) => i.id,
    (id) => ({ id, v: 0 }),
    () => {}
  );
  source.load();
  return source;
};
const saved = () => fs.readFileSync(file, 'utf-8');
const json = (list: Item[]) => JSON.stringify(list, null, 2);

describe('InfoSource', () => {
  beforeEach(() =>
    fs.writeFileSync(
      file,
      json([
        { id: 'a', v: 1 },
        { id: 'b', v: 2 },
      ]),
      'utf-8'
    )
  );

  it('추가·수정·삭제 뒤 조회와 저장 내용이 맞고 임시 파일이 남지 않는다', () => {
    const source = open();
    source.create({ id: 'c', v: 3 });
    source.getOrNew('d');
    source.update({ id: 'b', v: 20 });
    source.delete('a');

    const expected = [
      { id: 'b', v: 20 },
      { id: 'c', v: 3 },
      { id: 'd', v: 0 },
    ];
    assert.equal(source.find('a'), null);
    assert.equal(source.get('b').v, 20);
    assert.equal(source.get('b'), source.getList()[0]);
    assert.equal(source.contains('d'), true);
    assert.equal(saved(), json(expected));
    assert.deepEqual(fs.readdirSync(dir), ['item.json']);
  });

  it('중복 키는 앞의 아이템이 조회되고, 지우면 다음 아이템이 조회된다', () => {
    fs.writeFileSync(
      file,
      json([
        { id: 'a', v: 1 },
        { id: 'a', v: 2 },
      ]),
      'utf-8'
    );
    const source = open();
    assert.equal(source.get('a').v, 1);
    source.delete('a');
    assert.equal(source.get('a').v, 2);
  });

  it('리로드하면 인덱스도 파일 내용을 따른다', () => {
    const source = open();
    fs.writeFileSync(file, json([{ id: 'z', v: 9 }]), 'utf-8');
    source.load();
    assert.equal(source.find('a'), null);
    assert.equal(source.get('z').v, 9);
    fs.rmSync(file);
    source.load();
    assert.equal(source.find('z'), null);
  });

  it('못 찾으면 404, 중복 생성은 409', () => {
    const source = open();
    assert.throws(() => source.get('x'), { name: 'HttpError', status: 404 });
    assert.throws(() => source.update({ id: 'x', v: 0 }), { status: 404 });
    assert.throws(() => source.delete('x'), { status: 404 });
    assert.throws(() => source.create({ id: 'a', v: 0 }), { status: 409 });
  });
});
