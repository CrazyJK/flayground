"""이미지/얼굴 검색 라우터 (AI_PLAN.md §10 M4).

엔드포인트:
- POST /api/image/search/text   {query, limit}                -> CLIP text -> posters_clip
- POST /api/image/search        (multipart: file)              -> CLIP image -> posters_clip
- POST /api/face/search         (multipart: file)              -> InsightFace -> faces 클러스터 집계
"""

from __future__ import annotations

import io
import logging
import time
from collections import Counter
from typing import Any

import numpy as np
from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from PIL import Image
from pydantic import BaseModel
from qdrant_client.http import models as qm

from apps.api.routers._gpu import keep_only
from packages.indexer.caption_posters import COLLECTION as POSTER_CAPTION
from packages.indexer.db import connect
from packages.indexer.embed_clip import COLLECTION as POSTERS_CLIP
from packages.indexer.embed_clip import _load_model as _load_clip
from packages.indexer.embed_text import _embedder, _qdrant
from packages.indexer.faces import COLLECTION as FACES
from packages.indexer.faces import _load_face_app
from packages.rag.tools import _video_to_hit

log = logging.getLogger(__name__)
router = APIRouter()


# --- 모델 ---------------------------------------------------------


class ImageTextSearchRequest(BaseModel):
    query: str
    limit: int = 12
    kind: str | None = None  # 'instance' | 'archive' | None


def _kind_filter(kind: str | None) -> qm.Filter | None:
    if kind not in ("instance", "archive"):
        return None
    return qm.Filter(must=[qm.FieldCondition(key="kind", match=qm.MatchValue(value=kind))])


def _clip_search_best_per_opus(vec: list[float], limit: int, kind: str | None):
    """posters_clip 검색. 포스터당 7타일 점이 있으므로 opus 로 그룹핑해
    포스터별 최고 점수 1점만 반환(같은 포스터가 결과를 도배하는 것 방지)."""
    groups = (
        _qdrant()
        .query_points_groups(
            collection_name=POSTERS_CLIP,
            query=vec,
            group_by="opus",
            limit=limit,
            group_size=1,
            query_filter=_kind_filter(kind),
            with_payload=True,
        )
        .groups
    )
    return [g.hits[0] for g in groups if g.hits]


def _hits_from_posters(points) -> list[dict[str, Any]]:
    """posters_clip 검색 결과 → video hit 형식 (RAG tool과 동일)."""
    conn = connect()
    out = []
    try:
        for p in points:
            opus = p.payload.get("opus") if p.payload else None
            if not opus:
                continue
            hit = _video_to_hit(conn, opus)
            if hit:
                hit["score"] = round(float(p.score), 4)
                out.append(hit)
    finally:
        conn.close()
    return out


def _hits_from_opus(opus_list: list[str], score_map: dict[str, float]) -> list[dict[str, Any]]:
    """opus 리스트 → video hit 형식 (RRF 결합 결과용)."""
    conn = connect()
    out = []
    try:
        for opus in opus_list:
            hit = _video_to_hit(conn, opus)
            if hit:
                hit["score"] = round(float(score_map.get(opus, 0.0)), 4)
                out.append(hit)
    finally:
        conn.close()
    return out


RRF_K = 60


def _rrf_merge(*point_lists) -> tuple[list[str], dict[str, float]]:
    """여러 검색 결과(points)를 RRF(rank 기반)로 결합. (정렬된 opus, opus별 최대 raw score)."""
    rrf: dict[str, float] = {}
    raw: dict[str, float] = {}
    for pts in point_lists:
        for rank, p in enumerate(pts):
            opus = (p.payload or {}).get("opus")
            if not opus:
                continue
            rrf[opus] = rrf.get(opus, 0.0) + 1.0 / (RRF_K + rank + 1)
            raw[opus] = max(raw.get(opus, 0.0), float(p.score))
    ordered = sorted(rrf, key=lambda o: rrf[o], reverse=True)
    return ordered, raw


def _caption_search(query: str, limit: int, kind: str | None):
    """bge-m3 로 질의 임베딩 → poster_caption 검색. 컬렉션 없으면(캡션 미실행) 빈 결과."""
    try:
        vec = _embedder().encode([query], normalize_embeddings=True)[0].tolist()
        return (
            _qdrant()
            .query_points(
                collection_name=POSTER_CAPTION,
                query=vec,
                limit=limit,
                query_filter=_kind_filter(kind),
                with_payload=True,
            )
            .points
        )
    except Exception as e:
        log.debug("caption search skipped (poster_caption 미존재 가능): %s", e)
        return []


# --- 텍스트 → 포스터 (CLIP + 캡션 하이브리드) --------------------


@router.post("/api/image/search/text")
def image_search_text(req: ImageTextSearchRequest) -> dict[str, Any]:
    import open_clip
    import torch

    keep_only("clip", "embed")  # CLIP 과 캡션 검색의 텍스트 임베딩만 남긴다

    from packages.settings import load_config

    pool = max(req.limit * 2, 20)  # RRF 결합 여유분

    # 1) CLIP 텍스트 → posters_clip (시각 유사)
    model, _, device = _load_clip()
    cfg = load_config()
    tokenizer = open_clip.get_tokenizer(cfg["models"]["clip_model"])
    toks = tokenizer([req.query]).to(device)
    with torch.no_grad():
        feats = model.encode_text(toks)
        feats = feats / feats.norm(dim=-1, keepdim=True)
    clip_vec = feats[0].cpu().tolist()
    clip_pts = _clip_search_best_per_opus(clip_vec, pool, req.kind)

    # 2) bge-m3 캡션 → poster_caption (한국어 자연어 의미; 캡션 미실행 시 빈 결과)
    cap_pts = _caption_search(req.query, pool, req.kind)

    # 3) RRF 결합 후 상위 limit
    ordered, raw = _rrf_merge(clip_pts, cap_pts)
    return {"items": _hits_from_opus(ordered[: req.limit], raw)}


# --- CLIP image upload -------------------------------------------


def _read_image(file: UploadFile) -> Image.Image:
    try:
        data = file.file.read()
        return Image.open(io.BytesIO(data)).convert("RGB")
    except Exception as e:
        raise HTTPException(400, f"invalid image: {e}") from None


@router.post("/api/image/search")
def image_search(
    file: UploadFile = File(...),
    limit: int = Query(12, ge=1, le=50),
    kind: str | None = Query(None),
) -> dict[str, Any]:
    import torch

    keep_only("clip")
    im = _read_image(file)
    model, preprocess, device = _load_clip()
    batch = preprocess(im).unsqueeze(0).to(device)
    with torch.no_grad():
        feats = model.encode_image(batch)
        feats = feats / feats.norm(dim=-1, keepdim=True)
    vec = feats[0].cpu().tolist()
    res = _clip_search_best_per_opus(vec, limit, kind)
    return {"items": _hits_from_posters(res)}


# --- Face upload --------------------------------------------------

# 배우 이름 자리에 들어가는 미상 표기 — 한 사람이 아니므로 닮은 배우 순위에서 뺀다
_NON_PERSON_NAMES = {"amateur"}


def _rank_actresses(
    scored: list[tuple[float, int | None, str | None]],
    cluster_names: dict[int, str],
    top_k: int,
) -> list[dict[str, Any]]:
    """가까운 얼굴 목록에서 "닮은 배우" 순위를 만든다.

    무엇을: 얼굴마다 그 얼굴의 배우를 정하고, 배우별로 닮은 정도를 합산해 내림차순 정렬한다.
    왜: 얼굴 개수(다수결)로 세면 50번째로 가까운 얼굴도 1번째와 같은 한 표라, 컬렉션에 얼굴이
        많은 배우가 실제로 더 가까운 배우를 앞지른다. 가까운 얼굴일수록 크게 반영해야 한다.
    어떻게: 얼굴의 기여 = (그 얼굴의 유사도 - 가져온 얼굴 중 최저 유사도) x 가중치.
        가중치는 클러스터 라벨로 배우를 알면 2, 단독 출연작이라 알면 1(둘 다면 합산).
        최저 유사도 근처의 얼굴은 기여가 0 에 가까워, 개수만 많은 배우가 위로 오지 않는다.

    Args:
        scored: 얼굴별 (유사도, cluster_id 또는 None, 단독 출연 배우 이름 또는 None).
        cluster_names: cluster_id -> 배우 이름(라벨 있는 클러스터만).
        top_k: 반환할 배우 수.

    Returns:
        [{"name", "faces"(가까운 얼굴 중 그 배우 얼굴 수), "best_score"(그중 최고 유사도),
          "likeness"(정렬 기준 점수)}] — likeness 내림차순, 같으면 best_score 내림차순.
    """
    if not scored:
        return []
    floor = min(score for score, _, _ in scored)
    likeness: dict[str, float] = {}
    faces: Counter[str] = Counter()
    best: dict[str, float] = {}
    for score, cid, solo in scored:
        weights: Counter[str] = Counter()
        if cid is not None and cid in cluster_names:
            weights[cluster_names[cid]] += 2
        if solo:
            weights[solo] += 1
        for name, w in weights.items():
            if name.lower() in _NON_PERSON_NAMES:
                continue
            likeness[name] = likeness.get(name, 0.0) + w * (score - floor)
            faces[name] += 1
            best[name] = max(best.get(name, 0.0), score)
    order = sorted(likeness, key=lambda n: (likeness[n], best[n]), reverse=True)
    return [
        {
            "name": n,
            "faces": faces[n],
            "best_score": round(best[n], 4),
            "likeness": round(likeness[n], 4),
        }
        for n in order[:top_k]
    ]


@router.post("/api/face/search")
def face_search(
    file: UploadFile = File(...),
    top_k: int = Query(5, ge=1, le=20, description="반환 배우 수"),
    face_neighbors: int = Query(
        50, ge=10, le=200, description="배우 순위 계산에 쓸 가까운 얼굴 수"
    ),
) -> dict[str, Any]:
    keep_only("faces")
    t0 = time.time()
    im = _read_image(file)
    arr = np.array(im)[:, :, ::-1]  # BGR

    fa = _load_face_app()
    faces = fa.get(arr)
    if not faces:
        return {
            "actresses": [],
            "neighbors": [],
            "elapsed_ms": int((time.time() - t0) * 1000),
            "message": "no face detected",
        }

    # 가장 큰(면적) 얼굴 사용
    def _area(f) -> float:
        x1, y1, x2, y2 = f.bbox.tolist()
        return max(0.0, x2 - x1) * max(0.0, y2 - y1)

    f0 = max(faces, key=_area)
    emb = getattr(f0, "normed_embedding", None)
    if emb is None:
        emb = f0.embedding / (np.linalg.norm(f0.embedding) + 1e-9)
    vec = emb.tolist()

    qc = _qdrant()
    res = qc.query_points(
        collection_name=FACES,
        query=vec,
        limit=face_neighbors,
        with_payload=True,
    ).points

    # 가까운 얼굴 상위 10개(화면 표시용)와, 배우 순위 계산에 쓸 얼굴별 (유사도, 클러스터, 단독 출연 배우).
    # 한 포스터에서 얼굴이 여러 개 검출되므로, 표시용은 품번마다 가장 가까운 얼굴 하나만 남긴다.
    neighbors_out: list[dict[str, Any]] = []
    shown_opus: set[Any] = set()
    scored: list[tuple[float, int | None, str | None]] = []
    for p in res:
        pl = p.payload or {}
        cid = pl.get("cluster_id")
        cid = cid if isinstance(cid, int) else None
        score = float(p.score)
        # actresses payload 는 단독 출연일 때만 "이 얼굴 = 이 배우" 신호로 쓴다
        actrs = pl.get("canonical_actresses") or []
        solo = actrs[0] if isinstance(actrs, list) and len(actrs) == 1 and actrs[0] else None
        scored.append((score, cid, solo))
        if len(neighbors_out) < 10 and pl.get("opus") not in shown_opus:
            shown_opus.add(pl.get("opus"))
            neighbors_out.append(
                {
                    "opus": pl.get("opus"),
                    "face_idx": pl.get("face_idx"),
                    "cluster_id": cid,
                    "score": round(score, 4),
                    "actresses": actrs,
                }
            )

    # 클러스터 → canonical_name 조회
    cluster_names: dict[int, str] = {}
    cluster_ids = sorted({cid for _, cid, _ in scored if cid is not None})
    if cluster_ids:
        conn = connect()
        try:
            placeholders = ",".join("?" for _ in cluster_ids)
            rows = conn.execute(
                f"SELECT cluster_id, canonical_name FROM face_clusters "
                f"WHERE cluster_id IN ({placeholders})",
                cluster_ids,
            ).fetchall()
        finally:
            conn.close()
        cluster_names = {
            int(r["cluster_id"]): r["canonical_name"] for r in rows if r["canonical_name"]
        }

    top = _rank_actresses(scored, cluster_names, top_k)

    return {
        "actresses": top,
        "neighbors": neighbors_out,
        "faces_detected": len(faces),
        "elapsed_ms": int((time.time() - t0) * 1000),
    }


# --- 얼굴 클러스터 조회/라벨링 ----------------------------------


class ClusterLabelRequest(BaseModel):
    canonical_name: str | None  # null → 라벨 해제
    confidence: float | None = None


@router.get("/api/face/clusters")
def list_clusters(
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    only_unlabeled: bool = Query(False),
    min_size: int = Query(2, ge=1),
    has_instance: bool = Query(False),
) -> dict[str, Any]:
    conn = connect()
    try:
        where = ["fc.sample_count >= ?"]
        params: list[Any] = [min_size]
        if only_unlabeled:
            where.append("fc.canonical_name IS NULL")
        if has_instance:
            where.append(
                "EXISTS (SELECT 1 FROM poster_faces pf "
                "        JOIN videos v ON v.opus = pf.poster_opus "
                "        WHERE pf.cluster_id = fc.cluster_id AND v.kind = 'instance')"
            )
        where_sql = " AND ".join(where)
        rows = conn.execute(
            f"SELECT fc.cluster_id, fc.canonical_name, fc.sample_count, fc.confidence "
            f"FROM face_clusters fc WHERE {where_sql} "
            f"ORDER BY fc.sample_count DESC LIMIT ? OFFSET ?",
            [*params, limit, offset],
        ).fetchall()
        total = conn.execute(
            f"SELECT COUNT(*) FROM face_clusters fc WHERE {where_sql}",
            params,
        ).fetchone()[0]
    finally:
        conn.close()
    return {
        "items": [dict(r) for r in rows],
        "total": int(total),
        "limit": limit,
        "offset": offset,
    }


@router.get("/api/face/clusters/{cluster_id}/samples")
def cluster_samples(cluster_id: int, limit: int = Query(12, ge=1, le=50)) -> dict[str, Any]:
    conn = connect()
    try:
        # 한 poster_opus 내 같은 클러스터로 분류된 얼굴이 여러 개일 수 있어
        # 라벨링 표시용으로는 face_idx 최소값 한 건만 노출 (중복 카드 방지).
        rows = conn.execute(
            "SELECT pf.poster_opus, pf.face_idx, pf.bbox, "
            "       v.title_ko, v.title_jp, v.studio, "
            "       v.release_year, v.release_month, "
            "       (SELECT GROUP_CONCAT(canonical_name) FROM video_actresses "
            "        WHERE opus = pf.poster_opus) AS actresses "
            "FROM poster_faces pf "
            "JOIN ( "
            "    SELECT poster_opus, MIN(face_idx) AS face_idx "
            "    FROM poster_faces "
            "    WHERE cluster_id = ? "
            "    GROUP BY poster_opus "
            ") s ON s.poster_opus = pf.poster_opus AND s.face_idx = pf.face_idx "
            "LEFT JOIN videos v ON v.opus = pf.poster_opus "
            "WHERE pf.cluster_id = ? "
            "ORDER BY pf.poster_opus LIMIT ?",
            (cluster_id, cluster_id, limit),
        ).fetchall()
        cluster = conn.execute(
            "SELECT cluster_id, canonical_name, sample_count, confidence "
            "FROM face_clusters WHERE cluster_id = ?",
            (cluster_id,),
        ).fetchone()
    finally:
        conn.close()
    if not cluster:
        raise HTTPException(404, "cluster not found")
    items = []
    for r in rows:
        d = dict(r)
        d["actresses"] = (d.get("actresses") or "").split(",") if d.get("actresses") else []
        items.append(d)
    return {"cluster": dict(cluster), "samples": items}


@router.post("/api/face/clusters/{cluster_id}/label")
def label_cluster(cluster_id: int, req: ClusterLabelRequest) -> dict[str, Any]:
    name = req.canonical_name.strip() if req.canonical_name else None
    if name == "":
        name = None
    conf = req.confidence if req.confidence is not None else (1.0 if name else None)
    conn = connect()
    try:
        try:
            with conn:
                cur = conn.execute(
                    "UPDATE face_clusters SET canonical_name = ?, confidence = ? "
                    "WHERE cluster_id = ?",
                    (name, conf, cluster_id),
                )
            # rowcount 체크는 with 블록 밖에서 (commit 완료 후)
            if cur.rowcount == 0:
                raise HTTPException(404, "cluster not found")
        except HTTPException:
            raise
        except Exception as e:
            log.error("label_cluster error cluster_id=%s: %s", cluster_id, e, exc_info=True)
            raise HTTPException(500, f"저장 실패: {e}") from e
    finally:
        conn.close()
    return {"cluster_id": cluster_id, "canonical_name": name, "confidence": conf}


@router.delete("/api/face/clusters/{cluster_id}/samples/{poster_opus}/{face_idx}")
def exclude_sample(cluster_id: int, poster_opus: str, face_idx: int) -> dict[str, Any]:
    """특정 포스터 얼굴을 클러스터에서 제외 (cluster_id = NULL 처리)."""
    conn = connect()
    try:
        try:
            with conn:
                cur = conn.execute(
                    "UPDATE poster_faces SET cluster_id = NULL "
                    "WHERE cluster_id = ? AND poster_opus = ? AND face_idx = ?",
                    (cluster_id, poster_opus, face_idx),
                )
                if cur.rowcount > 0:
                    conn.execute(
                        "UPDATE face_clusters SET sample_count = MAX(0, sample_count - 1) "
                        "WHERE cluster_id = ?",
                        (cluster_id,),
                    )
        except Exception as e:
            log.error(
                "exclude_sample error cluster_id=%s opus=%s: %s",
                cluster_id,
                poster_opus,
                e,
                exc_info=True,
            )
            raise HTTPException(500, f"제외 실패: {e}") from e
    finally:
        conn.close()
    return {"ok": True, "cluster_id": cluster_id, "poster_opus": poster_opus, "face_idx": face_idx}
