"""Загрузка новых видео с YouTube и дедупликация по состоянию."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import yt_dlp

from .config import AppConfig
from .models import VideoMeta
from .state import StateStore

logger = logging.getLogger(__name__)


class VideoDownloader:
    """Скачивает очередное необработанное видео короче 3 часов через yt-dlp."""

    def __init__(self, config: AppConfig, state: StateStore) -> None:
        self.config = config
        self.state = state

    def _fetch_candidate_entries(self) -> list[dict[str, Any]]:
        ydl_opts = {
            "quiet": True,
            "no_warnings": True,
            "extract_flat": True,
            "playlistend": self.config.playlist_scan_limit,
            "ignoreerrors": True,
        }
        collected: list[dict[str, Any]] = []
        seen_ids: set[str] = set()

        for target in self.config.resolve_source_targets():
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(target, download=False)

            if not info:
                continue

            entries = (
                [entry for entry in info["entries"] if entry and entry.get("id")]
                if "entries" in info and info["entries"] is not None
                else [info]
            )
            for entry in entries:
                vid = str(entry["id"])
                if vid not in seen_ids:
                    seen_ids.add(vid)
                    collected.append(entry)

        return collected

    def download_next(self, download_dir: Path) -> VideoMeta | None:
        """Находит и скачивает первое подходящее необработанное видео из источников.

        Видео короче `config.min_video_duration_sec` или длиннее
        `config.max_video_duration_sec` пропускаются, чтобы не тратить ресурсы на Shorts
        и не превысить лимит минут GitHub Actions.

        Args:
            download_dir: Директория для сохранения скачанного файла.

        Returns:
            Объект `VideoMeta` или `None`, если подходящих новых видео нет.
        """
        download_dir.mkdir(parents=True, exist_ok=True)
        candidates = self._fetch_candidate_entries()
        if not candidates:
            logger.info("Не найдено видео по заданным источникам.")
            return None

        for entry in candidates:
            video_id = str(entry["id"])
            if self.state.is_processed(video_id):
                continue

            raw_url = entry.get("url") or entry.get("webpage_url") or ""
            video_url = (
                str(raw_url)
                if str(raw_url).startswith("http")
                else f"https://www.youtube.com/watch?v={video_id}"
            )

            probe_opts = {
                "quiet": True,
                "no_warnings": True,
                "skip_download": True,
            }
            with yt_dlp.YoutubeDL(probe_opts) as ydl:
                meta = ydl.extract_info(video_url, download=False)

            if not meta:
                continue

            title = str(meta.get("title") or video_id)
            if meta.get("is_live"):
                logger.info("Пропуск активной трансляции: %s (%s)", title, video_id)
                continue

            duration = float(meta.get("duration") or 0.0)
            if duration < self.config.min_video_duration_sec:
                logger.info(
                    "Пропуск короткого ролика (%.1f < %.1f сек): %s (%s)",
                    duration,
                    self.config.min_video_duration_sec,
                    title,
                    video_id,
                )
                self.state.mark_video(video_id, title, status="skipped_too_short")
                continue

            if duration > self.config.max_video_duration_sec:
                logger.warning(
                    "Пропуск видео длиннее 3 часов (%.1f сек): %s (%s)",
                    duration,
                    title,
                    video_id,
                )
                self.state.mark_video(video_id, title, status="skipped_too_long")
                continue

            logger.info("Скачивание нового видео: %s (%s, %.1f сек)", title, video_id, duration)
            output_template = str(download_dir / f"{video_id}.%(ext)s")
            dl_opts = {
                "format": "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b",
                "merge_output_format": "mp4",
                "outtmpl": output_template,
                "noplaylist": True,
                "quiet": False,
                "no_warnings": True,
            }
            with yt_dlp.YoutubeDL(dl_opts) as ydl:
                downloaded = ydl.extract_info(video_url, download=True)
                raw_path = Path(ydl.prepare_filename(downloaded))

            mp4_candidate = raw_path.with_suffix(".mp4")
            final_path = mp4_candidate if mp4_candidate.exists() else raw_path

            return VideoMeta(
                video_id=video_id,
                title=title,
                duration=float(downloaded.get("duration") or duration),
                webpage_url=str(downloaded.get("webpage_url") or video_url),
                filepath=final_path,
            )

        return None
