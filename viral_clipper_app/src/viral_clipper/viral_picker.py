"""Выбор виральных фрагментов через Groq API, выравнивание границ предложений и fallback."""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from .config import AppConfig
from .models import ClipSpec, SentenceSpan, Transcript
from .retry import retry_with_backoff

logger = logging.getLogger(__name__)

SENTENCE_END_RE = re.compile(r"[.!?…]+[\"»”\)\]]*$")
MAX_PROMPT_CHARS = 28_000


def build_sentences(transcript: Transcript) -> list[SentenceSpan]:
    """Восстанавливает границы предложений (в float-секундах) из word-level таймингов.

    Args:
        transcript: Результат транскрибации.

    Returns:
        Список `SentenceSpan` с точным началом и концом каждого предложения.
    """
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

        if buf_words and (w.start - prev_end) > 1.5:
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
        is_last = idx == len(transcript.words) - 1
        if is_end_punct or is_last:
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


def align_range_to_sentences(
    raw_start: float,
    raw_end: float,
    sentences: list[SentenceSpan],
    video_duration: float,
    *,
    min_sec: float = 30.0,
    max_sec: float = 59.0,
    fallback_sec: float = 45.0,
) -> tuple[float, float]:
    """Привязывает границы фрагмента к ближайшим предложениям в пределах 30–59 секунд."""
    if not sentences:
        start = max(0.0, min(raw_start, max(0.0, video_duration - min_sec)))
        end = min(video_duration, max(start + min_sec, min(raw_end, start + max_sec)))
        return round(start, 2), round(end, 2)

    start_idx = min(range(len(sentences)), key=lambda i: abs(sentences[i].start - raw_start))
    start_sec = sentences[start_idx].start

    end_idx = min(range(start_idx, len(sentences)), key=lambda i: abs(sentences[i].end - raw_end))
    end_sec = sentences[end_idx].end

    while (end_sec - start_sec) < min_sec and end_idx + 1 < len(sentences):
        candidate_end = sentences[end_idx + 1].end
        if (candidate_end - start_sec) > max_sec:
            break
        end_idx += 1
        end_sec = candidate_end

    while (end_sec - start_sec) < min_sec and start_idx > 0:
        candidate_start = sentences[start_idx - 1].start
        if (end_sec - candidate_start) > max_sec:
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

    return round(max(0.0, start_sec), 2), round(min(video_duration, end_sec), 2)


def _has_heavy_overlap(start: float, end: float, accepted: list[ClipSpec]) -> bool:
    duration = max(1e-3, end - start)
    for item in accepted:
        overlap = max(0.0, min(end, item.end) - max(start, item.start))
        if overlap / duration > 0.45:
            return True
    return False


class ViralClipPicker:
    """Отбирает 3–5 лучших фрагментов с помощью Groq API или детерминированного fallback."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config

    def pick_clips(
        self,
        transcript: Transcript,
        video_title: str,
        video_duration: float,
    ) -> list[ClipSpec]:
        """Возвращает до `config.max_clips` (не более 10) выровненных клипов.

        При режиме `even`, сбое сети, квоты или невалидном JSON переключается на
        равномерную нарезку кусками заданной длины.
        """
        max_clips = max(1, min(self.config.max_clips, 10))
        sentences = build_sentences(transcript)

        if self.config.selection_mode == "even" or not self.config.groq_api_key or not sentences:
            return self._fallback_even_clips(sentences, video_title, video_duration, max_clips)

        min_sec = int(round(self.config.min_clip_sec))
        max_sec = int(round(self.config.max_clip_sec))
        hint_line = f"\nДополнительное требование редакции: {self.config.custom_prompt_hint}" if self.config.custom_prompt_hint else ""

        transcript_text = self._format_transcript(sentences)
        system_prompt = (
            "Ты — редактор виральных коротких видео (TikTok, Reels, Shorts). "
            f"Найди в транскрипте до {max_clips} самых цепляющих фрагментов длительностью строго от {min_sec} до {max_sec} секунд: "
            "провокационные вопросы, яркие эмоции, конфликты, сильные тезисы. "
            f"{hint_line}\n"
            "Отвечай ТОЛЬКО строгим JSON-объектом:\n"
            '{"clips": [{"start": 12.5, "end": 54.0, "title": "...", "description": "...", "hashtags": ["#...", "#..."]}]}\n'
            "Тайминги start и end должны быть числами float в секундах и совпадать с границами предложений."
        )
        user_prompt = (
            f"Название видео: {video_title}\n"
            f"Длительность: {video_duration:.2f} сек\n"
            f"Выбери до {max_clips} фрагментов ({min_sec}–{max_sec} сек каждый).\n\n"
            f"ТРАНСКРИПТ:\n{transcript_text}"
        )

        try:
            from groq import Groq

            client = Groq(api_key=self.config.groq_api_key)
            response = retry_with_backoff(
                lambda: client.chat.completions.create(
                    model=self.config.groq_model,
                    temperature=0.3,
                    response_format={"type": "json_object"},
                    messages=[
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                ),
                operation_name="Groq chat.completions",
                max_attempts=3,
                base_delay_sec=2.0,
            )
            raw_content = response.choices[0].message.content or ""
            clips = self.parse_llm_response(raw_content, sentences, video_duration, max_clips)
            logger.info("Groq успешно выбрал %d виральных клипов.", len(clips))
            return clips
        except Exception as exc:
            logger.error("Сбой Groq API или JSON-парсинга (%s). Переключение на fallback.", exc)
            return self._fallback_even_clips(sentences, video_title, video_duration, max_clips)

    @staticmethod
    def _format_transcript(sentences: list[SentenceSpan]) -> str:
        lines: list[str] = []
        total_len = 0
        for s in sentences:
            line = f"[{s.start:.2f} - {s.end:.2f}] {s.text}"
            if total_len + len(line) + 1 > MAX_PROMPT_CHARS:
                break
            lines.append(line)
            total_len += len(line) + 1
        return "\n".join(lines)

    def parse_llm_response(
        self,
        raw_content: str,
        sentences: list[SentenceSpan],
        video_duration: float,
        max_clips: int,
    ) -> list[ClipSpec]:
        """Валидирует JSON-ответ LLM и выравнивает тайминги по предложениям."""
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

        max_allowed = max(60.0, self.config.max_clip_sec + 1.0)
        validated: list[ClipSpec] = []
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
            )
            duration = end_sec - start_sec
            if duration < self.config.min_clip_sec or duration > max_allowed:
                continue
            if _has_heavy_overlap(start_sec, end_sec, validated):
                continue

            title = str(item.get("title") or "Виральный момент").strip()[:95]
            description = str(item.get("description") or title).strip()[:500]
            raw_tags = item.get("hashtags") or ["#shorts"]
            if isinstance(raw_tags, str):
                raw_tags = raw_tags.split()
            hashtags = [t if str(t).startswith("#") else f"#{t}" for t in raw_tags if str(t).strip()]

            validated.append(
                ClipSpec(
                    start=start_sec,
                    end=end_sec,
                    title=title,
                    description=description,
                    hashtags=hashtags[:8],
                )
            )
            if len(validated) >= max_clips:
                break

        if not validated:
            raise ValueError("Ни один из фрагментов не прошёл проверку заданной длительности клипа.")
        return validated

    def _fallback_even_clips(
        self,
        sentences: list[SentenceSpan],
        video_title: str,
        video_duration: float,
        max_clips: int,
    ) -> list[ClipSpec]:
        logger.warning("Используется fallback-нарезка равномерными фрагментами по ~45 сек.")
        if video_duration < self.config.min_clip_sec:
            return []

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
            )

            if (end_sec - start_sec) < self.config.min_clip_sec or _has_heavy_overlap(start_sec, end_sec, clips):
                continue

            clips.append(
                ClipSpec(
                    start=start_sec,
                    end=end_sec,
                    title=f"{video_title[:60]} — часть {len(clips) + 1}",
                    description=f"Яркий момент из видео «{video_title}».",
                    hashtags=["#shorts", "#reels", "#tiktok"],
                )
            )
            if len(clips) >= max_clips:
                break

        return clips
