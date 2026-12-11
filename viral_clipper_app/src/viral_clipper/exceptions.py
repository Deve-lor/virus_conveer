"""Иерархия исключений конвейера нарезки и публикации."""


class PipelineError(Exception):
    """Базовое исключение конвейера."""


class ConfigurationError(PipelineError):
    """Ошибка конфигурации или отсутствия обязательных переменных окружения."""


class DownloadError(PipelineError):
    """Ошибка при получении метаданных или скачивании исходного видео."""


class RenderError(PipelineError):
    """Ошибка при транскрибации, генерации субтитров или рендеринге ffmpeg."""


class PostingError(PipelineError):
    """Ошибка публикации клипа во внешнюю платформу."""


class QuotaExceededError(PostingError):
    """Исчерпана дневная квота API внешней платформы (повтор не имеет смысла)."""
