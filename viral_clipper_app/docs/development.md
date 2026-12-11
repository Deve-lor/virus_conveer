# Руководство разработчика

В разделе описано, как изменять поведение модулей, добавлять новые платформы публикации и запускать модульные тесты.

## Добавление новой платформы публикации

Все постеры реализуют абстрактный класс `BasePoster` из `src/viral_clipper/posters/base.py`. Чтобы подключить новую площадку:

1. Создайте новый файл в `src/viral_clipper/posters/`, например `rutube.py`:

   ```python
   from ..config import AppConfig
   from ..models import RenderedClip
   from .base import BasePoster


   class RutubePoster(BasePoster):
       name = "rutube"

       def __init__(self, config: AppConfig) -> None:
           self.config = config

       def is_configured(self) -> bool:
           return bool(...)

       def publish(self, clip: RenderedClip) -> None:
           ...
   ```

2. Добавьте нужные поля конфигурации в `AppConfig` (`src/viral_clipper/config.py`) и в `.env.example`.
3. Зарегистрируйте новый постер в функции `build_posters` внутри `src/viral_clipper/posters/__init__.py`.

## Настройка стиля субтитров и промпта

- **Внешний вид субтитров.** Измените параметры шрифта, отступа `MarginV` или цвета подсветки активного слова в `src/viral_clipper/subtitles.py`.
- **Логика отбора клипов.** Отредактируйте `system_prompt` и пороговые значения (`min_clip_sec`, `max_clip_sec`) в `src/viral_clipper/viral_picker.py` и `src/viral_clipper/config.py`.

## Запуск тестов

Модульные тесты используют стандартный модуль `unittest` и не требуют сетевых вызовов или `ffmpeg`:

```bash
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

Если пакет установлен в редактируемом режиме (`pip install -e .`), переменная `PYTHONPATH=src` не требуется:

```bash
python3 -m unittest discover -s tests -v
```

## См. также

- [Архитектура и модули](architecture.md)
- [Эксплуатация и решение проблем](operations.md)
