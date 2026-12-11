"""Локальная транскрибация аудио через faster-whisper с word-level таймингами."""

from __future__ import annotations

import logging
from pathlib import Path

from faster_whisper import WhisperModel

from .models import Transcript, TranscriptSegment, WordTiming

logger = logging.getLogger(__name__)


class AudioTranscriber:
    """Обёртка над faster-whisper для извлечения сегментов и таймингов слов."""

    def __init__(
        self,
        model_size: str = "small",
        *,
        device: str = "cpu",
        compute_type: str = "int8",
    ) -> None:
        self.model_size = model_size
        self.device = device
        self.compute_type = compute_type

    def transcribe(self, media_path: Path, language: str | None = None) -> Transcript:
        """Транскрибирует аудиодорожку медиафайла с точностью до слова.

        Args:
            media_path: Путь к видео- или аудиофайлу.
            language: Код языка ISO 639-1 (например, `ru`) или `None` для автоопределения.

        Returns:
            Структура `Transcript` со всеми сегментами и списком `WordTiming`.
        """
        logger.info("Загрузка модели faster-whisper (%s, %s/%s)...", self.model_size, self.device, self.compute_type)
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
            "Транскрибация завершена: язык=%s, сегментов=%d, слов=%d",
            info.language,
            len(segments),
            len(all_words),
        )
        return Transcript(
            language=str(info.language),
            segments=segments,
            words=all_words,
        )
