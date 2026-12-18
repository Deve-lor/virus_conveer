"""Фильтрация рекламных вставок, спонсорских блоков, интро/аутро и призывов подписаться.

Комбинирует два независимых источника:
1. Публичный API SponsorBlock (пользовательские метки спонсоров/рекламы для YouTube ID).
2. Лексический детектор рекламных и самопромо-фраз в транскрипте (RU/EN) для свежих видео
   и стримов, которых ещё нет в базе SponsorBlock.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Iterable
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from .models import SentenceSpan

logger = logging.getLogger(__name__)

SPONSORBLOCK_API_URL = "https://sponsor.ajay.app/api/skipSegments"
DEFAULT_SKIP_CATEGORIES = (
    "sponsor",
    "selfpromo",
    "interaction",
    "intro",
    "outro",
)

# Паттерны рекламных интеграций, промокодов, подписок и призывов (RU / EN)
AD_PHRASE_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bпромокод\w*\b", re.IGNORECASE),
    re.compile(r"\bпо\s+ссылк[еи]\s+в\s+описани\w*\b", re.IGNORECASE),
    re.compile(r"\bссылк[аиу]\s+в\s+(описани\w*|закреп\w*|комментар\w*|шапк\w*)\b", re.IGNORECASE),
    re.compile(r"\bспонсор\w*\s+(этого|нашего|сегодняшнего)?\s*(выпуск\w*|ролик\w*|стрим\w*|видео)\b", re.IGNORECASE),
    re.compile(r"\bпереход\w*\s+по\s+ссылк\w*\b", re.IGNORECASE),
    re.compile(r"\b(регистриру\w*|регай\w*)\s+по\s+ссылк\w*\b", re.IGNORECASE),
    re.compile(r"\bскидк\w*\s+(по\s+коду|по\s+промо|до\s+\d+%|\d+\s*%)\b", re.IGNORECASE),
    re.compile(r"\bставь(те)?\s+лайк\w*\s+(и|,)?\s*подписыва\w*\b", re.IGNORECASE),
    re.compile(r"\bне\s+забудь(те)?\s+(подписаться|поставить\s+лайк|нажать\s+на\s+колокольчик)\b", re.IGNORECASE),
    re.compile(r"\bподписыва\w*\s+на\s+(мой\s+|наш\s+)?(канал|телеграм|тг|инст|бусти|boosty)\b", re.IGNORECASE),
    re.compile(r"\b(мой|наш)\s+(телеграм|тг)[-\s]канал\b", re.IGNORECASE),
    re.compile(r"\bt\.me/\S+", re.IGNORECASE),
    re.compile(r"\b(1xbet|fonbet|winline|melbet|parimatch|betboom|pari\.ru|aviasales|nordvpn|surfshark|expressvpn|raid\s*shadow)\b", re.IGNORECASE),
    re.compile(r"\b(бонус|фрибет\w*|кэшбэк\w*|кешбэк\w*)\s+(на\s+первый|по\s+моему|по\s+промо|до\s+\d+)\b", re.IGNORECASE),
    re.compile(r"\bsponsored\s+by\b", re.IGNORECASE),
    re.compile(r"\buse\s+(my\s+)?(code|promo\s*code|coupon)\b", re.IGNORECASE),
    re.compile(r"\blink\s+(in\s+the\s+|down\s+in\s+the\s+)?description\b", re.IGNORECASE),
    re.compile(r"\b(like\s+and\s+subscribe|don'?t\s+forget\s+to\s+subscribe|hit\s+the\s+bell|smash\s+that\s+like)\b", re.IGNORECASE),
    re.compile(r"\bcheck\s+out\s+(today'?s|our|my)\s+sponsor\b", re.IGNORECASE),
    re.compile(r"\bthis\s+video\s+is\s+(brought\s+to\s+you|sponsored)\b", re.IGNORECASE),
    re.compile(r"\b\d+\s*%\s*off\b", re.IGNORECASE),
)

# Более мягкие маркеры рекламы — считаются рекламой, если рядом есть ещё одно совпадение
SOFT_AD_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bподписк\w*\b", re.IGNORECASE),
    re.compile(r"\bрозыгрыш\w*\b", re.IGNORECASE),
    re.compile(r"\bреклам\w*\b", re.IGNORECASE),
    re.compile(r"\bдонат\w*\b", re.IGNORECASE),
    re.compile(r"\bмерч\w*\b", re.IGNORECASE),
    re.compile(r"\bпартнёр\w*|\bпартнер\w*\b", re.IGNORECASE),
    re.compile(r"\bбесплатн\w*\s+(пробн\w*|период|доступ|месяц)\b", re.IGNORECASE),
    re.compile(r"\b(patreon|boosty|twitch\.tv|vpn|впн)\b", re.IGNORECASE),
    re.compile(r"\b(free\s+trial|discount|merch|giveaway|subscribe)\b", re.IGNORECASE),
)


def merge_intervals(intervals: Iterable[tuple[float, float]], *, gap_sec: float = 0.5) -> list[tuple[float, float]]:
    """Объединяет пересекающиеся или близкие интервалы (gap_sec) в отсортированный список."""
    cleaned = sorted(
        (float(s), float(e))
        for s, e in intervals
        if float(e) > float(s)
    )
    if not cleaned:
        return []

    merged: list[tuple[float, float]] = [cleaned[0]]
    for start, end in cleaned[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end + gap_sec:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def fetch_sponsorblock_segments(
    video_id: str,
    *,
    categories: tuple[str, ...] = DEFAULT_SKIP_CATEGORIES,
    timeout_sec: float = 5.0,
) -> list[tuple[float, float]]:
    """Запрашивает интервалы рекламы/спонсоров/интро/аутро из SponsorBlock API.

    При сетевой ошибке или отсутствии видео (404) безопасно возвращает пустой список.
    """
    clean_id = video_id.strip()
    if not clean_id:
        return []

    params = urlencode(
        {
            "videoID": clean_id,
            "categories": json.dumps(list(categories)),
        }
    )
    url = f"{SPONSORBLOCK_API_URL}?{params}"
    req = Request(url, headers={"User-Agent": "viral-clipper/1.0"}, method="GET")
    try:
        with urlopen(req, timeout=timeout_sec) as resp:
            if resp.status != 200:
                return []
            payload = json.loads(resp.read().decode("utf-8"))
    except (URLError, TimeoutError, OSError, json.JSONDecodeError, ValueError):
        return []

    if not isinstance(payload, list):
        return []

    segments: list[tuple[float, float]] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        seg = item.get("segment")
        if isinstance(seg, list) and len(seg) == 2:
            try:
                start, end = float(seg[0]), float(seg[1])
                if end > start:
                    segments.append((start, end))
            except (TypeError, ValueError):
                continue

    merged = merge_intervals(segments, gap_sec=1.0)
    if merged:
        logger.info("SponsorBlock: найдено %d рекламных/служебных блоков для %s.", len(merged), clean_id)
    return merged


def _sentence_ad_score(text: str) -> int:
    score = 0
    for pat in AD_PHRASE_PATTERNS:
        if pat.search(text):
            score += 2
    for pat in SOFT_AD_PATTERNS:
        if pat.search(text):
            score += 1
    return score


def detect_transcript_ad_segments(
    sentences: list[SentenceSpan],
    *,
    neighbor_pad_sec: float = 0.0,
) -> list[tuple[float, float]]:
    """Находит вероятные рекламные/спонсорские/CTA вставки по тексту предложений."""
    if not sentences:
        return []

    scores = [_sentence_ad_score(s.text) for s in sentences]
    flagged: list[bool] = [False] * len(sentences)

    for idx, score in enumerate(scores):
        if score >= 2:
            flagged[idx] = True
        elif score == 1:
            # Мягкий маркер считаем рекламой, если рядом (±2 предложения) тоже есть рекламный сигнал
            window_start = max(0, idx - 2)
            window_end = min(len(scores), idx + 3)
            neighbor_score = sum(scores[window_start:window_end])
            if neighbor_score >= 2:
                flagged[idx] = True

    # Если между двумя помеченными предложениями ровно 1 короткое нейтральное (переход внутри интеграции) — тоже закрываем
    for idx in range(1, len(flagged) - 1):
        if not flagged[idx] and flagged[idx - 1] and flagged[idx + 1]:
            if (sentences[idx].end - sentences[idx].start) <= 12.0:
                flagged[idx] = True

    raw_intervals = [
        (max(0.0, s.start - neighbor_pad_sec), s.end + neighbor_pad_sec)
        for s, is_ad in zip(sentences, flagged)
        if is_ad
    ]
    return merge_intervals(raw_intervals, gap_sec=2.0)


def overlap_seconds(a_start: float, a_end: float, b_start: float, b_end: float) -> float:
    """Возвращает длину пересечения двух отрезков в секундах."""
    return max(0.0, min(a_end, b_end) - max(a_start, b_start))


def is_interval_overlapping_ads(
    start: float,
    end: float,
    blocked_intervals: list[tuple[float, float]],
    *,
    min_overlap_sec: float = 0.8,
) -> bool:
    """Проверяет, пересекает ли отрезок [start, end] любой заблокированный рекламный интервал."""
    for b_start, b_end in blocked_intervals:
        if overlap_seconds(start, end, b_start, b_end) >= min_overlap_sec:
            return True
    return False


def filter_sentences_excluding_ads(
    sentences: list[SentenceSpan],
    blocked_intervals: list[tuple[float, float]],
) -> list[SentenceSpan]:
    """Удаляет предложения, попадающие внутрь рекламных/спонсорских интервалов."""
    if not blocked_intervals:
        return list(sentences)

    kept: list[SentenceSpan] = []
    for sent in sentences:
        dur = max(1e-3, sent.end - sent.start)
        ad_overlap = sum(overlap_seconds(sent.start, sent.end, bs, be) for bs, be in blocked_intervals)
        if ad_overlap / dur >= 0.45:
            continue
        kept.append(sent)
    return kept


def trim_interval_away_from_ads(
    start: float,
    end: float,
    blocked_intervals: list[tuple[float, float]],
) -> tuple[float, float]:
    """Обрезает края клипа, если начало или конец заезжают на рекламный блок."""
    cur_start, cur_end = float(start), float(end)
    for b_start, b_end in sorted(blocked_intervals):
        if b_end <= cur_start or b_start >= cur_end:
            continue
        if b_start <= cur_start < b_end:
            cur_start = b_end
        elif b_start < cur_end <= b_end:
            cur_end = b_start
    return cur_start, cur_end
