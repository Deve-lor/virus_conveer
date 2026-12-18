"""Конфигурация приложения и загрузка параметров из переменных окружения."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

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


def _load_json_settings(settings_file: Path) -> dict[str, Any]:
    merged: dict[str, Any] = {}
    if settings_file.exists():
        try:
            loaded = json.loads(settings_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                merged.update(loaded)
        except Exception:
            pass

    raw_override = os.getenv("CLIPPER_SETTINGS_JSON", "").strip()
    if raw_override:
        try:
            override = json.loads(raw_override)
            if isinstance(override, dict):
                merged.update(override)
        except json.JSONDecodeError as exc:
            raise ConfigurationError(f"Некорректный JSON в CLIPPER_SETTINGS_JSON: {exc}") from exc

    return merged


@dataclass(frozen=True, slots=True)
class AppConfig:
    """Единая конфигурация конвейера нарезки и публикации."""

    # Источник и рабочие пути
    yt_source_url: str = ""
    yt_search_query: str = ""
    yt_cookies: str = ""
    yt_proxy: str = ""
    yt_pot_base_url: str = ""
    yt_api_key: str = ""
    yt_search_sort: str = "views_recent"
    yt_search_days: int = 14
    yt_min_views: int = 0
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
    selection_mode: str = "ai"
    ai_provider: str = "auto"
    custom_prompt_hint: str = ""

    # Субтитры, кадрирование 9:16, уникализация и рендер
    enable_subtitles: bool = True
    words_per_chunk: int = 3
    subtitle_font_size: int = 68
    subtitle_highlight_color: str = "gold"
    framing_mode: str = "blur_bg"
    crop_position: str = "center"
    uniqualize_mode: str = "light"
    video_preset: str = "medium"
    video_crf: int = 21
    skip_sponsors: bool = True
    enable_hook_banner: bool = True
    dynamic_zoom: bool = True
    trim_dead_air: bool = False

    # Транскрибация и LLM
    transcription_backend: str = "auto"
    whisper_model: str = "small"
    whisper_language: str | None = None
    gemini_api_key: str = ""
    gemini_model: str = "gemini-4-hydrogen"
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

    # Переключатели публикации
    publish_telegram: bool = True
    publish_vk: bool = True
    publish_youtube: bool = True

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
        """Загружает конфигурацию из окружения, `.env` и файла настроек веб-панели.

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

        settings_path = Path(os.getenv("SETTINGS_FILE", "clipper_settings.json"))
        ui_cfg = _load_json_settings(settings_path)

        ui_source = str(ui_cfg.get("ytSourceUrl") or "").strip()
        ui_search = str(ui_cfg.get("ytSearchQuery") or "").strip()
        env_source = os.getenv("YT_SOURCE_URL", "").strip()
        env_search = os.getenv("YT_SEARCH_QUERY", "").strip()

        if ui_source or ui_search:
            yt_source_url = ui_source
            yt_search_query = ui_search
        else:
            yt_source_url = env_source
            yt_search_query = env_search

        if require_source_url and not (yt_source_url or yt_search_query):
            raise ConfigurationError(
                "Не задан источник видео: укажите YT_SOURCE_URL (канал/плейлист) "
                "или YT_SEARCH_QUERY (поисковый запрос по теме)."
            )

        min_vid_min = float(ui_cfg.get("minVideoDurationMin") or 1.5)
        max_vid_min = float(ui_cfg.get("maxVideoDurationMin") or 180.0)
        min_video_duration_sec = max(30.0, min_vid_min * 60.0)
        max_video_duration_sec = max(min_video_duration_sec + 60.0, max_vid_min * 60.0)

        playlist_scan_limit = max(1, min(int(ui_cfg.get("playlistScanLimit") or 15), 50))

        default_max_clips = int(ui_cfg.get("maxClips") or 5)
        max_clips = max(1, min(_parse_int("MAX_CLIPS", default_max_clips), 10))

        default_max_videos = int(ui_cfg.get("maxVideosPerRun") or 1)
        max_videos = max(1, min(_parse_int("MAX_VIDEOS_PER_RUN", default_max_videos), 5))

        min_clip_sec = max(10.0, min(float(ui_cfg.get("minClipSec") or 30.0), 55.0))
        max_clip_sec = max(min_clip_sec + 3.0, min(float(ui_cfg.get("maxClipSec") or 59.0), 90.0))
        fallback_clip_sec = max(
            min_clip_sec,
            min(float(ui_cfg.get("fallbackClipSec") or 45.0), max_clip_sec),
        )

        yt_search_sort = str(ui_cfg.get("ytSearchSort") or "views_recent").strip().lower()
        if yt_search_sort not in {"views_recent", "relevance", "date"}:
            yt_search_sort = "views_recent"

        yt_search_days = max(1, min(int(ui_cfg.get("ytSearchDays") or 14), 365))
        yt_min_views = max(0, min(int(ui_cfg.get("ytMinViews") or 0), 50_000_000))

        selection_mode = str(ui_cfg.get("selectionMode") or "ai").strip().lower()
        if selection_mode not in {"ai", "even"}:
            selection_mode = "ai"

        ai_provider = str(ui_cfg.get("aiProvider") or "auto").strip().lower()
        if ai_provider not in {"auto", "gemini", "groq"}:
            ai_provider = "auto"

        custom_prompt_hint = str(ui_cfg.get("customPromptHint") or "").strip()[:400]

        enable_subtitles = bool(ui_cfg["enableSubtitles"]) if "enableSubtitles" in ui_cfg else True
        words_per_chunk = max(1, min(int(ui_cfg.get("wordsPerChunk") or 3), 6))
        subtitle_font_size = max(36, min(int(ui_cfg.get("subtitleFontSize") or 68), 96))

        subtitle_highlight_color = str(ui_cfg.get("subtitleHighlightColor") or "gold").strip().lower()
        if subtitle_highlight_color not in {"gold", "green", "cyan", "white"}:
            subtitle_highlight_color = "gold"

        framing_mode = str(ui_cfg.get("framingMode") or "blur_bg").strip().lower()
        if framing_mode not in {"blur_bg", "face_track", "crop"}:
            framing_mode = "blur_bg"

        crop_position = str(ui_cfg.get("cropPosition") or "center").strip().lower()
        if crop_position not in {"center", "top", "bottom"}:
            crop_position = "center"

        uniqualize_mode = str(ui_cfg.get("uniqualizeMode") or "light").strip().lower()
        if uniqualize_mode not in {"off", "light", "medium"}:
            uniqualize_mode = "light"

        video_preset = str(ui_cfg.get("videoPreset") or "medium").strip().lower()
        if video_preset not in {"ultrafast", "fast", "medium"}:
            video_preset = "medium"

        video_crf = max(18, min(int(ui_cfg.get("videoCrf") or 21), 28))
        skip_sponsors = bool(ui_cfg["skipSponsors"]) if "skipSponsors" in ui_cfg else True
        enable_hook_banner = bool(ui_cfg["enableHookBanner"]) if "enableHookBanner" in ui_cfg else True
        dynamic_zoom = bool(ui_cfg["dynamicZoom"]) if "dynamicZoom" in ui_cfg else True
        trim_dead_air = bool(ui_cfg["trimDeadAir"]) if "trimDeadAir" in ui_cfg else False

        transcription_backend = str(ui_cfg.get("transcriptionBackend") or "auto").strip().lower()
        if transcription_backend not in {"auto", "groq", "local"}:
            transcription_backend = "auto"

        default_whisper_model = str(ui_cfg.get("whisperModel") or "small").strip() or "small"
        whisper_model = os.getenv("WHISPER_MODEL", default_whisper_model).strip() or default_whisper_model

        raw_lang = os.getenv("WHISPER_LANGUAGE", str(ui_cfg.get("whisperLanguage") or "")).strip().lower()
        whisper_language = None if raw_lang in {"", "auto"} else raw_lang

        default_yt_limit = int(ui_cfg.get("ytDailyUploadLimit") or 6)
        yt_daily_limit = max(1, _parse_int("YT_DAILY_UPLOAD_LIMIT", default_yt_limit))

        default_yt_privacy = str(ui_cfg.get("ytPrivacyStatus") or "public").strip().lower() or "public"
        yt_privacy_status = os.getenv("YT_PRIVACY_STATUS", default_yt_privacy).strip() or default_yt_privacy

        publish_telegram = bool(ui_cfg["publishTelegram"]) if "publishTelegram" in ui_cfg else True
        publish_vk = bool(ui_cfg["publishVk"]) if "publishVk" in ui_cfg else True
        publish_youtube = bool(ui_cfg["publishYoutube"]) if "publishYoutube" in ui_cfg else True

        return cls(
            yt_source_url=yt_source_url,
            yt_search_query=yt_search_query,
            yt_cookies=os.getenv("YT_COOKIES", "").strip(),
            yt_proxy=os.getenv("YT_PROXY", "").strip(),
            yt_pot_base_url=os.getenv("YT_POT_BASE_URL", "").strip(),
            yt_api_key=os.getenv("YT_API_KEY", "").strip(),
            yt_search_sort=yt_search_sort,
            yt_search_days=yt_search_days,
            yt_min_views=yt_min_views,
            state_file=Path(os.getenv("STATE_FILE", "processed.json")),
            work_dir=Path(os.getenv("WORK_DIR", "tmp_work")),
            output_dir=Path(os.getenv("OUTPUT_DIR", "output")),
            failed_log_file=Path(os.getenv("FAILED_LOG_FILE", "failed_postings.log")),
            min_video_duration_sec=min_video_duration_sec,
            max_video_duration_sec=max_video_duration_sec,
            playlist_scan_limit=playlist_scan_limit,
            max_videos_per_run=max_videos,
            max_clips=max_clips,
            min_clip_sec=min_clip_sec,
            max_clip_sec=max_clip_sec,
            fallback_clip_sec=fallback_clip_sec,
            selection_mode=selection_mode,
            ai_provider=ai_provider,
            custom_prompt_hint=custom_prompt_hint,
            enable_subtitles=enable_subtitles,
            words_per_chunk=words_per_chunk,
            subtitle_font_size=subtitle_font_size,
            subtitle_highlight_color=subtitle_highlight_color,
            framing_mode=framing_mode,
            crop_position=crop_position,
            uniqualize_mode=uniqualize_mode,
            video_preset=video_preset,
            video_crf=video_crf,
            skip_sponsors=skip_sponsors,
            enable_hook_banner=enable_hook_banner,
            dynamic_zoom=dynamic_zoom,
            trim_dead_air=trim_dead_air,
            transcription_backend=transcription_backend,
            whisper_model=whisper_model,
            whisper_language=whisper_language,
            gemini_api_key=os.getenv("GEMINI_API_KEY", "").strip(),
            gemini_model=os.getenv("GEMINI_MODEL", "gemini-4-hydrogen").strip() or "gemini-4-hydrogen",
            groq_api_key=os.getenv("GROQ_API_KEY", "").strip(),
            groq_model=os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile").strip() or "llama-3.3-70b-versatile",
            tg_token=os.getenv("TG_TOKEN", "").strip(),
            tg_chat_id=os.getenv("TG_CHAT_ID", "").strip(),
            vk_access_token=os.getenv("VK_ACCESS_TOKEN", "").strip(),
            vk_group_id=os.getenv("VK_GROUP_ID", "").strip(),
            yt_client_id=os.getenv("YT_CLIENT_ID", "").strip(),
            yt_client_secret=os.getenv("YT_CLIENT_SECRET", "").strip(),
            yt_refresh_token=os.getenv("YT_REFRESH_TOKEN", "").strip(),
            yt_privacy_status=yt_privacy_status,
            yt_category_id=os.getenv("YT_CATEGORY_ID", "22").strip() or "22",
            yt_daily_upload_limit=yt_daily_limit,
            publish_telegram=publish_telegram,
            publish_vk=publish_vk,
            publish_youtube=publish_youtube,
        )

