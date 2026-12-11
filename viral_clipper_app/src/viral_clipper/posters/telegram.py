"""Публикация сжатого видео (720p, <50 МБ) через Telegram Bot API."""

from __future__ import annotations

import logging

import requests

from ..config import AppConfig
from ..exceptions import PostingError
from ..models import RenderedClip
from ..retry import retry_with_backoff
from .base import BasePoster

logger = logging.getLogger(__name__)


class TelegramPoster(BasePoster):
    """Отправляет клип в Telegram-канал методом `sendVideo`."""

    name = "telegram"

    def __init__(self, config: AppConfig) -> None:
        self.config = config

    def is_configured(self) -> bool:
        return bool(self.config.tg_token and self.config.tg_chat_id)

    def publish(self, clip: RenderedClip) -> None:
        tags_line = " ".join(clip.spec.hashtags)
        caption = f"{clip.spec.title}\n\n{tags_line}".strip()
        if len(caption) > 1024:
            caption = caption[:1021] + "..."

        url = f"https://api.telegram.org/bot{self.config.tg_token}/sendVideo"
        video_path = clip.telegram_720p_path

        def _send() -> None:
            with video_path.open("rb") as video_file:
                resp = requests.post(
                    url,
                    data={
                        "chat_id": self.config.tg_chat_id,
                        "caption": caption,
                        "supports_streaming": "true",
                        "width": 720,
                        "height": 1280,
                    },
                    files={"video": (video_path.name, video_file, "video/mp4")},
                    timeout=180,
                )
            resp.raise_for_status()
            payload = resp.json()
            if not payload.get("ok"):
                raise PostingError(f"Telegram API error: {payload}")

        try:
            retry_with_backoff(_send, operation_name="Telegram sendVideo", max_attempts=3, base_delay_sec=2.0)
            logger.info("Опубликовано в Telegram: %s", clip.spec.title)
        except Exception as exc:
            raise PostingError(str(exc)) from exc
