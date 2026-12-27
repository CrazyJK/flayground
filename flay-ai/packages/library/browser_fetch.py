"""실제 크롬(설치된 Chrome, 화면 표시)으로 페이지를 받는다.

curl 이 막히는 Cloudflare 챌린지를 실제 크롬은 통과한다. 전용 프로필(data_dir/chrome-profile)을 계속 쓰므로
한 번 통과한 쿠키가 남는다. 처음(또는 쿠키 만료 뒤)에는 크롬 창에서 확인을 눌러야 할 수 있다.
"""

from __future__ import annotations

import asyncio
import re
from typing import Any

from packages.library.errors import HttpError
from packages.library.settings import data_dir, ensure_writable

CHALLENGE_WAIT = 60.0  # 사용자가 체크박스를 눌러야 하는 경우를 감안한 대기 상한(초)
POLL = 0.5

_CHALLENGE_TITLE = re.compile(r"<title>\s*Just a moment\.\.\.\s*</title>", re.IGNORECASE)
_CHALLENGE_MARK = re.compile(r"__cf_chl|cf-chl-|challenge-platform", re.IGNORECASE)

_playwright: Any = None
_context: Any = None
_lock = asyncio.Lock()


def is_challenge_page(html: str) -> bool:
    """Cloudflare 챌린지(차단) 페이지인지."""
    head = html[:20_000]
    return bool(_CHALLENGE_TITLE.search(head) or _CHALLENGE_MARK.search(head))


def _on_close(_: Any) -> None:
    """사용자가 창을 닫으면 다음 요청에서 다시 띄운다."""
    global _context
    _context = None


async def _get_context() -> Any:
    """브라우저 컨텍스트를 하나만 띄워 함께 쓴다. playwright 가 없으면 503."""
    global _playwright, _context
    async with _lock:
        if _context is None:
            try:
                from playwright.async_api import async_playwright
            except ImportError as e:
                raise HttpError(
                    503, "playwright 가 필요합니다 (flay-ai/.venv 에 playwright 설치)"
                ) from e
            if _playwright is None:
                _playwright = await async_playwright().start()
            # 설치된 크롬을 화면에 띄워야 챌린지 쿠키가 유효하다
            _context = await _playwright.chromium.launch_persistent_context(
                str(data_dir() / "chrome-profile"),
                channel="chrome",
                headless=False,
                no_viewport=True,
                args=["--window-size=1200,900", "--disable-blink-features=AutomationControlled"],
            )
            _context.on("close", _on_close)
        return _context


async def fetch_html(url: str) -> str:
    """크롬으로 열어 챌린지가 끝난 뒤의 HTML 을 돌려준다. 대기 상한 안에 못 넘기면 오류."""
    ensure_writable()
    page = await (await _get_context()).new_page()
    try:
        await page.goto(url, wait_until="domcontentloaded", timeout=30_000)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + CHALLENGE_WAIT
        while True:
            # 챌린지를 통과하면 페이지가 스스로 이동하며, 이동 중의 content() 는 실패한다
            try:
                html: str | None = await page.content()
            except Exception:
                html = None
            if html is not None and not is_challenge_page(html):
                return html
            if loop.time() > deadline:
                raise RuntimeError("Cloudflare 챌린지를 통과하지 못했습니다(크롬 창에서 확인 필요)")
            await asyncio.sleep(POLL)
    finally:
        try:
            await page.close()
        except Exception:
            pass
