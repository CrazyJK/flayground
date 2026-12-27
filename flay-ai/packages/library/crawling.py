"""외부 목록 페이지 — 받기·파싱·본 기록·수집 잡.

저장소는 `config.yaml` 의 `crawl.db_path`(crawling.db)이고 다른 서버 프로세스와 함께 쓴다.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import subprocess
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin, urlparse

import lxml.html

from packages.library import browser_fetch, downloader, models
from packages.library.settings import ensure_writable, library_config
from packages.settings import load_config, repo_path

log = logging.getLogger(__name__)

PAGE_INTERVAL = 2.0  # 페이지 사이 대기(초) — 원본 사이트의 연속 요청 차단 방지
RETRY_DELAYS = (1.0, 2.0, 4.0)  # 실패 시 재시도 대기(초). 길이가 최대 재시도 횟수
STOP_KNOWN_COUNT = 10  # 한 페이지에 이미 아는 항목이 이 값 이상이면 멈춘다
COVER_TIMEOUT = 10.0

_SCHEMA = """
CREATE TABLE IF NOT EXISTS crawl_seen (opus TEXT PRIMARY KEY, date INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS crawl_post (
  opus TEXT PRIMARY KEY, opus_href TEXT, cover TEXT, release TEXT, posted TEXT, posted_href TEXT,
  title TEXT, actress_json TEXT, download_json TEXT, tag_json TEXT,
  src_page_no INTEGER, collected_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS crawl_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
"""

# 응답 항목의 키와 crawl_post 컬럼
_POST_COLUMNS = {
    "opus": "opus", "opusHref": "opus_href", "cover": "cover", "release": "release",
    "posted": "posted", "postedHref": "posted_href", "title": "title",
}  # fmt: skip
_JSON_COLUMNS = {
    "actressList": "actress_json",
    "downloadList": "download_json",
    "tagList": "tag_json",
}

_DATE_FORMATS = (
    "%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%m/%d/%Y", "%B %d, %Y", "%b %d, %Y", "%b. %d, %Y", "%b %d %Y",
    "%d %B %Y", "%d %b %Y", "%a, %d %b %Y",
)  # fmt: skip


def crawl_db_path() -> Path:
    """`crawl.db_path` 의 절대 경로."""
    return repo_path(load_config()["crawl"]["db_path"])


# ── 페이지 받기 ──


def is_http_url(url: str) -> bool:
    """http(s) 주소인지."""
    try:
        parsed = urlparse(url)
    except ValueError:
        return False
    return parsed.scheme in ("http", "https") and bool(parsed.netloc)


async def fetch_page_html(url: str) -> str:
    """curl 로 HTML 을 받고, Cloudflare 챌린지 페이지면 크롬으로 다시 받는다.

    대상이 원래 매우 느린 페이지라 타임아웃은 두지 않는다. http(s) 주소가 아니면 ValueError.
    """
    ensure_writable()
    if not is_http_url(url):
        raise ValueError(f"http(s) 주소가 아닙니다: {url}")
    done = await asyncio.to_thread(
        subprocess.run, ["curl", "-s", "--compressed", "--", url], capture_output=True, check=True
    )
    html: str = done.stdout.decode("utf-8", errors="replace")
    if not browser_fetch.is_challenge_page(html):
        return html
    log.info("[Crawling] curl 차단(Cloudflare 챌린지) → 크롬으로 재시도: %s", url)
    try:
        return await browser_fetch.fetch_html(url)
    except Exception as e:
        raise RuntimeError(f"Cloudflare 차단 — {e}") from e


# ── 파싱 ──


def _cls(*names: str) -> str:
    """클래스를 모두 가진 요소를 고르는 XPath 조건."""
    return "".join(f'[contains(concat(" ", normalize-space(@class), " "), " {n} ")]' for n in names)


def _to_date(text: str) -> str:
    """날짜로 읽히면 yyyy-MM-dd(로컬), 아니면 원문."""
    try:
        parsed = datetime.fromisoformat(text)
        return (parsed.astimezone() if parsed.tzinfo else parsed).strftime("%Y-%m-%d")
    except ValueError:
        pass
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return text


def parse_list_html(html: str) -> list[dict[str, Any]]:
    """목록 페이지에서 포스트를 뽑는다. 링크는 사이트 도메인 기준 절대 주소, 카드가 없으면 빈 목록."""
    if not html.strip():
        return []
    domain = library_config()["crawling"]["domain"]
    doc = lxml.html.document_fromstring(
        html.encode(), parser=lxml.html.HTMLParser(encoding="utf-8")
    )

    def absolute(href: str | None) -> str:
        if not href:
            return ""
        try:
            return quote(urljoin(domain, href.strip()), safe="%/:=&?~#+!$,;'@()*[]")
        except ValueError:
            return href

    def first(card: Any, xpath: str) -> tuple[str, str | None]:
        """처음 맞는 요소의 (글자, href). 없으면 ('', None)."""
        found = card.xpath(xpath)
        return (found[0].text_content().strip(), found[0].get("href")) if found else ("", None)

    def links(card: Any, xpath: str) -> list[dict[str, str]]:
        return [
            {"text": a.text_content().strip(), "href": absolute(a.get("href"))}
            for a in card.xpath(xpath)
        ]

    content = f".//*{_cls('card-content')}"
    posts = []
    for card in doc.xpath('//*[@id="content"]/div/div/*[2][self::div]/div/div'):
        opus, opus_href = first(card, f"{content}//h3{_cls('title')}//a")
        posted, posted_href = first(card, f"{content}//p{_cls('subtitle')}//a")
        # 태그 줄이 있으면 제목·발매일 문단이 하나씩 뒤로 밀린다
        offset = 1 if card.xpath(f".//*{_cls('tag')}") else 0
        title = first(card, f"{content}/*[{3 + offset}][self::p]")[0]
        release = first(card, f"{content}/*[{4 + offset}][self::p]")[0]
        covers = card.xpath(f".//img{_cls('cover')}")
        downloads = []
        for a in card.xpath(
            f"{content}/div{_cls('is-uppercase', 'has-text-weight-bold', 'buttons')}/a"
        ):
            tips = a.xpath(f".//*{_cls('tooltip')}")
            downloads.append(
                {
                    "text": a.text_content().strip(),
                    "href": absolute(a.get("href")),
                    "type": ",".join(tip.get("data-tooltip", "") for tip in tips),
                }
            )
        posts.append(
            {
                "opus": opus,
                "opusHref": absolute(opus_href),
                "cover": absolute(covers[0].get("src") if covers else None),
                "release": _to_date(release.replace("Release date:", "", 1).strip()),
                "posted": _to_date(posted),
                "postedHref": absolute(posted_href),
                "title": title,
                "actressList": links(
                    card, f"{content}/div{_cls('mb-2', 'buttons', 'are-small')}/a"
                ),
                "downloadList": downloads,
                "tagList": links(card, f".//*{_cls('tags')}//a"),
            }
        )
    return posts


# ── 저장소 ──


def _writer() -> sqlite3.Connection:
    """쓰기 연결. 표가 없으면 만든다."""
    ensure_writable()
    path = crawl_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=5.0)
    conn.execute("PRAGMA journal_mode = WAL")
    conn.executescript(_SCHEMA)
    return conn


def _query(sql: str, params: tuple[Any, ...] | list[Any] = ()) -> list[sqlite3.Row]:
    """읽기 전용 연결로 조회한다. 파일이나 표가 아직 없으면 빈 목록."""
    path = crawl_db_path()
    if not path.exists():
        return []
    with closing(sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=5.0)) as conn:
        conn.row_factory = sqlite3.Row
        try:
            return conn.execute(sql, params).fetchall()
        except sqlite3.OperationalError as e:
            if "no such table" not in str(e):
                raise
            return []


def lookup_seen(opus_list: list[str]) -> dict[str, dict[str, Any]]:
    """품번 중 본 기록이 있는 것만 `{opus: {opus, date}}` 로 돌려준다."""
    if not opus_list:
        return {}
    marks = ",".join("?" * len(opus_list))
    rows = _query(f"SELECT opus, date FROM crawl_seen WHERE opus IN ({marks})", opus_list)
    return {r["opus"]: dict(r) for r in rows}


def put_seen(opus: str, date: float) -> dict[str, Any]:
    """본 기록을 저장한다(있으면 덮어쓴다)."""
    with closing(_writer()) as conn, conn:
        conn.execute(
            "INSERT INTO crawl_seen (opus, date) VALUES (?, ?) "
            "ON CONFLICT(opus) DO UPDATE SET date = excluded.date",
            (opus, date),
        )
    return {"opus": opus, "date": date}


def import_seen(records: list[dict[str, Any]]) -> dict[str, int]:
    """본 기록을 일괄 저장한다. 기존 date 가 더 크거나 같으면 유지한다.

    Returns:
        `{imported: 추가·갱신 건수, total: 전체 본 기록 건수}`.
    """
    with closing(_writer()) as conn:
        with conn:
            imported = conn.executemany(
                "INSERT INTO crawl_seen (opus, date) VALUES (?, ?) "
                "ON CONFLICT(opus) DO UPDATE SET date = excluded.date WHERE excluded.date > crawl_seen.date",
                [(r["opus"], r["date"]) for r in records],
            ).rowcount
        total = conn.execute("SELECT COUNT(*) FROM crawl_seen").fetchone()[0]
    return {"imported": max(imported, 0), "total": total}


def list_posts(unseen: bool, limit: int, offset: int) -> dict[str, Any]:
    """수집 포스트. collected_at 내림차순, 같으면 소스 페이지·삽입 순서."""
    source = "FROM crawl_post p LEFT JOIN crawl_seen s ON s.opus = p.opus"
    if unseen:
        source += " WHERE s.opus IS NULL"
    count = _query(f"SELECT COUNT(*) {source}")
    rows = _query(
        f"SELECT p.*, s.date AS seen_at {source} "
        "ORDER BY p.collected_at DESC, p.src_page_no ASC, p.rowid ASC LIMIT ? OFFSET ?",
        (limit, offset),
    )
    items = [
        {key: r[column] for key, column in _POST_COLUMNS.items()}
        | {key: json.loads(r[column] or "[]") for key, column in _JSON_COLUMNS.items()}
        | {"collectedAt": r["collected_at"], "seenAt": r["seen_at"]}
        for r in rows
    ]
    return {"total": count[0][0] if count else 0, "items": items}


def begin_collect(started_at: int) -> int:
    """미완료 구간의 시작 시각을 돌려준다.

    이전 실행이 아는 구간에 닿지 못하고 끝났으면 그 실행의 시작 시각이 남아 있다.
    그 뒤에 수집된 포스트는 아래에 빈 구간이 있을 수 있어 "이미 아는 항목"으로 세지 않는다.
    """
    with closing(_writer()) as conn:
        with conn:
            conn.execute(
                "INSERT OR IGNORE INTO crawl_meta (key, value) VALUES ('open_since', ?)",
                (started_at,),
            )
        return int(
            conn.execute("SELECT value FROM crawl_meta WHERE key = 'open_since'").fetchone()[0]
        )


def complete_collect() -> None:
    """수집이 아는 구간(또는 목록 끝)까지 닿아 빈 구간이 없음을 기록한다."""
    with closing(_writer()) as conn, conn:
        conn.execute("DELETE FROM crawl_meta WHERE key = 'open_since'")


def save_post_page(
    posts: list[dict[str, Any]], page: int, collected_at: int, open_since: int
) -> tuple[int, int]:
    """한 페이지의 포스트를 한 트랜잭션으로 저장한다.

    이미 있는 포스트는 내용만 갱신하고 처음 수집 위치를 유지한다. 단 앞선 미완료 실행이 넣은 포스트는
    지우고 다시 넣어, 이어받은 실행 하나의 순서로 맞춘다(목록 정렬이 사이트 순서와 같아진다).

    Returns:
        (새로 넣은 건수, 이미 아는 항목 수).
    """
    columns = [*_POST_COLUMNS.values(), *_JSON_COLUMNS.values(), "src_page_no", "collected_at"]
    kept = {"opus", "src_page_no", "collected_at"}
    upsert = (
        f"INSERT INTO crawl_post ({','.join(columns)}) VALUES ({','.join('?' * len(columns))}) "
        f"ON CONFLICT(opus) DO UPDATE SET {','.join(f'{c}=excluded.{c}' for c in columns if c not in kept)}"
    )
    inserted = 0
    known: set[str] = set()
    with closing(_writer()) as conn, conn:
        for post in posts:
            opus = post["opus"]
            existing = conn.execute(
                "SELECT collected_at FROM crawl_post WHERE opus = ?", (opus,)
            ).fetchone()
            seen = conn.execute("SELECT 1 FROM crawl_seen WHERE opus = ?", (opus,)).fetchone()
            if (existing and existing[0] < open_since) or seen:
                known.add(opus)
            if existing and existing[0] >= open_since and existing[0] != collected_at:
                conn.execute("DELETE FROM crawl_post WHERE opus = ?", (opus,))
            values = [post[key] for key in _POST_COLUMNS]
            values += [
                json.dumps(post[key], ensure_ascii=False, separators=(",", ":"))
                for key in _JSON_COLUMNS
            ]
            conn.execute(upsert, [*values, page, collected_at])
            inserted += not existing
    return inserted, len(known)


# ── 수집 잡(동시 1개, 메모리 상태) ──

_status: dict[str, Any] = {
    "status": "idle", "page": 0, "maxPages": 0, "collected": 0, "newCount": 0,
    "stoppedReason": None, "error": None, "startedAt": None, "finishedAt": None,
}  # fmt: skip
_task: asyncio.Task[None] | None = None


def collect_status() -> dict[str, Any]:
    """수집 잡 상태(복사본)."""
    return dict(_status)


def start_collect(max_pages: int, refresh: bool = False) -> tuple[bool, dict[str, Any]]:
    """수집 잡을 뒤에서 시작한다. 이미 실행 중이면 시작하지 않는다.

    Args:
        refresh: True 면 이미 아는 항목을 만나도 멈추지 않고 max_pages 까지 다시 읽는다.

    Returns:
        (시작 여부, 상태).
    """
    global _task
    ensure_writable()
    if _status["status"] == "running":
        return False, collect_status()
    _status.update(
        status="running", page=0, maxPages=max_pages, collected=0, newCount=0,
        stoppedReason=None, error=None, startedAt=models.now_ms(), finishedAt=None,
    )  # fmt: skip
    _task = asyncio.create_task(_collect(refresh))
    return True, collect_status()


async def _resolve_cover(client: Any, cover: str) -> str:
    """만료되는 커버 주소를 리다이렉트 대상(이미지 서버 주소)으로 바꾼다. 실패하면 원래 주소."""
    if not cover:
        return cover
    try:
        response = await client.head(cover)
        location = response.headers.get("location")
        return urljoin(cover, location) if location else cover
    except Exception:
        return cover


async def _fetch_with_retry(url: str, page: int) -> str:
    """빈 응답도 실패로 보고 RETRY_DELAYS 간격으로 다시 받는다."""
    attempt = 0
    while True:
        try:
            html = await fetch_page_html(url)
            if not html:
                raise RuntimeError("응답 없음")
            return html
        except Exception as e:
            if attempt >= len(RETRY_DELAYS):
                raise
            log.warning("[Crawling] 수집 %d페이지 실패(%s) - %d 번째 재시도", page, e, attempt + 1)
            await asyncio.sleep(RETRY_DELAYS[attempt])
            attempt += 1


async def _collect(refresh: bool) -> None:
    """1페이지부터 받아 저장한다.

    멈춤: 항목 0건(empty) / 이미 아는 항목 STOP_KNOWN_COUNT 이상(known, refresh 면 계속) / maxPages 도달.
    """
    crawling = library_config()["crawling"]
    list_url = crawling["domain"] + crawling["listPath"]
    collected_at = _status["startedAt"]
    reached_known = False  # 아는 구간에 닿았으면 그 위로는 빈 구간이 없다
    try:
        open_since = begin_collect(collected_at)
        page = 0
        while True:
            page += 1
            _status["page"] = page
            posts = parse_list_html(await _fetch_with_retry(f"{list_url}{page}", page))
            if not posts:
                _status["stoppedReason"] = "empty"
                break
            async with downloader.http_client(timeout=COVER_TIMEOUT) as client:
                covers = await asyncio.gather(*(_resolve_cover(client, p["cover"]) for p in posts))
            for post, cover in zip(posts, covers, strict=True):
                post["cover"] = cover
            inserted, known = save_post_page(posts, page, collected_at, open_since)
            _status["collected"] += len(posts)
            _status["newCount"] += inserted
            log.info(
                "[Crawling] 수집 %d페이지: %d건, 신규 %d건, 이미 아는 항목 %d건",
                page,
                len(posts),
                inserted,
                known,
            )

            if known >= STOP_KNOWN_COUNT:
                reached_known = True
                if not refresh:
                    _status["stoppedReason"] = "known"
                    break
            if page >= _status["maxPages"]:
                _status["stoppedReason"] = "maxPages"
                break
            await asyncio.sleep(PAGE_INTERVAL)
        # 상한에서 끝났으면 다음 실행이 같은 구간을 다시 훑는다
        if reached_known or _status["stoppedReason"] != "maxPages":
            complete_collect()
        _status["status"] = "done"
    except Exception as e:
        _status.update(status="error", error=str(e))
        log.error("[Crawling] 수집 오류: %s", e)
    finally:
        _status["finishedAt"] = models.now_ms()
