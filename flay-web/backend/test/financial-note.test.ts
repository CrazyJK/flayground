import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import router from '../src/routes/financial-note.routes';
import { financialNoteRepository as repo } from '../src/sources/financial-note-repository';
import { callRoute } from './route-handler';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flay-test-'));
repo.init(path.join(dir, 'financial-note.db'));
after(() => {
  repo.getDb().close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const entry = { accountId: 1, name: '예금', amount: 100, instName: '가은행', instType: 'bank' as const };

describe('스냅샷 저장', () => {
  beforeEach(() => repo.reset());

  it('중간에 실패하면 기존 항목이 남는다', () => {
    repo.saveSnapshot('2026-01-01', [entry]);
    assert.throws(() => repo.saveSnapshot('2026-01-01', [{ ...entry, amount: 200 }, {} as never]));
    assert.deepEqual(repo.getSnapshot('2026-01-01')?.entries, [entry]);
  });

  it('새 날짜에서 실패하면 빈 스냅샷도 남지 않는다', () => {
    assert.throws(() => repo.saveSnapshot('2026-01-02', [{} as never]));
    assert.equal(repo.getSnapshot('2026-01-02'), null);
  });

  it('필수 필드가 잘못된 항목은 400 이고 기존 항목이 남는다', () => {
    repo.saveSnapshot('2026-01-01', [entry]);
    for (const bad of [{}, null, { ...entry, amount: '1' }, { ...entry, instType: 'etc' }, { ...entry, accountId: 1.5 }]) {
      assert.throws(() => callRoute(router, 'post', '/financial-note/snapshots', { body: { date: '2026-01-01', entries: [entry, bad] } }), { status: 400 });
    }
    assert.deepEqual(repo.getSnapshot('2026-01-01')?.entries, [entry]);
  });
});

describe('스냅샷 CSV 가져오기', () => {
  beforeEach(() => repo.reset());

  /** CSV 를 가져오고 해당 날짜의 [기관명, 계좌 id, 금액] 목록을 돌려준다 */
  const importCsv = (csv: string) => {
    callRoute(router, 'post', '/financial-note/import/snapshots', { body: { csv } });
    return repo.getSnapshot('2026-01-01')?.entries.map((e) => [e.instName, e.accountId, e.amount]);
  };

  it('이름이 같은 계좌를 1행 기관명(걸침 포함)으로 구분한다', () => {
    const a = repo.addInstitution('가은행', 'bank');
    const b = repo.addInstitution('나증권', 'stock');
    const a1 = repo.addAccount(a.id, '예금');
    const a2 = repo.addAccount(a.id, '적금');
    const b1 = repo.addAccount(b.id, '적금');
    const b2 = repo.addAccount(b.id, '예금');
    const entries = importCsv(',가은행,,나증권,\nDate,예금,적금,적금,예금\n2026-01-01,1,2,3,"4,000"');
    assert.deepEqual(entries, [
      ['가은행', a1.id, 1],
      ['가은행', a2.id, 2],
      ['나증권', b1.id, 3],
      ['나증권', b2.id, 4000],
    ]);
  });

  it('기관명이 맞지 않으면 이름이 하나뿐인 계좌만 짝짓는다', () => {
    const a = repo.addInstitution('가은행', 'bank');
    const b = repo.addInstitution('나증권', 'stock');
    const only = repo.addAccount(a.id, '청약');
    repo.addAccount(a.id, '예금');
    repo.addAccount(b.id, '예금');
    assert.deepEqual(importCsv(',,\nDate,청약,예금\n2026-01-01,1,2'), [['가은행', only.id, 1]]);
  });
});
