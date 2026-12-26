"""flayAI 골든셋 평가 러너 (AI_PLAN.md §10 M6, §11.1).

사용 (cwd = flay-ai, .venv 파이썬):
    python eval/run_eval.py              # 전체 (운영 API 호출)
    python eval/run_eval.py -v           # verbose (실패 사유 출력)
    python eval/run_eval.py --id ocr-001
    python eval/run_eval.py --tag quality
    python eval/run_eval.py --local      # API 대신 작업 트리 코드(route_search)를 이 프로세스에서 실행
                                         # — 서버 재시작 없이 검색 코드 변경 전후를 비교할 때
    python eval/run_eval.py --from-log 20  # query_log 에서 완화·0건 질문 20개(골든셋 추가 후보)

각 케이스는 검색 API(/api/search) SSE 호출 후 tool_result.items 를 hits 로 모은다.
케이스의 limit/kind 는 요청에 그대로 실린다(없으면 API 기본값).
ocr_search=true 케이스는 /api/search/poster-ocr 호출.
face_search 케이스는 이미지 존재 여부 확인 후 /api/face/search 호출 (없으면 skip).

결과는 stdout 에 표 형태로 출력하고, JSON 으로 eval/results/{ts}.json 저장.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx
import yaml

BASE = "https://ai.kamoru.jk:8000"  # 자체 서명 인증서 — 요청은 verify=False
ROOT = Path(__file__).resolve().parent.parent
GOLDEN = ROOT / "eval" / "golden.yaml"
RESULTS_DIR = ROOT / "eval" / "results"

log = logging.getLogger("eval")


# --------------------------------------------------------------------------
#  호출
# --------------------------------------------------------------------------
def _collect(ev: dict, hits: list[dict], calls: list[dict]) -> None:
    """SSE 이벤트 하나를 hits(모든 tool_result.items 합본)·calls(search_videos 인자·건수)에 반영."""
    if ev.get("type") == "tool_call" and ev.get("name") == "search_videos":
        calls.append({"args": ev.get("args") or {}, "n": None})
    if ev.get("type") == "tool_result":
        res = ev.get("result")
        if isinstance(res, list):
            items = res
        elif isinstance(res, dict):
            items = res.get("items") or []
        else:
            items = []
        if ev.get("name") == "search_videos" and calls:
            calls[-1]["n"] = len(items)
        hits.extend(it for it in items if isinstance(it, dict) and "opus" in it)


def _search_local(query: str, body: dict) -> tuple[list[dict], list[dict]]:
    """--local: 작업 트리의 route_search 를 이 프로세스에서 실행(서버 재시작 없이 코드 변경 평가)."""
    import asyncio

    sys.path.insert(0, str(ROOT))
    from packages.rag.router import route_search

    hits: list[dict] = []
    calls: list[dict] = []

    async def run() -> None:
        async for ev in route_search(query, limit=body.get("limit", 10), kind=body.get("kind")):
            _collect(ev, hits, calls)

    asyncio.run(run())
    return hits, calls


def _search_hits(query: str, body: dict, timeout: float = 120.0) -> tuple[list[dict], list[dict]]:
    """POST /api/search (SSE) → (모든 tool_result.items 합본, search_videos 호출 [{args, n}])."""
    hits: list[dict] = []
    calls: list[dict] = []
    try:
        with httpx.stream(
            "POST", f"{BASE}/api/search", json={"query": query, **body}, timeout=timeout, verify=False
        ) as r:
            r.raise_for_status()
            for line in r.iter_lines():
                if not line or not line.startswith("data:"):
                    continue
                try:
                    ev = json.loads(line[5:].strip())
                except Exception:
                    continue
                _collect(ev, hits, calls)
    except Exception as e:
        log.warning("search call failed: %s", e)
    return hits, calls


def _ocr_hits(query: str, limit: int = 10) -> list[dict]:
    try:
        r = httpx.post(
            f"{BASE}/api/search/poster-ocr",
            json={"query": query, "limit": limit},
            timeout=60,
            verify=False,
        )
        r.raise_for_status()
        return r.json().get("items", [])
    except Exception as e:
        log.warning("ocr call failed: %s", e)
        return []


def _face_hits(image_path: str, limit: int = 5) -> list[dict] | None:
    """POST /api/face/search → 배우 순위를 [{actresses: [이름]}] 목록으로. 이미지가 없으면 None."""
    p = ROOT / image_path
    if not p.exists():
        return None
    try:
        with p.open("rb") as f:
            r = httpx.post(
                f"{BASE}/api/face/search",
                files={"file": (p.name, f, "image/jpeg")},
                params={"top_k": limit},
                timeout=60,
                verify=False,
            )
        r.raise_for_status()
        return [{"actresses": [a["name"]]} for a in r.json().get("actresses", [])]
    except Exception as e:
        log.warning("face call failed: %s", e)
        return []


# --------------------------------------------------------------------------
#  검증
# --------------------------------------------------------------------------
def _applied_tags(args: dict) -> list[str]:
    """search_videos 인자에 걸린 태그 전부(tag·tags·tag_any·tag_any_groups)."""
    out: list[str] = []
    if args.get("tag"):
        out.append(str(args["tag"]))
    out += [str(t) for t in args.get("tags") or []]
    out += [str(t) for t in args.get("tag_any") or []]
    for g in args.get("tag_any_groups") or []:
        out += [str(t) for t in g]
    return list(dict.fromkeys(out))


def _check(
    expect: dict,
    hits: list[dict],
    all_results: dict[str, list[dict]],
    calls: list[dict] | None = None,
) -> list[str]:
    """반환: 실패 사유 리스트 (빈 리스트 = 통과). calls = search_videos 호출 [{args, n}](검색 케이스)."""
    fails: list[str] = []
    calls = calls or []
    tags = _applied_tags(calls[0]["args"]) if calls else []
    relaxed = len(calls) > 1 and calls[0]["n"] == 0  # 0건 → 완화 재검색

    for t in expect.get("tags") or []:
        if t not in tags:
            fails.append(f"tags: '{t}' not applied (applied={tags})")
    if expect.get("no_tags") and tags:
        fails.append(f"no_tags: applied={tags}")
    if "relaxed" in expect and bool(expect["relaxed"]) != relaxed:
        fails.append(f"relaxed: expected {expect['relaxed']}, got {relaxed}")
    if cap := expect.get("caption"):
        words = [str(w) for w in cap.get("any") or []]
        hit = sum(1 for h in hits if any(w in (h.get("caption") or "") for w in words))
        if hit < int(cap.get("min", 1)):
            fails.append(f"caption: {'/'.join(words)} {hit} < {cap.get('min', 1)}")

    if (n := expect.get("min_results")) is not None and len(hits) < n:
        fails.append(f"min_results: {len(hits)} < {n}")
    if (n := expect.get("max_results")) is not None and len(hits) > n:
        fails.append(f"max_results: {len(hits)} > {n}")

    if a := expect.get("contains_actress"):
        norm = a.strip().lower()
        found = any(norm in (str(x).lower() for x in (h.get("actresses") or [])) for h in hits)
        if not found:
            fails.append(f"contains_actress: '{a}' not in any hit")

    if opuses := expect.get("contains_opus"):
        got = {h.get("opus") for h in hits}
        miss = [o for o in opuses if o not in got]
        if miss:
            fails.append(f"contains_opus: missing {miss}")

    if amh := expect.get("all_must_have"):
        for h in hits:
            for k, v in amh.items():
                got = h.get(k)
                if got != v:
                    fails.append(f"all_must_have: opus={h.get('opus')} {k}={got} (expected {v})")
                    break

    if other_id := expect.get("same_result_as"):
        other = all_results.get(other_id, [])
        a = {h.get("opus") for h in hits[:3]}
        b = {h.get("opus") for h in other[:3]}
        if not (a & b):
            fails.append(f"same_result_as: top-3 disjoint with {other_id} (a={a} b={b})")

    return fails


# --------------------------------------------------------------------------
#  메인
# --------------------------------------------------------------------------
def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--golden", type=Path, default=GOLDEN)
    ap.add_argument("--id", help="단일 케이스 id 실행")
    ap.add_argument("--tag", help="id prefix 필터 (예: actress, ocr)")
    ap.add_argument("-v", "--verbose", action="store_true")
    ap.add_argument("--local", action="store_true", help="API 대신 작업 트리 route_search 를 직접 실행")
    ap.add_argument("--from-log", type=int, metavar="N", help="query_log 에서 골든셋 후보 N 개 보기")
    args = ap.parse_args()
    if args.from_log:
        return _from_log(args.from_log)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.WARNING,
        format="%(levelname)s %(name)s %(message)s",
    )
    # -v 는 실패 사유를 보려는 것 — HTTP 라이브러리의 연결 단위 DEBUG 로그는 끈다
    for noisy in ("httpx", "httpcore", "urllib3"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    import warnings

    warnings.filterwarnings("ignore", message="Unverified HTTPS request")  # 자체 서명 인증서(verify=False)

    with args.golden.open("r", encoding="utf-8") as f:
        cases = yaml.safe_load(f)

    if args.id:
        cases = [c for c in cases if c["id"] == args.id]
    elif args.tag:
        cases = [c for c in cases if c["id"].startswith(args.tag)]

    if not cases:
        print("no cases matched", file=sys.stderr)
        return 2

    all_results: dict[str, list[dict]] = {}
    rows: list[dict] = []

    for c in cases:
        cid = c["id"]
        query = c["query"]
        expect = c.get("expect", {}) or {}

        t0 = time.time()
        skipped = False
        calls: list[dict] = []
        if expect.get("face_search"):
            hits = _face_hits(expect["face_search"])
            if hits is None:
                skipped = True
                hits = []
        elif expect.get("ocr_search"):
            hits = _ocr_hits(query)
        else:
            body = {k: c[k] for k in ("limit", "kind") if k in c}
            hits, calls = _search_local(query, body) if args.local else _search_hits(query, body)
        elapsed = round(time.time() - t0, 2)

        all_results[cid] = hits

        if skipped:
            status = "SKIP"
            fails: list[str] = ["face image not found"]
        else:
            fails = _check(expect, hits, all_results, calls)
            status = "PASS" if not fails else "FAIL"

        rows.append(
            {
                "id": cid,
                "query": query,
                "status": status,
                "elapsed_sec": elapsed,
                "n_hits": len(hits),
                "fails": fails,
            }
        )

        marker = {"PASS": "OK ", "FAIL": "X  ", "SKIP": "-  "}[status]
        print(f"{marker} {cid:28s} {elapsed:5.2f}s  hits={len(hits):3d}  {query}")
        if fails and args.verbose:
            for f in fails:
                print(f"     ! {f}")

    # ----- 통계 -----
    total = len(rows)
    n_pass = sum(1 for r in rows if r["status"] == "PASS")
    n_fail = sum(1 for r in rows if r["status"] == "FAIL")
    n_skip = sum(1 for r in rows if r["status"] == "SKIP")
    eligible = total - n_skip
    rate = (n_pass / eligible * 100) if eligible else 0.0

    print()
    print(f"---- {n_pass}/{eligible} PASS  ({rate:.1f}%)   skip={n_skip}  fail={n_fail} ----")
    print(f"M6 수락기준: 정답률 ≥ 85%  →  {'OK' if rate >= 85 else 'MISS'}")

    # ----- 결과 저장 -----
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out = {
        "ts": datetime.now().isoformat(timespec="seconds"),
        "total": total,
        "pass": n_pass,
        "fail": n_fail,
        "skip": n_skip,
        "pass_rate": round(rate, 2),
        "rows": rows,
    }
    fp = RESULTS_DIR / f"{datetime.now():%Y%m%d-%H%M%S}.json"
    fp.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"→ {fp.relative_to(ROOT)}")

    return 0 if rate >= 85 else 1


def _from_log(n: int) -> int:
    """query_log(API 의 검색 기록)에서 0건 완화가 일어났거나 0건으로 끝난 최근 질문 → 골든셋 추가 후보."""
    sys.path.insert(0, str(ROOT))
    from packages.indexer.db import connect

    conn = connect()
    try:
        rows = conn.execute(
            "SELECT ts, query, tool_calls, result_n FROM query_log ORDER BY id DESC LIMIT 500"
        ).fetchall()
    finally:
        conn.close()
    shown = 0
    for r in rows:
        try:
            calls = [c for c in json.loads(r["tool_calls"] or "[]") if c.get("name") == "search_videos"]
        except json.JSONDecodeError:
            calls = []
        relaxed = len(calls) > 1 and calls[0].get("n") == 0
        if not relaxed and (r["result_n"] or 0) > 0:
            continue
        mark = "완화" if relaxed else "0건"
        print(f"{datetime.fromtimestamp(r['ts']):%m-%d %H:%M}  [{mark}]  {r['query']}")
        shown += 1
        if shown >= n:
            break
    if not shown:
        print("(해당 질문 없음 — query_log 는 API 의 /api/search 요청마다 쌓인다)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
