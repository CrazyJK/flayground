"""정보 폴더의 JSON·CSV 와 정보 DB(flay-info.db) 사이의 변환.

    python -m packages.flay.info_convert import [--files 폴더] [--db 파일]   JSON·CSV → DB (새 파일로만)
    python -m packages.flay.info_convert export 폴더 [--db 파일]             DB → JSON·CSV (빈 자리에만)
    python -m packages.flay.info_convert compare [--files 폴더] [--db 파일]  둘의 내용이 같은지 비교

폴더의 기본값은 설정의 `infoPath`, DB 의 기본값은 `info_db.db_path()`. 이미 있는 파일은 덮어쓰지 않는다.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from contextlib import closing
from pathlib import Path
from typing import Any

from packages.flay import info_db, models
from packages.flay.models import History
from packages.flay.settings import info_path
from packages.jsonfile import write_json_atomic

HISTORY_FILE = "history.csv"
# 표 → (파일 이름, 빈 항목을 만드는 함수). 영상이 태그를 가리키므로 tag 가 video 보다 먼저다
FILES: dict[str, tuple[str, Any]] = {
    "studio": ("studio.json", models.create_studio),
    "tag_group": ("tagGroup.json", models.create_tag_group),
    "tag": ("tag.json", models.create_tag),
    "actress": ("actress.json", models.create_actress),
    "video": ("video.json", models.create_video),
}


def read_files(folder: Path) -> tuple[dict[str, list[Any]], list[History]]:
    """정보 폴더를 읽는다. 항목에 빠진 키는 기본값으로 채운다.

    Args:
        folder: JSON 과 history.csv 가 있는 폴더.

    Returns:
        표 이름 → 항목 목록, 기록 목록.

    Raises:
        ValueError: 모르는 키가 있거나 기록 줄의 형식이 다를 때 — 옮기면서 내용을 잃지 않게 멈춘다.
    """
    items: dict[str, list[Any]] = {}
    for table, (filename, create) in FILES.items():
        key = info_db.COLUMNS[table][0]
        items[table] = []
        for row in json.loads((folder / filename).read_text(encoding="utf-8")):
            item = {**create(row[key]), **row}
            if unknown := item.keys() - create(row[key]).keys():
                raise ValueError(f"{filename} {row[key]}: 모르는 키 {sorted(unknown)}")
            items[table].append(item)

    histories: list[History] = []
    # \x1c 같은 문자를 줄바꿈으로 보지 않도록 splitlines 대신 \n 으로만 나눈다
    text = (folder / HISTORY_FILE).read_bytes().decode("utf-8-sig")
    for number, line in enumerate(text.split("\n"), 1):
        if not line.strip():
            continue
        parts = line.rstrip("\r").split(", ", 3)
        if len(parts) != 4:
            raise ValueError(f"{HISTORY_FILE} {number}번째 줄: 형식이 다릅니다")
        histories.append({"date": parts[0], "opus": parts[1], "action": parts[2], "desc": parts[3]})
    return items, histories


def import_files(folder: Path, db: Path) -> dict[str, int]:
    """정보 폴더의 내용으로 새 DB 를 만든다. 옮긴 내용이 원본과 같을 때만 `db` 자리에 놓는다.

    Returns:
        표 이름 → 옮긴 건수.

    Raises:
        FileExistsError: `db` 가 이미 있을 때.
        ValueError: 읽을 수 없는 내용이 있거나 옮긴 결과가 원본과 다를 때.
    """
    if db.exists():
        raise FileExistsError(f"이미 있습니다: {db}")
    items, histories = read_files(folder)
    building = db.with_name(db.name + ".importing")
    building.unlink(missing_ok=True)
    with closing(info_db.connect(building)) as conn, conn:
        for table, rows in items.items():
            for item in rows:
                info_db.save_item(conn, table, item)
        for history in histories:
            info_db.add_history(conn, history)
    if differences := compare(folder, building):
        raise ValueError("옮긴 내용이 원본과 다릅니다:\n" + "\n".join(differences[:20]))
    os.rename(building, db)  # 그새 db 가 생겼으면 실패한다(Windows)
    return {**{table: len(rows) for table, rows in items.items()}, "history": len(histories)}


def export_files(db: Path, folder: Path) -> None:
    """DB 의 내용을 정보 폴더와 같은 형식의 파일로 쓴다.

    Raises:
        FileExistsError: 폴더에 같은 이름의 파일이 있을 때.
        FileNotFoundError: DB 가 없을 때.
    """
    names = [*(filename for filename, _ in FILES.values()), HISTORY_FILE]
    if exists := [name for name in names if (folder / name).exists()]:
        raise FileExistsError(f"이미 있습니다: {folder} {exists}")
    items, histories = read_db(db)
    for table, (filename, _) in FILES.items():
        write_json_atomic(folder / filename, items[table], indent=2)
    lines = [f"{h['date']}, {h['opus']}, {h['action']}, {h['desc']}\r\n" for h in histories]
    (folder / HISTORY_FILE).write_text("".join(lines), encoding="utf-8-sig", newline="")


def read_db(db: Path) -> tuple[dict[str, list[Any]], list[History]]:
    """DB 전체를 `read_files` 와 같은 형식으로 읽는다. DB 가 없으면 FileNotFoundError."""
    if not db.exists():
        raise FileNotFoundError(f"DB 가 없습니다: {db}")
    with closing(info_db.connect(db)) as conn:
        items = {table: info_db.read_items(conn, table) for table in FILES}
        return items, info_db.read_histories(conn)


def compare(folder: Path, db: Path) -> list[str]:
    """정보 폴더와 DB 의 내용을 순서까지 비교한다.

    영상에 붙은 태그는 번호로만 비교한다 — 파일에는 영상마다 태그의 사본이 있고, 이름이 옛것인 사본도 있다.

    Returns:
        다른 점의 목록. 같으면 빈 목록.
    """
    file_items, file_histories = read_files(folder)
    db_items, db_histories = read_db(db)
    for videos in (file_items["video"], db_items["video"]):
        for video in videos:
            video["tags"] = [tag["id"] for tag in video["tags"]]

    pairs: dict[str, tuple[list[Any], list[Any]]] = {
        table: (file_items[table], db_items[table]) for table in FILES
    }
    pairs["history"] = (file_histories, db_histories)
    differences: list[str] = []
    for table, (left, right) in pairs.items():
        if len(left) != len(right):
            differences.append(f"{table}: 건수가 다릅니다(파일 {len(left)}, DB {len(right)})")
            continue
        for number, (a, b) in enumerate(zip(left, right, strict=True), 1):
            if a != b:
                fields = [key for key in a if a[key] != b[key]]
                differences.append(f"{table} {number}번째: {fields} 값이 다릅니다")
    return differences


def main() -> None:
    """명령줄 진입점. 비교 결과가 다르거나 실패하면 종료 코드 1."""
    parser = argparse.ArgumentParser(prog="python -m packages.flay.info_convert")
    parser.add_argument("command", choices=["import", "export", "compare"])
    parser.add_argument("folder", nargs="?", type=Path, help="export 로 파일을 쓸 폴더")
    parser.add_argument("--files", type=Path, default=info_path(""), help="정보 폴더")
    parser.add_argument("--db", type=Path, default=info_db.db_path(), help="정보 DB")
    args = parser.parse_args()
    if (args.command == "export") != (args.folder is not None):
        parser.error("쓸 폴더는 export 에만, 반드시 지정합니다")

    try:
        if args.command == "import":
            for table, count in import_files(args.files, args.db).items():
                print(f"{table}: {count}건")
            print(f"만들었습니다: {args.db}")
        elif args.command == "export":
            export_files(args.db, args.folder)
            print(f"썼습니다: {args.folder}")
        elif differences := compare(args.files, args.db):
            print("\n".join(differences[:20]))
            sys.exit(f"다른 점 {len(differences)}건")
        else:
            print("내용이 같습니다")
    except (OSError, ValueError) as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
