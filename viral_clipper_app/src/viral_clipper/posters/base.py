"""Базовый контракт для модулей публикации на внешние платформы."""

from __future__ import annotations

from abc import ABC, abstractmethod

from ..models import RenderedClip


class BasePoster(ABC):
    """Абстрактный постер, определяющий единый интерфейс публикации клипа."""

    name: str = "base"

    @abstractmethod
    def is_configured(self) -> bool:
        """Возвращает `True`, если все необходимые секреты платформы заданы."""

    def can_publish(self, clip: RenderedClip) -> tuple[bool, str]:
        """Проверяет ограничения платформы перед отправкой (квоты, длительность и т.п.)."""
        return True, ""

    @abstractmethod
    def publish(self, clip: RenderedClip) -> None:
        """Публикует клип на платформу.

        Raises:
            PostingError: При ошибке API после всех повторных попыток.
        """
