"""새 포스트 수집 실행기 — Hermes 스킬(flay-crawl)이 호출한다. 표준 라이브러리만 사용.

무엇을: flay-web 수집기를 한 번 실행하고 결과를 한 줄(RESULT ...)로 출력한다.
왜: 수집 본체(크롬 프로필로 가져오기 -> 파싱 -> SQLite)는 flay-web 백엔드에 있다. 크롬 프로필은
    한 프로세스만 열 수 있으므로 서버가 떠 있으면 서버 API 로, 꺼져 있으면 CLI 로 실행한다.
출력: 실행 경로 한 줄, 오류면 ERROR 한 줄, 마지막 줄
    RESULT status=<done|error|running> pages=<n> collected=<n> new=<n> stopped=<reason>
    페이지별 진행 줄은 내지 않는다 — 작은 모델이 중간 숫자를 결과로 옮겨 적는 것을 막는다.
    (콘솔 코드페이지와 무관하도록 ASCII 만 출력한다.)

사용: python collect_new.py [--max-pages 50] [--flay-web https://flay.kamoru.jk]
"""

from __future__ import annotations

import argparse
import json
import shutil
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

# scripts -> flay-crawl -> skills -> hermes -> flay-ai -> 저장소 루트
BACKEND_DIR = Path(__file__).resolve().parents[5] / "flay-web" / "backend"
# Hermes 터미널 도구의 기본 제한(180초) 안에 끝내기 위한 폴링 상한
POLL_DEADLINE_SEC = 160
POLL_INTERVAL_SEC = 2
# flay-web 은 LAN 전용 자체 서명 인증서라 검증하지 않는다(대상은 로컬 서버 한 곳)
SSL_CONTEXT = ssl._create_unverified_context()  # noqa: S323


def call(base: str, method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    """flay-web API 를 호출해 (상태 코드, JSON) 을 돌려준다. 4xx/5xx 도 본문을 읽는다."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        base + "/api/v1" + path, data=data, method=method, headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=15, context=SSL_CONTEXT) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def result_line(s: dict) -> str:
    """수집 상태 객체를 RESULT 한 줄로 만든다."""
    stopped = s.get("stoppedReason") or ("error" if s.get("status") == "error" else "timeout")
    return (
        f"RESULT status={s.get('status')} pages={s.get('page', 0)} "
        f"collected={s.get('collected', 0)} new={s.get('newCount', 0)} stopped={stopped}"
    )


def via_server(base: str, max_pages: int) -> int:
    """떠 있는 flay-web 서버에 수집을 시작시키고 끝날 때까지 상태를 폴링한다."""
    code, state = call(base, "POST", "/crawling/collect", {"maxPages": max_pages})
    if code not in (202, 409):
        print(f"ERROR collect start failed: http {code} {json.dumps(state)[:200]}")
        print(result_line({"status": "error"}))
        return 1
    if code == 409:
        print("collect already running - following it")
    deadline = time.time() + POLL_DEADLINE_SEC
    while state.get("status") == "running" and time.time() < deadline:
        time.sleep(POLL_INTERVAL_SEC)
        _, state = call(base, "GET", "/crawling/collect/status")
    if state.get("status") == "error":
        print(f"ERROR {str(state.get('error'))[:300].encode('ascii', 'replace').decode()}")
    print(result_line(state))
    return 1 if state.get("status") == "error" else 0


def via_cli(max_pages: int) -> int:
    """서버가 꺼져 있을 때 flay-web 백엔드의 수집 CLI 를 직접 실행하고 ERROR·RESULT 줄만 내보낸다."""
    yarn = shutil.which("yarn")
    if not yarn:
        print("ERROR yarn not found on PATH")
        print(result_line({"status": "error"}))
        return 1
    proc = subprocess.Popen(
        [yarn, "--silent", "crawl:collect", "--max-pages", str(max_pages)],
        cwd=BACKEND_DIR, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    saw_result = False
    assert proc.stdout is not None
    for raw in proc.stdout:
        line = raw.decode("utf-8", "replace").rstrip().encode("ascii", "replace").decode()
        saw_result = saw_result or line.startswith("RESULT ")
        if line.startswith(("RESULT ", "ERROR ")):
            print(line, flush=True)
    code = proc.wait()
    if not saw_result:
        print(f"ERROR collector exited with code {code} without a RESULT line")
        print(result_line({"status": "error"}))
    return code


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-pages", type=int, default=50)
    ap.add_argument("--flay-web", default="https://flay.kamoru.jk")
    a = ap.parse_args()
    max_pages = max(1, min(50, a.max_pages))
    try:
        call(a.flay_web, "GET", "/crawling/collect/status")
    except (urllib.error.URLError, OSError, ValueError):
        print("flay-web server is down - running the collector directly")
        return via_cli(max_pages)
    print("flay-web server is up - collecting through it")
    return via_server(a.flay_web, max_pages)


if __name__ == "__main__":
    sys.exit(main())
