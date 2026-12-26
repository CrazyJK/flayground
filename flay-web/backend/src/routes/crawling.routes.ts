import { Router } from 'express';
import { CrawlRecord } from '../domain/crawling';
import { buildCurlArgs, fetchPageHtml, getCollectStatus, startCollect } from '../services/crawling.service';
import { sseSend } from '../services/sse-emitters';
import { crawlingRepository as repo } from '../sources/crawling-repository';

const router = Router();

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/56.0.2924.87 Safari/537.36';

/**
 * @openapi
 * /crawling/jsoup:
 *   get:
 *     tags: [Crawling]
 *     summary: URL의 HTML을 fetch하여 반환
 *     parameters:
 *       - in: query
 *         name: url
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: HTML 콘텐츠
 *         content:
 *           text/html: {}
 *       400:
 *         description: url 파라미터 누락
 */
router.get('/crawling/jsoup', async (req, res, next) => {
  const url = req.query.url as string;
  if (!url) {
    res.status(400).json({ error: 'url 파라미터가 필요합니다' });
    return;
  }

  console.log(`[Crawling] jsoup 시작: ${url}`);
  const startTime = Date.now();
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT },
    });
    const html = await response.text();
    console.log(`[Crawling] jsoup 완료: ${url} (${html.length} bytes, ${Date.now() - startTime}ms)`);
    res.type('text/html').send(html);
  } catch (e: any) {
    console.error(`[Crawling] jsoup 오류: ${url} - ${e.message} (${Date.now() - startTime}ms)`);
    next(e);
  }
});

/**
 * @openapi
 * /crawling/curl:
 *   get:
 *     tags: [Crawling]
 *     summary: curl로 URL 다운로드 (SSE로 결과 전달)
 *     parameters:
 *       - in: query
 *         name: url
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       204:
 *         description: 요청 수락
 *       400:
 *         description: url 파라미터 누락 또는 http(s) 주소가 아님
 */
router.get('/crawling/curl', (req, res) => {
  const url = req.query.url as string;
  if (!url) {
    res.status(400).json({ error: 'url 파라미터가 필요합니다' });
    return;
  }

  if (!buildCurlArgs(url)) {
    res.status(400).json({ error: 'http(s) 주소만 가능합니다' });
    return;
  }

  console.log(`[Crawling] curl 시작: ${url}`);

  // 비동기로 가져오고 즉시 204 응답. 결과는 SSE(CURL)로 전달한다.
  fetchPageHtml(url)
    .then((html) => sseSend({ type: 'CURL', message: html, url }))
    // 실패는 error 필드로 구분해 전달한다(프런트가 자동 재시도 판단에 사용).
    .catch((e: Error) => sseSend({ type: 'CURL', message: '', url, error: e.message }));

  res.status(204).end();
});

/**
 * @openapi
 * /crawling/records/lookup:
 *   post:
 *     tags: [Crawling]
 *     summary: 품번 목록의 본 기록 조회 (존재하는 것만)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [opusList]
 *             properties:
 *               opusList: { type: array, items: { type: string } }
 *     responses:
 *       200:
 *         description: 품번 → { opus, date(ms epoch) }
 *       400:
 *         description: opusList 형식 오류
 */
router.post('/crawling/records/lookup', (req, res) => {
  const { opusList } = req.body as { opusList?: unknown };
  if (!Array.isArray(opusList) || !opusList.every((o) => typeof o === 'string')) {
    res.status(400).json({ error: 'opusList(string[]) 가 필요합니다' });
    return;
  }
  res.json(repo.lookupSeen(opusList));
});

/**
 * @openapi
 * /crawling/records/{opus}:
 *   put:
 *     tags: [Crawling]
 *     summary: 본 기록 저장 (upsert)
 *     parameters:
 *       - in: path
 *         name: opus
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [date]
 *             properties:
 *               date: { type: number, description: 본 시각(ms epoch) }
 *     responses:
 *       200:
 *         description: 저장한 기록 { opus, date }
 *       400:
 *         description: date 형식 오류
 */
router.put('/crawling/records/:opus', (req, res) => {
  const { date } = req.body as { date?: unknown };
  if (typeof date !== 'number' || !Number.isFinite(date)) {
    res.status(400).json({ error: 'date(number) 가 필요합니다' });
    return;
  }
  res.json(repo.putSeen(req.params.opus, date));
});

/**
 * @openapi
 * /crawling/records/import:
 *   post:
 *     tags: [Crawling]
 *     summary: 본 기록 일괄 가져오기 (upsert, 기존 date 가 더 크면 유지)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [records]
 *             properties:
 *               records:
 *                 type: array
 *                 items:
 *                   type: object
 *                   properties:
 *                     opus: { type: string }
 *                     date: { type: number }
 *     responses:
 *       200:
 *         description: "{ imported: 실제로 추가·갱신된 건수, total: 가져온 뒤 전체 본 기록 건수 }"
 *       400:
 *         description: records 형식 오류
 */
router.post('/crawling/records/import', (req, res) => {
  const { records } = req.body as { records?: unknown };
  const valid = Array.isArray(records) && records.every((r) => r && typeof r.opus === 'string' && r.opus !== '' && typeof r.date === 'number' && Number.isFinite(r.date));
  if (!valid) {
    res.status(400).json({ error: 'records([{ opus: string, date: number }]) 가 필요합니다' });
    return;
  }
  const imported = repo.importSeen(records as CrawlRecord[]);
  res.json({ imported, total: repo.countSeen() });
});

/**
 * @openapi
 * /crawling/collect:
 *   post:
 *     tags: [Crawling]
 *     summary: 목록 수집 잡 시작 (동시 1개)
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               maxPages: { type: integer, minimum: 1, maximum: 50, default: 10 }
 *               refresh: { type: boolean, default: false, description: "이미 아는 항목을 만나도 멈추지 않고 maxPages 까지 다시 읽어 수집한 포스트의 내용(커버 주소 등)을 새로 받는다" }
 *     responses:
 *       202:
 *         description: 시작함. 상태 객체
 *       400:
 *         description: maxPages 범위 오류
 *       409:
 *         description: 이미 실행 중. 현재 상태 객체
 */
router.post('/crawling/collect', (req, res) => {
  const maxPages = (req.body as { maxPages?: unknown })?.maxPages ?? 10;
  if (typeof maxPages !== 'number' || !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 50) {
    res.status(400).json({ error: 'maxPages 는 1~50 정수여야 합니다' });
    return;
  }
  const { started, status } = startCollect(maxPages, (req.body as { refresh?: unknown })?.refresh === true);
  res.status(started ? 202 : 409).json(status);
});

/**
 * @openapi
 * /crawling/collect/status:
 *   get:
 *     tags: [Crawling]
 *     summary: 수집 잡 상태
 *     responses:
 *       200:
 *         description: "{ status, page, maxPages, collected, newCount, stoppedReason, error, startedAt, finishedAt }"
 */
router.get('/crawling/collect/status', (_req, res) => {
  res.json(getCollectStatus());
});

/**
 * @openapi
 * /crawling/posts:
 *   get:
 *     tags: [Crawling]
 *     summary: 수집 포스트 목록 (collected_at 내림차순, 동률이면 소스 페이지·삽입 순서)
 *     parameters:
 *       - in: query
 *         name: unseen
 *         schema: { type: boolean, default: false }
 *         description: true 면 본 기록이 없는 것만
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 60, maximum: 200 }
 *       - in: query
 *         name: offset
 *         schema: { type: integer, default: 0 }
 *     responses:
 *       200:
 *         description: "{ total, items: [{ opus, opusHref, cover, release, posted, postedHref, title, actressList, downloadList, tagList, collectedAt, seenAt }] }"
 */
router.get('/crawling/posts', (req, res) => {
  const unseen = req.query.unseen === 'true';
  const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? '60'), 10) || 60, 1), 200);
  const offset = Math.max(parseInt(String(req.query.offset ?? '0'), 10) || 0, 0);
  res.json(repo.listPosts(unseen, limit, offset));
});

export default router;
