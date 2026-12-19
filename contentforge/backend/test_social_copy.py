"""Unit tests for ContentForge TikTok & Instagram Reels caption generation."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from social_copy import (  # noqa: E402
    build_offline_social_copy,
    format_captions_txt,
    normalize_hashtags,
    normalize_social_copy,
)


class SocialCopyTests(unittest.TestCase):
    def test_normalize_hashtags_dedupes_and_cleans(self) -> None:
        tags = normalize_hashtags(
            ["AI", "#ai", "нейросети!", "  #Shorts, #shorts", "a", "tech"],
            fallback=["#рек", "#ai"],
            max_count=6,
        )
        self.assertEqual(tags, ["#AI", "#нейросети", "#Shorts", "#tech", "#рек"])

    def test_offline_social_copy_ru_complete(self) -> None:
        social = build_offline_social_copy(
            topic="ИИ-агенты в 2026 году",
            title="Как ИИ-агенты экономят 10 часов в неделю",
            language="ru",
            niche="Технологии и AI",
            scenes=[
                {"voice_text": "Первая сцена: почему это важно прямо сейчас."},
                {"voice_text": "Вторая сцена: три задачи, которые можно отдать агенту."},
                {"voice_text": "Третья сцена: сохрани и попробуй сегодня."},
            ],
            base_hashtags=["#ai", "#автоматизация"],
        )
        self.assertIn("#ai", social["tiktok_hashtags"])
        self.assertTrue(len(social["tiktok_hashtags"]) >= 5)
        self.assertTrue(len(social["tiktok_hashtags"]) <= 7)
        self.assertTrue(len(social["instagram_hashtags"]) >= 8)
        self.assertTrue(len(social["instagram_hashtags"]) <= 12)
        self.assertIn("\n\n.\n", social["instagram_post"])
        self.assertIn("?", social["pinned_comment"])
        self.assertTrue(social["cover_text"].isupper())

    def test_offline_social_copy_en_complete(self) -> None:
        social = build_offline_social_copy(
            topic="AI agents changing work",
            title="How AI agents save 10 hours a week",
            language="en",
            niche="Tech & AI",
            scenes=[{"voice_text": "Stop doing repetitive tasks by hand."}],
        )
        self.assertIn("#fyp", social["tiktok_hashtags"])
        self.assertIn("#reels", social["instagram_hashtags"])
        self.assertIn("Save", social["instagram_caption"])
        self.assertIn("?", social["pinned_comment"])

    def test_normalize_social_copy_keeps_llm_text_and_strips_trailing_tags(self) -> None:
        script = {
            "video_title": "Топ-3 плагина для монтажа",
            "tiktok_caption": "Эти 3 плагина спасают вечер монтажёра ⚡ Какой твой любимый? 👇\n\n#монтаж #tiktok",
            "instagram_caption": "Собрал 3 инструмента, которые реально ускоряют монтаж 🎬\n— Автосубтитры\n— Шумодав\nСохраняй пост!",
            "instagram_hashtags": ["reels", "#монтаж", "#видео"],
            "pinned_comment": "А чем монтируешь ты: CapCut или Premiere? 👇",
            "cover_text": "3 ПЛАГИНА",
        }
        social = normalize_social_copy(script, topic="Плагины", language="ru", niche="Видео")
        self.assertNotIn("#монтаж #tiktok", social["tiktok_caption"])
        self.assertIn("спасают вечер монтажёра", social["tiktok_caption"])
        self.assertIn("#монтаж", social["tiktok_hashtags"])
        self.assertIn("#reels", social["instagram_hashtags"])
        self.assertEqual(social["pinned_comment"], script["pinned_comment"])
        self.assertEqual(social["cover_text"], "3 ПЛАГИНА")

    def test_normalize_social_copy_partial_llm_falls_back(self) -> None:
        script = {
            "video_title": "Короткий разбор",
            "hashtags": ["#tech"],
            "scenes": [{"voice_text": "Разбираем новинку за 30 секунд."}],
        }
        social = normalize_social_copy(script, topic="Новинка", language="ru", niche="AI")
        self.assertTrue(len(social["tiktok_caption"]) > 20)
        self.assertTrue(len(social["instagram_caption"]) > 40)
        self.assertTrue(len(social["pinned_comment"]) > 10)
        txt = format_captions_txt("Короткий разбор", "Новинка", social, language="ru")
        self.assertIn("=== TIKTOK ===", txt)
        self.assertIn("=== INSTAGRAM REELS ===", txt)
        self.assertIn("=== ЗАКРЕПЛЁННЫЙ КОММЕНТАРИЙ ===", txt)

    def test_gallery_builder_renders_caption_tabs_and_copy_buttons(self) -> None:
        import importlib
        import types

        stub_names = ("edge_tts", "feedparser", "httpx", "dotenv", "fastapi", "fastapi.middleware", "fastapi.middleware.cors", "fastapi.responses", "fastapi.staticfiles", "PIL", "pydantic")
        injected = {}
        try:
            import actions_runner
        except ModuleNotFoundError:
            for name in stub_names:
                if name not in sys.modules:
                    mod = types.ModuleType(name)
                    if name == "dotenv":
                        mod.load_dotenv = lambda *a, **kw: None
                    elif name == "fastapi":
                        class _DummyApp:
                            def add_middleware(self, *a, **kw): pass
                            def mount(self, *a, **kw): pass
                            def on_event(self, *a, **kw): return lambda f: f
                            def get(self, *a, **kw): return lambda f: f
                            def post(self, *a, **kw): return lambda f: f
                        mod.FastAPI = lambda *a, **kw: _DummyApp()
                        mod.HTTPException = Exception
                        mod.File = lambda *a, **kw: None
                        mod.Form = lambda *a, **kw: None
                        mod.UploadFile = object
                    elif name == "fastapi.middleware.cors":
                        mod.CORSMiddleware = object
                    elif name == "fastapi.responses":
                        mod.FileResponse = object
                        mod.StreamingResponse = object
                    elif name == "fastapi.staticfiles":
                        mod.StaticFiles = lambda *a, **kw: None
                    elif name == "PIL":
                        mod.Image = object
                        mod.ImageDraw = object
                        mod.ImageFont = object
                    elif name == "pydantic":
                        mod.BaseModel = object
                        mod.Field = lambda *a, **kw: None
                    injected[name] = mod
                    sys.modules[name] = mod
            actions_runner = importlib.import_module("actions_runner")

        social = build_offline_social_copy(
            topic="Тест галереи",
            title="Тест <галереи> & спецсимволов",
            language="ru",
            niche="AI",
            scenes=[{"voice_text": "Первая строка для проверки экранирования."}],
        )
        manifest = {
            "runId": "test-run",
            "generatedAt": "2026-12-19T12:00:00Z",
            "language": "ru",
            "niche": "AI",
            "items": [
                {
                    "id": "01-test",
                    "topic": "Тест галереи",
                    "title": "Тест <галереи> & спецсимволов",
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
                        "file": "captions/01-test.txt",
                    },
                    "providerUsed": "offline-template",
                    "createdAt": "2026-12-19T12:00:00Z",
                    "video": "videos/01-test.mp4",
                    "banners": [],
                }
            ],
        }
        try:
            with tempfile.TemporaryDirectory() as tmp:
                site_dir = Path(tmp)
                actions_runner.build_gallery(site_dir, manifest)
                html_out = (site_dir / "index.html").read_text(encoding="utf-8")
                self.assertIn("data-copy-target=\"cap-0-tt\"", html_out)
                self.assertIn("data-copy-target=\"cap-0-ig\"", html_out)
                self.assertIn("data-copy-target=\"cap-0-pin\"", html_out)
                self.assertIn("captions/01-test.txt", html_out)
                self.assertIn("&lt;галереи&gt; &amp; спецсимволов", html_out)
                self.assertIn("fallbackCopy", html_out)
                # Ensure manifest round-trips cleanly
                self.assertEqual(json.loads(json.dumps(manifest))["items"][0]["captions"]["file"], "captions/01-test.txt")
        finally:
            for name in injected:
                sys.modules.pop(name, None)
            sys.modules.pop("actions_runner", None)
            sys.modules.pop("main", None)


if __name__ == "__main__":
    unittest.main()
