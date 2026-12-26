import { Router } from 'express';
import { createTag, Tag } from '../domain/tag';
import * as flayService from '../services/flay.service';
import { sseSend } from '../services/sse-emitters';
import * as videoService from '../services/video-info.service';
import { tagInfoSource } from '../sources/info-sources';

const router = Router();

/**
 * 새 ID 를 할당해 태그를 만든다. 요청에 없는 값은 기본값으로 채운다.
 * @param body 요청 본문의 태그(id 는 무시)
 * @returns 저장된 태그
 */
function createNewTag(body: Partial<Tag>): Tag {
  const id = tagInfoSource.getList().reduce((max, t) => Math.max(max, t.id), 0) + 1;
  return tagInfoSource.create({ ...createTag(id), ...body, id });
}

/**
 * @openapi
 * /info/tags:
 *   get:
 *     tags: [Tag]
 *     summary: 전체 Tag 목록
 *     parameters:
 *       - in: query
 *         name: include
 *         schema: { type: string, enum: [count] }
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
 *                 $ref: '#/components/schemas/Tag'
 */
router.get('/info/tags', (req, res) => {
  const { include, search } = req.query;

  if (include === 'count') {
    // 태그별 사용 Flay 수를 한 번의 순회로 센다
    const counts = new Map<number, number>();
    for (const flay of flayService.list()) {
      for (const id of new Set(flay.video.tags.map((t) => t.id))) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    const result = tagInfoSource.getList().map((tag) => ({
      id: tag.id,
      name: tag.name,
      group: tag.group,
      description: tag.description,
      count: counts.get(tag.id) ?? 0,
    }));
    return res.json(result);
  }
  if (search) {
    return res.json(tagInfoSource.getList().filter((t) => JSON.stringify(t).includes(search as string)));
  }
  res.json(tagInfoSource.getList());
});

/**
 * @openapi
 * /info/tags/{id}:
 *   get:
 *     tags: [Tag]
 *     summary: Tag 조회
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: integer }
 *     responses:
 *       200:
 *         description: 성공
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Tag'
 */
router.get('/info/tags/:id', (req, res) => {
  res.json(tagInfoSource.get(parseInt(req.params.id, 10)));
});

/**
 * @openapi
 * /info/tags:
 *   post:
 *     tags: [Tag]
 *     summary: 신규 생성
 *     parameters:
 *       - in: query
 *         name: opus
 *         schema: { type: string }
 *         description: 지정 시 해당 opus에도 태그 추가
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Tag'
 *     responses:
 *       200:
 *         description: 성공
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Tag'
 */
router.post('/info/tags', (req, res) => {
  const opus = req.query.opus as string | undefined;
  // 없는 opus 면 태그를 만들기 전에 404
  if (opus) videoService.get(opus);

  const created = createNewTag(req.body);
  sseSend(created);

  // opus 쿼리 파라미터가 있으면 해당 video에 태그 추가 후 저장
  if (opus) videoService.toggleTag(opus, created, true);

  res.json(created);
});

/**
 * @openapi
 * /info/tags:
 *   patch:
 *     tags: [Tag]
 *     summary: 수정
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Tag'
 *     responses:
 *       204:
 *         description: 성공
 */
router.patch('/info/tags', (req, res) => {
  const tag: Tag = req.body;
  tagInfoSource.update(tag);
  sseSend(tag);
  res.sendStatus(204);
});

/**
 * @openapi
 * /info/tags:
 *   put:
 *     tags: [Tag]
 *     summary: id > 0 수정, else 신규
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Tag'
 *     responses:
 *       204:
 *         description: 성공
 */
router.put('/info/tags', (req, res) => {
  const tag: Tag = req.body;
  if (tag.id > 0) {
    tagInfoSource.update(tag);
    sseSend(tag);
  } else {
    sseSend(createNewTag(tag));
  }
  res.sendStatus(204);
});

/**
 * @openapi
 * /info/tags:
 *   delete:
 *     tags: [Tag]
 *     summary: 삭제
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Tag'
 *     responses:
 *       204:
 *         description: 성공
 */
router.delete('/info/tags', (req, res) => {
  const tag: Tag = req.body;
  // 없는 태그면 아무것도 바꾸기 전에 404
  const stored = tagInfoSource.get(tag.id);
  // 모든 Video에서 해당 태그 제거
  videoService.removeTag(stored);
  tagInfoSource.delete(stored.id);
  // group 이 없으면 SSE 가 TAG 이벤트로 보내지 않는다
  sseSend({ ...createTag(stored.id), ...stored });
  res.sendStatus(204);
});

export default router;
