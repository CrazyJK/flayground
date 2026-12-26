"""VLM(비전언어모델) 포스터 캡션 -> posters.caption + Qdrant poster_caption.

비전 모델이 커버(포스터) 오른쪽 절반을 보고 한국어 '검색용 장면 설명'을 생성한다. 결과는 두 곳에 쓰인다:
- SQLite posters.caption -> embed_text 의 [장면] 블록으로 videos 임베딩에 합류(검색).
- Qdrant poster_caption -> bge-m3 임베딩(이미지 화면 텍스트->포스터 CLIP+캡션 하이브리드 검색).

- 모델: config.models.vision (예: huihui_ai/qwen3.5-abliterated:9b). Ollama /api/chat.
  생각 단계가 있는 모델은 think=False 로 추론을 꺼서 빠르게 답을 받는다(장당 1.3~2초).
- caption 이 비어있는 포스터만 처리(resumable). 전체 재생성은 force=True.
- 입력은 커버의 오른쪽 절반만: 커버는 오른쪽 절반이 앞면 사진 한 장이고 왼쪽은 작은 사진
  모음이라, 전체를 주면 인원·장면이 왼쪽 사진들과 섞인다.
- 포스터 한 장에 호출 2회: ① 노출 여부를 예/아니오로 묻고 ② 속성을 추출한다. 노출 줄은
  ①이 '예'일 때만 형식에 넣는다 — 형식에 항상 넣어 두면 모델이 없는 노출을 지어낸다.
  ②의 답에 반복 루프(한 줄이 _MAX_LINE 초과)가 있으면 한 번 다시 받는다.
- 프롬프트는 '검색용 변별 속성'(장소/의상/노출/자세/표정/인원/특징)에 집중하고, 거의 모든
  포스터에 해당하는 일반어(화보·포즈·다양한·여성·스튜디오 등)는 금지해 검색 신호를 높인다.
  특징이 없으면 '불명/없음'으로 두게 하고, 저장 시 그 줄을 제거해 문서를 깔끔히 유지.
"""

from __future__ import annotations

import base64
import io
import logging
import sqlite3
import time
from collections.abc import Iterable

import httpx
from PIL import Image
from qdrant_client import QdrantClient
from qdrant_client.http import models as qm

from packages.indexer.db import connect, init_schema
from packages.indexer.embed_text import _embedder, _qdrant, opus_to_id
from packages.indexer.state import update_stage
from packages.ollama import ollama_url
from packages.settings import load_config

log = logging.getLogger(__name__)

COLLECTION = "poster_caption"
VECTOR_DIM = 1024  # bge-m3

# 노출 여부 판정 프롬프트(①). 한 낱말 답만 받는다 — 자유 서술로 물으면 옷을 다 입은
# 커버에도 노출을 지어내지만, 예/아니오 질문에는 일관되게 답한다.
GATE_PROMPT = (
    "이 사진 속 인물이 평소 옷이나 속옷으로 가리는 신체 부위를 맨살로 드러내고 있습니까? "
    "옷이나 속옷으로 가려져 있으면 '아니오'입니다. '예' 또는 '아니오' 한 낱말로만 답하세요."
)

# 검색용 변별 속성 추출 프롬프트(②) = HEAD + (노출이 있을 때만 EXPOSE) + TAIL.
# 핵심: 거의 모든 포스터에 참인 일반어(화보/포즈/다양한/여성/스튜디오 등)는 금지해 검색
# 신호를 높이고, 특징이 없으면 '불명/없음'으로 두게 한다(없는 장면을 지어내지 않게).
# 노출 줄에 부위 예시를 적으면 모델이 예시를 그대로 따라 적으므로 예시를 두지 않는다.
PROMPT_HEAD = (
    "이 AV 커버 앞면 사진을 보고 '검색용 시각 속성'만 한국어로 추출하세요. "
    "사진에 실제로 보이는 것만 적고, 추측·광고문구·커버에 적힌 글자는 쓰지 마세요.\n"
    "반드시 지킬 규칙:\n"
    "- 다음 일반어는 절대 쓰지 마세요(거의 모든 커버에 해당해 검색에 무용): "
    "화보, 포즈, 다양한, 매력적, 여성, 모델, 스튜디오, 인물사진, 콜라주, 이미지.\n"
    "- 안 보이는 것은 억지로 만들지 말고 '불명' 또는 '없음'으로 두세요.\n"
    "- 자세와 표정은 낱말 하나로 끝내지 말고 반드시 서술어가 있는 한 문장으로 쓰세요.\n"
    "- 사진 밖으로 잘려 안 보이는 신체 부위와 그 부위의 옷은 아예 쓰지 마세요.\n"
    "- 머리 색과 머리 길이는 어디에도 쓰지 마세요.\n"
    "다음 형식으로만 출력(한국어):\n"
    "장소: <구체 장소 1개. 해변/교실/사무실/침실/주방/욕실/온천/야외/길거리/차량/수영장/병원/체육관 등. 단색·세트 배경이면 '불명'>\n"
    "의상: <복장 종류(교복/간호사복/수영복/비키니/기모노/정장/드레스/란제리/체육복/메이드복/코스프레/일상복 등)를 먼저 적고, "
    "이어서 사진에 실제로 보이는 옷만 색과 함께 적는다. 하의가 보일 때만 치마인지 바지인지(다리 사이가 갈라져 있는지) 구분해 적고, "
    "하의가 안 보이거나 입지 않았으면 하의는 언급하지 않는다. 이불·시트·수건은 옷이 아니다. 옷을 전혀 입지 않았으면 '알몸'. 모르면 '불명'>\n"
)
PROMPT_EXPOSE = (
    "노출: <옷으로 가려지지 않고 맨살이 드러난 신체 부위를 사진에 보이는 것만 적고, 옷이 벗겨지거나 풀어진 상태면 그 상태도 적는다. "
    "스타킹·속옷·옷으로 덮인 부위와 얼굴·목·팔·손은 적지 않는다>\n"
)
PROMPT_TAIL = (
    "자세: <서 있는지·앉아 있는지·누워 있는지·무릎 꿇었는지·엎드렸는지와 몸이 향한 방향, 보이는 팔과 다리의 위치를 담은 한 문장>\n"
    "표정: <얼굴 표정에 시선 방향과 입 모양까지 담은 한 문장>\n"
    "인원: <보이는 사람을 성별로 나눠 수를 모두 적는다. 뒤에 있거나 몸 일부만 보이는 사람도 센다. "
    "예: 여성 1명 / 여성 2명 / 여성 1명, 남성 2명>\n"
    "특징: <이 커버에서만 알 수 있는 구체 단서 1~2개(소품·배경물·상황). 머리카락·헤어스타일은 특징이 아니므로 쓰지 않는다. 다른 단서가 없으면 '없음'>"
)

# 값이 '불명/없음' 류인 줄은 검색 신호가 없으므로 저장 전에 제거.
_EMPTY_VALUES = {"불명", "없음", "모름", "불명확", "해당없음", "-", ""}
# 정상 줄은 길어도 200자 안팎. 이보다 길면 모델이 같은 구절을 되풀이하는 반복 루프다.
_MAX_LINE = 300


def _clean_caption(text: str) -> str:
    """캡션을 저장용으로 다듬는다. 전부 비면 원본 유지.

    - 값이 비어있는(불명/없음) 줄과 반복 루프로 길어진 줄(_MAX_LINE 초과)을 제거.
    - 형식 안내의 꺾쇠를 따라 쓴 값(`<침실>`)에서 꺾쇠를 벗긴다.
    - 모델이 한자로 섞어 쓰는 '鎖骨'은 한글로 바꾼다.
    """
    kept: list[str] = []
    for line in text.splitlines():
        line = line.strip()
        if not line or len(line) > _MAX_LINE:
            continue
        if ":" in line:
            label, _, val = line.partition(":")
            val = val.strip().strip("<>").strip()
            if val in _EMPTY_VALUES:
                continue
            line = f"{label.strip()}: {val}"
        kept.append(line.replace("鎖骨", "쇄골"))
    return "\n".join(kept) if kept else text.strip()


# --- Qdrant ------------------------------------------------------


def ensure_collection(client: QdrantClient) -> None:
    existing = {c.name for c in client.get_collections().collections}
    if COLLECTION in existing:
        return
    log.info("creating qdrant collection %s (size=%d, cosine)", COLLECTION, VECTOR_DIM)
    client.create_collection(
        collection_name=COLLECTION,
        vectors_config=qm.VectorParams(size=VECTOR_DIM, distance=qm.Distance.COSINE),
    )
    for field, ftype in [
        ("opus", qm.PayloadSchemaType.KEYWORD),
        ("kind", qm.PayloadSchemaType.KEYWORD),
        ("year", qm.PayloadSchemaType.INTEGER),
        ("month", qm.PayloadSchemaType.INTEGER),
        ("studio", qm.PayloadSchemaType.KEYWORD),
        ("canonical_actresses", qm.PayloadSchemaType.KEYWORD),
        ("playable", qm.PayloadSchemaType.BOOL),
    ]:
        try:
            client.create_payload_index(COLLECTION, field, field_schema=ftype)
        except Exception as e:
            log.debug("payload index skipped %s: %s", field, e)


# --- 데이터 ------------------------------------------------------


def _fetch_targets(conn: sqlite3.Connection, force: bool, limit: int | None) -> list[dict]:
    where = "WHERE path IS NOT NULL"
    if not force:
        where += " AND (caption IS NULL OR caption = '')"
    sql = f"SELECT opus, path, kind, video_path FROM posters {where} ORDER BY opus"
    if limit:
        sql += f" LIMIT {int(limit)}"
    return [dict(r) for r in conn.execute(sql)]


def _fetch_payload_extra(conn: sqlite3.Connection, opus: str) -> dict:
    v = conn.execute(
        "SELECT release_year, release_month, studio FROM videos WHERE opus = ?", (opus,)
    ).fetchone()
    actrs = [
        r["canonical_name"]
        for r in conn.execute("SELECT canonical_name FROM video_actresses WHERE opus = ?", (opus,))
    ]
    return {
        "year": v["release_year"] if v else None,
        "month": v["release_month"] if v else None,
        "studio": v["studio"] if v else None,
        "actresses": actrs,
    }


def _caption_one(client: httpx.Client, url: str, model: str, path: str) -> str:
    """포스터 한 장 -> 한국어 캡션 텍스트. 실패/거부 시 빈 문자열.

    커버의 오른쪽 절반(앞면 사진)만 잘라 보낸다. 노출 여부를 먼저 묻고(GATE_PROMPT),
    '예'일 때만 노출 줄이 있는 형식으로 속성을 추출한다.
    """
    try:
        with Image.open(path) as src:
            im = src.convert("RGB")
        w, h = im.size
        buf = io.BytesIO()
        im.crop((w // 2, 0, w, h)).save(buf, "JPEG", quality=92)
        b64 = base64.b64encode(buf.getvalue()).decode()
    except Exception as e:
        log.warning("read fail %s: %s", path, e)
        return ""

    def ask(prompt: str, temperature: float, num_predict: int) -> str:
        r = client.post(
            url,
            json={
                "model": model,
                "messages": [{"role": "user", "content": prompt, "images": [b64]}],
                "stream": False,
                "think": False,  # 생각 단계를 꺼야 빠르고 바로 답함
                "options": {"temperature": temperature, "num_predict": num_predict},
            },
            timeout=180.0,
        )
        r.raise_for_status()
        msg = r.json().get("message") or {}
        return (msg.get("content") or "").strip()

    try:
        exposed = ask(GATE_PROMPT, 0.0, 8).startswith("예")
        prompt = PROMPT_HEAD + (PROMPT_EXPOSE if exposed else "") + PROMPT_TAIL
        cap = ask(prompt, 0.2, 512)
        if any(len(line) > _MAX_LINE for line in cap.splitlines()):  # 반복 루프 -> 한 번만 다시
            cap = ask(prompt, 0.2, 512)
        return cap
    except Exception as e:
        log.warning("caption fail %s: %s", path, e)
        return ""


# --- 실행 --------------------------------------------------------


def _batched(seq: list, n: int) -> Iterable[list]:
    for i in range(0, len(seq), n):
        yield seq[i : i + n]


def run(limit: int | None = None, force: bool = False, embed_batch: int = 16) -> dict:
    cfg = load_config()
    model = cfg["models"].get("vision")
    if not model:
        raise RuntimeError("config.models.vision 미설정 — 비전 모델명을 지정하세요.")
    url = ollama_url("/api/chat")

    conn = connect()
    init_schema(conn)
    qc = _qdrant()
    ensure_collection(qc)
    emb = _embedder()

    targets = _fetch_targets(conn, force=force, limit=limit)
    total = len(targets)
    log.info("caption_posters: %d targets (model=%s force=%s)", total, model, force)

    done = 0
    failed = 0
    embedded = 0
    t_start = time.time()
    pending: list[tuple[str, str, dict]] = []  # (opus, caption, payload_extra)

    def _flush(batch: list[tuple[str, str, dict]]) -> None:
        nonlocal embedded
        if not batch:
            return
        docs = [c for _, c, _ in batch]
        vecs = emb.encode(
            docs, batch_size=embed_batch, normalize_embeddings=True, show_progress_bar=False
        )
        points = []
        for (opus, cap, extra), vec in zip(batch, vecs):
            payload = {
                "opus": opus,
                "kind": extra.get("kind"),
                "year": extra.get("year"),
                "month": extra.get("month"),
                "studio": extra.get("studio"),
                "canonical_actresses": extra.get("actresses", []),
                "playable": bool(extra.get("video_path")),
                "caption": cap,
            }
            points.append(qm.PointStruct(id=opus_to_id(opus), vector=vec.tolist(), payload=payload))
        qc.upsert(collection_name=COLLECTION, points=points, wait=False)
        embedded += len(points)

    with httpx.Client() as hc:
        for row in targets:
            opus, path = row["opus"], row["path"]
            cap = _caption_one(hc, url, model, path)
            if cap:
                cap = _clean_caption(cap)  # 불명/없음 줄 제거
            # 빈 결과도 저장해 재시도를 막는다(force 로만 재실행).
            conn.execute("UPDATE posters SET caption = ? WHERE opus = ?", (cap, opus))
            if not cap:
                failed += 1
            else:
                extra = _fetch_payload_extra(conn, opus)
                extra["kind"] = row.get("kind")
                extra["video_path"] = row.get("video_path")
                pending.append((opus, cap, extra))
            done += 1

            if done % 10 == 0:
                conn.commit()
            if len(pending) >= embed_batch:
                _flush(pending)
                pending.clear()
            if done % 20 == 0 or done == total:
                elapsed = time.time() - t_start
                rate = done / elapsed if elapsed > 0 else 0
                eta = (total - done) / rate if rate > 0 else 0
                log.info(
                    "caption_posters %d/%d  failed=%d  embedded=%d  %.2f it/s  ETA %.0fs",
                    done,
                    total,
                    failed,
                    embedded,
                    rate,
                    eta,
                )
                update_stage(
                    "caption_posters", completed=done, total=total, failed=failed, embedded=embedded
                )

    _flush(pending)
    conn.commit()
    update_stage(
        "caption_posters",
        done=(limit is None and not force),
        completed=done,
        total=total,
        failed=failed,
        embedded=embedded,
    )
    conn.close()
    return {
        "total": total,
        "processed": done,
        "embedded": embedded,
        "failed": failed,
        "elapsed_sec": round(time.time() - t_start, 2),
    }
