"""Публикация вертикального видео в сообщество VK через video.save + wall.post."""

from __future__ import annotations

import logging

import requests
import vk_api

from ..config import AppConfig
from ..exceptions import PostingError
from ..models import RenderedClip
from ..retry import retry_with_backoff
from .base import BasePoster

logger = logging.getLogger(__name__)


class VkPoster(BasePoster):
    """Публикует ролик как обычное видео на стене сообщества VK (без shortVideo.create)."""

    name = "vk"

    def __init__(self, config: AppConfig) -> None:
        self.config = config

    def is_configured(self) -> bool:
        return bool(self.config.vk_access_token and self.config.vk_group_id)

    def publish(self, clip: RenderedClip) -> None:
        group_id = abs(int(self.config.vk_group_id))
        tags_line = " ".join(clip.spec.hashtags)
        full_text = f"{clip.spec.title}\n\n{clip.spec.description}\n\n{tags_line}".strip()
        video_path = clip.full_1080p_path

        def _upload_and_post() -> None:
            vk_session = vk_api.VkApi(token=self.config.vk_access_token)
            vk = vk_session.get_api()

            save_resp = vk.video.save(
                name=clip.spec.title[:128],
                description=full_text,
                group_id=group_id,
                wallpost=0,
            )
            upload_url = save_resp["upload_url"]

            with video_path.open("rb") as video_file:
                upload_resp = requests.post(
                    upload_url,
                    files={"video_file": (video_path.name, video_file, "video/mp4")},
                    timeout=300,
                )
            upload_resp.raise_for_status()
            upload_json = upload_resp.json()
            if "error" in upload_json:
                raise PostingError(f"VK upload error: {upload_json}")

            attachment = f"video{save_resp['owner_id']}_{save_resp['video_id']}"
            vk.wall.post(
                owner_id=-group_id,
                from_group=1,
                message=full_text,
                attachments=attachment,
            )

        try:
            retry_with_backoff(_upload_and_post, operation_name="VK video.save+wall.post", max_attempts=3, base_delay_sec=2.0)
            logger.info("Опубликовано в VK (сообщество -%d): %s", group_id, clip.spec.title)
        except Exception as exc:
            raise PostingError(str(exc)) from exc
