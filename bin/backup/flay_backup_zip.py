# Flay 주간 백업의 zip 두 개를 만든다(flay-backup.ps1 이 부른다). 경로는 flay-ai/config.yaml 의 flay.
# 사용: python bin/backup/flay_backup_zip.py <출력 폴더>
import sys
import zipfile
from pathlib import Path

from sqlite_backup import backup

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "flay-ai"))
from packages.flay import info_db  # noqa: E402
from packages.flay.flay_file import VIDEO_EXTS  # noqa: E402
from packages.settings import load_config  # noqa: E402


def write_zip(
    target: Path,
    roots: list[str],
    skip_exts: frozenset[str] = frozenset(),
    skip_dirs: frozenset[str] = frozenset(),
) -> None:
    """폴더들을 `폴더명/…` 구조로 압축한다.

    Args:
        target: 만들 zip 경로.
        roots: 담을 폴더. 없는 폴더는 알리고 건너뛴다.
        skip_exts: 담지 않을 확장자(점 없는 소문자).
        skip_dirs: 담지 않을 하위 폴더 이름(깊이와 무관).

    Raises:
        RuntimeError: 담은 파일이 하나도 없을 때(드라이브가 안 붙은 경우 등).
    """
    count = 0
    # 대부분 이미지라 압축률보다 속도를 택한다
    with zipfile.ZipFile(
        target, "w", zipfile.ZIP_DEFLATED, compresslevel=1, strict_timestamps=False
    ) as archive:
        for root in map(Path, roots):
            if not root.is_dir():
                print(f"warning: folder not found, skipped - {root}")
                continue
            for path in root.rglob("*"):
                inner = path.relative_to(root)
                if (
                    path.is_file()
                    and path.suffix[1:].lower() not in skip_exts
                    and skip_dirs.isdisjoint(inner.parts[:-1])
                ):
                    archive.write(path, Path(root.name, inner))
                    count += 1
    if not count:
        raise RuntimeError(f"no files for {target.name}")
    print(f"{target.name}: {count} files")


def main() -> None:
    if len(sys.argv) != 2:
        print("usage: flay_backup_zip.py <output dir>", file=sys.stderr)
        sys.exit(2)
    out = Path(sys.argv[1])
    options = load_config()["flay"]["options"]
    instance = out / "flay-instance.zip"
    # 서버가 쓰는 중인 DB 파일을 그대로 담으면 깨질 수 있어 사본을 떠서 담는다
    info_copy = out / info_db.db_path().name
    backup(info_db.db_path(), info_copy)
    write_zip(
        instance,
        [options["infoPath"], options["storagePath"], *options["stagePaths"], options["coverPath"]],
        VIDEO_EXTS,
    )
    with zipfile.ZipFile(instance, "a", zipfile.ZIP_DEFLATED) as archive:
        archive.write(info_copy, info_copy.name)
    info_copy.unlink()
    write_zip(out / "flay-archive.zip", [options["archivePath"]])


if __name__ == "__main__":
    main()
