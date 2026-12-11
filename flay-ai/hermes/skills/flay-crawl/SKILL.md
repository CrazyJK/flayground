---
name: flay-crawl
description: "Use when asked to fetch or collect new posts (새 포스트, 크롤링, 수집) for the flay crawl list."
version: 1.0.0
author: flayground
platforms: [windows]
metadata:
  hermes:
    tags: [Crawling, Flay]
---

# Flay crawl - collect new posts

The collector is already implemented. Your only job is to run it once and report the result.

**Do not write or edit code. Do not use browser, web, delegation or code-execution tools. Do not read or modify any other file.**

## Steps

1. Decide the maximum number of pages from the request. Default is `50` (the collector stops by itself when it reaches already-known posts, so 50 is only an upper limit). If the user names a page count (for example "3페이지만", "최대 20페이지"), use that number (1-50).
2. Run exactly this one terminal command, changing only the number after `--max-pages`:

```
python "{{SKILL_DIR}}/scripts/collect_new.py" --max-pages 50
```

3. Wait until it finishes. The last output line has this form:
   `RESULT status=<done|error|running> pages=<n> collected=<n> new=<n> stopped=<reason>`
4. Reply in Korean with one or two short sentences, using only the numbers on the RESULT line: `pages` = 읽은 페이지 수, `collected` = 읽은 포스트 수(전체), `new` = 그중 새 포스트 수, and why it stopped. Copy the numbers exactly; do not compute or split them per page.
   - `stopped=known`: 이미 아는 구간에 도달해서 멈춤
   - `stopped=empty`: 마지막 페이지까지 읽음
   - `stopped=maxPages`: 최대 페이지 수에 도달
   - `status=running`: 아직 수집 중(제한 시간 안에 끝나지 않음)

## If it fails

- If the output contains an `ERROR` line or `status=error`, quote that line in your reply and stop. Do not retry and do not try to fix anything.
- If the request is not about collecting posts, reply in Korean that this agent only collects new posts.
