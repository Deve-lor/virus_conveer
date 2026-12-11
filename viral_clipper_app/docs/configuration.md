# Настройка параметров и секретов

Все ключи доступа и параметры работы передаются через переменные окружения. В коде и репозитории секреты не хранятся.

> **Важно.** Для работы в GitHub Actions добавьте секреты в настройках репозитория: **Settings → Secrets and variables → Actions → New repository secret**.

## Получение секретов для интеграций

### 1. Источник видео (`YT_SOURCE_URL` и `YT_SEARCH_QUERY`)

Вы можете указать один или оба параметра:

- **`YT_SOURCE_URL`** — ссылка на вкладку видео YouTube-канала (например, `https://www.youtube.com/@channel/videos`) или плейлист. Можно перечислить несколько URL через запятую: конвейер будет автоматически проверять их по порядку и брать ещё не обработанные ролики.
- **`YT_SEARCH_QUERY`** — одна или несколько тем через запятую (например, `подкаст про бизнес,интервью IT`). Конвейер сам найдёт подходящие длинные видео в поиске YouTube, отсеет Shorts короче 90 секунд и исключит дубли по `processed.json`.

### 2. Groq API (`GROQ_API_KEY`)

1. Откройте [консоль Groq](https://console.groq.com/keys) и авторизуйтесь.
2. Нажмите **Create API Key**, задайте имя ключа и скопируйте значение вида `gsk_...`.

### 3. Telegram Bot API (`TG_TOKEN`, `TG_CHAT_ID`)

1. Откройте в Telegram бота `@BotFather`, выполните команду `/newbot` и сохраните полученный токен (`TG_TOKEN`).
2. Добавьте созданного бота в целевой Telegram-канал с правами администратора на публикацию сообщений.
3. Опубликуйте в канале любое текстовое сообщение и перешлите его боту `@getmyid_bot` или `@username_to_id_bot`, чтобы узнать числовой `TG_CHAT_ID` (для каналов он начинается с `-100`).

### 4. VK API (`VK_ACCESS_TOKEN`, `VK_GROUP_ID`)

> **Примечание.** Метод `shortVideo.create` ограничен для сторонних приложений, поэтому конвейер публикует вертикальный ролик на стену сообщества через `video.save` и `wall.post`.

1. Откройте [кабинет разработчика VK](https://dev.vk.com) и создайте Standalone-приложение.
2. Сгенерируйте пользовательский токен с правами доступа `wall`, `video` и `offline` от имени администратора целевого сообщества (`VK_ACCESS_TOKEN`).
3. Откройте раздел **Управление → Основная информация** вашего сообщества и скопируйте его числовой идентификатор без знака минуса (`VK_GROUP_ID`).

### 5. YouTube Data API v3 (`YT_CLIENT_ID`, `YT_CLIENT_SECRET`, `YT_REFRESH_TOKEN`)

1. Откройте [Google Cloud Console](https://console.cloud.google.com) и создайте или выберите проект.
2. Перейдите в **APIs & Services → Library**, найдите **YouTube Data API v3** и нажмите **Enable**.
3. Настройте экран согласия **OAuth consent screen** (добавьте свой Google-аккаунт в **Test users**, если приложение находится в статусе Testing).
4. Перейдите в **Credentials → Create Credentials → OAuth client ID**, выберите тип **Desktop app** и сохраните `YT_CLIENT_ID` и `YT_CLIENT_SECRET`.
5. Укажите эти два значения в локальном файле `.env` и запустите скрипт получения постоянного токена:

   ```bash
   python scripts/get_youtube_token.py
   ```

6. Подтвердите доступ в открывшемся окне браузера и скопируйте выведенный `YT_REFRESH_TOKEN` в секреты GitHub.

## Справочник переменных окружения

| Переменная | Обязательная | По умолчанию | Описание |
|---|---|---|---|
| `YT_SOURCE_URL` | Условно* | `""` | Один или несколько URL YouTube-каналов/плейлистов через запятую |
| `YT_SEARCH_QUERY` | Условно* | `""` | Поисковые запросы через запятую для автопоиска видео по темам (*нужен хотя бы один из `YT_SOURCE_URL` или `YT_SEARCH_QUERY`) |
| `YT_COOKIES` | Нет | `""` | Содержимое Netscape `cookies.txt` для обхода проверки бота YouTube на раннерах GitHub Actions |
| `GROQ_API_KEY` | Нет | `""` | Ключ Groq API. Если не задан, включается fallback-нарезка по 45 сек |
| `GROQ_MODEL` | Нет | `llama-3.3-70b-versatile` | Идентификатор модели Groq |
| `WHISPER_MODEL` | Нет | `small` | Размер модели `faster-whisper` (`tiny`, `base`, `small`, `medium`) |
| `WHISPER_LANGUAGE` | Нет | `None` | Код языка речи (`ru`, `en`). Пустое значение включает автоопределение |
| `MAX_CLIPS` | Нет | `5` | Максимальное число клипов из одного видео (ограничено сверху значением `5`) |
| `MAX_VIDEOS_PER_RUN` | Нет | `1` | Сколько новых видео обрабатывать за один запуск |
| `TG_TOKEN` | Нет | `""` | Токен Telegram-бота |
| `TG_CHAT_ID` | Нет | `""` | Идентификатор Telegram-канала или чата |
| `VK_ACCESS_TOKEN` | Нет | `""` | Пользовательский токен доступа VK API |
| `VK_GROUP_ID` | Нет | `""` | Числовой ID сообщества VK (без знака `-`) |
| `YT_CLIENT_ID` | Нет | `""` | OAuth2 Client ID проекта Google Cloud |
| `YT_CLIENT_SECRET` | Нет | `""` | OAuth2 Client Secret проекта Google Cloud |
| `YT_REFRESH_TOKEN` | Нет | `""` | Постоянный OAuth2 refresh token |
| `YT_PRIVACY_STATUS` | Нет | `public` | Статус видимости ролика (`public`, `unlisted`, `private`) |
| `YT_CATEGORY_ID` | Нет | `22` | Идентификатор категории YouTube (по умолчанию `22` — People & Blogs) |
| `YT_DAILY_UPLOAD_LIMIT` | Нет | `6` | Суточный лимит загрузок YouTube Shorts (UTC) |
| `STATE_FILE` | Нет | `processed.json` | Путь к файлу состояния обработанных видео |
| `WORK_DIR` | Нет | `tmp_work` | Каталог для временных файлов загрузки и рендеринга |
| `OUTPUT_DIR` | Нет | `output` | Каталог для сохранения клипов для TikTok и Instagram |
| `FAILED_LOG_FILE` | Нет | `failed_postings.log` | Путь к журналу ошибок публикации |

## См. также

- [Эксплуатация и решение проблем](operations.md)
- [Архитектура и модули](architecture.md)
