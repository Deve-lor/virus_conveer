"""Модульные тесты для ключевой логики пакета viral_clipper."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from viral_clipper.config import AppConfig
from viral_clipper.models import Transcript, TranscriptSegment, WordTiming
from viral_clipper.retry import retry_with_backoff
from viral_clipper.state import StateStore
from viral_clipper.subtitles import format_ass_time, generate_ass_subtitles
from viral_clipper.viral_picker import (
    ViralClipPicker,
    align_range_to_sentences,
    build_sentences,
)


class ConfigTests(unittest.TestCase):
    def test_from_env_clamps_max_clips_to_five(self) -> None:
        env = {
            "YT_SOURCE_URL": "https://www.youtube.com/@test/videos",
            "MAX_CLIPS": "12",
            "MAX_VIDEOS_PER_RUN": "2",
        }
        with patch.dict(os.environ, env, clear=True):
            cfg = AppConfig.from_env(load_dotenv_file=False)
        self.assertEqual(cfg.max_clips, 5)
        self.assertEqual(cfg.max_videos_per_run, 2)

    def test_resolve_source_targets_supports_urls_and_search_queries(self) -> None:
        env = {
            "YT_SOURCE_URL": "https://www.youtube.com/@ch1/videos, https://www.youtube.com/@ch2/videos",
            "YT_SEARCH_QUERY": "подкаст бизнес, ytsearch5:интервью",
        }
        with patch.dict(os.environ, env, clear=True):
            cfg = AppConfig.from_env(load_dotenv_file=False)
        self.assertEqual(
            cfg.resolve_source_targets(),
            [
                "https://www.youtube.com/@ch1/videos",
                "https://www.youtube.com/@ch2/videos",
                "ytsearch15:подкаст бизнес",
                "ytsearch5:интервью",
            ],
        )

    def test_normalize_channel_urls_appends_videos_tab(self) -> None:
        self.assertEqual(
            AppConfig._normalize_source_url("https://www.youtube.com/@TheBrainDit/"),
            "https://www.youtube.com/@TheBrainDit/videos",
        )
        self.assertEqual(
            AppConfig._normalize_source_url("https://www.youtube.com/channel/UC12345"),
            "https://www.youtube.com/channel/UC12345/videos",
        )
        self.assertEqual(
            AppConfig._normalize_source_url("https://www.youtube.com/@TheBrainDit/streams"),
            "https://www.youtube.com/@TheBrainDit/streams",
        )
        self.assertEqual(
            AppConfig._normalize_source_url("https://www.youtube.com/playlist?list=PL123"),
            "https://www.youtube.com/playlist?list=PL123",
        )


class StateStoreTests(unittest.TestCase):
    def test_state_persists_videos_and_youtube_quota(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "processed.json"
            store = StateStore(state_path)
            self.assertFalse(store.is_processed("vid1"))

            store.mark_video("vid1", "Test Video", status="done", clips_count=3)
            now = datetime(2026, 5, 10, 12, 0, tzinfo=timezone.utc)
            self.assertEqual(store.get_remaining_youtube_quota(6, now=now), 6)
            store.record_youtube_upload(now=now)
            self.assertEqual(store.get_remaining_youtube_quota(6, now=now), 5)

            reloaded = StateStore(state_path)
            self.assertTrue(reloaded.is_processed("vid1"))
            self.assertEqual(reloaded.get_remaining_youtube_quota(6, now=now), 5)


class RetryTests(unittest.TestCase):
    def test_retry_succeeds_on_third_attempt_with_exponential_delays(self) -> None:
        attempts = 0
        delays: list[float] = []

        def flaky() -> str:
            nonlocal attempts
            attempts += 1
            if attempts < 3:
                raise RuntimeError("temporary error")
            return "ok"

        result = retry_with_backoff(
            flaky,
            operation_name="test",
            max_attempts=3,
            base_delay_sec=2.0,
            sleep_fn=delays.append,
        )
        self.assertEqual(result, "ok")
        self.assertEqual(delays, [2.0, 4.0])


class ViralPickerTests(unittest.TestCase):
    def _sample_transcript(self) -> Transcript:
        words = [
            WordTiming("Привет", 0.0, 1.0),
            WordTiming("мир!", 1.0, 2.0),
            WordTiming("Это", 10.0, 11.0),
            WordTiming("первый", 11.0, 15.0),
            WordTiming("вопрос?", 15.0, 20.0),
            WordTiming("А", 21.0, 22.0),
            WordTiming("это", 22.0, 30.0),
            WordTiming("главный", 30.0, 40.0),
            WordTiming("вывод.", 40.0, 48.0),
            WordTiming("Финал", 50.0, 65.0),
            WordTiming("истории.", 65.0, 82.0),
        ]
        return Transcript(
            language="ru",
            segments=[TranscriptSegment(0.0, 82.0, "sample", words)],
            words=words,
        )

    def test_sentence_alignment_respects_boundaries_and_duration(self) -> None:
        transcript = self._sample_transcript()
        sentences = build_sentences(transcript)
        self.assertEqual(len(sentences), 4)

        start, end = align_range_to_sentences(12.0, 46.0, sentences, video_duration=100.0)
        self.assertEqual(start, 10.0)
        self.assertEqual(end, 48.0)
        self.assertGreaterEqual(end - start, 30.0)
        self.assertLessEqual(end - start, 59.0)

    def test_fallback_triggers_on_invalid_json(self) -> None:
        cfg = AppConfig(yt_source_url="https://example.com", groq_api_key="")
        picker = ViralClipPicker(cfg)
        transcript = self._sample_transcript()
        sentences = build_sentences(transcript)

        with self.assertRaises(json.JSONDecodeError):
            picker.parse_llm_response("{broken json", sentences, 120.0, 5)

        clips = picker.pick_clips(transcript, "Demo Video", 120.0)
        self.assertGreaterEqual(len(clips), 1)
        self.assertLessEqual(len(clips), 5)
        for clip in clips:
            self.assertGreaterEqual(clip.duration, 30.0)
            self.assertLessEqual(clip.duration, 60.0)


class SubtitlesTests(unittest.TestCase):
    def test_generate_ass_subtitles_shifts_timings_and_highlights_words(self) -> None:
        self.assertEqual(format_ass_time(65.5), "0:01:05.50")
        words = [
            WordTiming("раз", 10.0, 10.5),
            WordTiming("два", 10.6, 11.2),
            WordTiming("три", 11.3, 12.0),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            ass_path = Path(tmp) / "test.ass"
            generate_ass_subtitles(words, clip_start=10.0, clip_end=15.0, output_ass_path=ass_path)
            content = ass_path.read_text(encoding="utf-8")

        self.assertIn("PlayResX: 1080", content)
        self.assertIn("PlayResY: 1920", content)
        self.assertIn("Dialogue: 0,0:00:00.00,", content)
        self.assertIn(r"{\c&H0000D7FF&}РАЗ{\c&H00FFFFFF&}", content)


if __name__ == "__main__":
    unittest.main()
