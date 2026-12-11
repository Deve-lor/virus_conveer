"""Реестр модулей публикации на внешние платформы."""

from __future__ import annotations

from ..config import AppConfig
from ..state import StateStore
from .base import BasePoster
from .telegram import TelegramPoster
from .vk import VkPoster
from .youtube import YouTubeShortsPoster

__all__ = [
    "BasePoster",
    "TelegramPoster",
    "VkPoster",
    "YouTubeShortsPoster",
    "build_posters",
]


def build_posters(config: AppConfig, state: StateStore) -> list[BasePoster]:
    """Создаёт список всех постеров, поддерживаемых приложением."""
    return [
        TelegramPoster(config),
        VkPoster(config),
        YouTubeShortsPoster(config, state),
    ]
