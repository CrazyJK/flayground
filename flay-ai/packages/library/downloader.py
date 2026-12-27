"""내려받기 — URL 프록시와 페이지의 이미지 저장."""

from __future__ import annotations

import asyncio
import logging
import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
import lxml.html

from packages.library.errors import HttpError
from packages.library.settings import ensure_writable, flay_config

log = logging.getLogger(__name__)

MAX_REDIRECTS = 5
_IMAGE_EXTS = {"png", "jpg", "jpeg", "gif", "webp", "bmp"}
_TYPE_EXTS = {
    "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp",
}  # fmt: skip
_DISPOSITION = re.compile(r"""filename[^;=\n]*=["']?([^"';\n]+)""")
# 선택자의 조각: 결합자 / *·태그 / #id / .class / [속성] / :위치
_CSS_TOKEN = re.compile(
    r"""\s*([>+~,])\s*|(\s+)|(\*|[\w-]+)|\#([\w-]+)|\.([\w-]+)"""
    r"""|\[\s*([\w-]+)\s*(?:([*^$]?=)\s*("[^"]*"|'[^']*'|[\w-]+)\s*)?\]"""
    r"""|:(first-child|last-child|nth-child\(\s*\d+\s*\))"""
)


def http_client(**kwargs: Any) -> httpx.AsyncClient:
    """외부 요청에 쓰는 클라이언트."""
    return httpx.AsyncClient(**kwargs)


async def proxy_download(url: str) -> tuple[int, bytes, str, str]:
    """URL 을 대신 받는다.

    Returns:
        (원본 상태 코드, 본문, Content-Type, 파일 이름). 2xx 가 아니면 본문·형식·이름은 비어 있다.
    """
    async with http_client(follow_redirects=True, timeout=300.0) as client:
        response = await client.get(url)
    if not response.is_success:
        return response.status_code, b"", "", ""
    # 헤더 값은 다시 헤더로 내보내야 하므로 latin-1 로 읽는다
    headers = {k.lower(): v.decode("latin-1") for k, v in response.headers.raw}
    match = _DISPOSITION.search(headers.get(b"content-disposition", ""))
    last = httpx.URL(url).raw_path.split(b"?")[0].decode("latin-1").rsplit("/", 1)[-1]
    name = match.group(1) if match else last or "downloaded_file"
    content_type = headers.get(b"content-type") or "application/octet-stream"
    return response.status_code, response.content, content_type, name


def css_to_xpath(selector: str) -> str:
    """제목 선택자를 XPath 로 바꾼다. 태그·id·class·속성·자식 위치와 결합자만 지원하고 나머지는 ValueError."""
    paths: list[str] = []
    axis, tag, conditions = "descendant-or-self::", "", ""
    pos = 0
    text = selector.strip()

    def step() -> str:
        if not tag and not conditions:
            raise ValueError(f"지원하지 않는 선택자: {selector}")
        # 인접 형제는 바로 다음 요소 하나가 대상이어야 한다
        if axis == "+":
            return f"following-sibling::*[1]/self::{tag or '*'}{conditions}"
        return f"{axis}{tag or '*'}{conditions}"

    path: list[str] = []
    while pos < len(text):
        m = _CSS_TOKEN.match(text, pos)
        if not m:
            raise ValueError(f"지원하지 않는 선택자: {selector}")
        pos = m.end()
        combinator, space, name, ident, cls, attr, op, value, pseudo = m.groups()
        if combinator or space:
            path.append(step())
            tag, conditions = "", ""
            if combinator == ",":
                paths.append("/".join(path))
                path, axis = [], "descendant-or-self::"
            else:
                axis = {">": "child::", "+": "+", "~": "following-sibling::", None: "descendant::"}[
                    combinator
                ]
        elif name:
            tag = name.lower()
        elif ident:
            conditions += f'[@id="{ident}"]'
        elif cls:
            conditions += f'[contains(concat(" ", normalize-space(@class), " "), " {cls} ")]'
        elif attr:
            if not op:
                conditions += f"[@{attr}]"
                continue
            v = value.strip("\"'")
            quoted = f"'{v}'" if '"' in v else f'"{v}"'
            conditions += {
                "=": f"[@{attr}={quoted}]",
                "*=": f"[contains(@{attr}, {quoted})]",
                "^=": f"[starts-with(@{attr}, {quoted})]",
                "$=": f"[substring(@{attr}, string-length(@{attr}) - {len(v) - 1}) = {quoted}]",
            }[op]
        elif pseudo == "first-child":
            conditions += "[not(preceding-sibling::*)]"
        elif pseudo == "last-child":
            conditions += "[not(following-sibling::*)]"
        else:
            conditions += (
                f"[count(preceding-sibling::*) = {int(re.sub(r'[^0-9]', '', pseudo)) - 1}]"
            )
    path.append(step())
    paths.append("/".join(path))
    return " | ".join(paths)


def _check_target(download_dir: str, save_dir: str) -> None:
    """저장 위치가 설정의 `imagePaths` 아래가 아니면 400."""
    roots = [Path(p).resolve() for p in flay_config()["imagePaths"]]
    for target in (download_dir, save_dir):
        resolved = Path(target).resolve()
        if not any(resolved.is_relative_to(root) for root in roots):
            raise HttpError(400, f"imagePaths 아래에만 저장할 수 있습니다: {target}")


async def _save_image(
    client: httpx.AsyncClient, url: str, dest: str, stem: str, minimum: int
) -> str | None:
    """이미지 하나를 저장한다. 이미지가 아니거나 작거나 실패하면 None."""
    try:
        response = await client.get(url)
        content_type = response.headers.get("content-type", "")
        if response.status_code != 200 or not content_type.startswith("image/"):
            return None
        data = response.content
        if len(data) < minimum:
            return None
        ext = os.path.splitext(urlparse(url).path)[1][1:].lower()
        if ext not in _IMAGE_EXTS:
            ext = _TYPE_EXTS.get(content_type.split(";")[0].strip(), "jpg")
        path = Path(dest) / f"{stem}.{ext}"
        number = 1
        # 같은 이름의 다른 이미지는 덮어쓰지 않는다
        while path.exists() and path.read_bytes() != data:
            number += 1
            path = Path(dest) / f"{stem}_{number}.{ext}"
        path.write_bytes(data)
        return str(path)
    except Exception as e:
        log.warning("[PageDownload] 이미지 실패: %s - %s", url, e)
        return None


async def download_page_images(
    page_url: str,
    download_dir: str,
    folder_name: str,
    title_prefix: str,
    title_css_query: str,
    minimum_kb_size: int,
) -> dict[str, Any]:
    """페이지의 `img` 를 모두 받아 `download_dir/folder_name` 에 저장한다.

    Returns:
        `{pageUrl, localPath, message, result, imageFiles, imageUrls}`. 처리 중 오류는 `result: false`.
    """
    ensure_writable()
    save_dir = os.path.normpath(os.path.join(download_dir, folder_name.lstrip("/\\")))
    _check_target(download_dir, save_dir)
    result: dict[str, Any] = {
        "pageUrl": page_url, "localPath": "", "message": "", "result": False,
        "imageFiles": [], "imageUrls": [],
    }  # fmt: skip
    try:
        timeout = float(flay_config().get("jsoupTimeout") or 60)  # 초
        try:
            async with http_client(
                follow_redirects=True, max_redirects=MAX_REDIRECTS, timeout=timeout
            ) as client:
                page = await client.get(page_url)
        except httpx.TooManyRedirects as e:
            raise RuntimeError(f"리다이렉트가 너무 많습니다: {page_url}") from e
        except httpx.TimeoutException as e:
            raise RuntimeError(f"Timeout: {page_url}") from e
        parser = lxml.html.HTMLParser(encoding="utf-8")
        doc = lxml.html.document_fromstring(
            page.content.decode("utf-8", "replace").encode(), parser=parser
        )

        image_urls = [urljoin(page_url, src.strip()) for src in doc.xpath("//img/@src") if src]
        result["imageUrls"] = image_urls

        title = title_prefix
        if not title and title_css_query:
            found = doc.xpath(css_to_xpath(title_css_query))
            title = found[0].text_content().strip() if found else ""
        title = title or "".join(t.text_content() for t in doc.xpath("//title")).strip() or page_url
        # 파일 이름에 못 쓰는 문자를 빼고 길이 제한을 넘지 않게 자른다
        title = re.sub(r"\s+", "_", re.sub(r'[:\\/%*?|"<>]', "", title))[:100]

        os.makedirs(save_dir, exist_ok=True)
        result["localPath"] = save_dir

        async with http_client(timeout=httpx.Timeout(30.0, pool=None)) as client:
            saved = await asyncio.gather(
                *(
                    _save_image(client, url, save_dir, f"{title}-{i:04d}", minimum_kb_size * 1024)
                    for i, url in enumerate(image_urls, 1)
                )
            )
        result["imageFiles"] = [path for path in saved if path]
        result["result"] = True
        result["message"] = f"{len(result['imageFiles'])}/{len(image_urls)} 이미지 다운로드 완료"
    except Exception as e:
        log.error("[PageDownload] 오류: %s - %s", page_url, e)
        result["message"] = str(e)
    return result
