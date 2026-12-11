"""Атомарное хранение состояния обработанных видео и дневной квоты YouTube."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


class StateStore:
    """Управляет файлом состояния `processed.json`."""

    def __init__(self, state_path: Path) -> None:
        self.state_path = state_path
        self.data: dict[str, Any] = self._load()

    def _load(self) -> dict[str, Any]:
        if not self.state_path.exists():
            return {"processed_videos": {}, "youtube_daily_uploads": {}}
        with self.state_path.open("r", encoding="utf-8") as f:
            loaded = json.load(f)
        loaded.setdefault("processed_videos", {})
        loaded.setdefault("youtube_daily_uploads", {})
        return loaded

    def save(self) -> None:
        """Атомарно записывает состояние на диск через временный файл."""
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = self.state_path.with_suffix(".json.tmp")
        with tmp_path.open("w", encoding="utf-8") as f:
            json.dump(self.data, f, ensure_ascii=False, indent=2)
        tmp_path.replace(self.state_path)

    def is_processed(self, video_id: str) -> bool:
        """Проверяет, было ли видео уже обработано или пропущено ранее."""
        return video_id in self.data["processed_videos"]

    def mark_video(
        self,
        video_id: str,
        title: str,
        *,
        status: str = "done",
        clips_count: int = 0,
    ) -> None:
        """Фиксирует результат обработки видео и сохраняет состояние."""
        self.data["processed_videos"][video_id] = {
            "title": title,
            "status": status,
            "clips_count": clips_count,
            "processed_at": datetime.now(timezone.utc).isoformat(),
        }
        self.save()

    @staticmethod
    def _today_utc(now: datetime | None = None) -> str:
        dt = now or datetime.now(timezone.utc)
        return dt.strftime("%Y-%m-%d")

    def get_remaining_youtube_quota(self, daily_limit: int, *, now: datetime | None = None) -> int:
        """Возвращает остаток дневных загрузок YouTube Shorts на текущую дату UTC."""
        today = self._today_utc(now)
        used = int(self.data["youtube_daily_uploads"].get(today, 0))
        return max(0, daily_limit - used)

    def record_youtube_upload(self, *, now: datetime | None = None) -> None:
        """Увеличивает счётчик успешных загрузок YouTube Shorts за текущие сутки UTC."""
        today = self._today_utc(now)
        uploads = self.data["youtube_daily_uploads"]
        uploads[today] = int(uploads.get(today, 0)) + 1
        self.save()
