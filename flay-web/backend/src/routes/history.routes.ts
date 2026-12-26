import { Router } from 'express';
import { formatDateTime } from '../domain/history';
import { historyRepository } from '../sources/history-repository';

const router = Router();

/**
 * @openapi
 * /info/histories:
 *   get:
 *     tags: [History]
 *     summary: 전체 History 목록
 *     parameters:
 *       - in: query
 *         name: action
 *         schema: { type: string }
 *       - in: query
 *         name: days
 *         schema: { type: integer }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *     responses:
 *       200:
 *         description: 성공
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/History'
 */
router.get('/info/histories', (req, res) => {
  const { action, days, search } = req.query;

  if (search) {
    const result = historyRepository.search(search as string).sort((a, b) => b.date.localeCompare(a.date));
    return res.json(result);
  }

  if (action) {
    let result = historyRepository
      .list()
      .filter((h) => h.action === (action as string))
      .sort((a, b) => b.date.localeCompare(a.date));

    if (days) {
      const since = new Date();
      since.setDate(since.getDate() - parseInt(days as string, 10));
      // History 날짜는 로컬 시각이므로 기준일도 로컬 시각으로 만든다
      const sinceStr = formatDateTime(since).substring(0, 10);
      result = result.filter((h) => h.date.localeCompare(sinceStr) >= 0);
    }
    return res.json(result);
  }

  res.json(historyRepository.list());
});

export default router;
