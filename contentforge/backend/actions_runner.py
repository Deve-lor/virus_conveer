#!/usr/bin/env python3
"""Headless ContentForge runner for GitHub Actions.

This module reuses the Python media engine from ``backend/main.py`` without
starting FastAPI. It can be used from CI, cron, or manually:

    python -m backend.actions_runner --topic "AI-агенты в 2026"
    python -m backend.actions_runner --count 2 --language ru
    python -m backend.actions_runner --dry-run

Secrets (all optional — without LLM/Pexels keys the runner uses
offline trend headlines, a template script and gradient banners):
    GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY
    PEXELS_API_KEY, LOCAL_GATEWAY_URL, LOCAL_GATEWAY_KEY

Outputs are written to ``dist_content/<run-id>/site`` and include:
    index.html, manifest.json, videos/*.mp4, banners/*.png
"""

from __future__ import annotations

import argparse
import asyncio
import html
import json
import os
import re
import shutil
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import feedparser
import httpx

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main as engine  # noqa: E402

DEFAULT_NICHE = "Технологии и AI"
TREND_SOURCES = [
    "reddit",
    "google_trends",
    "hackernews",
    "github_trending",
    "habr_devto",
]

TRANSLIT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e",
    "ж": "zh", "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m",
    "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t", "у": "u",
    "ф": "f", "х": "h", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "sch",
    "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu", "я": "ya",
}


def slugify(value: str, max_len: int = 64) -> str:
    text = (value or "").strip().lower()
    text = "".join(TRANSLIT.get(ch, ch) for ch in text)
    text = re.sub(r"[^a-z0-9]+", "-", text).strip("-")
    return (text[:max_len].strip("-") or "video")


def describe_secret(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        return f"{name}: not set"
    count = len([p for p in re.split(r"[,\n]+", value) if p.strip()])
    return f"{name}: set ({count} key(s))"


def install_log_printer() -> None:
    original_emit = engine.emit_log

    def emit(level: str, source: str, message: str) -> Dict[str, str]:
        entry = original_emit(level, source, message)
        print(f"[{level.upper()}] {source}: {message}", flush=True)
        return entry

    engine.emit_log = emit


def dry_run() -> int:
    print(f"Python: {sys.version.split()[0]}")
    print(f"Project root: {ROOT_DIR}")
    ok = True
    for tool in ("ffmpeg", "ffprobe"):
        location = shutil.which(tool)
        print(f"{tool}: {location or 'NOT FOUND'}")
        ok = ok and bool(location)
    for name in (
        "GEMINI_API_KEY",
        "GROQ_API_KEY",
        "OPENROUTER_API_KEY",
        "PEXELS_API_KEY",
        "LOCAL_GATEWAY_URL",
        "LOCAL_GATEWAY_KEY",
    ):
        print(describe_secret(name))
    return 0 if ok else 1


OFFLINE_TOPICS = {
    "ru": [
        "Как нейросети меняют создание коротких видео в 2026 году",
        "ИИ-агенты в работе: что уже можно автоматизировать",
        "Главные технологические тренды недели",
    ],
    "en": [
        "How AI agents are changing everyday work in 2026",
        "The biggest technology trends of the week",
        "How short-form video is made with AI tools",
    ],
}


def has_llm_credentials() -> bool:
    for name in ("GEMINI_API_KEY", "GROQ_API_KEY", "OPENROUTER_API_KEY"):
        raw = os.getenv(name, "")
        if any(part.strip() for part in re.split(r"[,\n]+", raw)):
            return True
    return bool(
        os.getenv("LOCAL_GATEWAY_URL", "").strip()
        or os.getenv("LOCAL_GATEWAY_KEY", "").strip()
    )


def offline_script(topic: str, language: str, niche: str) -> Dict[str, Any]:
    """Deterministic script used when no LLM provider is configured or all fail."""
    short_topic = topic.strip()
    if len(short_topic) > 90:
        short_topic = short_topic[:87].rstrip() + "..."
    if language == "ru":
        lines = [
            (f"Почему «{short_topic}» — тема, которую сейчас обсуждают всё активнее.", "technology abstract dark", 5),
            ("Разбираемся, что на самом деле стоит за этой идеей и как она работает.", "person typing laptop neon", 5),
            (f"В нише «{niche}» это особенно заметно: меняются инструменты и подходы.", "data dashboard screen closeup", 5),
            ("Вот три простых шага, которые помогают проверить тему на практике.", "creative workspace night", 5),
            ("Сохраняй ролик и попробуй применить это уже сегодня.", "smartphone vertical social media", 6),
        ]
        hashtags = ["#shorts", "#технологии", "#нейросети", "#лайфхаки", "#тренды"]
    else:
        lines = [
            (f"Why \"{short_topic}\" is the topic everyone is talking about right now.", "technology abstract dark", 5),
            ("Let's unpack what is really behind this idea and how it works.", "person typing laptop neon", 5),
            (f"In the {niche} space this is especially visible: tools and workflows are changing.", "data dashboard screen closeup", 5),
            ("Here are three simple steps to test this idea in practice.", "creative workspace night", 5),
            ("Save this video and try applying it today.", "smartphone vertical social media", 6),
        ]
        hashtags = ["#shorts", "#tech", "#ai", "#tips", "#trends"]
    return {
        "video_title": topic,
        "hashtags": hashtags,
        "scenes": [
            {
                "id": f"scene_{index + 1}",
                "voice_text": text,
                "video_query": query,
                "duration_sec": duration,
            }
            for index, (text, query, duration) in enumerate(lines)
        ],
    }


def offline_banners(topic: str, language: str) -> List[Dict[str, Any]]:
    """Three ready banner concepts without an LLM call."""
    short_topic = topic.strip()
    if len(short_topic) > 64:
        short_topic = short_topic[:61].rstrip() + "..."
    if language == "ru":
        specs = [
            ("Главная выгода", "ГОРЯЧО", "Коротко о главном", "Смотреть", "#141B34", "#818CF8", "#4F46E5"),
            ("Быстрый старт", "ЗА 30 СЕКУНД", "Что важно знать", "Подробнее", "#0B2424", "#34D399", "#059669"),
            ("Сохранить", "ГАЙД", "Не потеряй этот разбор", "В закладки", "#24160B", "#FBBF24", "#D97706"),
        ]
    else:
        specs = [
            ("Main benefit", "HOT", "Quick take", "Watch now", "#141B34", "#818CF8", "#4F46E5"),
            ("Fast start", "IN 30 SECONDS", "What matters", "Learn more", "#0B2424", "#34D399", "#059669"),
            ("Save it", "GUIDE", "Don't lose this breakdown", "Save", "#24160B", "#FBBF24", "#D97706"),
        ]
    banners: List[Dict[str, Any]] = []
    for index, (angle, badge, headline, cta, bg_tint, accent, cta_bg) in enumerate(specs):
        banners.append(
            {
                "id": f"banner_{index + 1}",
                "angle": angle,
                "badge": badge,
                "headline": headline,
                "subheadline": short_topic,
                "cta_text": cta,
                "bg_keyword": "",
                "bg_image_url": "",
                "color_scheme": {
                    "bg_tint": bg_tint,
                    "accent": accent,
                    "cta_bg": cta_bg,
                    "cta_text": "#FFFFFF",
                    "text_primary": "#F8FAFC",
                },
            }
        )
    return banners


async def fetch_offline_topics(language: str, count: int) -> List[str]:
    """Fetch trending headlines without an LLM (and without any API keys)."""
    titles: List[str] = []
    headers = {"User-Agent": "ContentForgeFactory/1.0"}
    async with httpx.AsyncClient(timeout=10.0, headers=headers, follow_redirects=True) as client:
        async def add_rss(url: str, limit: int = 3) -> None:
            try:
                response = await client.get(url)
                if response.status_code != 200:
                    return
                feed = feedparser.parse(response.text)
                for entry in feed.entries[:limit]:
                    title = " ".join(str(entry.get("title") or "").split())
                    if title:
                        titles.append(title)
            except Exception as exc:
                print(f"  [warn] Источник {url}: {exc}", flush=True)

        async def add_google_trends(geo: str) -> None:
            await add_rss(f"https://trends.google.com/trending/rss?geo={geo}", 4)

        async def add_hacker_news() -> None:
            try:
                response = await client.get("https://hacker-news.firebaseio.com/v0/topstories.json")
                if response.status_code != 200:
                    return
                ids = response.json()[:8]
                responses = await asyncio.gather(
                    *[
                        client.get(f"https://hacker-news.firebaseio.com/v0/item/{story_id}.json")
                        for story_id in ids
                    ],
                    return_exceptions=True,
                )
                stories: List[tuple[int, str]] = []
                for item_response in responses:
                    if isinstance(item_response, httpx.Response) and item_response.status_code == 200:
                        item = item_response.json() or {}
                        if item.get("type") == "story" and item.get("title"):
                            stories.append((int(item.get("score") or 0), str(item["title"])))
                for _, title in sorted(stories, reverse=True)[:3]:
                    titles.append(" ".join(title.split()))
            except Exception as exc:
                print(f"  [warn] Hacker News: {exc}", flush=True)

        async def add_reddit(subreddit: str) -> None:
            try:
                response = await client.get(
                    f"https://www.reddit.com/r/{subreddit}/hot.json?limit=5"
                )
                if response.status_code != 200:
                    return
                children = response.json().get("data", {}).get("children", [])
                for child in children[:3]:
                    title = " ".join(str(child.get("data", {}).get("title") or "").split())
                    if title:
                        titles.append(title)
            except Exception as exc:
                print(f"  [warn] Reddit r/{subreddit}: {exc}", flush=True)

        if language == "ru":
            await add_rss("https://habr.com/ru/rss/best/daily/?fl=ru", 4)
            await add_hacker_news()
            await add_google_trends("RU")
        else:
            await add_hacker_news()
            await add_google_trends("US")
            await add_rss("https://dev.to/feed", 4)
            await add_reddit("technology")

    unique: List[str] = []
    seen = set()
    for title in titles:
        key = title.lower()
        if key and key not in seen:
            seen.add(key)
            unique.append(title)
    if not unique:
        unique = list(OFFLINE_TOPICS[language])
    return unique[:count]


async def select_topics(args: argparse.Namespace, keys: "engine.ApiKeysConfig") -> List[str]:
    manual: List[str] = []
    for raw in args.topic:
        manual.extend(line.strip() for line in raw.splitlines() if line.strip())
    if manual:
        return manual[: args.count]

    if not has_llm_credentials():
        print("LLM-ключи не заданы — беру темы из открытых источников без LLM...", flush=True)
        return await fetch_offline_topics(args.language, args.count)

    print("Темы не заданы — запрашиваю Радар трендов...", flush=True)
    try:
        request = engine.TrendsRequest(
            subreddits=["technology", "Futurology", "todayilearned"],
            rssUrls=[],
            sources=TREND_SOURCES,
            niche=args.niche,
            language=args.language,
            keys=keys,
        )
        data = await engine.scrape_trends_internal(request)
        candidates = sorted(
            data.get("topics", []),
            key=lambda item: float(item.get("virality_score") or 0),
            reverse=True,
        )
        titles: List[str] = []
        for item in candidates:
            title = str(item.get("title") or "").strip()
            if title and title not in titles:
                titles.append(title)
            if len(titles) >= args.count:
                break
        if titles:
            return titles
        raise RuntimeError("Радар трендов не вернул ни одной темы")
    except Exception as exc:
        print(f"[warn] Радар трендов недоступен ({exc}) — беру заголовки без LLM.", flush=True)
        return await fetch_offline_topics(args.language, args.count)


async def generate_item(
    topic: str,
    index: int,
    args: argparse.Namespace,
    keys: "engine.ApiKeysConfig",
    run_dir: Path,
    site_dir: Path,
) -> Dict[str, Any]:
    print(f"\n=== [{index}] {topic} ===", flush=True)

    script_data: Dict[str, Any] = {}
    provider_used = "offline-template"
    try:
        if not has_llm_credentials():
            raise RuntimeError("LLM-ключи не заданы")
        script_data = await engine.build_script(
            engine.ScriptRequest(
                topicTitle=topic,
                topicContext="",
                niche=args.niche,
                language=args.language,
                keys=keys,
            )
        )
        script = script_data.get("script")
        if not isinstance(script, dict) or not (script.get("scenes") or []):
            raise RuntimeError("LLM вернул сценарий без сцен")
        provider_used = str(script_data.get("providerUsed") or "llm")
    except Exception as exc:
        print(
            f"  [warn] LLM-сценарий недоступен ({exc}) — использую офлайн-шаблон.",
            flush=True,
        )
        script = offline_script(topic, args.language, args.niche)
        provider_used = "offline-template"

    raw_scenes = script.get("scenes") or []
    scenes: List["engine.SceneInput"] = []
    for scene_index, raw_scene in enumerate(raw_scenes):
        if not isinstance(raw_scene, dict):
            continue
        voice_text = str(raw_scene.get("voice_text") or "").strip()
        if not voice_text:
            continue
        scenes.append(
            engine.SceneInput(
                id=str(raw_scene.get("id") or f"scene_{scene_index + 1}"),
                voice_text=voice_text,
                video_query=str(raw_scene.get("video_query") or "technology abstract").strip(),
                duration_sec=float(raw_scene.get("duration_sec") or 5),
            )
        )
    if not scenes:
        raise RuntimeError("Сценарий не содержит ни одной сцены с озвучкой")

    title = str(script.get("video_title") or topic).strip()
    slug = f"{index:02d}-{slugify(title)}"
    videos_dir = site_dir / "videos"
    banners_dir = site_dir / "banners"
    videos_dir.mkdir(parents=True, exist_ok=True)
    banners_dir.mkdir(parents=True, exist_ok=True)

    engine.WORK_DIR = run_dir / "work"
    engine.OUTPUT_DIR = videos_dir
    engine.WORK_DIR.mkdir(parents=True, exist_ok=True)

    def progress(stage: str, percent: int, message: str) -> None:
        print(f"  [{stage}] {percent}% {message}", flush=True)

    out_name = await engine.assemble_mp4_pipeline(
        job_id=slug,
        voice=args.voice,
        scenes=scenes,
        subtitles=engine.SubtitleStyle(),
        music_volume=args.music_volume,
        keys=keys,
        progress_cb=progress,
    )
    produced_path = videos_dir / out_name
    final_path = videos_dir / f"{slug}.mp4"
    if produced_path.exists() and produced_path != final_path:
        produced_path.replace(final_path)
    if not final_path.exists():
        raise RuntimeError(f"FFmpeg не создал ожидаемый файл: {final_path}")

    banners: List[Dict[str, Any]] = []
    if not args.no_banners:
        banner_concepts: Optional[List[Dict[str, Any]]] = None
        if has_llm_credentials():
            try:
                banner_data = await engine.build_banner_concepts(
                    engine.BannerGenerateRequest(
                        offerDescription=title,
                        targetAudience=f"Аудитория ниши «{args.niche}»",
                        format="1080x1920",
                        keys=keys,
                    )
                )
                banner_concepts = (banner_data.get("banners") or [])[:3] or None
            except Exception as exc:
                print(
                    f"  [warn] LLM-баннеры недоступны ({exc}) — использую офлайн-шаблон.",
                    flush=True,
                )
        if not banner_concepts:
            banner_concepts = offline_banners(title, args.language)
        try:
            for banner_index, banner in enumerate(banner_concepts[:3]):
                png = await engine.build_banner_png(
                    engine.BannerRenderPngRequest(
                        format="1080x1920",
                        badge=str(banner.get("badge") or ""),
                        headline=str(banner.get("headline") or title),
                        subheadline=str(banner.get("subheadline") or ""),
                        cta_text=str(banner.get("cta_text") or "Подробнее"),
                        bg_image_url=str(banner.get("bg_image_url") or ""),
                        color_scheme=banner.get("color_scheme") or {},
                    )
                )
                banner_path = banners_dir / f"{slug}-banner-{banner_index + 1}.png"
                banner_path.write_bytes(png)
                banners.append(
                    {
                        "file": f"banners/{banner_path.name}",
                        "headline": str(banner.get("headline") or ""),
                        "angle": str(banner.get("angle") or ""),
                    }
                )
        except Exception as exc:  # banners are optional, never fail the video
            print(f"  [warn] Баннеры не сгенерированы: {exc}", flush=True)

    return {
        "id": slug,
        "topic": topic,
        "title": title,
        "hashtags": script.get("hashtags") or [],
        "providerUsed": provider_used,
        "language": args.language,
        "niche": args.niche,
        "scenes": len(scenes),
        "video": f"videos/{final_path.name}",
        "banners": banners,
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }


def build_gallery(site_dir: Path, manifest: Dict[str, Any]) -> None:
    cards: List[str] = []
    for item in manifest.get("items", []):
        banner_html = "".join(
            f'<a class="banner" href="{html.escape(str(b.get("file")), quote=True)}" '
            f'target="_blank" rel="noopener">'
            f'<img src="{html.escape(str(b.get("file")), quote=True)}" alt=""></a>'
            for b in item.get("banners", [])
        )
        hashtags = " ".join(
            f"<span>{html.escape(str(tag))}</span>" for tag in (item.get("hashtags") or [])
        )
        cards.append(
            f"""
        <article class="card">
          <video controls preload="metadata" src="{html.escape(str(item.get("video")), quote=True)}"></video>
          <div class="body">
            <h2>{html.escape(str(item.get("title") or item.get("topic") or ""))}</h2>
            <p class="muted">{html.escape(str(item.get("topic") or ""))}</p>
            <p class="tags">{hashtags}</p>
            <p class="meta">{html.escape(str(item.get("providerUsed") or "unknown provider"))}
              · {html.escape(str(item.get("createdAt") or ""))}</p>
            <a class="download" href="{html.escape(str(item.get("video")), quote=True)}" download>Скачать MP4</a>
          </div>
          {f'<div class="banners">{banner_html}</div>' if banner_html else ''}
        </article>"""
        )

    page = f"""<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>ContentForge — выпуск {html.escape(str(manifest.get("runId")))}</title>
  <style>
    :root {{ color-scheme: dark; }}
    * {{ box-sizing: border-box; }}
    body {{ margin: 0; background: #0b0f17; color: #e2e8f0;
      font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }}
    header {{ padding: 40px 24px 16px; max-width: 1180px; margin: 0 auto; }}
    h1 {{ margin: 0 0 8px; font-size: 30px; letter-spacing: -0.02em; }}
    .muted {{ color: #94a3b8; margin: 0; }}
    main {{ max-width: 1180px; margin: 0 auto; padding: 16px 24px 64px;
      display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 22px; }}
    .card {{ background: #111827; border: 1px solid #1e293b; border-radius: 16px; overflow: hidden;
      box-shadow: 0 16px 40px rgb(0 0 0 / .28); }}
    video {{ display: block; width: 100%; aspect-ratio: 9 / 16; object-fit: cover; background: #020617; }}
    .body {{ padding: 18px 20px 20px; }}
    h2 {{ font-size: 19px; margin: 0 0 6px; line-height: 1.3; }}
    .tags {{ display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0; }}
    .tags span {{ font-size: 12px; color: #a5b4fc; background: #1e1b4b; border-radius: 999px; padding: 3px 9px; }}
    .meta {{ font-size: 12px; color: #64748b; margin: 0 0 14px; }}
    .download {{ display: inline-flex; padding: 9px 14px; border-radius: 9px; text-decoration: none;
      font-size: 13px; font-weight: 600; color: #fff; background: #4f46e5; }}
    .banners {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 0 20px 20px; }}
    .banner img {{ width: 100%; border-radius: 8px; display: block; }}
    footer {{ max-width: 1180px; margin: 0 auto; padding: 0 24px 48px; color: #64748b; font-size: 13px; }}
    footer a {{ color: #818cf8; }}
  </style>
</head>
<body>
  <header>
    <h1>ContentForge — автоматический выпуск</h1>
    <p class="muted">Прогон {html.escape(str(manifest.get("runId")))} ·
      {html.escape(str(manifest.get("generatedAt")))} ·
      язык: {html.escape(str(manifest.get("language")))} ·
      ниша: {html.escape(str(manifest.get("niche")))}</p>
  </header>
  <main>{''.join(cards) if cards else '<p class="muted">В этом прогоне нет готовых роликов.</p>'}</main>
  <footer>
    Манифест: <a href="manifest.json">manifest.json</a>.
    Сгенерировано автоматически; проверяйте права на футажи и тексты перед публикацией.
  </footer>
</body>
</html>
"""
    (site_dir / "index.html").write_text(page, encoding="utf-8")


def write_github_output(site_dir: Path, run_id: str) -> None:
    output_file = os.getenv("GITHUB_OUTPUT")
    if not output_file:
        return
    with open(output_file, "a", encoding="utf-8") as handle:
        handle.write(f"site_dir={site_dir.as_posix()}\n")
        handle.write(f"run_id={run_id}\n")


async def async_main(args: argparse.Namespace) -> int:
    install_log_printer()
    keys = engine.ApiKeysConfig()

    run_id = re.sub(r"[^A-Za-z0-9._-]+", "-", args.run_id).strip("-") or datetime.now(
        timezone.utc
    ).strftime("%Y%m%d-%H%M%S")
    output_root = Path(args.out).expanduser().resolve()
    run_dir = output_root / run_id
    site_dir = run_dir / "site"
    (site_dir / "videos").mkdir(parents=True, exist_ok=True)
    (site_dir / "banners").mkdir(parents=True, exist_ok=True)

    topics = await select_topics(args, keys)
    print(f"К генерации: {len(topics)} тем(а)", flush=True)

    items: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []
    for index, topic in enumerate(topics, start=1):
        try:
            items.append(await generate_item(topic, index, args, keys, run_dir, site_dir))
        except Exception as exc:
            print(f"[ERROR] Не удалось обработать «{topic}»: {exc}", file=sys.stderr, flush=True)
            traceback.print_exc()
            errors.append({"topic": topic, "error": str(exc)})

    manifest = {
        "runId": run_id,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "language": args.language,
        "niche": args.niche,
        "voice": args.voice,
        "items": items,
        "errors": errors,
    }
    (site_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    build_gallery(site_dir, manifest)
    write_github_output(site_dir, run_id)

    print(
        f"\nГотово: {len(items)} ролик(ов), ошибок: {len(errors)}. "
        f"Результат: {site_dir}",
        flush=True,
    )
    return 0 if items else 1


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Headless ContentForge content factory")
    parser.add_argument(
        "--topic",
        action="append",
        default=[],
        help="Тема (можно несколько раз или несколько строк в одном значении). "
        "Без флага темы берутся из Радара трендов.",
    )
    parser.add_argument("--count", type=int, default=1, help="Сколько тем генерировать (1-5)")
    parser.add_argument("--language", choices=["ru", "en"], default="ru")
    parser.add_argument("--niche", default=DEFAULT_NICHE)
    parser.add_argument("--voice", default="")
    parser.add_argument("--music-volume", type=float, default=0.2)
    parser.add_argument("--no-banners", action="store_true")
    parser.add_argument("--out", default=str(ROOT_DIR / "dist_content"))
    parser.add_argument("--run-id", default="")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    args.count = max(1, min(5, args.count))
    if not args.voice:
        args.voice = (
            "ru-RU-DmitryNeural" if args.language == "ru" else "en-US-ChristopherNeural"
        )
    return args


def main(argv: Optional[List[str]] = None) -> int:
    args = parse_args(argv)
    if args.dry_run:
        return dry_run()
    return asyncio.run(async_main(args))


if __name__ == "__main__":
    sys.exit(main())
