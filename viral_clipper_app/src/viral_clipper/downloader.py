"""Загрузка новых видео с YouTube, умный поиск через Data API v3 и дедупликация."""

from __future__ import annotations

import logging
import re
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import yt_dlp

from .config import AppConfig
from .models import VideoMeta
from .state import StateStore

logger = logging.getLogger(__name__)

ISO_DURATION_RE = re.compile(
    r"^P(?:(?P<days>\d+)D)?(?:T(?:(?P<hours>\d+)H)?(?:(?P<minutes>\d+)M)?(?:(?P<seconds>\d+)S)?)?$"
)


def parse_iso8601_duration(value: str) -> float:
    """Преобразует длительность YouTube ISO-8601 (например, PT1H12M5S) в секунды."""
    match = ISO_DURATION_RE.match(value.strip())
    if not match:
        return 0.0
    days = int(match.group("days") or 0)
    hours = int(match.group("hours") or 0)
    minutes = int(match.group("minutes") or 0)
    seconds = int(match.group("seconds") or 0)
    return float(days * 86400 + hours * 3600 + minutes * 60 + seconds)


def _is_bot_blocked(error_msg: str) -> bool:
    lowered = error_msg.lower()
    return (
        "not a bot" in lowered
        or "sign in to confirm" in lowered
        or "cookies are no longer valid" in lowered
    )


def _should_retry_without_cookies(error_msg: str) -> bool:
    lowered = error_msg.lower()
    return (
        "content isn" in lowered
        or "requested format is not available" in lowered
        or "no video formats found" in lowered
        or _is_bot_blocked(error_msg)
    )


class VideoDownloader:
    """Находит лучшие ролики и скачивает очередное необработанное видео через yt-dlp."""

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
        if self.config.yt_proxy:
            opts["proxy"] = self.config.yt_proxy
        extractor_args: dict[str, Any] = {}
        if player_clients:
            extractor_args["youtube"] = {"player_client": player_clients}
        if self.config.yt_pot_base_url:
            extractor_args["youtubepot-bgutilhttp"] = {"base_url": [self.config.yt_pot_base_url]}
        if extractor_args:
            opts["extractor_args"] = extractor_args
        return opts

    @staticmethod
    def _http_get_json(url: str, params: dict[str, Any]) -> tuple[int, dict[str, Any], str]:
        try:
            import requests

            resp = requests.get(url, params=params, timeout=20)
            payload = resp.json() if resp.ok else {}
            return resp.status_code, payload, resp.text
        except ImportError:
            full_url = f"{url}?{urlencode(params)}"
            req = Request(full_url, method="GET")
            with urlopen(req, timeout=20) as resp:
                raw = resp.read().decode("utf-8")
                import json

                return int(getattr(resp, "status", 200)), json.loads(raw), raw

    def _search_via_youtube_api(self, query: str) -> list[dict[str, Any]]:
        """Ищет свежие и популярные видео через YouTube Data API v3 без капчи на этапе поиска."""
        api_key = self.config.yt_api_key.strip()
        if not api_key:
            return []

        published_after = (
            datetime.now(timezone.utc) - timedelta(days=self.config.yt_search_days)
        ).strftime("%Y-%m-%dT%H:%M:%SZ")
        order_map = {
            "views_recent": "viewCount",
            "date": "date",
            "relevance": "relevance",
        }
        order = order_map.get(self.config.yt_search_sort, "viewCount")
        max_results = max(5, min(self.config.playlist_scan_limit, 25))

        try:
            status_code, search_payload, raw_text = self._http_get_json(
                "https://www.googleapis.com/youtube/v3/search",
                {
                    "part": "snippet",
                    "type": "video",
                    "q": query,
                    "maxResults": max_results,
                    "order": order,
                    "publishedAfter": published_after,
                    "key": api_key,
                },
            )
            if status_code >= 400:
                logger.warning(
                    "YouTube Data API search вернул %s: %s",
                    status_code,
                    raw_text[:160],
                )
                return []

            search_items = search_payload.get("items") or []
            video_ids = [
                str(item.get("id", {}).get("videoId") or "").strip()
                for item in search_items
                if isinstance(item, dict)
            ]
            video_ids = [vid for vid in video_ids if vid]
            if not video_ids:
                return []

            v_status, details_payload, v_raw = self._http_get_json(
                "https://www.googleapis.com/youtube/v3/videos",
                {
                    "part": "contentDetails,statistics,snippet",
                    "id": ",".join(video_ids),
                    "key": api_key,
                },
            )
            if v_status >= 400:
                logger.warning(
                    "YouTube Data API videos вернул %s: %s",
                    v_status,
                    v_raw[:160],
                )
                return []

            scored_entries: list[tuple[int, dict[str, Any]]] = []
            for item in details_payload.get("items") or []:
                vid = str(item.get("id") or "").strip()
                if not vid:
                    continue
                snippet = item.get("snippet") or {}
                if snippet.get("liveBroadcastContent") in {"live", "upcoming"}:
                    continue
                content = item.get("contentDetails") or {}
                duration = parse_iso8601_duration(str(content.get("duration") or ""))
                if duration < self.config.min_video_duration_sec:
                    continue
                if duration > self.config.max_video_duration_sec:
                    continue
                stats = item.get("statistics") or {}
                views = int(stats.get("viewCount") or 0)
                if views < self.config.yt_min_views:
                    continue

                scored_entries.append(
                    (
                        views,
                        {
                            "id": vid,
                            "url": f"https://www.youtube.com/watch?v={vid}",
                            "title": str(snippet.get("title") or vid),
                            "view_count": views,
                        },
                    )
                )

            if self.config.yt_search_sort == "views_recent":
                scored_entries.sort(key=lambda pair: pair[0], reverse=True)

            logger.info(
                "YouTube Data API по запросу %r подобрал %d подходящих видео (порог %d просмотров, %d дн.).",
                query,
                len(scored_entries),
                self.config.yt_min_views,
                self.config.yt_search_days,
            )
            return [entry for _, entry in scored_entries]
        except Exception as exc:
            logger.warning("Сбой YouTube Data API (%s), используем поиск yt-dlp.", exc)
            return []

    def _fetch_candidate_entries(self, cookie_file: Path | None) -> list[dict[str, Any]]:
        ydl_opts = {
            **self._base_ydl_opts(cookie_file),
            "extract_flat": True,
            "playlistend": self.config.playlist_scan_limit,
            "ignoreerrors": True,
        }
        collected: list[dict[str, Any]] = []
        seen_ids: set[str] = set()

        # 1. Сначала прямые URL каналов/плейлистов
        ytdlp_targets: list[str] = []
        for raw in self.config.yt_source_url.split(","):
            item = raw.strip()
            if item:
                ytdlp_targets.append(self.config._normalize_source_url(item))

        # 2. Поисковые запросы: через YouTube Data API v3 (если есть YT_API_KEY) или через yt-dlp
        for raw in self.config.yt_search_query.split(","):
            query = raw.strip()
            if not query:
                continue
            if self.config.yt_api_key and not query.startswith("ytsearch"):
                api_entries = self._search_via_youtube_api(query)
                if api_entries:
                    for entry in api_entries:
                        vid = str(entry["id"])
                        if vid not in seen_ids:
                            seen_ids.add(vid)
                            collected.append(entry)
                    continue
            if query.startswith("ytsearch"):
                ytdlp_targets.append(query)
            else:
                prefix = "ytsearchdate" if self.config.yt_search_sort == "date" else "ytsearch"
                ytdlp_targets.append(f"{prefix}{self.config.playlist_scan_limit}:{query}")

        for target in ytdlp_targets:
            info = None
            active_opts = {
                **self._base_ydl_opts(cookie_file),
                "extract_flat": True,
                "playlistend": self.config.playlist_scan_limit,
                "ignoreerrors": True,
            }
            try:
                with yt_dlp.YoutubeDL(active_opts) as ydl:
                    info = ydl.extract_info(target, download=False)
            except Exception as exc:
                logger.warning("Не удалось получить список видео для источника %s: %s", target, exc)
                if cookie_file is not None and _should_retry_without_cookies(str(exc)):
                    try:
                        no_cookie_opts = {
                            **self._base_ydl_opts(None, player_clients=["mweb", "web", "android_vr", "tv", "default"]),
                            "extract_flat": True,
                            "playlistend": self.config.playlist_scan_limit,
                            "ignoreerrors": True,
                        }
                        with yt_dlp.YoutubeDL(no_cookie_opts) as ydl:
                            info = ydl.extract_info(target, download=False)
                    except Exception as retry_exc:
                        logger.warning("Повтор без cookies для %s тоже не удался: %s", target, retry_exc)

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

    def _log_pot_server_status(self) -> None:
        base_url = self.config.yt_pot_base_url.strip() or "http://127.0.0.1:4416"
        try:
            status_code, payload, _ = self._http_get_json(f"{base_url.rstrip('/')}/ping", {})
            if status_code < 400:
                logger.info("PO Token сервер активен (%s, версия=%s).", base_url, payload.get("version", "?"))
                return
        except Exception:
            pass
        if self.config.yt_pot_base_url.strip():
            logger.warning("PO Token сервер (%s) недоступен, YouTube может требовать cookies/прокси.", base_url)

    def download_next(self, download_dir: Path) -> VideoMeta | None:
        """Находит и скачивает первое подходящее необработанное видео из источников."""
        download_dir.mkdir(parents=True, exist_ok=True)
        cookie_file = self._prepare_cookie_file(download_dir)
        self._log_pot_server_status()
        bot_blocked = False
        consecutive_bot_blocks = 0
        max_consecutive_bot_blocks = 15
        download_errors: list[str] = []

        try:
            candidates = self._fetch_candidate_entries(cookie_file)
            if not candidates:
                logger.info("Не найдено видео по заданным источникам.")
                return None

            for entry in candidates:
                video_id = str(entry["id"])
                if self.state.is_processed(video_id):
                    continue

                flat_live_status = str(entry.get("live_status") or "").lower()
                if entry.get("is_live") or flat_live_status in {"is_live", "is_upcoming"}:
                    logger.info("Пропуск активной трансляции (из списка): %s (%s)", entry.get("title") or video_id, video_id)
                    continue

                flat_duration = entry.get("duration")
                if isinstance(flat_duration, (int, float)) and flat_duration > 0:
                    flat_title = str(entry.get("title") or video_id)
                    if float(flat_duration) < self.config.min_video_duration_sec:
                        logger.info(
                            "Пропуск короткого ролика (%.1f < %.1f сек): %s (%s)",
                            float(flat_duration),
                            self.config.min_video_duration_sec,
                            flat_title,
                            video_id,
                        )
                        self.state.mark_video(video_id, flat_title, status="skipped_too_short")
                        continue
                    if float(flat_duration) > self.config.max_video_duration_sec:
                        logger.warning(
                            "Пропуск видео длиннее допустимого лимита (%.1f сек): %s (%s)",
                            float(flat_duration),
                            flat_title,
                            video_id,
                        )
                        self.state.mark_video(video_id, flat_title, status="skipped_too_long")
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
                    initial_bot_blocked = _is_bot_blocked(msg)
                    if cookie_file is not None and "cookies are no longer valid" in msg.lower():
                        logger.warning(
                            "Обнаружены недействительные YouTube cookies — отключаем cookiefile для оставшихся попыток."
                        )
                        cookie_file = None
                    if _should_retry_without_cookies(msg):
                        fallback_clients = ["mweb", "web", "android_vr", "tv", "default"]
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
                        is_bot = initial_bot_blocked or _is_bot_blocked(msg)
                        if is_bot:
                            bot_blocked = True
                            consecutive_bot_blocks += 1
                        else:
                            consecutive_bot_blocks = 0
                        download_errors.append(f"{video_id}: {msg}")
                        logger.warning("Пропуск недоступного видео %s: %s", video_id, msg)
                        if consecutive_bot_blocks >= max_consecutive_bot_blocks:
                            logger.error(
                                "Обнаружена серийная блокировка YouTube (%d видео подряд). Останавливаем перебор.",
                                consecutive_bot_blocks,
                            )
                            break
                        continue

                if not meta:
                    continue

                consecutive_bot_blocks = 0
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
                        "Пропуск видео длиннее допустимого лимита (%.1f сек): %s (%s)",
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
                    if _is_bot_blocked(msg):
                        bot_blocked = True
                        consecutive_bot_blocks += 1
                    download_errors.append(f"{video_id}: {msg}")
                    logger.warning("Ошибка скачивания видео %s (%s): %s", video_id, title, msg)
                    if consecutive_bot_blocks >= max_consecutive_bot_blocks:
                        logger.error(
                            "Обнаружена серийная блокировка YouTube при скачивании. Останавливаем перебор."
                        )
                        break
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
                    "Обновите секрет YT_COOKIES (scripts/sync_cookies_to_github.py) или задайте YT_PROXY."
                )

            if download_errors:
                from .exceptions import DownloadError

                raise DownloadError(
                    f"Не удалось скачать ни одно из {len(download_errors)} доступных видео. "
                    f"Первая ошибка: {download_errors[0]}"
                )

            return None
        finally:
            if cookie_file is not None and cookie_file.exists():
                cookie_file.unlink(missing_ok=True)
