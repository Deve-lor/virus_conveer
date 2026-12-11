"""Конфигурация приложения и загрузка параметров из переменных окружения."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

try:
    from dotenv import load_dotenv
except ImportError:  # pragma: no cover - резервный вариант для среды без зависимостей
    def load_dotenv(*_args: object, **_kwargs: object) -> bool:
        return False

from .exceptions import ConfigurationError


def _parse_int(name: str, default: int) -> int:
    raw = os.getenv(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError as exc:
        raise ConfigurationError(f"Параметр {name} должен быть целым числом, получено: {raw!r}") from exc


@dataclass(frozen=True, slots=True)
class AppConfig:
    """Единая конфигурация конвейера нарезки и публикации."""

    # Источник и рабочие пути
    yt_source_url: str = ""
    yt_search_query: str = ""
    yt_cookies: str = ""
    state_file: Path = Path("processed.json")
    work_dir: Path = Path("tmp_work")
    output_dir: Path = Path("output")
    failed_log_file: Path = Path("failed_postings.log")

    # Ограничения GitHub Actions и нарезки
    min_video_duration_sec: float = 90.0
    max_video_duration_sec: float = 3 * 60 * 60.0
    playlist_scan_limit: int = 15
    max_videos_per_run: int = 1
    max_clips: int = 5
    min_clip_sec: float = 30.0
    max_clip_sec: float = 59.0
    fallback_clip_sec: float = 45.0

    # Транскрибация и LLM
    whisper_model: str = "small"
    whisper_language: str | None = None
    groq_api_key: str = ""
    groq_model: str = "llama-3.3-70b-versatile"

    # Рендеринг и лимиты платформ
    tg_max_bytes: int = 49 * 1024 * 1024
    tg_token: str = ""
    tg_chat_id: str = ""

    vk_access_token: str = ""
    vk_group_id: str = ""

    yt_client_id: str = ""
    yt_client_secret: str = ""
    yt_refresh_token: str = ""
    yt_privacy_status: str = "public"
    yt_category_id: str = "22"
    yt_daily_upload_limit: int = 6

    @staticmethod
    def _normalize_source_url(url: str) -> str:
        clean = url.strip().rstrip("/")
        if not clean.startswith("http"):
            return clean
        # Если указан голый канал (/@name, /channel/ID, /c/name, /user/name) без /videos или /playlist
        if "youtube.com/" in clean and "list=" not in clean and "watch?" not in clean:
            parts = clean.split("youtube.com/", 1)[1].split("/")
            if len(parts) == 1 and parts[0].startswith("@"):
                return f"{clean}/videos"
            if len(parts) == 2 and parts[0] in {"channel", "c", "user"}:
                return f"{clean}/videos"
        return clean

    def resolve_source_targets(self) -> list[str]:
        """Возвращает список URL каналов/плейлистов и ytsearch-запросов для yt-dlp."""
        targets: list[str] = []
        for raw in self.yt_source_url.split(","):
            item = raw.strip()
            if item:
                targets.append(self._normalize_source_url(item))

        for raw in self.yt_search_query.split(","):
            query = raw.strip()
            if not query:
                continue
            if query.startswith("ytsearch"):
                targets.append(query)
            else:
                targets.append(f"ytsearch{self.playlist_scan_limit}:{query}")
        return targets

    @classmethod
    def from_env(cls, *, load_dotenv_file: bool = True, require_source_url: bool = True) -> AppConfig:
        """Загружает конфигурацию из окружения и опционально из локального файла .env.

        Args:
            load_dotenv_file: Загружать ли переменные из `.env` перед чтением `os.environ`.
            require_source_url: Проверять ли наличие хотя бы одного источника (`YT_SOURCE_URL` или `YT_SEARCH_QUERY`).

        Returns:
            Заполненный экземпляр `AppConfig`.

        Raises:
            ConfigurationError: Если отсутствуют обязательные параметры или некорректны числа.
        """
        if load_dotenv_file:
            load_dotenv()

        yt_source_url = os.getenv("YT_SOURCE_URL", "").strip()
        yt_search_query = os.getenv("YT_SEARCH_QUERY", "").strip()
        if require_source_url and not (yt_source_url or yt_search_query):
            raise ConfigurationError(
                "Не задан источник видео: укажите YT_SOURCE_URL (канал/плейлист) "
                "или YT_SEARCH_QUERY (поисковый запрос по теме)."
            )

        max_clips = max(1, min(_parse_int("MAX_CLIPS", 5), 5))
        max_videos = max(1, _parse_int("MAX_VIDEOS_PER_RUN", 1))
        yt_daily_limit = max(1, _parse_int("YT_DAILY_UPLOAD_LIMIT", 6))

        whisper_lang = os.getenv("WHISPER_LANGUAGE", "").strip() or None

        return cls(
            yt_source_url=yt_source_url,
            yt_search_query=yt_search_query,
            yt_cookies=os.getenv("YT_COOKIES", "").strip(),
            state_file=Path(os.getenv("STATE_FILE", "processed.json")),
            work_dir=Path(os.getenv("WORK_DIR", "tmp_work")),
            output_dir=Path(os.getenv("OUTPUT_DIR", "output")),
            failed_log_file=Path(os.getenv("FAILED_LOG_FILE", "failed_postings.log")),
            max_videos_per_run=max_videos,
            max_clips=max_clips,
            whisper_model=os.getenv("WHISPER_MODEL", "small").strip() or "small",
            whisper_language=whisper_lang,
            groq_api_key=os.getenv("GROQ_API_KEY", "").strip(),
            groq_model=os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip() or "llama-3.3-70b-versatile",
            tg_token=os.getenv("TG_TOKEN", "").strip(),
            tg_chat_id=os.getenv("TG_CHAT_ID", "").strip(),
            vk_access_token=os.getenv("VK_ACCESS_TOKEN", "").strip(),
            vk_group_id=os.getenv("VK_GROUP_ID", "").strip(),
            yt_client_id=os.getenv("YT_CLIENT_ID", "").strip(),
            yt_client_secret=os.getenv("YT_CLIENT_SECRET", "").strip(),
            yt_refresh_token=os.getenv("YT_REFRESH_TOKEN", "").strip(),
            yt_privacy_status=os.getenv("YT_PRIVACY_STATUS", "public").strip() or "public",
            yt_category_id=os.getenv("YT_CATEGORY_ID", "22").strip() or "22",
            yt_daily_upload_limit=yt_daily_limit,
        )
