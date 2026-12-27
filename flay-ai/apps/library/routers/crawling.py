"""외부 페이지 — 크롤링·내려받기·브라우저 푸시."""

from __future__ import annotations

import logging
import math
from typing import Any

from fastapi import APIRouter, Request, Response
from starlette.background import BackgroundTask

from apps.library.http import NO_CONTENT, Json, read_json
from packages.library import crawling, downloader, events, web_push
from packages.library.settings import ensure_writable
from packages.library.text import parse_int

log = logging.getLogger(__name__)

router = APIRouter()

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/56.0.2924.87 Safari/537.36"
)


def _bad_request(message: str) -> Response:
    """화면이 읽는 `{error}` 형식의 400."""
    return Json({"error": message}, 400)


async def _body(request: Request) -> dict[str, Any]:
    """JSON 객체 본문. 객체가 아니면 빈 dict."""
    body = await read_json(request)
    return body if isinstance(body, dict) else {}


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)


@router.get("/crawling/jsoup")
async def jsoup(url: str = "") -> Response:
    """URL 의 HTML 을 받아 그대로 돌려준다."""
    if not url:
        return _bad_request("url 파라미터가 필요합니다")
    async with downloader.http_client(follow_redirects=True, timeout=300.0) as client:
        response = await client.get(url, headers={"User-Agent": _USER_AGENT})
    return Response(response.content.decode("utf-8", "replace"), media_type="text/html")


async def _send_curl(url: str) -> None:
    """받은 HTML 을 `CURL` 알림으로 보낸다. 실패는 `error` 로 구분한다(화면이 재시도를 판단한다)."""
    try:
        events.send({"type": "CURL", "message": await crawling.fetch_page_html(url), "url": url})
    except Exception as e:
        log.error("[Crawling] curl 오류: %s - %s", url, e)
        events.send({"type": "CURL", "message": "", "url": url, "error": str(e)})


@router.get("/crawling/curl")
async def curl(url: str = "") -> Response:
    """바로 204 를 응답하고 결과는 SSE 로 보낸다."""
    if not url:
        return _bad_request("url 파라미터가 필요합니다")
    if not crawling.is_http_url(url):
        return _bad_request("http(s) 주소만 가능합니다")
    ensure_writable()  # 외부 프로그램을 실행한다
    return Response(status_code=NO_CONTENT, background=BackgroundTask(_send_curl, url))


@router.post("/crawling/records/lookup")
async def lookup(request: Request) -> Response:
    opus_list = (await _body(request)).get("opusList")
    if not isinstance(opus_list, list) or not all(isinstance(o, str) for o in opus_list):
        return _bad_request("opusList(string[]) 가 필요합니다")
    return Json(crawling.lookup_seen(opus_list))


@router.post("/crawling/records/import")
async def import_records(request: Request) -> Response:
    records = (await _body(request)).get("records")
    if not isinstance(records, list) or not all(
        isinstance(r, dict)
        and isinstance(r.get("opus"), str)
        and r["opus"]
        and _is_number(r.get("date"))
        for r in records
    ):
        return _bad_request("records([{ opus: string, date: number }]) 가 필요합니다")
    return Json(crawling.import_seen(records))


@router.put("/crawling/records/{opus}")
async def put_record(opus: str, request: Request) -> Response:
    date: Any = (await _body(request)).get("date")
    if not _is_number(date):
        return _bad_request("date(number) 가 필요합니다")
    return Json(crawling.put_seen(opus, date))


@router.post("/crawling/collect")
async def collect(request: Request) -> Response:
    """수집 잡 시작. 시작하면 202, 이미 실행 중이면 409."""
    body = await _body(request)
    max_pages = body.get("maxPages")
    if max_pages is None:
        max_pages = 10
    if not _is_number(max_pages) or max_pages != int(max_pages) or not 1 <= max_pages <= 50:
        return _bad_request("maxPages 는 1~50 정수여야 합니다")
    started, status = crawling.start_collect(int(max_pages), body.get("refresh") is True)
    return Json(status, 202 if started else 409)


@router.get("/crawling/collect/status")
async def collect_status() -> Response:
    return Json(crawling.collect_status())


@router.get("/crawling/posts")
async def posts(request: Request) -> Response:
    q = request.query_params
    limit = min(max(parse_int(q.get("limit", "60")) or 60, 1), 200)
    offset = max(parse_int(q.get("offset", "0")) or 0, 0)
    return Json(crawling.list_posts(q.get("unseen") == "true", limit, offset))


@router.post("/download")
async def download(request: Request) -> Response:
    """URL 을 대신 받아 첨부 파일로 돌려준다."""
    if "json" in request.headers.get("content-type", ""):
        url = (await _body(request)).get("url")
    else:
        url = (await request.form()).get("url")
    url = url or request.query_params.get("url")
    if not isinstance(url, str) or not url:
        return _bad_request("url 파라미터가 필요합니다")
    status, content, content_type, name = await downloader.proxy_download(url)
    if not content_type:
        # 403·503 은 대개 봇 차단이라, 화면이 사용자 브라우저에서 직접 열도록 상태를 그대로 돌려준다
        log.info("[Download] HTTP %d: %s", status, url)
        return Json({"error": f"다운로드 실패: HTTP {status}"}, status)
    headers = {
        "Content-Type": content_type,
        "Content-Disposition": f'attachment; filename="{name}"',
    }
    return Response(content, headers=headers)


@router.post("/images/page-download")
async def page_download(request: Request) -> Response:
    q = request.query_params
    page_url, download_dir, folder_name = (
        q.get("pageUrl"),
        q.get("downloadDir"),
        q.get("folderName"),
    )
    if not page_url or not download_dir or not folder_name:
        return Json({"message": "pageUrl, downloadDir, folderName은 필수입니다"}, 400)
    return Json(
        await downloader.download_page_images(
            page_url,
            download_dir,
            folder_name,
            q.get("titlePrefix", ""),
            q.get("titleCssQuery", ""),
            parse_int(q.get("minimumKbSize")) or 0,
        )
    )


def _user_id(request: Request) -> str:
    """접속 IP 로 만든 사용자 ID."""
    headers = request.headers
    ip = (
        headers.get("x-forwarded-for", "").split(",")[0].strip()
        or headers.get("proxy-client-ip")
        or headers.get("wl-proxy-client-ip")
        or (request.client.host if request.client else "0.0.0.0")
    )
    return "user_" + ip.replace(".", "_").replace(":", "_")


@router.get("/push/vapid-public-key")
async def vapid_public_key() -> Response:
    return Response(web_push.public_key(), media_type="text/html")


@router.post("/push/subscriptions")
async def subscribe(request: Request) -> Response:
    web_push.subscribe(_user_id(request), await read_json(request))
    return Response()


@router.delete("/push/subscriptions")
async def unsubscribe(request: Request) -> Response:
    web_push.unsubscribe((await read_json(request))["endpoint"])
    return Response()


@router.get("/push/subscriptions")
async def get_subscription(request: Request) -> Response:
    return Json(web_push.find_subscription(_user_id(request)))
