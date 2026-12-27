# 사진 폴더(data/photo — 편집 결과·원본·인물 사진)를 zip 하나로 만든다(backup-tier2.ps1 이 부른다).
# 다시 받거나 만들 수 있는 것은 뺀다: _models(모델 파일), _edit·_enhance(작업 중간 결과).
# 사용: python bin/backup/photo_backup_zip.py <만들 zip>
import sys
from pathlib import Path

from flay_backup_zip import write_zip  # 이 모듈이 flay-ai 를 import 경로에 넣는다

from packages.settings import repo_path

SKIP_DIRS = frozenset({"_models", "_edit", "_enhance"})


def main() -> None:
    if len(sys.argv) != 2:
        print("usage: photo_backup_zip.py <target.zip>", file=sys.stderr)
        sys.exit(2)
    write_zip(Path(sys.argv[1]), [str(repo_path("data/photo"))], skip_dirs=SKIP_DIRS)


if __name__ == "__main__":
    main()
