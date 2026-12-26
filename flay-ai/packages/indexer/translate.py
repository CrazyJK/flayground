"""JP -> KO 번역.

AI_PLAN.md §6.1 [4], §7.4.
- 주 엔진: Ollama LLM (config.models.translator_llm). 실패·검증 탈락 시 NLLB 로 폴백
- NLLB: facebook/nllb-200-distilled-600M (jpn_Jpan -> kor_Hang). translator_llm 이 비어 있거나
  nllb_only=True 면 NLLB 가 주 엔진
- 결과 캐시: translations 테이블 (hash = sha1(model|src|tgt|text), model = 주 엔진 모델명)
- 품질 필터: 결과/원문 길이 비율이 [translate_min_ratio, translate_max_ratio]
  벗어나거나 반복·언어 오염이면 탈락. NLLB 결과가 탈락하면 검색 LLM(models.llm) 폴백
- title 통째로, desc 는 문장 단위 분할 -> 번역 -> 결합
- run() : videos.title_ko / desc_ko 채움 + state.translate.completed 갱신
"""

from __future__ import annotations

import hashlib
import logging
import re
import sqlite3
import threading
from collections.abc import Iterable

import httpx

from packages.indexer.db import connect, init_schema
from packages.indexer.state import update_stage
from packages.ollama import ollama_url
from packages.settings import load_config

log = logging.getLogger(__name__)

_MODEL = None
_TOKENIZER = None
_DEVICE = None
_LOCK = threading.Lock()  # NLLB 를 쓰는 동안 release 가 모델을 빼 가지 않게 한다

# 일/한 문장 분할 - 끝나는 문장부호 뒤 분리. lookbehind 로 부호 보존.
_SENT_SPLIT = re.compile(r"(?<=[。．\.！\!？\?])\s+|\n+")


# --- 유틸 ---------------------------------------------------------


def _hash(model: str, src: str, tgt: str, text: str) -> str:
    h = hashlib.sha1()
    h.update(f"{model}|{src}|{tgt}|".encode())
    h.update(text.encode("utf-8"))
    return h.hexdigest()


def split_sentences(text: str) -> list[str]:
    parts = [p.strip() for p in _SENT_SPLIT.split(text) if p and p.strip()]
    return parts or [text.strip()]


def _ratio_ok(src: str, tgt: str, lo: float, hi: float) -> bool:
    if not src:
        return True
    r = len(tgt) / len(src)
    return lo <= r <= hi


# CJK Unified Ideographs (한자) — 일본 한자(漢字)도 포함되지만, 한국어 번역
# 결과에 한자가 다수 섞이면 중국어/일본어 오염으로 간주.
_HAN_RE = re.compile(r"[\u4E00-\u9FFF]")
_HANGUL_RE = re.compile(r"[\uAC00-\uD7A3]")


def _looks_corrupted(text: str) -> bool:
    """번역 결과의 품질 이상 감지.

    트리거 조건:
    - 같은 토큰(공백 분리)이 5회 이상 연속 반복 → NLLB repetition collapse
    - 길이가 충분(>=20자)한데 한자 비율이 한글 비율보다 높음 → 중국어 오염
    """
    if not text:
        return False
    tokens = text.split()
    run = 1
    for i in range(1, len(tokens)):
        if tokens[i] == tokens[i - 1]:
            run += 1
            if run >= 5:
                return True
        else:
            run = 1
    han = len(_HAN_RE.findall(text))
    kor = len(_HANGUL_RE.findall(text))
    # 한자가 3자 이상 + 한글보다 많거나 같으면 중국어 오염으로 간주.
    # (한국어 정상 번역에는 한자가 거의 안 섞이며, 섞이더라도 1~2자 수준)
    if han >= 3 and han >= kor:
        return True
    return False


# --- 모델 로딩 ----------------------------------------------------


def _load_model() -> None:
    global _MODEL, _TOKENIZER, _DEVICE
    if _MODEL is not None:
        return
    import torch
    from transformers import AutoModelForSeq2SeqLM, AutoTokenizer

    cfg = load_config()
    name = cfg["models"]["translator"]
    _DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
    log.info("loading translator %s on %s", name, _DEVICE)
    _TOKENIZER = AutoTokenizer.from_pretrained(name, src_lang="jpn_Jpan")
    _MODEL = AutoModelForSeq2SeqLM.from_pretrained(name).to(_DEVICE)
    _MODEL.eval()
    # 길이는 generate 의 max_new_tokens 로만 제어. 모델 기본 max_length(=200)를 비워
    # "둘 다 설정됨" 경고가 generate 호출마다(=세그먼트마다) 찍히는 로그 스팸을 없앤다.
    if _MODEL.generation_config is not None:
        _MODEL.generation_config.max_length = None


def release() -> None:
    """GPU 에 올려 둔 NLLB 모델(약 2.5GB)을 내려놓는다 — GPU 메모리를 다른 작업(사진 편집 모델)에 내줄 때.

    NLLB 는 한 번 올리면 프로세스에 남으므로, 내리지 않으면 폴백 번역이 한 번 돈 뒤로 계속 GPU 를 쥔다.
    다음 폴백 번역 때 다시 올린다.
    """
    global _MODEL, _TOKENIZER
    with _LOCK:
        loaded = _MODEL is not None
        _MODEL = _TOKENIZER = None
    if loaded:
        import gc

        import torch

        gc.collect()
        torch.cuda.empty_cache()


def _translate_batch(texts: list[str], target: str = "ko") -> list[str]:
    """NLLB-200 배치 번역 (jpn_Jpan -> {target})."""
    if not texts:
        return []
    import torch

    tgt_token = {"ko": "kor_Hang", "en": "eng_Latn"}.get(target, "kor_Hang")
    with _LOCK:
        _load_model()
        forced_bos = _TOKENIZER.convert_tokens_to_ids(tgt_token)
        batch = _TOKENIZER(
            texts, return_tensors="pt", padding=True, truncation=True, max_length=512
        ).to(_DEVICE)
        with torch.no_grad():
            # greedy + 반복 억제. no_repeat_ngram_size=3 으로 "어 어 어" 같은 토큰
            # collapse 차단, repetition_penalty 로 logit-level 추가 억제.
            out = _MODEL.generate(
                **batch,
                forced_bos_token_id=forced_bos,
                max_new_tokens=256,
                num_beams=1,
                no_repeat_ngram_size=3,
                repetition_penalty=1.3,
            )
        return [_TOKENIZER.decode(t, skip_special_tokens=True) for t in out]


# --- LLM 번역 -----------------------------------------------------


def _llm_translate(text: str, target: str = "ko", model: str | None = None) -> str | None:
    """Ollama generate 로 번역. 실패 시 None.

    Qwen 의 중국어 관성 때문에 영어 프롬프트로 "into Korean" 만 지시하면
    중국어로 응답하는 사례 발견. 프롬프트를 한국어로 강하게 작성하고,
    응답 후 _looks_corrupted 로 한 번 더 검증.

    Args:
        text: 일본어 원문.
        target: 대상 언어 코드("ko" | "en").
        model: Ollama 모델명. None 이면 검색 LLM(config.models.llm).

    Returns:
        번역문. 호출 실패·빈 응답·오염 감지 시 None.
    """
    cfg = load_config()
    try:
        url = ollama_url("/api/generate")
        if target == "ko" and model:
            # 번역 LLM(주 엔진)용. 아래 Qwen 폴백용 프롬프트는 제약이 많아 번역이 직역투가 된다.
            prompt = (
                "다음 일본어 텍스트를 자연스러운 한국어로 번역해주세요. "
                "번역문만 출력하고 다른 설명은 하지 마세요:\n\n"
                f"{text}"
            )
        elif target == "ko":
            prompt = (
                "다음 일본어 문장을 한국어(한글)로만 번역하세요. "
                "중국어 한자(简体/繁体), 영어 문장, 설명 금지. "
                "고유명사(인명/제목)는 원문 그대로 두어도 됩니다. "
                "번역문만 한 줄로 출력하세요.\n\n"
                f"원문: {text}\n번역:"
            )
        else:
            prompt = (
                f"Translate the following Japanese text into {target}. "
                "Return only the translation, no explanations.\n\n"
                f"---\n{text}\n---"
            )
        r = httpx.post(
            url,
            json={
                "model": model or cfg["models"]["llm"],
                "prompt": prompt,
                "stream": False,
                "think": False,  # gemma 4 등 생각 단계가 기본으로 켜진 모델은 꺼야 빠르고 번역문만 나온다
                "options": {
                    "temperature": 0.1,
                    "repeat_penalty": 1.2,
                    "num_predict": 512,
                },
            },
            timeout=120.0,
        )
        r.raise_for_status()
        out = (r.json().get("response") or "").strip()
        if not out:
            return None
        if target == "ko" and _looks_corrupted(out):
            log.warning("LLM fallback produced corrupted output: %r", out[:80])
            return None
        return out
    except Exception as e:
        log.warning("LLM fallback failed: %s", e)
        return None


# --- 캐시 입출력 --------------------------------------------------


def _cache_get(conn: sqlite3.Connection, h: str) -> str | None:
    row = conn.execute("SELECT tgt_text FROM translations WHERE hash = ?", (h,)).fetchone()
    return row["tgt_text"] if row else None


def _cache_put(
    conn: sqlite3.Connection, h: str, src: str, tgt: str, src_lang: str, tgt_lang: str
) -> None:
    conn.execute(
        "INSERT OR REPLACE INTO translations(hash, src_lang, tgt_lang, src_text, tgt_text) "
        "VALUES (?, ?, ?, ?, ?)",
        (h, src_lang, tgt_lang, src, tgt),
    )


# --- 공개 API -----------------------------------------------------


def translate_text(
    conn: sqlite3.Connection,
    text: str,
    *,
    target: str = "ko",
    sentencewise: bool = False,
    nllb_only: bool = False,
) -> str:
    """캐시 -> 번역 LLM -> (실패·검증 탈락 시) NLLB -> (필요시) 검색 LLM 폴백.

    Args:
        conn: SQLite 연결(translations 캐시 읽기/쓰기).
        text: 일본어 원문. 빈 입력은 그대로 반환.
        target: 대상 언어 코드("ko" | "en").
        sentencewise: True 면 문장 단위로 나눠 번역 후 결합.
        nllb_only: True 면 번역 LLM 을 건너뛰고 NLLB 를 주 엔진으로 쓴다.

    Returns:
        번역문.
    """
    text = (text or "").strip()
    if not text:
        return ""
    cfg = load_config()
    llm_model = None if nllb_only else cfg["models"].get("translator_llm")
    model_name = llm_model or cfg["models"]["translator"]  # 캐시 키 = 주 엔진
    lo = float(cfg["indexing"]["translate_min_ratio"])
    hi = float(cfg["indexing"]["translate_max_ratio"])

    chunks = split_sentences(text) if sentencewise else [text]

    # 캐시 hit/miss 분리
    out_chunks: list[str | None] = [None] * len(chunks)
    todo: list[tuple[int, str]] = []
    for i, c in enumerate(chunks):
        h = _hash(model_name, "ja", target, c)
        cached = _cache_get(conn, h)
        if cached is not None:
            out_chunks[i] = cached
        else:
            todo.append((i, c))

    # 번역 LLM 우선. 실패하거나 길이 비율이 이상한 조각만 NLLB 로 넘긴다.
    if todo and llm_model:
        rest: list[tuple[int, str]] = []
        for i, src in todo:
            out = _llm_translate(src, target, model=llm_model)
            if out and _ratio_ok(src, out, lo, hi):
                out_chunks[i] = out
                _cache_put(conn, _hash(model_name, "ja", target, src), src, out, "ja", target)
            else:
                rest.append((i, src))
        todo = rest

    if todo:
        translations = _translate_batch([c for _, c in todo], target=target)
        for (i, src), tgt in zip(todo, translations):
            tgt = (tgt or "").strip()
            # 폴백 트리거: (a) 길이 비율 이상 (b) 반복/언어 오염
            needs_fb = bool(tgt) and (not _ratio_ok(src, tgt, lo, hi) or _looks_corrupted(tgt))
            if needs_fb:
                fb = _llm_translate(src, target)
                # LLM 결과도 검증; 통과 못 하면 NLLB 결과 유지 (또는 원문)
                if fb and _ratio_ok(src, fb, lo, hi) and not _looks_corrupted(fb):
                    tgt = fb
                elif _looks_corrupted(tgt):
                    # 둘 다 오염이면 차라리 원문(JP) 을 보존 — 빈 값보다 정보량 많음
                    log.warning("translate corrupted; keep src for: %r", src[:60])
                    tgt = src
            out_chunks[i] = tgt
            _cache_put(conn, _hash(model_name, "ja", target, src), src, tgt, "ja", target)

    return " ".join(c for c in out_chunks if c)


def _iter_pending_videos(
    conn: sqlite3.Connection, limit: int | None, force: bool
) -> Iterable[sqlite3.Row]:
    sql = "SELECT opus, title_jp, desc_jp FROM videos"
    if not force:
        sql += (
            " WHERE (title_jp IS NOT NULL AND (title_ko IS NULL OR title_ko = ''))"
            "    OR (desc_jp  IS NOT NULL AND (desc_ko  IS NULL OR desc_ko  = ''))"
        )
    sql += " ORDER BY opus"
    if limit:
        sql += f" LIMIT {int(limit)}"
    return conn.execute(sql).fetchall()


def run(limit: int | None = None, force: bool = False) -> dict:
    """videos 의 title/desc JP -> KO. limit=N 으로 일부만 돌릴 수 있음."""
    conn = connect()
    init_schema(conn)
    rows = _iter_pending_videos(conn, limit, force)
    total = len(rows)
    completed = 0
    titles_done = 0
    descs_done = 0

    for row in rows:
        opus = row["opus"]
        try:
            with conn:  # row-level transaction (캐시 + 갱신 atomic)
                title_ko = (
                    translate_text(conn, row["title_jp"] or "", sentencewise=False)
                    if row["title_jp"]
                    else ""
                )
                desc_ko = (
                    translate_text(conn, row["desc_jp"] or "", sentencewise=True)
                    if row["desc_jp"]
                    else ""
                )
                conn.execute(
                    "UPDATE videos SET title_ko = ?, desc_ko = ? WHERE opus = ?",
                    (title_ko or None, desc_ko or None, opus),
                )
                if title_ko:
                    titles_done += 1
                if desc_ko:
                    descs_done += 1
                completed += 1
        except Exception as e:
            log.exception("translate failed opus=%s: %s", opus, e)
            continue

        if completed % 100 == 0:
            update_stage("translate", completed=completed, cursor_opus=opus)
            log.info("translate %d / %d (last=%s)", completed, total, opus)

    update_stage(
        "translate",
        done=True,
        completed=completed,
        cursor_opus=rows[-1]["opus"] if rows else None,
        titles=titles_done,
        descs=descs_done,
        total=total,
    )
    conn.close()
    return {"total": total, "completed": completed, "titles": titles_done, "descs": descs_done}
