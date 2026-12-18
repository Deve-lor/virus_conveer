"""Выбор виральных фрагментов через Gemini API / Groq API (с полным обзором видео), выравнивание границ и fallback."""

from __future__ import annotations

import json
import logging
import math
import re
from typing import Any
from urllib.request import Request, urlopen

from .config import AppConfig
from .models import ClipSpec, SentenceSpan, Transcript
from .retry import retry_with_backoff
from .sponsor_filter import (
    detect_transcript_ad_segments,
    fetch_sponsorblock_segments,
    filter_sentences_excluding_ads,
    is_interval_overlapping_ads,
    merge_intervals,
    trim_interval_away_from_ads,
)

logger = logging.getLogger(__name__)

SENTENCE_END_RE = re.compile(r"[.!?…]+[\"»”\)\]]*$")
CLAUSE_END_RE = re.compile(r"[,;:—–]$")
DANGLING_START_RE = re.compile(
    r"^(?:и|а|но|да|или|либо|причём|причем|поэтому|потому что|так что|вот и|"
    r"тогда|потом|затем|короче|в общем|в итоге|кстати|однако|ведь|значит|"
    r"он|она|они|оно|его|её|ее|их|этот|эта|эти|это|тот|та|те|то|"
    r"and|but|so|because|then|that|this|these|those|he|she|they|it|which|who)\b",
    re.IGNORECASE,
)
FILLER_ONLY_RE = re.compile(
    r"^(?:ну|э+|эм+|а+|мм+|ладно|окей|ок|типа|как бы|короче|вот|да|нет|угу|ага|"
    r"um+|uh+|like|yeah|okay|ok|well|so)[.,!?…\s]*$",
    re.IGNORECASE,
)
GROQ_CHUNK_CHARS = 22_000
GEMINI_MAX_CHARS = 450_000
MAX_CLIP_OVERLAP_RATIO = 0.15


def build_sentences(transcript: Transcript) -> list[SentenceSpan]:
    """Восстанавливает границы предложений (в float-секундах) из word-level таймингов."""
    if not transcript.words:
        return [
            SentenceSpan(start=s.start, end=s.end, text=s.text)
            for s in transcript.segments
            if s.text
        ]

    sentences: list[SentenceSpan] = []
    buf_words: list[str] = []
    sent_start: float | None = None
    prev_end: float = 0.0

    for idx, w in enumerate(transcript.words):
        if sent_start is None:
            sent_start = w.start

        if buf_words and (w.start - prev_end) > 1.8:
            sentences.append(
                SentenceSpan(
                    start=float(sent_start),
                    end=float(prev_end),
                    text=" ".join(buf_words),
                )
            )
            buf_words = []
            sent_start = w.start

        buf_words.append(w.word)
        prev_end = w.end

        is_end_punct = bool(SENTENCE_END_RE.search(w.word))
        is_run_on = len(buf_words) >= 40
        is_last = idx == len(transcript.words) - 1
        if is_end_punct or is_run_on or is_last:
            sentences.append(
                SentenceSpan(
                    start=float(sent_start),
                    end=float(w.end),
                    text=" ".join(buf_words),
                )
            )
            buf_words = []
            sent_start = None

    return sentences


def starts_mid_thought(text: str) -> bool:
    """Определяет, начинается ли предложение с оторванного союза/местоимения без контекста."""
    clean = text.strip().lstrip("«\"'(—–- ").strip()
    if not clean:
        return True
    return bool(DANGLING_START_RE.match(clean))


def _is_filler_sentence(text: str) -> bool:
    return bool(FILLER_ONLY_RE.match(text.strip()))


def align_range_to_sentences(
    raw_start: float,
    raw_end: float,
    sentences: list[SentenceSpan],
    video_duration: float,
    *,
    min_sec: float = 30.0,
    max_sec: float = 59.0,
    fallback_sec: float = 45.0,
    backtrack_context: bool = False,
    blocked_intervals: list[tuple[float, float]] | None = None,
    pre_pad_sec: float = 0.0,
    post_pad_sec: float = 0.0,
) -> tuple[float, float]:
    """Привязывает границы фрагмента к целым предложениям с опциональным захватом завязки и защитой от обрыва."""
    if not sentences:
        start = max(0.0, min(raw_start, max(0.0, video_duration - min_sec)))
        end = min(video_duration, max(start + min_sec, min(raw_end, start + max_sec)))
        return round(start, 2), round(end, 2)

    blocked = blocked_intervals or []
    start_idx = min(range(len(sentences)), key=lambda i: abs(sentences[i].start - raw_start))

    # Не начинаем клип с пустого слова-паразита ("ну...", "короче...")
    while start_idx + 1 < len(sentences) and _is_filler_sentence(sentences[start_idx].text):
        next_gap = sentences[start_idx + 1].start - sentences[start_idx].end
        if next_gap > 2.0:
            break
        start_idx += 1

    start_sec = sentences[start_idx].start
    end_idx = min(range(start_idx, len(sentences)), key=lambda i: abs(sentences[i].end - raw_end))
    end_sec = sentences[end_idx].end

    # Если фраза начинается с местоимения/союза ("И вот он...", "Поэтому..."), захватываем 1–2 предложения завязки
    if backtrack_context:
        backtracks = 0
        while (
            backtracks < 2
            and start_idx > 0
            and starts_mid_thought(sentences[start_idx].text)
        ):
            prev_sent = sentences[start_idx - 1]
            gap = sentences[start_idx].start - prev_sent.end
            candidate_start = prev_sent.start
            if (
                gap > 2.5
                or (end_sec - candidate_start) > max_sec
                or is_interval_overlapping_ads(candidate_start, prev_sent.end, blocked, min_overlap_sec=0.4)
            ):
                break
            start_idx -= 1
            start_sec = candidate_start
            backtracks += 1

    while (end_sec - start_sec) < min_sec and end_idx + 1 < len(sentences):
        candidate_end = sentences[end_idx + 1].end
        if (candidate_end - start_sec) > max_sec:
            break
        if is_interval_overlapping_ads(end_sec, candidate_end, blocked, min_overlap_sec=0.4):
            break
        end_idx += 1
        end_sec = candidate_end

    while (end_sec - start_sec) < min_sec and start_idx > 0:
        candidate_start = sentences[start_idx - 1].start
        if (end_sec - candidate_start) > max_sec:
            break
        if is_interval_overlapping_ads(candidate_start, sentences[start_idx - 1].end, blocked, min_overlap_sec=0.4):
            break
        start_idx -= 1
        start_sec = candidate_start

    while (end_sec - start_sec) > max_sec and end_idx > start_idx:
        end_idx -= 1
        end_sec = sentences[end_idx].end

    if (end_sec - start_sec) > max_sec:
        end_sec = start_sec + max_sec

    if (end_sec - start_sec) < min_sec and video_duration >= min_sec:
        end_sec = min(video_duration, start_sec + fallback_sec)

    # Мягкий запас до первой согласной и после последнего слова, чтобы монтаж не «рубил» речь
    if pre_pad_sec > 0.0:
        prev_limit = sentences[start_idx - 1].end if start_idx > 0 else 0.0
        for b_start, b_end in blocked:
            if b_end <= start_sec:
                prev_limit = max(prev_limit, b_end)
        start_sec = max(0.0, prev_limit, start_sec - pre_pad_sec)

    if post_pad_sec > 0.0:
        next_limit = sentences[end_idx + 1].start if end_idx + 1 < len(sentences) else video_duration
        for b_start, b_end in blocked:
            if b_start >= end_sec:
                next_limit = min(next_limit, b_start)
        end_sec = min(video_duration, next_limit, end_sec + post_pad_sec)

    return round(max(0.0, start_sec), 2), round(min(video_duration, end_sec), 2)


def _has_heavy_overlap(
    start: float,
    end: float,
    accepted: list[ClipSpec],
    *,
    max_ratio: float = MAX_CLIP_OVERLAP_RATIO,
) -> bool:
    duration = max(1e-3, end - start)
    for item in accepted:
        other_duration = max(1e-3, item.end - item.start)
        overlap = max(0.0, min(end, item.end) - max(start, item.start))
        if overlap / min(duration, other_duration) > max_ratio:
            return True
    return False


def split_transcript_chunks(
    sentences: list[SentenceSpan],
    *,
    max_chars: int = GROQ_CHUNK_CHARS,
    max_chunks: int = 4,
) -> list[str]:
    """Разбивает длинный транскрипт на равномерно покрывающие всё видео части."""
    if not sentences:
        return []

    formatted_lines: list[str] = []
    prev_end: float | None = None
    for s in sentences:
        if prev_end is not None and (s.start - prev_end) > 6.0:
            formatted_lines.append("--- [ПРОПУЩЕНО / ПАУЗА ИЛИ РЕКЛАМА — НЕ ОБЪЕДИНЯТЬ В ОДИН КЛИП] ---")
        formatted_lines.append(f"[{s.start:.2f} - {s.end:.2f}] {s.text}")
        prev_end = s.end
    total_chars = sum(len(line) + 1 for line in formatted_lines)
    if total_chars <= max_chars:
        return ["\n".join(formatted_lines)]

    chunks: list[str] = []
    current_lines: list[str] = []
    current_len = 0
    for idx, line in enumerate(formatted_lines):
        if current_lines and current_len + len(line) + 1 > max_chars:
            chunks.append("\n".join(current_lines))
            overlap = formatted_lines[max(0, idx - 2) : idx]
            current_lines = [*overlap, line]
            current_len = sum(len(item) + 1 for item in current_lines)
        else:
            current_lines.append(line)
            current_len += len(line) + 1
    if current_lines:
        chunks.append("\n".join(current_lines))

    if len(chunks) <= max_chunks:
        return chunks

    # Выбираем равномерно распределённые части от начала до конца ролика
    step = (len(chunks) - 1) / max(1, max_chunks - 1)
    selected_indices = sorted({round(i * step) for i in range(max_chunks)})
    return [chunks[i] for i in selected_indices]


class ViralClipPicker:
    """Отбирает лучшие виральные фрагменты через Gemini API или Groq API с fallback."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config

    def _build_prompts(
        self,
        transcript_text: str,
        video_title: str,
        video_duration: float,
        target_clips: int,
    ) -> tuple[str, str]:
        min_sec = int(round(self.config.min_clip_sec))
        max_sec = int(round(self.config.max_clip_sec))
        hint_line = (
            f"\nДополнительное требование редакции: {self.config.custom_prompt_hint}"
            if self.config.custom_prompt_hint
            else ""
        )

        system_prompt = (
            "Ты — ведущий монтажёр и продюсер топовых каналов нарезок (YouTube Shorts, TikTok, Reels). "
            f"Выбери до {target_clips} законченных мини-историй строго от {min_sec} до {max_sec} секунд.\n"
            "Правила топовых нарезчиков:\n"
            "1. ЦЕЛЬНАЯ НИТЬ ПОВЕСТВОВАНИЯ: каждый клип — самодостаточная история с тремя актами: "
            "Завязка/Хук → Развитие/Конфликт → Развязка/Панчлайн. Зритель, не видевший исходное видео, "
            "должен с первой секунды понять, о чём речь.\n"
            "2. НАЧИНАЙ СТРОГО С НАЧАЛА МЫСЛИ: категорически запрещено резать с середины фразы, "
            "начинать с обрывка, непонятного местоимения («он», «это», «поэтому», «и вот») без контекста "
            "или со скучных приветствий («Всем привет, сегодня мы…»).\n"
            "3. ЧИСТЫЙ ФИНАЛ: заканчивай строго после завершённого предложения, шутки, вывода или кульминации — "
            "не обрывай спикера на полуслове.\n"
            "4. НИКАКОЙ РЕКЛАМЫ И ВОДЫ: полностью игнорируй спонсорские интеграции, промокоды, "
            "VPN/букмекеров, «ссылка в описании», призывы подписаться/поставить лайк, интро, аутро и молчаливые переходы.\n"
            "5. НЕПРЕРЫВНЫЙ КУСОК: один клип — один непрерывный отрезок речи без скачков между темами. "
            "КАТЕГОРИЧЕСКИ ЗАПРЕЩЕНО перепрыгивать через строку «[ПРОПУЩЕНО ...]» или склеивать два разных сюжета. "
            "Лучше верни 3–5 по-настоящему цельных историй, чем набивать лимит рваными обрывками.\n"
            "6. ХУК-ЗАГОЛОВОК (поле hook): придумай короткую цепляющую плашку (2–5 слов, без кавычек и хештегов), "
            "которая появится сверху на первые 3 секунды и удержит взгляд (например: «ОН СЛОМАЛ СЕРВЕР», «КАК ОН ВЫЖИЛ?!»).\n"
            "7. Оцени каждый клип по score (1..10): цельность сюжета + сила хука + эмоция/панчлайн."
            f"{hint_line}\n"
            "Отвечай ТОЛЬКО строгим JSON-объектом:\n"
            '{"clips": [{"start": 12.5, "end": 54.0, "score": 9, "hook": "ОН НЕ ОЖИДАЛ ТАКОГО", "title": "...", "description": "...", "hashtags": ["#...", "#..."]}]}\n'
            "Тайминги start и end должны быть числами float в секундах и ТОЧНО совпадать с границами строк транскрипта."
        )
        user_prompt = (
            f"Название видео: {video_title}\n"
            f"Общая длительность: {video_duration:.2f} сек\n"
            f"Выбери до {target_clips} самых цельных и виральных фрагментов ({min_sec}–{max_sec} сек каждый).\n\n"
            f"ТРАНСКРИПТ:\n{transcript_text}"
        )
        return system_prompt, user_prompt

    @staticmethod
    def _post_gemini_json(url: str, api_key: str, body: dict[str, Any]) -> dict[str, Any]:
        headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        }
        try:
            import requests

            resp = requests.post(url, headers=headers, json=body, timeout=60)
            if not resp.ok:
                raise RuntimeError(f"Gemini API HTTP {resp.status_code}: {resp.text[:220]}")
            return resp.json()
        except ImportError:
            req = Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
            with urlopen(req, timeout=60) as resp:
                return json.loads(resp.read().decode("utf-8"))

    def _pick_via_gemini(
        self,
        sentences: list[SentenceSpan],
        video_title: str,
        video_duration: float,
        max_clips: int,
        *,
        blocked_intervals: list[tuple[float, float]] | None = None,
    ) -> list[ClipSpec]:
        full_text = self._format_transcript(sentences, max_chars=GEMINI_MAX_CHARS)
        system_prompt, user_prompt = self._build_prompts(full_text, video_title, video_duration, max_clips)
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.config.gemini_model}:generateContent"

        def _call() -> str:
            data = self._post_gemini_json(
                url,
                self.config.gemini_api_key,
                {
                    "systemInstruction": {"parts": [{"text": system_prompt}]},
                    "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                    "generationConfig": {"responseMimeType": "application/json"},
                },
            )
            candidates = data.get("candidates") or []
            if not candidates:
                raise RuntimeError(f"Gemini вернул пустой ответ: {data}")
            parts = candidates[0].get("content", {}).get("parts") or []
            text = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict))
            if not text.strip():
                raise RuntimeError("Gemini вернул пустой текст ответа.")
            return text

        raw_content = retry_with_backoff(
            _call,
            operation_name=f"Gemini {self.config.gemini_model}",
            max_attempts=2,
            base_delay_sec=2.0,
        )
        clips = self.parse_llm_response(
            raw_content,
            sentences,
            video_duration,
            max_clips,
            blocked_intervals=blocked_intervals,
        )
        logger.info("Gemini (%s) выбрал %d виральных клипов.", self.config.gemini_model, len(clips))
        return clips

    def _pick_via_groq(
        self,
        sentences: list[SentenceSpan],
        video_title: str,
        video_duration: float,
        max_clips: int,
        *,
        blocked_intervals: list[tuple[float, float]] | None = None,
    ) -> list[ClipSpec]:
        from groq import Groq

        client = Groq(api_key=self.config.groq_api_key)
        chunks = split_transcript_chunks(sentences, max_chars=GROQ_CHUNK_CHARS, max_chunks=4)
        per_chunk_target = max_clips if len(chunks) == 1 else max(2, math.ceil(max_clips / len(chunks)) + 1)

        scored_pool: list[tuple[float, ClipSpec]] = []
        for idx, chunk_text in enumerate(chunks, start=1):
            system_prompt, user_prompt = self._build_prompts(
                chunk_text,
                video_title,
                video_duration,
                per_chunk_target,
            )
            try:
                response = retry_with_backoff(
                    lambda sp=system_prompt, up=user_prompt: client.chat.completions.create(
                        model=self.config.groq_model,
                        temperature=0.3,
                        response_format={"type": "json_object"},
                        messages=[
                            {"role": "system", "content": sp},
                            {"role": "user", "content": up},
                        ],
                    ),
                    operation_name=f"Groq chunk {idx}/{len(chunks)}",
                    max_attempts=2,
                    base_delay_sec=2.0,
                )
                raw_content = response.choices[0].message.content or ""
                chunk_scored = self._parse_llm_response_with_scores(
                    raw_content,
                    sentences,
                    video_duration,
                    per_chunk_target,
                    blocked_intervals=blocked_intervals,
                )
                scored_pool.extend(chunk_scored)
            except Exception as exc:
                logger.warning("Ошибка Groq на части %d/%d: %s", idx, len(chunks), exc)

        if not scored_pool:
            raise RuntimeError("Groq не вернул ни одного валидного фрагмента.")

        scored_pool.sort(key=lambda pair: (-pair[0], pair[1].start))
        selected: list[ClipSpec] = []
        for _, clip in scored_pool:
            if _has_heavy_overlap(clip.start, clip.end, selected):
                continue
            selected.append(clip)
            if len(selected) >= max_clips:
                break

        selected.sort(key=lambda c: c.start)
        logger.info("Groq успешно выбрал %d виральных клипов по %d частям видео.", len(selected), len(chunks))
        return selected

    def _collect_blocked_intervals(
        self,
        sentences: list[SentenceSpan],
        video_id: str | None,
    ) -> list[tuple[float, float]]:
        if not self.config.skip_sponsors:
            return []
        intervals: list[tuple[float, float]] = []
        if video_id:
            intervals.extend(fetch_sponsorblock_segments(video_id))
        text_ads = detect_transcript_ad_segments(sentences)
        if text_ads:
            logger.info("Детектор рекламы: обнаружено %d рекламных/CTA интервалов по тексту.", len(text_ads))
            intervals.extend(text_ads)
        return merge_intervals(intervals, gap_sec=1.5)

    def pick_clips(
        self,
        transcript: Transcript,
        video_title: str,
        video_duration: float,
        *,
        video_id: str | None = None,
    ) -> list[ClipSpec]:
        """Возвращает до `config.max_clips` (не более 10) выровненных клипов без рекламы."""
        max_clips = max(1, min(self.config.max_clips, 10))
        all_sentences = build_sentences(transcript)
        blocked_intervals = self._collect_blocked_intervals(all_sentences, video_id)
        sentences = filter_sentences_excluding_ads(all_sentences, blocked_intervals)
        if blocked_intervals and not sentences:
            logger.warning("Все предложения попали под фильтр рекламы; возвращаем исходный транскрипт.")
            sentences = all_sentences
            blocked_intervals = []

        if self.config.selection_mode == "even" or not sentences:
            return self._fallback_even_clips(
                sentences,
                video_title,
                video_duration,
                max_clips,
                blocked_intervals=blocked_intervals,
            )

        provider = self.config.ai_provider
        try_gemini = provider in {"auto", "gemini"} and bool(self.config.gemini_api_key)
        try_groq = provider in {"auto", "groq", "gemini"} and bool(self.config.groq_api_key)

        if provider == "groq":
            try_gemini = False

        if try_gemini:
            try:
                return self._pick_via_gemini(
                    sentences,
                    video_title,
                    video_duration,
                    max_clips,
                    blocked_intervals=blocked_intervals,
                )
            except Exception as exc:
                logger.error("Сбой Gemini API (%s). Пробуем резервный Groq API.", exc)

        if try_groq:
            try:
                return self._pick_via_groq(
                    sentences,
                    video_title,
                    video_duration,
                    max_clips,
                    blocked_intervals=blocked_intervals,
                )
            except Exception as exc:
                logger.error("Сбой Groq API или JSON-парсинга (%s). Переключение на fallback.", exc)

        return self._fallback_even_clips(
            sentences,
            video_title,
            video_duration,
            max_clips,
            blocked_intervals=blocked_intervals,
        )

    @staticmethod
    def _format_transcript(sentences: list[SentenceSpan], *, max_chars: int = GROQ_CHUNK_CHARS) -> str:
        lines: list[str] = []
        total_len = 0
        prev_end: float | None = None
        for s in sentences:
            gap_line = ""
            if prev_end is not None and (s.start - prev_end) > 6.0:
                gap_line = "--- [ПРОПУЩЕНО / ПАУЗА ИЛИ РЕКЛАМА — НЕ ОБЪЕДИНЯТЬ В ОДИН КЛИП] ---"
            line = f"[{s.start:.2f} - {s.end:.2f}] {s.text}"
            extra = len(line) + 1 + (len(gap_line) + 1 if gap_line else 0)
            if total_len + extra > max_chars:
                break
            if gap_line:
                lines.append(gap_line)
                total_len += len(gap_line) + 1
            lines.append(line)
            total_len += len(line) + 1
            prev_end = s.end
        return "\n".join(lines)

    def _parse_llm_response_with_scores(
        self,
        raw_content: str,
        sentences: list[SentenceSpan],
        video_duration: float,
        max_clips: int,
        *,
        blocked_intervals: list[tuple[float, float]] | None = None,
    ) -> list[tuple[float, ClipSpec]]:
        cleaned = raw_content.strip()
        if cleaned.startswith("```"):
            cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.DOTALL)

        parsed: Any = json.loads(cleaned)
        if isinstance(parsed, dict):
            items = parsed.get("clips") or parsed.get("fragments") or parsed.get("items") or []
        elif isinstance(parsed, list):
            items = parsed
        else:
            raise ValueError("Ответ LLM не является JSON-объектом или списком.")

        if not isinstance(items, list) or not items:
            raise ValueError("Список клипов в JSON пуст.")

        blocked = blocked_intervals or []
        max_allowed = max(60.0, self.config.max_clip_sec + 1.5)
        validated: list[tuple[float, ClipSpec]] = []
        accepted_specs: list[ClipSpec] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            raw_start = float(item["start"])
            raw_end = float(item["end"])
            if raw_end <= raw_start:
                continue

            start_sec, end_sec = align_range_to_sentences(
                raw_start,
                raw_end,
                sentences,
                video_duration,
                min_sec=self.config.min_clip_sec,
                max_sec=self.config.max_clip_sec,
                fallback_sec=self.config.fallback_clip_sec,
                backtrack_context=True,
                blocked_intervals=blocked,
                pre_pad_sec=0.12,
                post_pad_sec=0.28,
            )
            if blocked:
                if is_interval_overlapping_ads(start_sec, end_sec, blocked, min_overlap_sec=0.8):
                    logger.info("Пропуск клипа [%.1f–%.1f], пересекающего рекламный или вырезанный блок.", start_sec, end_sec)
                    continue
                start_sec, end_sec = trim_interval_away_from_ads(start_sec, end_sec, blocked)

            duration = end_sec - start_sec
            if duration < self.config.min_clip_sec or duration > max_allowed:
                continue
            if _has_heavy_overlap(start_sec, end_sec, accepted_specs):
                continue

            score = float(item.get("score") or 5.0)
            title = str(item.get("title") or "Виральный момент").strip()[:95]
            raw_hook = str(item.get("hook") or "").strip().strip('"\'«»')
            hook = raw_hook[:48]
            description = str(item.get("description") or title).strip()[:500]
            raw_tags = item.get("hashtags") or ["#shorts"]
            if isinstance(raw_tags, str):
                raw_tags = raw_tags.split()
            hashtags = [t if str(t).startswith("#") else f"#{t}" for t in raw_tags if str(t).strip()]

            spec = ClipSpec(
                start=start_sec,
                end=end_sec,
                title=title,
                description=description,
                hashtags=hashtags[:8],
                hook=hook,
            )
            accepted_specs.append(spec)
            validated.append((score, spec))
            if len(validated) >= max_clips:
                break

        if not validated:
            raise ValueError("Ни один из фрагментов не прошёл проверку заданной длительности клипа.")
        return validated

    def parse_llm_response(
        self,
        raw_content: str,
        sentences: list[SentenceSpan],
        video_duration: float,
        max_clips: int,
        *,
        blocked_intervals: list[tuple[float, float]] | None = None,
    ) -> list[ClipSpec]:
        """Валидирует JSON-ответ LLM и выравнивает тайминги по предложениям."""
        return [
            spec
            for _, spec in self._parse_llm_response_with_scores(
                raw_content,
                sentences,
                video_duration,
                max_clips,
                blocked_intervals=blocked_intervals,
            )
        ]

    def _fallback_even_clips(
        self,
        sentences: list[SentenceSpan],
        video_title: str,
        video_duration: float,
        max_clips: int,
        *,
        blocked_intervals: list[tuple[float, float]] | None = None,
    ) -> list[ClipSpec]:
        logger.warning("Используется fallback-нарезка равномерными фрагментами по целым предложениям.")
        if video_duration < self.config.min_clip_sec:
            return []

        blocked = blocked_intervals or []
        target_count = min(max_clips, max(1, int(video_duration // (self.config.fallback_clip_sec * 2)) or 3))
        step = video_duration / (target_count + 1)
        clips: list[ClipSpec] = []

        for i in range(1, target_count + 1):
            center = step * i
            raw_start = max(0.0, center - self.config.fallback_clip_sec / 2.0)
            raw_end = min(video_duration, raw_start + self.config.fallback_clip_sec)
            start_sec, end_sec = align_range_to_sentences(
                raw_start,
                raw_end,
                sentences,
                video_duration,
                min_sec=self.config.min_clip_sec,
                max_sec=self.config.max_clip_sec,
                fallback_sec=self.config.fallback_clip_sec,
                backtrack_context=True,
                blocked_intervals=blocked,
                pre_pad_sec=0.12,
                post_pad_sec=0.28,
            )
            if blocked:
                start_sec, end_sec = trim_interval_away_from_ads(start_sec, end_sec, blocked)
                if is_interval_overlapping_ads(start_sec, end_sec, blocked, min_overlap_sec=2.0):
                    continue

            if (end_sec - start_sec) < self.config.min_clip_sec or _has_heavy_overlap(start_sec, end_sec, clips):
                continue

            clips.append(
                ClipSpec(
                    start=start_sec,
                    end=end_sec,
                    title=f"{video_title[:60]} — часть {len(clips) + 1}",
                    description=f"Яркий момент из видео «{video_title}».",
                    hashtags=["#shorts", "#reels", "#tiktok"],
                    hook="",
                )
            )
            if len(clips) >= max_clips:
                break

        return clips
