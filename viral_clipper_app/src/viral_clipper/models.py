"""Типизированные модели данных, передаваемые между этапами конвейера."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path


@dataclass(frozen=True, slots=True)
class VideoMeta:
    """Метаданные скачанного исходного видео."""

    video_id: str
    title: str
    duration: float
    webpage_url: str
    filepath: Path


@dataclass(frozen=True, slots=True)
class WordTiming:
    """Тайминг отдельного слова в секундах (float)."""

    word: str
    start: float
    end: float


@dataclass(frozen=True, slots=True)
class TranscriptSegment:
    """Сегмент транскрипта с входящими в него словами."""

    start: float
    end: float
    text: str
    words: list[WordTiming] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class Transcript:
    """Результат локальной транскрибации видео."""

    language: str
    segments: list[TranscriptSegment]
    words: list[WordTiming]


@dataclass(frozen=True, slots=True)
class SentenceSpan:
    """Границы предложения в секундах для точного выравнивания клипов."""

    start: float
    end: float
    text: str


@dataclass(frozen=True, slots=True)
class ClipSpec:
    """Спецификация вирального фрагмента, выбранного LLM или fallback-алгоритмом."""

    start: float
    end: float
    title: str
    description: str
    hashtags: list[str]
    hook: str = ""

    @property
    def duration(self) -> float:
        """Возвращает длительность клипа в секундах."""
        return max(0.0, self.end - self.start)


@dataclass(frozen=True, slots=True)
class RenderedClip:
    """Пути к готовым файлам нарезанного клипа и метаданные публикации."""

    video_id: str
    clip_index: int
    spec: ClipSpec
    full_1080p_path: Path
    tiktok_path: Path
    instagram_path: Path
    telegram_720p_path: Path
