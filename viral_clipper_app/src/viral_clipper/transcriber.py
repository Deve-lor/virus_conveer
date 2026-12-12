"""Транскрибация аудио через Groq Whisper-large-v3 с fallback на локальный faster-whisper."""

from __future__ import annotations

import logging
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from .models import Transcript, TranscriptSegment, WordTiming
from .retry import retry_with_backoff

logger = logging.getLogger(__name__)

GROQ_MAX_AUDIO_BYTES = 24 * 1024 * 1024


def _attr_or_key(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(key, default)
    return getattr(obj, key, default)


def parse_groq_verbose_transcription(payload: Any, fallback_language: str = "ru") -> Transcript:
    """Преобразует ответ Groq Whisper verbose_json в единый `Transcript`."""
    language = str(_attr_or_key(payload, "language") or fallback_language).strip() or fallback_language
    raw_segments = _attr_or_key(payload, "segments") or []
    raw_words = _attr_or_key(payload, "words") or []

    all_words: list[WordTiming] = []
    for w in raw_words:
        text = str(_attr_or_key(w, "word") or "").strip()
        if not text:
            continue
        all_words.append(
            WordTiming(
                word=text,
                start=float(_attr_or_key(w, "start") or 0.0),
                end=float(_attr_or_key(w, "end") or 0.0),
            )
        )

    segments: list[TranscriptSegment] = []
    for seg in raw_segments:
        seg_start = float(_attr_or_key(seg, "start") or 0.0)
        seg_end = float(_attr_or_key(seg, "end") or seg_start)
        seg_text = str(_attr_or_key(seg, "text") or "").strip()
        seg_words = [w for w in all_words if w.start >= seg_start - 0.05 and w.end <= seg_end + 0.05]
        segments.append(
            TranscriptSegment(
                start=seg_start,
                end=seg_end,
                text=seg_text,
                words=seg_words,
            )
        )

    return Transcript(language=language, segments=segments, words=all_words)


class AudioTranscriber:
    """Универсальный транскрибатор: облачный Groq Whisper-large-v3 или локальный faster-whisper."""

    def __init__(
        self,
        model_size: str = "small",
        *,
        backend: str = "auto",
        groq_api_key: str = "",
        device: str = "cpu",
        compute_type: str = "int8",
    ) -> None:
        self.model_size = model_size
        self.backend = backend
        self.groq_api_key = groq_api_key.strip()
        self.device = device
        self.compute_type = compute_type

    def _extract_compact_audio(self, media_path: Path, output_mp3: Path) -> bool:
        cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(media_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-b:a",
            "48k",
            str(output_mp3),
        ]
        try:
            subprocess.run(cmd, check=True)
            return output_mp3.exists() and output_mp3.stat().st_size > 0
        except Exception as exc:
            logger.warning("Не удалось извлечь компактное аудио для Groq Whisper: %s", exc)
            return False

    def _transcribe_groq(self, media_path: Path, language: str | None) -> Transcript | None:
        if not self.groq_api_key:
            return None

        from groq import Groq

        with tempfile.TemporaryDirectory() as tmp:
            audio_path = Path(tmp) / "audio_16k.mp3"
            if not self._extract_compact_audio(media_path, audio_path):
                return None

            size_bytes = audio_path.stat().st_size
            if size_bytes > GROQ_MAX_AUDIO_BYTES:
                logger.info(
                    "Аудиодорожка %.1f МБ превышает лимит Groq Whisper (24 МБ), переключаемся на faster-whisper.",
                    size_bytes / (1024 * 1024),
                )
                return None

            logger.info("Транскрибация через Groq Whisper-large-v3 (%.1f МБ)...", size_bytes / (1024 * 1024))
            client = Groq(api_key=self.groq_api_key)

            def _call() -> Any:
                with audio_path.open("rb") as f:
                    kwargs: dict[str, Any] = {
                        "file": (audio_path.name, f.read()),
                        "model": "whisper-large-v3",
                        "response_format": "verbose_json",
                        "timestamp_granularities": ["word", "segment"],
                    }
                    if language:
                        kwargs["language"] = language
                    return client.audio.transcriptions.create(**kwargs)

            payload = retry_with_backoff(
                _call,
                operation_name="Groq whisper-large-v3",
                max_attempts=2,
                base_delay_sec=2.0,
            )
            transcript = parse_groq_verbose_transcription(payload, fallback_language=language or "ru")
            if not transcript.words:
                logger.warning("Groq Whisper не вернул word-level тайминги, используем faster-whisper.")
                return None

            logger.info(
                "Groq Whisper завершил транскрибацию: язык=%s, сегментов=%d, слов=%d",
                transcript.language,
                len(transcript.segments),
                len(transcript.words),
            )
            return transcript

    def _transcribe_local(self, media_path: Path, language: str | None) -> Transcript:
        from faster_whisper import WhisperModel

        logger.info("Загрузка локальной модели faster-whisper (%s, %s/%s)...", self.model_size, self.device, self.compute_type)
        model = WhisperModel(self.model_size, device=self.device, compute_type=self.compute_type)

        segments_iter, info = model.transcribe(
            str(media_path),
            language=language,
            word_timestamps=True,
            vad_filter=True,
            vad_parameters={"min_silence_duration_ms": 500},
        )

        segments: list[TranscriptSegment] = []
        all_words: list[WordTiming] = []

        for seg in segments_iter:
            seg_words: list[WordTiming] = []
            for w in seg.words or []:
                word_text = str(w.word).strip()
                if not word_text:
                    continue
                wt = WordTiming(
                    word=word_text,
                    start=float(w.start),
                    end=float(w.end),
                )
                seg_words.append(wt)
                all_words.append(wt)

            segments.append(
                TranscriptSegment(
                    start=float(seg.start),
                    end=float(seg.end),
                    text=str(seg.text).strip(),
                    words=seg_words,
                )
            )

        logger.info(
            "Локальная транскрибация завершена: язык=%s, сегментов=%d, слов=%d",
            info.language,
            len(segments),
            len(all_words),
        )
        return Transcript(
            language=str(info.language),
            segments=segments,
            words=all_words,
        )

    def transcribe(self, media_path: Path, language: str | None = None) -> Transcript:
        """Транскрибирует аудиодорожку медиафайла с точностью до слова."""
        if self.backend in {"auto", "groq"} and self.groq_api_key:
            try:
                groq_result = self._transcribe_groq(media_path, language)
                if groq_result is not None:
                    return groq_result
            except Exception as exc:
                logger.warning("Сбой Groq Whisper (%s), переключаемся на локальный faster-whisper.", exc)

        return self._transcribe_local(media_path, language)
