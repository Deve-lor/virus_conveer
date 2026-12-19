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
    index.html, manifest.json, videos/*.mp4, banners/*.png, captions/*.txt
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
from clip_pack import (  # noqa: E402
    build_output_zip,
    process_clip_to_vertical,
    resolve_clip_meta,
    safe_extract_zip,
)
from media_assets import ensure_bg_music_track, normalize_music_mood  # noqa: E402
from social_copy import format_captions_txt, normalize_social_copy  # noqa: E402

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
    scenes = [
        {
            "id": f"scene_{index + 1}",
            "voice_text": text,
            "video_query": query,
            "duration_sec": duration,
        }
        for index, (text, query, duration) in enumerate(lines)
    ]
    base_script = {
        "video_title": topic,
        "hashtags": hashtags,
        "scenes": scenes,
    }
    social = normalize_social_copy(base_script, topic=topic, language=language, niche=niche)
    return {**base_script, **social}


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
    local_bg_videos: Optional[List[Path]] = None,
    custom_music_path: Optional[Path] = None,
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
    social = normalize_social_copy(
        script,
        topic=topic,
        language=args.language,
        niche=args.niche,
    )
    slug = f"{index:02d}-{slugify(title)}"
    videos_dir = site_dir / "videos"
    banners_dir = site_dir / "banners"
    captions_dir = site_dir / "captions"
    videos_dir.mkdir(parents=True, exist_ok=True)
    banners_dir.mkdir(parents=True, exist_ok=True)
    captions_dir.mkdir(parents=True, exist_ok=True)

    captions_path = captions_dir / f"{slug}.txt"
    captions_path.write_text(
        format_captions_txt(title=title, topic=topic, social=social, language=args.language),
        encoding="utf-8",
    )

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
        music_mood=args.music_mood,
        local_bg_videos=local_bg_videos,
        custom_music_path=custom_music_path,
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
        "hashtags": social["hashtags"],
        "captions": {
            "tiktok": social["tiktok_caption"],
            "tiktokHashtags": social["tiktok_hashtags"],
            "tiktokPost": social["tiktok_post"],
            "instagram": social["instagram_caption"],
            "instagramHashtags": social["instagram_hashtags"],
            "instagramPost": social["instagram_post"],
            "pinnedComment": social["pinned_comment"],
            "coverText": social["cover_text"],
            "file": f"captions/{captions_path.name}",
        },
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
    for idx, item in enumerate(manifest.get("items", [])):
        banner_html = "".join(
            f'<a class="banner" href="{html.escape(str(b.get("file")), quote=True)}" '
            f'target="_blank" rel="noopener">'
            f'<img src="{html.escape(str(b.get("file")), quote=True)}" alt=""></a>'
            for b in item.get("banners", [])
        )
        hashtags = " ".join(
            f"<span>{html.escape(str(tag))}</span>" for tag in (item.get("hashtags") or [])
        )
        captions = item.get("captions") if isinstance(item.get("captions"), dict) else {}
        if not captions:
            synthesized = normalize_social_copy(
                {
                    "video_title": item.get("title") or item.get("topic") or "",
                    "hashtags": item.get("hashtags") or [],
                },
                topic=str(item.get("topic") or ""),
                language=str(item.get("language") or manifest.get("language") or "ru"),
                niche=str(item.get("niche") or manifest.get("niche") or ""),
            )
            captions = {
                "tiktokPost": synthesized["tiktok_post"],
                "instagramPost": synthesized["instagram_post"],
                "pinnedComment": synthesized["pinned_comment"],
                "coverText": synthesized["cover_text"],
                "file": "",
            }
        tt_post = str(captions.get("tiktokPost") or "")
        ig_post = str(captions.get("instagramPost") or "")
        pinned = str(captions.get("pinnedComment") or "")
        cover_text = str(captions.get("coverText") or "")
        cap_file = str(captions.get("file") or "")
        card_id = f"cap-{idx}"
        txt_link = (
            f'<a class="ghost-btn" href="{html.escape(cap_file, quote=True)}" download>Скачать .txt</a>'
            if cap_file
            else ""
        )
        cards.append(
            f"""
        <article class="card">
          <video controls preload="metadata" src="{html.escape(str(item.get("video")), quote=True)}"></video>
          <div class="body">
            <h2>{html.escape(str(item.get("title") or item.get("topic") or ""))}</h2>
            <p class="muted">{html.escape(str(item.get("topic") or ""))}</p>
            <p class="tags">{hashtags}</p>
            <section class="captions" data-group="{card_id}">
              <div class="cap-tabs">
                <button type="button" class="cap-tab active" data-target="{card_id}-tt">TikTok</button>
                <button type="button" class="cap-tab" data-target="{card_id}-ig">Instagram</button>
                <button type="button" class="cap-tab" data-target="{card_id}-pin">Закреп</button>
              </div>
              {f'<p class="cover-hint">Обложка: <strong>{html.escape(cover_text)}</strong></p>' if cover_text else ''}
              <div class="cap-pane active" id="{card_id}-tt">
                <pre>{html.escape(tt_post)}</pre>
                <button type="button" class="copy-btn" data-copy-target="{card_id}-tt">Копировать для TikTok</button>
              </div>
              <div class="cap-pane" id="{card_id}-ig">
                <pre>{html.escape(ig_post)}</pre>
                <button type="button" class="copy-btn" data-copy-target="{card_id}-ig">Копировать для Instagram</button>
              </div>
              <div class="cap-pane" id="{card_id}-pin">
                <pre>{html.escape(pinned)}</pre>
                <button type="button" class="copy-btn" data-copy-target="{card_id}-pin">Копировать коммент</button>
              </div>
            </section>
            <p class="meta">{html.escape(str(item.get("providerUsed") or "unknown provider"))}
              · {html.escape(str(item.get("createdAt") or ""))}</p>
            <div class="actions">
              <a class="download" href="{html.escape(str(item.get("video")), quote=True)}" download>Скачать MP4</a>
              {txt_link}
            </div>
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
    header {{ padding: 40px 24px 16px; max-width: 1220px; margin: 0 auto; }}
    h1 {{ margin: 0 0 8px; font-size: 30px; letter-spacing: -0.02em; }}
    .muted {{ color: #94a3b8; margin: 0; }}
    main {{ max-width: 1220px; margin: 0 auto; padding: 16px 24px 64px;
      display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 22px; }}
    .card {{ background: #111827; border: 1px solid #1e293b; border-radius: 16px; overflow: hidden;
      box-shadow: 0 16px 40px rgb(0 0 0 / .28); display: flex; flex-direction: column; }}
    video {{ display: block; width: 100%; aspect-ratio: 9 / 16; object-fit: cover; background: #020617; }}
    .body {{ padding: 18px 20px 20px; flex: 1; display: flex; flex-direction: column; }}
    h2 {{ font-size: 19px; margin: 0 0 6px; line-height: 1.3; }}
    .tags {{ display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0; }}
    .tags span {{ font-size: 12px; color: #a5b4fc; background: #1e1b4b; border-radius: 999px; padding: 3px 9px; }}
    .captions {{ margin: 12px 0 14px; background: #0b0f17; border: 1px solid #1e293b; border-radius: 12px; padding: 10px; }}
    .cap-tabs {{ display: flex; gap: 6px; margin-bottom: 8px; }}
    .cap-tab {{ flex: 1; padding: 6px 8px; border: 1px solid #1e293b; border-radius: 8px;
      background: #111827; color: #94a3b8; font-size: 12px; font-weight: 600; cursor: pointer; }}
    .cap-tab.active {{ background: #312e81; border-color: #6366f1; color: #e0e7ff; }}
    .cover-hint {{ margin: 0 0 8px; font-size: 12px; color: #cbd5e1; }}
    .cover-hint strong {{ color: #fde68a; }}
    .cap-pane {{ display: none; }}
    .cap-pane.active {{ display: block; }}
    .cap-pane pre {{ margin: 0 0 8px; white-space: pre-wrap; word-break: break-word; max-height: 190px;
      overflow: auto; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; color: #e2e8f0;
      background: #020617; border: 1px solid #1e293b; border-radius: 8px; padding: 10px; }}
    .copy-btn {{ width: 100%; padding: 7px 10px; border: 1px solid #334155; border-radius: 8px;
      background: #1e293b; color: #f8fafc; font-size: 12px; font-weight: 600; cursor: pointer; }}
    .copy-btn:hover {{ background: #334155; }}
    .meta {{ font-size: 12px; color: #64748b; margin: auto 0 12px; }}
    .actions {{ display: flex; flex-wrap: wrap; gap: 8px; }}
    .download {{ display: inline-flex; padding: 9px 14px; border-radius: 9px; text-decoration: none;
      font-size: 13px; font-weight: 600; color: #fff; background: #4f46e5; }}
    .ghost-btn {{ display: inline-flex; padding: 9px 14px; border-radius: 9px; text-decoration: none;
      font-size: 13px; font-weight: 600; color: #e2e8f0; background: #1e293b; border: 1px solid #334155; }}
    .banners {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 0 20px 20px; }}
    .banner img {{ width: 100%; border-radius: 8px; display: block; }}
    footer {{ max-width: 1220px; margin: 0 auto; padding: 0 24px 48px; color: #64748b; font-size: 13px; }}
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
  <script>
    document.querySelectorAll('.cap-tab').forEach(function (btn) {{
      btn.addEventListener('click', function () {{
        var box = btn.closest('.captions');
        box.querySelectorAll('.cap-tab').forEach(function (t) {{ t.classList.remove('active'); }});
        box.querySelectorAll('.cap-pane').forEach(function (p) {{ p.classList.remove('active'); }});
        btn.classList.add('active');
        var pane = document.getElementById(btn.getAttribute('data-target'));
        if (pane) pane.classList.add('active');
      }});
    }});
    function copyText(text) {{
      if (navigator.clipboard && navigator.clipboard.writeText) {{
        return navigator.clipboard.writeText(text).catch(function () {{ fallbackCopy(text); }});
      }}
      fallbackCopy(text);
      return Promise.resolve();
    }}
    function fallbackCopy(text) {{
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {{ document.execCommand('copy'); }} catch (e) {{}}
      document.body.removeChild(ta);
    }}
    document.querySelectorAll('.copy-btn').forEach(function (btn) {{
      btn.addEventListener('click', function () {{
        var pane = document.getElementById(btn.getAttribute('data-copy-target'));
        var pre = pane ? pane.querySelector('pre') : null;
        if (!pre) return;
        var orig = btn.textContent;
        copyText(pre.textContent || '').then(function () {{
          btn.textContent = 'Скопировано!';
          setTimeout(function () {{ btn.textContent = orig; }}, 1600);
        }});
      }});
    }});
  </script>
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


async def fetch_zip_source(raw_source: str, target_path: Path) -> Path:
    """Copy a local ZIP path or safely download an https:// ZIP archive."""
    src = raw_source.strip()
    if src.lower().startswith(("http://", "https://")):
        if not engine._is_public_http_url(src):
            raise RuntimeError("Недопустимый URL ZIP-архива")
        print(f"Скачиваю ZIP-пак: {src}", flush=True)
        max_bytes = 1024 * 1024 * 1024
        downloaded = 0
        async with httpx.AsyncClient(timeout=120.0, follow_redirects=True) as client:
            async with client.stream("GET", src) as resp:
                if resp.status_code != 200:
                    raise RuntimeError(f"Не удалось скачать ZIP-пак: HTTP {resp.status_code}")
                with open(target_path, "wb") as out:
                    async for chunk in resp.aiter_bytes(1024 * 1024):
                        downloaded += len(chunk)
                        if downloaded > max_bytes:
                            raise RuntimeError("ZIP-архив превышает лимит 1 ГБ")
                        out.write(chunk)
        return target_path
    local_path = Path(src).expanduser().resolve()
    if not local_path.exists():
        raise RuntimeError(f"ZIP-файл не найден: {local_path}")
    shutil.copy2(local_path, target_path)
    return target_path


async def process_zip_clips_pack(
    inventory: Any,
    args: argparse.Namespace,
    keys: "engine.ApiKeysConfig",
    site_dir: Path,
) -> tuple[List[Dict[str, Any]], List[Dict[str, str]]]:
    items: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []
    videos_dir = site_dir / "videos"
    captions_dir = site_dir / "captions"
    banners_dir = site_dir / "banners"
    videos_dir.mkdir(parents=True, exist_ok=True)
    captions_dir.mkdir(parents=True, exist_ok=True)
    banners_dir.mkdir(parents=True, exist_ok=True)

    custom_music = inventory.music_files[0] if inventory.music_files else None
    music_path = (
        ensure_bg_music_track(engine.ASSETS_DIR, mood=args.music_mood, custom_path=custom_music)
        if (args.music_volume > 0 and args.music_mood != "off") or custom_music
        else None
    )
    if music_path:
        print(f"Фоновая музыка: {music_path.name} (громкость {args.music_volume:.2f})", flush=True)

    for idx, vpath in enumerate(inventory.videos, start=1):
        meta = resolve_clip_meta(vpath, inventory, args.niche, args.language)
        print(f"\n=== [ZIP {idx}/{len(inventory.videos)}] {vpath.name} → {meta['title']} ===", flush=True)
        try:
            slug = f"{idx:02d}-{slugify(meta['title'])}"
            final_mp4 = videos_dir / f"{slug}.mp4"
            await asyncio.to_thread(
                process_clip_to_vertical,
                vpath,
                final_mp4,
                music_path,
                args.music_volume,
            )

            script_hint: Dict[str, Any] = dict(meta["entry"]) if isinstance(meta["entry"], dict) else {}
            script_hint.setdefault("video_title", meta["title"])
            provider_used = "pack-template"
            if has_llm_credentials() and not script_hint.get("tiktok_caption"):
                try:
                    built = await engine.build_script(
                        engine.ScriptRequest(
                            topicTitle=meta["topic"],
                            topicContext=meta["context"],
                            niche=meta["niche"],
                            language=meta["language"],
                            keys=keys,
                        )
                    )
                    script_hint = {**built["script"], **script_hint}
                    provider_used = str(built.get("providerUsed") or "llm")
                except Exception as exc:
                    print(f"  [warn] LLM-описание недоступно ({exc}) — офлайн-шаблон.", flush=True)

            social = normalize_social_copy(
                script_hint,
                topic=meta["topic"],
                language=meta["language"],
                niche=meta["niche"],
            )
            cap_path = captions_dir / f"{slug}.txt"
            cap_path.write_text(
                format_captions_txt(title=meta["title"], topic=meta["topic"], social=social, language=meta["language"]),
                encoding="utf-8",
            )

            banners: List[Dict[str, Any]] = []
            if not args.no_banners:
                try:
                    png = await engine.build_banner_png(
                        engine.BannerRenderPngRequest(
                            format="1080x1920",
                            badge="REELS / TIKTOK" if meta["language"] == "en" else "РАЗБОР",
                            headline=social["cover_text"] or meta["title"][:48],
                            subheadline=meta["title"][:80],
                            cta_text="Watch now" if meta["language"] == "en" else "Смотреть",
                        )
                    )
                    b_path = banners_dir / f"{slug}-cover.png"
                    b_path.write_bytes(png)
                    banners.append({"file": f"banners/{b_path.name}", "headline": social["cover_text"], "angle": "cover"})
                except Exception as exc:
                    print(f"  [warn] Обложка не создана: {exc}", flush=True)

            items.append({
                "id": slug,
                "topic": meta["topic"],
                "title": meta["title"],
                "hashtags": social["hashtags"],
                "captions": {
                    "tiktok": social["tiktok_caption"],
                    "tiktokHashtags": social["tiktok_hashtags"],
                    "tiktokPost": social["tiktok_post"],
                    "instagram": social["instagram_caption"],
                    "instagramHashtags": social["instagram_hashtags"],
                    "instagramPost": social["instagram_post"],
                    "pinnedComment": social["pinned_comment"],
                    "coverText": social["cover_text"],
                    "file": f"captions/{cap_path.name}",
                },
                "providerUsed": provider_used,
                "language": meta["language"],
                "niche": meta["niche"],
                "scenes": 1,
                "video": f"videos/{final_mp4.name}",
                "banners": banners,
                "createdAt": datetime.now(timezone.utc).isoformat(),
            })
        except Exception as exc:
            print(f"[ERROR] Не удалось обработать «{vpath.name}»: {exc}", file=sys.stderr, flush=True)
            traceback.print_exc()
            errors.append({"topic": vpath.name, "error": str(exc)})
    return items, errors


async def async_main(args: argparse.Namespace) -> int:
    install_log_printer()
    keys = engine.ApiKeysConfig()
    args.music_mood = normalize_music_mood(args.music_mood)

    run_id = re.sub(r"[^A-Za-z0-9._-]+", "-", args.run_id).strip("-") or datetime.now(
        timezone.utc
    ).strftime("%Y%m%d-%H%M%S")
    output_root = Path(args.out).expanduser().resolve()
    run_dir = output_root / run_id
    site_dir = run_dir / "site"
    (site_dir / "videos").mkdir(parents=True, exist_ok=True)
    (site_dir / "banners").mkdir(parents=True, exist_ok=True)
    (site_dir / "captions").mkdir(parents=True, exist_ok=True)

    items: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []
    local_bg_videos: Optional[List[Path]] = None
    custom_music_path: Optional[Path] = None

    if args.zip_pack:
        work_zip = run_dir / "work" / "input_pack.zip"
        work_zip.parent.mkdir(parents=True, exist_ok=True)
        await fetch_zip_source(args.zip_pack, work_zip)
        inventory = safe_extract_zip(work_zip, run_dir / "work" / "pack_in")
        print(
            f"ZIP-пак распакован: видео={len(inventory.videos)}, музыка={len(inventory.music_files)}, пропущено={len(inventory.skipped)}",
            flush=True,
        )
        if not inventory.videos:
            raise RuntimeError("В ZIP-паке не найдено видеофайлов (.mp4, .mov, .mkv, .webm)")
        if args.zip_mode == "clips":
            items, errors = await process_zip_clips_pack(inventory, args, keys, site_dir)
        else:
            local_bg_videos = inventory.videos
            custom_music_path = inventory.music_files[0] if inventory.music_files else None

    if not args.zip_pack or args.zip_mode == "broll":
        topics = await select_topics(args, keys)
        print(f"К генерации: {len(topics)} тем(а)", flush=True)
        for index, topic in enumerate(topics, start=1):
            try:
                items.append(
                    await generate_item(
                        topic,
                        index,
                        args,
                        keys,
                        run_dir,
                        site_dir,
                        local_bg_videos=local_bg_videos,
                        custom_music_path=custom_music_path,
                    )
                )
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
        "musicMood": args.music_mood,
        "musicVolume": args.music_volume,
        "zipMode": args.zip_mode if args.zip_pack else None,
        "items": items,
        "errors": errors,
    }
    (site_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    build_gallery(site_dir, manifest)

    # Also write ready-to-download pack zip inside run_dir when processing ZIP inputs
    if args.zip_pack and items:
        pack_zip_path = run_dir / f"processed_{run_id}.zip"
        build_output_zip(site_dir, pack_zip_path)
        print(f"Готовый архив: {pack_zip_path}", flush=True)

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
    parser.add_argument("--music-volume", type=float, default=0.10, help="Громкость фоновой музыки (0.0–1.0)")
    parser.add_argument("--music-mood", choices=["ambient", "lofi", "pulse", "off"], default="ambient")
    parser.add_argument("--zip-pack", default="", help="Локальный путь или https:// URL до ZIP-архива с нарезками")
    parser.add_argument("--zip-mode", choices=["clips", "broll"], default="clips")
    parser.add_argument("--no-banners", action="store_true")
    parser.add_argument("--out", default=str(ROOT_DIR / "dist_content"))
    parser.add_argument("--run-id", default="")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    args.count = max(1, min(5, args.count))
    args.music_volume = max(0.0, min(1.0, float(args.music_volume)))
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
