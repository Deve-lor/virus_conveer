"""Утилита повторных попыток с экспоненциальной задержкой."""

from __future__ import annotations

import logging
import time
from typing import Callable, TypeVar

logger = logging.getLogger(__name__)
T = TypeVar("T")


def retry_with_backoff(
    operation: Callable[[], T],
    *,
    operation_name: str,
    max_attempts: int = 3,
    base_delay_sec: float = 2.0,
    non_retryable: tuple[type[BaseException], ...] = (),
    sleep_fn: Callable[[float], None] = time.sleep,
) -> T:
    """Выполняет функцию с экспоненциальной задержкой между неудачными попытками.

    Args:
        operation: Вызываемая функция без аргументов.
        operation_name: Человекочитаемое имя операции для журнала.
        max_attempts: Максимальное число попыток (минимум 1).
        base_delay_sec: Базовая задержка в секундах (умножается на `2 ** (attempt - 1)`).
        non_retryable: Кортеж типов исключений, при которых повтор не выполняется.
        sleep_fn: Функция ожидания (можно подменить в тестах).

    Returns:
        Результат успешного вызова `operation`.

    Raises:
        BaseException: Последнее исключение после исчерпания попыток или non-retryable ошибку.
    """
    attempts = max(1, max_attempts)
    last_exc: BaseException | None = None

    for attempt in range(1, attempts + 1):
        try:
            return operation()
        except non_retryable:
            raise
        except Exception as exc:
            last_exc = exc
            if attempt == attempts:
                break
            delay = base_delay_sec * (2 ** (attempt - 1))
            logger.warning(
                "%s: попытка %d/%d не удалась (%s). Повтор через %.1f сек...",
                operation_name,
                attempt,
                attempts,
                exc,
                delay,
            )
            sleep_fn(delay)

    assert last_exc is not None
    raise last_exc
