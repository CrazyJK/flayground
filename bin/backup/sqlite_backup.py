# SQLite 온라인 백업 헬퍼: 서비스가 떠 있어도(WAL) 일관된 사본을 뜬다.
# 사용: python bin/backup/sqlite_backup.py <원본.db> <사본.db>
# VACUUM INTO 라서 백업과 동시에 컴팩션도 된다(사본에는 WAL/공백 페이지 없음).
import sys
import sqlite3
from contextlib import closing
from pathlib import Path


def backup(src: Path, dst: Path) -> None:
    """src 의 사본 dst 를 만든다. src 가 없으면 sqlite3.OperationalError — 그냥 열면 빈 DB 가 새로 생긴다."""
    uri = src.resolve().as_uri() + "?mode=rw"
    with closing(sqlite3.connect(uri, uri=True)) as con:
        con.execute("VACUUM INTO ?", (str(dst),))


def main() -> None:
    if len(sys.argv) != 3:
        print("usage: sqlite_backup.py <src.db> <dst.db>", file=sys.stderr)
        sys.exit(2)
    backup(Path(sys.argv[1]), Path(sys.argv[2]))

if __name__ == "__main__":
    main()
