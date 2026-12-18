# ContentForge Studio — Автоматизированный контент-завод

Веб-приложение с тёмным SaaS-интерфейсом (React + Tailwind CSS + Lucide Icons) и сервером обработки медиа (Python FastAPI + FFmpeg + edge-tts + Pexels) с интеграцией каталога `github.com/topics/free-llm-api`, ротацией ключей и фоновым конвейером `queue.json`.

Проект умеет работать в двух режимах:

- **Локальная веб-студия** — интерфейс + встроенный Express-сервер (`server.ts`) или Python FastAPI (`backend/main.py`).
- **GitHub Actions** — headless-конвейер по cron/кнопке: тренды → сценарий через LLM → озвучка edge-tts → футажи Pexels → MP4 в FFmpeg + баннеры. Локально ничего устанавливать не нужно.

> В репозитории `Deve-lor/virus_conveer` проект лежит в подпапке **`contentforge/`**, чтобы не задевать существующий пайплайн Viral Clipper в корне. Workflow лежат в корне: `.github/workflows/content-factory.yml` и `.github/workflows/ci.yml`. Команды ниже выполняются из папки проекта (`contentforge/`).

## Запуск локально

> Требования: **Node.js 20+** (или Bun), **Python 3.10+** и **FFmpeg** в системном `PATH`.

1. **Установите зависимости фронтенда и бэкенда:**
   ```bash
   npm install && pip install -r backend/requirements.txt
   ```

2. **Запустите локальный Python FastAPI сервер обработки медиа (порт 8000):**
   ```bash
   uvicorn backend.main:app --host 0.0.0.0 --port 8000 --reload
   ```

3. **Запустите веб-интерфейс студии (порт 3000):**
   ```bash
   npm run dev
   ```

Во вкладке **«Free LLM API Hub & Ключи»** можно загрузить актуальный список бесплатных провайдеров с GitHub, указать несколько ключей через запятую для автоматической ротации при 429 и сохранить их в `backend/.env` и `localStorage`.

## GitHub Actions: контент-завод по расписанию

Workflow лежат в корне репозитория:

- **`.github/workflows/content-factory.yml`** — генерация контента по кнопке или ежедневному cron (`07:00 UTC`).
- **`.github/workflows/ci.yml`** — сборка фронтенда через Bun и проверка Python-бэкенда на каждый push/PR.

Оба workflow работают с проектом в `contentforge/`.

### 1. Секреты (все опциональны)

В репозитории: **Settings → Secrets and variables → Actions → New repository secret**.

| Секрет | Назначение |
|---|---|
| `GEMINI_API_KEY` | сценарий и идеи баннеров через Gemini (`gemini-2.5-flash`) |
| `GROQ_API_KEY` | LLM через Groq, можно несколько ключей через запятую |
| `OPENROUTER_API_KEY` | LLM через OpenRouter `:free`, можно несколько ключей |
| `PEXELS_API_KEY` | стоковые футажи и фоны для баннеров |
| `LOCAL_GATEWAY_KEY` | ключ OpenAI-совместимого шлюза (опционально) |

Для шлюза можно задать переменную репозитория `LOCAL_GATEWAY_URL` (**Settings → Secrets and variables → Actions → Variables**).

**Конвейер работает и без секретов.** Если LLM-ключей нет (или провайдеры недоступны), темы берутся из Habr / Hacker News / Google Trends, сценарий и баннеры собираются из встроенных шаблонов. Если нет `PEXELS_API_KEY`, ролик собирается на тёмном фоне с озвучкой и субтитрами. Для озвучки используется цепочка `gTTS → edge-tts → espeak-ng` (один голос на весь ролик), так что сбой одного TTS-сервиса не ломает прогон. Добавьте ключи, когда появятся, — раннер подхватит их автоматически.

Ключи попадают в раннер только через `secrets` и не пишутся в репозиторий. Не добавляйте `.env` в git — он в `.gitignore`.

### 2. Запуск

**Actions → Content Factory → Run workflow.** Параметры:

- `topic` — тема; пусто = взять из открытых трендов (можно несколько строк);
- `count` — 1–3 ролика за прогон;
- `language` — `ru` / `en`;
- `niche` — ниша для сценария и трендов;
- `make_banners` — генерировать ли PNG-баннеры;
- `publish_release` — приложить файлы к GitHub Release;
- `publish_pages` — опубликовать статичную галерею на GitHub Pages.

Ежедневный автозапуск включён в `content-factory.yml` (cron `0 7 * * *`, 10:00 МСК) с параметрами по умолчанию: 1 ролик, `ru`, баннеры включены, без Release/Pages.

### 3. Результаты

Каждый прогон создаёт:

```
contentforge/dist_content/<run-id>/site/
  index.html          # тёмная галерея с видео и баннерами
  manifest.json       # метаданные, провайдер, ошибки
  videos/*.mp4        # готовые вертикальные ролики
  banners/*.png       # рекламные баннеры 1080×1920
```

- **Artifacts** — архив `content-<run-number>` доступен на странице запуска (14 дней, скачивание требует входа в GitHub).
- **Release** — включите `publish_release`, чтобы получить постоянные публичные ссылки на файлы.
- **Pages** — включите `publish_pages`, чтобы задеплоить галерею на GitHub Pages (источник должен быть **GitHub Actions**: **Settings → Pages → Source: GitHub Actions**). Галерея будет доступна по адресу `https://deve-lor.github.io/virus_conveer/`.

### 4. Расписание и ограничения

- Cron меняется в `.github/workflows/content-factory.yml` (время UTC).
- GitHub отключает scheduled workflow после 60 дней без активности в репозитории — достаточно любого пуша или ручного запуска.
- Один прогон ограничен 45 минутами; на бесплатном раннере обычно уходит несколько минут на ролик.
- Для приватных репозиториев расходуются минуты Actions; для публичных — бесплатно.
- Проверяйте лицензии Pexels и условия бесплатных LLM перед публикацией контента.

### 5. Headless-раннер вручную

Тот же движок можно запустить локально без веб-интерфейса:

```bash
python -m backend.actions_runner --topic "Как ИИ автоматизирует контент в 2026"
python -m backend.actions_runner --count 2 --language ru --niche "Технологии и AI"
python -m backend.actions_runner --dry-run
```

`--dry-run` проверяет Python, FFmpeg и наличие ключей, ничего не генерируя. Результаты по умолчанию складываются в `dist_content/`.
