"""Публикация роликов до 60 сек в YouTube Shorts через Data API v3."""

from __future__ import annotations

import logging

from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build
from googleapiclient.errors import HttpError
from googleapiclient.http import MediaFileUpload

from ..config import AppConfig
from ..exceptions import PostingError, QuotaExceededError
from ..models import RenderedClip
from ..retry import retry_with_backoff
from ..state import StateStore
from .base import BasePoster

logger = logging.getLogger(__name__)

YOUTUBE_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload"


class YouTubeShortsPoster(BasePoster):
    """Загружает вертикальные клипы в YouTube Shorts с учётом дневной квоты (~6/день)."""

    name = "youtube"

    def __init__(self, config: AppConfig, state: StateStore) -> None:
        self.config = config
        self.state = state

    def is_configured(self) -> bool:
        return bool(
            self.config.yt_refresh_token
            and self.config.yt_client_id
            and self.config.yt_client_secret
        )

    def can_publish(self, clip: RenderedClip) -> tuple[bool, str]:
        if clip.spec.duration > 60.0:
            return False, f"длительность {clip.spec.duration:.2f} сек превышает 60 сек"
        remaining = self.state.get_remaining_youtube_quota(self.config.yt_daily_upload_limit)
        if remaining <= 0:
            return False, "исчерпан дневной лимит загрузок YouTube Shorts"
        return True, ""

    def publish(self, clip: RenderedClip) -> None:
        creds = Credentials(
            token=None,
            refresh_token=self.config.yt_refresh_token,
            token_uri="https://oauth2.googleapis.com/token",
            client_id=self.config.yt_client_id,
            client_secret=self.config.yt_client_secret,
            scopes=[YOUTUBE_UPLOAD_SCOPE],
        )
        creds.refresh(Request())

        normalized_tags = [t if t.startswith("#") else f"#{t}" for t in clip.spec.hashtags]
        if not any(t.lower() == "#shorts" for t in normalized_tags):
            normalized_tags.insert(0, "#Shorts")

        yt_title = clip.spec.title if "#shorts" in clip.spec.title.lower() else f"{clip.spec.title[:88]} #Shorts"
        yt_description = f"{clip.spec.description}\n\n{' '.join(normalized_tags)}".strip()[:5000]
        keywords = [t.lstrip("#") for t in normalized_tags]

        body = {
            "snippet": {
                "title": yt_title[:100],
                "description": yt_description,
                "tags": keywords[:15],
                "categoryId": self.config.yt_category_id,
            },
            "status": {
                "privacyStatus": self.config.yt_privacy_status,
                "selfDeclaredMadeForKids": False,
            },
        }

        def _upload() -> str:
            youtube = build("youtube", "v3", credentials=creds, cache_discovery=False)
            media = MediaFileUpload(
                str(clip.full_1080p_path),
                mimetype="video/mp4",
                chunksize=4 * 1024 * 1024,
                resumable=True,
            )
            request = youtube.videos().insert(part="snippet,status", body=body, media_body=media)
            response = None
            try:
                while response is None:
                    _, response = request.next_chunk()
            except HttpError as exc:
                if exc.resp.status == 403 and "quotaExceeded" in str(exc):
                    raise QuotaExceededError("Превышена дневная квота YouTube Data API v3.") from exc
                raise
            return str(response["id"])

        try:
            uploaded_id = retry_with_backoff(
                _upload,
                operation_name="YouTube videos.insert",
                max_attempts=3,
                base_delay_sec=3.0,
                non_retryable=(QuotaExceededError,),
            )
            self.state.record_youtube_upload()
            logger.info("Опубликовано в YouTube Shorts: https://youtube.com/shorts/%s", uploaded_id)
        except QuotaExceededError:
            raise
        except Exception as exc:
            raise PostingError(str(exc)) from exc
