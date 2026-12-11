"""Загрузка новых видео с YouTube и дедупликация по состоянию."""

from __future__ import annotations

import logging
import shutil
from pathlib import Path
from typing import Any

import yt_dlp

from .config import AppConfig
from .models import VideoMeta
from .state import StateStore

logger = logging.getLogger(__name__)


def _should_retry_without_cookies(error_msg: str) -> bool:
    lowered = error_msg.lower()
    return (
        "content isn" in lowered
        or "requested format is not available" in lowered
        or "no video formats found" in lowered
    )


class VideoDownloader:
    """Скачивает очередное необработанное видео короче 3 часов через yt-dlp."""

    def __init__(self, config: AppConfig, state: StateStore) -> None:
        self.config = config
        self.state = state

    def _prepare_cookie_file(self, download_dir: Path) -> Path | None:
        raw = self.config.yt_cookies.strip()
        if not raw:
            return None

        content = raw
        if "\t" not in raw and "youtube.com" not in raw:
            try:
                import base64

                decoded = base64.b64decode(raw, validate=True).decode("utf-8")
                if "\t" in decoded or "youtube.com" in decoded:
                    content = decoded
            except Exception:
                pass

        cookie_path = download_dir / "yt_cookies.txt"
        cookie_path.write_text(content.rstrip() + "\n", encoding="utf-8")
        try:
            cookie_path.chmod(0o600)
        except OSError:
            pass
        return cookie_path

    @staticmethod
    def _detect_js_runtimes() -> dict[str, dict[str, Any]]:
        runtimes: dict[str, dict[str, Any]] = {}
        if shutil.which("deno"):
            runtimes["deno"] = {}
        if shutil.which("node"):
            runtimes["node"] = {}
        if not runtimes:
            runtimes = {"deno": {}, "node": {}}
        return runtimes

    def _base_ydl_opts(
        self,
        cookie_file: Path | None,
        *,
        player_clients: list[str] | None = None,
    ) -> dict[str, Any]:
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": False,
            "socket_timeout": 30,
            "retries": 3,
            "js_runtimes": self._detect_js_runtimes(),
            "remote_components": {"ejs:github"},
        }
        if cookie_file is not None:
            opts["cookiefile"] = str(cookie_file)
        if player_clients:
            opts["extractor_args"] = {"youtube": {"player_client": player_clients}}
        return opts

    def _fetch_candidate_entries(self, cookie_file: Path | None) -> list[dict[str, Any]]:
        ydl_opts = {
            **self._base_ydl_opts(cookie_file),
            "extract_flat": True,
            "playlistend": self.config.playlist_scan_limit,
            "ignoreerrors": True,
        }
        collected: list[dict[str, Any]] = []
        seen_ids: set[str] = set()

        for target in self.config.resolve_source_targets():
            try:
                with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                    info = ydl.extract_info(target, download=False)
            except Exception as exc:
                logger.warning("Не удалось получить список видео для источника %s: %s", target, exc)
                continue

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
        cookie_file = self._prepare_cookie_file(download_dir)
        bot_blocked = False
        download_errors: list[str] = []
        handled_or_skipped = 0

        try:
            candidates = self._fetch_candidate_entries(cookie_file)
            if not candidates:
                logger.info("Не найдено видео по заданным источникам.")
                return None

            for entry in candidates:
                video_id = str(entry["id"])
                if self.state.is_processed(video_id):
                    handled_or_skipped += 1
                    continue

                raw_url = entry.get("url") or entry.get("webpage_url") or ""
                video_url = (
                    str(raw_url)
                    if str(raw_url).startswith("http")
                    else f"https://www.youtube.com/watch?v={video_id}"
                )

                effective_cookie_file = cookie_file
                effective_clients: list[str] | None = None
                probe_format = "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b/best"
                probe_opts = {
                    **self._base_ydl_opts(effective_cookie_file, player_clients=effective_clients),
                    "format": probe_format,
                    "skip_download": True,
                }
                meta = None
                try:
                    with yt_dlp.YoutubeDL(probe_opts) as ydl:
                        meta = ydl.extract_info(video_url, download=False)
                except yt_dlp.utils.DownloadError as exc:
                    msg = str(exc)
                    if _should_retry_without_cookies(msg):
                        fallback_clients = ["android_vr", "default"]
                        logger.warning(
                            "Повторный запрос метаданных для %s без cookies / через fallback-клиенты (%s)...",
                            video_id,
                            msg,
                        )
                        try:
                            with yt_dlp.YoutubeDL(
                                {
                                    **self._base_ydl_opts(None, player_clients=fallback_clients),
                                    "format": probe_format,
                                    "skip_download": True,
                                }
                            ) as ydl:
                                meta = ydl.extract_info(video_url, download=False)
                            effective_cookie_file = None
                            effective_clients = fallback_clients
                        except yt_dlp.utils.DownloadError as fallback_exc:
                            msg = str(fallback_exc)
                    if meta is None:
                        if "not a bot" in msg or "Sign in to confirm" in msg:
                            bot_blocked = True
                        download_errors.append(f"{video_id}: {msg}")
                        logger.warning("Пропуск недоступного видео %s: %s", video_id, msg)
                        continue

                if not meta:
                    continue

                title = str(meta.get("title") or video_id)
                if meta.get("is_live"):
                    handled_or_skipped += 1
                    logger.info("Пропуск активной трансляции: %s (%s)", title, video_id)
                    continue

                duration = float(meta.get("duration") or 0.0)
                if duration < self.config.min_video_duration_sec:
                    handled_or_skipped += 1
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
                    handled_or_skipped += 1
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
                dl_format = "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b"
                dl_opts = {
                    **self._base_ydl_opts(effective_cookie_file, player_clients=effective_clients),
                    "format": dl_format,
                    "merge_output_format": "mp4",
                    "outtmpl": output_template,
                    "noplaylist": True,
                    "quiet": False,
                }
                try:
                    with yt_dlp.YoutubeDL(dl_opts) as ydl:
                        downloaded = ydl.extract_info(video_url, download=True)
                        raw_path = Path(ydl.prepare_filename(downloaded))
                except yt_dlp.utils.DownloadError as exc:
                    msg = str(exc)
                    if "not a bot" in msg or "Sign in to confirm" in msg:
                        bot_blocked = True
                    download_errors.append(f"{video_id}: {msg}")
                    logger.warning("Ошибка скачивания видео %s (%s): %s", video_id, title, msg)
                    continue

                mp4_candidate = raw_path.with_suffix(".mp4")
                final_path = mp4_candidate if mp4_candidate.exists() else raw_path

                return VideoMeta(
                    video_id=video_id,
                    title=title,
                    duration=float(downloaded.get("duration") or duration),
                    webpage_url=str(downloaded.get("webpage_url") or video_url),
                    filepath=final_path,
                )

            if bot_blocked:
                from .exceptions import DownloadError

                raise DownloadError(
                    "YouTube заблокировал IP-адрес раннера («Sign in to confirm you're not a bot»). "
                    "Экспортируйте свежие cookies YouTube в формате Netscape и добавьте их в GitHub Secret YT_COOKIES."
                )

            if download_errors and handled_or_skipped == 0:
                from .exceptions import DownloadError

                raise DownloadError(
                    f"Не удалось скачать ни одно из {len(download_errors)} видео. "
                    f"Первая ошибка: {download_errors[0]}"
                )

            return None
        finally:
            if cookie_file is not None and cookie_file.exists():
                cookie_file.unlink(missing_ok=True)
