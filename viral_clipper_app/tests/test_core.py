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
    def test_from_env_clamps_max_clips_to_ten(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env = {
                "YT_SOURCE_URL": "https://www.youtube.com/@test/videos",
                "MAX_CLIPS": "15",
                "MAX_VIDEOS_PER_RUN": "2",
                "SETTINGS_FILE": str(Path(tmp) / "missing_settings.json"),
            }
            with patch.dict(os.environ, env, clear=True):
                cfg = AppConfig.from_env(load_dotenv_file=False)
        self.assertEqual(cfg.max_clips, 10)
        self.assertEqual(cfg.max_videos_per_run, 2)

    def test_from_env_reads_settings_json_and_override(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            settings_path = Path(tmp) / "clipper_settings.json"
            settings_path.write_text(
                json.dumps(
                    {
                        "ytSourceUrl": "https://www.youtube.com/@TheBrainDit",
                        "maxClips": 7,
                        "selectionMode": "even",
                        "cropPosition": "top",
                        "subtitleHighlightColor": "green",
                        "publishYoutube": False,
                        "whisperModel": "base",
                    }
                ),
                encoding="utf-8",
            )
            env = {
                "SETTINGS_FILE": str(settings_path),
                "CLIPPER_SETTINGS_JSON": json.dumps({"maxClips": 4, "videoPreset": "ultrafast"}),
            }
            with patch.dict(os.environ, env, clear=True):
                cfg = AppConfig.from_env(load_dotenv_file=False)

        self.assertEqual(cfg.yt_source_url, "https://www.youtube.com/@TheBrainDit")
        self.assertEqual(cfg.max_clips, 4)
        self.assertEqual(cfg.selection_mode, "even")
        self.assertEqual(cfg.crop_position, "top")
        self.assertEqual(cfg.subtitle_highlight_color, "green")
        self.assertEqual(cfg.publish_youtube, False)
        self.assertEqual(cfg.whisper_model, "base")
        self.assertEqual(cfg.video_preset, "ultrafast")

    def test_resolve_source_targets_supports_urls_and_search_queries(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env = {
                "YT_SOURCE_URL": "https://www.youtube.com/@ch1/videos, https://www.youtube.com/@ch2/videos",
                "YT_SEARCH_QUERY": "подкаст бизнес, ytsearch5:интервью",
                "SETTINGS_FILE": str(Path(tmp) / "missing_settings.json"),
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


class DownloaderTests(unittest.TestCase):
    def _import_downloader_module(self):
        import importlib
        import sys
        import types

        if "yt_dlp" not in sys.modules:
            stub_ytdlp = types.ModuleType("yt_dlp")
            stub_utils = types.ModuleType("yt_dlp.utils")

            class _DownloadError(Exception):
                pass

            stub_utils.DownloadError = _DownloadError
            stub_ytdlp.utils = stub_utils

            class _DummyYDL:
                def __init__(self, opts):
                    self.opts = opts

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    return False

            stub_ytdlp.YoutubeDL = _DummyYDL
            sys.modules["yt_dlp"] = stub_ytdlp
            sys.modules["yt_dlp.utils"] = stub_utils

        return importlib.import_module("viral_clipper.downloader")

    def test_base_ydl_opts_enables_js_runtimes_and_remote_components(self) -> None:
        mod = self._import_downloader_module()
        with tempfile.TemporaryDirectory() as tmp:
            cfg = AppConfig(
                yt_source_url="https://www.youtube.com/@TheBrainDit",
                yt_proxy="http://user:pass@proxy.example:8080",
                yt_pot_base_url="http://127.0.0.1:4416",
            )
            dl = mod.VideoDownloader(cfg, StateStore(Path(tmp) / "processed.json"))
            opts = dl._base_ydl_opts(None)
            self.assertEqual(opts["no_warnings"], False)
            self.assertEqual(opts["remote_components"], {"ejs:github"})
            self.assertEqual(opts["proxy"], "http://user:pass@proxy.example:8080")
            self.assertEqual(
                opts["extractor_args"]["youtubepot-bgutilhttp"]["base_url"],
                ["http://127.0.0.1:4416"],
            )
            self.assertTrue(any(k in opts["js_runtimes"] for k in ("deno", "node")))
            self.assertTrue(mod._should_retry_without_cookies("Requested format is not available"))
            self.assertTrue(mod._should_retry_without_cookies("No video formats found!"))
            self.assertTrue(mod._should_retry_without_cookies("This content isn't available."))
            self.assertTrue(mod._should_retry_without_cookies("Sign in to confirm you're not a bot"))
            self.assertTrue(mod._should_retry_without_cookies("The provided YouTube account cookies are no longer valid."))
            self.assertFalse(mod._should_retry_without_cookies("HTTP Error 404: Not Found"))
            self.assertEqual(mod.parse_iso8601_duration("PT1H12M5S"), 4325.0)
            self.assertEqual(mod.parse_iso8601_duration("PT4M30S"), 270.0)

    def test_youtube_api_search_filters_by_duration_and_min_views(self) -> None:
        mod = self._import_downloader_module()
        with tempfile.TemporaryDirectory() as tmp:
            cfg = AppConfig(
                yt_search_query="подкаст",
                yt_api_key="fake-yt-key",
                yt_search_sort="views_recent",
                yt_min_views=50_000,
                min_video_duration_sec=90.0,
                max_video_duration_sec=3600.0,
            )
            dl = mod.VideoDownloader(cfg, StateStore(Path(tmp) / "processed.json"))

            def _fake_get(url, params=None):
                if "youtube/v3/search" in url:
                    return 200, {"items": [{"id": {"videoId": "v1"}}, {"id": {"videoId": "v2"}}, {"id": {"videoId": "v3"}}]}, ""
                return 200, {
                    "items": [
                        {
                            "id": "v1",
                            "snippet": {"title": "Short", "liveBroadcastContent": "none"},
                            "contentDetails": {"duration": "PT45S"},
                            "statistics": {"viewCount": "200000"},
                        },
                        {
                            "id": "v2",
                            "snippet": {"title": "Good Low", "liveBroadcastContent": "none"},
                            "contentDetails": {"duration": "PT15M"},
                            "statistics": {"viewCount": "70000"},
                        },
                        {
                            "id": "v3",
                            "snippet": {"title": "Good High", "liveBroadcastContent": "none"},
                            "contentDetails": {"duration": "PT35M"},
                            "statistics": {"viewCount": "300000"},
                        },
                    ]
                }, ""

            with patch.object(dl, "_http_get_json", side_effect=_fake_get):
                entries = dl._search_via_youtube_api("подкаст")

            self.assertEqual([e["id"] for e in entries], ["v3", "v2"])

    def test_download_next_raises_when_processed_exist_and_preserves_bot_flag(self) -> None:
        mod = self._import_downloader_module()
        from viral_clipper.exceptions import DownloadError

        with tempfile.TemporaryDirectory() as tmp:
            state = StateStore(Path(tmp) / "processed.json")
            state.mark_video("already_done", "Already Done", status="done", clips_count=3)
            cfg = AppConfig(yt_search_query="тест", yt_cookies="example.com\tTRUE\t/\tTRUE\t0\tSID\tabc")
            dl = mod.VideoDownloader(cfg, state)

            class _FakeYDL:
                def __init__(self, opts):
                    self.opts = opts

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    return False

                def extract_info(self, url, download=False):
                    if "cookiefile" in self.opts:
                        raise mod.yt_dlp.utils.DownloadError("Sign in to confirm you’re not a bot")
                    raise mod.yt_dlp.utils.DownloadError("Requested format is not available")

            with (
                patch.object(dl, "_fetch_candidate_entries", return_value=[{"id": "already_done"}, {"id": "vid_bot"}]),
                patch.object(mod.yt_dlp, "YoutubeDL", _FakeYDL),
            ):
                with self.assertRaises(DownloadError) as ctx:
                    dl.download_next(Path(tmp) / "dl")

            self.assertIn("Sign in to confirm", str(ctx.exception))

    def test_download_next_prefilters_flat_entries_and_fails_fast_on_bot_blocks(self) -> None:
        mod = self._import_downloader_module()
        from viral_clipper.exceptions import DownloadError

        with tempfile.TemporaryDirectory() as tmp:
            state = StateStore(Path(tmp) / "processed.json")
            cfg = AppConfig(yt_search_query="тест", max_video_duration_sec=3600.0)
            dl = mod.VideoDownloader(cfg, state)

            probed_urls: list[str] = []

            class _FakeYDL:
                def __init__(self, opts):
                    self.opts = opts

                def __enter__(self):
                    return self

                def __exit__(self, *args):
                    return False

                def extract_info(self, url, download=False):
                    probed_urls.append(url)
                    raise mod.yt_dlp.utils.DownloadError("Sign in to confirm you're not a bot")

            candidates = [
                {"id": "live1", "title": "Live", "live_status": "is_live"},
                {"id": "long1", "title": "Very Long", "duration": 20000},
                *[({"id": f"b{i}"}) for i in range(1, 19)],
            ]

            with (
                patch.object(dl, "_fetch_candidate_entries", return_value=candidates),
                patch.object(mod.yt_dlp, "YoutubeDL", _FakeYDL),
            ):
                with self.assertRaises(DownloadError):
                    dl.download_next(Path(tmp) / "dl")

            self.assertTrue(state.is_processed("long1"))
            self.assertFalse(any("live1" in u or "long1" in u for u in probed_urls))
            # 15 consecutive bot blocks × 2 attempts each, b16..b18 skipped
            self.assertFalse(any("b16" in u or "b17" in u or "b18" in u for u in probed_urls))


class UpgradeFeaturesTests(unittest.TestCase):
    def test_parse_groq_verbose_transcription_extracts_words_and_segments(self) -> None:
        from viral_clipper.transcriber import parse_groq_verbose_transcription

        payload = {
            "language": "ru",
            "segments": [{"start": 0.0, "end": 2.5, "text": "Привет мир"}],
            "words": [
                {"word": "Привет", "start": 0.1, "end": 0.8},
                {"word": "мир", "start": 0.9, "end": 2.1},
            ],
        }
        transcript = parse_groq_verbose_transcription(payload)
        self.assertEqual(transcript.language, "ru")
        self.assertEqual(len(transcript.words), 2)
        self.assertEqual(len(transcript.segments), 1)
        self.assertEqual(len(transcript.segments[0].words), 2)

    def test_split_transcript_chunks_covers_long_video(self) -> None:
        from viral_clipper.models import SentenceSpan
        from viral_clipper.viral_picker import split_transcript_chunks

        sentences = [
            SentenceSpan(float(i * 10), float(i * 10 + 9), f"Предложение номер {i} с текстом для проверки.")
            for i in range(60)
        ]
        chunks = split_transcript_chunks(sentences, max_chars=450, max_chunks=4)
        self.assertEqual(len(chunks), 4)
        self.assertIn("Предложение номер 0", chunks[0])
        self.assertIn("Предложение номер 59", chunks[-1])

    def test_picker_gemini_failure_falls_back_to_even_when_no_groq(self) -> None:
        from viral_clipper import viral_picker

        cfg = AppConfig(
            yt_source_url="https://example.com",
            ai_provider="gemini",
            gemini_api_key="bad-key",
            groq_api_key="",
        )
        picker = viral_picker.ViralClipPicker(cfg)
        words = [
            WordTiming("Один", 0.0, 10.0),
            WordTiming("два.", 10.0, 35.0),
            WordTiming("Три", 36.0, 55.0),
            WordTiming("четыре.", 55.0, 75.0),
        ]
        transcript = Transcript("ru", [TranscriptSegment(0.0, 75.0, "text", words)], words)
        with patch.object(picker, "_post_gemini_json", side_effect=RuntimeError("boom")):
            clips = picker.pick_clips(transcript, "Demo", 90.0)
        self.assertGreaterEqual(len(clips), 1)

    def test_build_ffmpeg_render_args_supports_blur_bg_face_track_and_uniqualize(self) -> None:
        from viral_clipper.clipper import build_ffmpeg_render_args

        blur_args = build_ffmpeg_render_args(
            source_video=Path("in.mp4"),
            output_path=Path("out.mp4"),
            start_sec=10.0,
            duration_sec=40.0,
            ass_path=None,
            framing_mode="blur_bg",
            crop_position="center",
            uniqualize_mode="medium",
            video_preset="fast",
            video_crf=21,
        )
        self.assertIn("-filter_complex", blur_args)
        fc = blur_args[blur_args.index("-filter_complex") + 1]
        self.assertIn("boxblur=24:2", fc)
        self.assertIn("setpts=PTS/1.0400", fc)
        af = blur_args[blur_args.index("-af") + 1]
        self.assertIn("asetrate=44100*1.02", af)
        self.assertIn("-map_metadata", blur_args)

        face_args = build_ffmpeg_render_args(
            source_video=Path("in.mp4"),
            output_path=Path("out.mp4"),
            start_sec=0.0,
            duration_sec=35.0,
            ass_path=None,
            framing_mode="face_track",
            crop_position="center",
            uniqualize_mode="light",
            video_preset="medium",
            video_crf=21,
            face_x_ratio=0.72,
        )
        vf = face_args[face_args.index("-vf") + 1]
        self.assertIn("clip(iw*0.720-ow/2\\,0\\,iw-ow)", vf)
        self.assertIn("setpts=PTS/1.0200", vf)


class ProEditingTests(unittest.TestCase):
    def test_detect_transcript_ad_segments_finds_ru_and_en_promos(self) -> None:
        from viral_clipper.models import SentenceSpan
        from viral_clipper.sponsor_filter import (
            detect_transcript_ad_segments,
            filter_sentences_excluding_ads,
            trim_interval_away_from_ads,
        )

        sentences = [
            SentenceSpan(0.0, 8.0, "Он вылетел с трассы и взорвал машину."),
            SentenceSpan(8.5, 16.0, "А спонсор этого выпуска — лучший сервис VPN."),
            SentenceSpan(16.2, 22.0, "Переходи по ссылке в описании и вводи промокод GTA."),
            SentenceSpan(23.0, 32.0, "После этого он выиграл гонку за секунду до финиша!"),
        ]
        ads = detect_transcript_ad_segments(sentences)
        self.assertEqual(len(ads), 1)
        self.assertLessEqual(ads[0][0], 8.6)
        self.assertGreaterEqual(ads[0][1], 21.9)

        kept = filter_sentences_excluding_ads(sentences, ads)
        self.assertEqual(len(kept), 2)
        self.assertEqual(kept[0].start, 0.0)
        self.assertEqual(kept[1].start, 23.0)

        trimmed_s, trimmed_e = trim_interval_away_from_ads(18.0, 35.0, ads)
        self.assertGreaterEqual(trimmed_s, 22.0)
        self.assertEqual(trimmed_e, 35.0)

    def test_backtrack_context_pulls_setup_sentence_for_dangling_start(self) -> None:
        from viral_clipper.models import SentenceSpan
        from viral_clipper.viral_picker import align_range_to_sentences, starts_mid_thought

        self.assertTrue(starts_mid_thought("И вот он прыгнул с крыши!"))
        self.assertTrue(starts_mid_thought("Поэтому мы решили проверить баг."))
        self.assertFalse(starts_mid_thought("Стример случайно сломал сервер!"))
        sentences = [
            SentenceSpan(0.0, 12.0, "Стример зашёл на секретный сервер с сотней игроков."),
            SentenceSpan(12.4, 24.0, "И вот он нажал красную кнопку прямо в центре города."),
            SentenceSpan(24.5, 42.0, "Через три секунды вся карта буквально взорвалась!"),
        ]
        # Намеренно указываем сырой старт на предложение, начинающееся с "И вот он..."
        start, end = align_range_to_sentences(
            12.4,
            42.0,
            sentences,
            video_duration=60.0,
            min_sec=25.0,
            max_sec=59.0,
            backtrack_context=True,
            pre_pad_sec=0.1,
            post_pad_sec=0.2,
        )
        self.assertEqual(start, 0.0)
        self.assertAlmostEqual(end, 42.2, places=2)

    def test_smart_subtitles_group_by_punctuation_and_add_hook_banner(self) -> None:
        from viral_clipper.subtitles import group_words_into_chunks

        words = [
            WordTiming("Привет", 0.0, 0.4),
            WordTiming("всем!", 0.45, 0.9),
            WordTiming("Сегодня", 1.0, 1.4),
            WordTiming("жёсткий", 1.45, 1.9),
            WordTiming("баг.", 1.95, 2.4),
        ]
        chunks = group_words_into_chunks(words, words_per_chunk=3)
        self.assertEqual([[w.word for w in c] for c in chunks], [["Привет", "всем!"], ["Сегодня", "жёсткий", "баг."]])

        with tempfile.TemporaryDirectory() as tmp:
            ass_path = Path(tmp) / "hook.ass"
            generate_ass_subtitles(
                words,
                clip_start=0.0,
                clip_end=10.0,
                output_ass_path=ass_path,
                hook_text="ОН СЛОМАЛ СЕРВЕР",
            )
            content = ass_path.read_text(encoding="utf-8")
        self.assertIn("Style: Hook,", content)
        self.assertIn("ОН СЛОМАЛ СЕРВЕР", content)
        self.assertIn(r"\fad(120,280)", content)
        self.assertIn(r"{\rDefault}", content)

    def test_compute_keep_segments_trims_dead_air_and_remaps_words(self) -> None:
        from viral_clipper.clipper import (
            build_ffmpeg_render_args,
            compute_keep_segments,
            remap_words_to_segments,
        )

        words = [
            WordTiming("Начало", 10.0, 11.4),
            WordTiming("истории.", 11.5, 13.0),
            # Долгая пауза тишины ~3.6 секунды
            WordTiming("Развязка", 16.6, 18.0),
            WordTiming("финала!", 18.1, 19.6),
        ]
        segments = compute_keep_segments(words, 10.0, 20.0, min_silence_sec=1.25, pad_sec=0.14)
        self.assertEqual(len(segments), 2)
        remapped = remap_words_to_segments(words, segments)
        self.assertEqual(len(remapped), 4)
        # После вырезки паузы "Развязка" начинается заметно раньше, чем 6.6 сек
        self.assertLess(remapped[2].start, 4.0)

        args = build_ffmpeg_render_args(
            source_video=Path("in.mp4"),
            output_path=Path("out.mp4"),
            start_sec=10.0,
            duration_sec=7.0,
            ass_path=None,
            framing_mode="blur_bg",
            crop_position="center",
            uniqualize_mode="light",
            video_preset="fast",
            video_crf=21,
            dynamic_zoom=True,
            keep_segments=segments,
        )
        fc = args[args.index("-filter_complex") + 1]
        self.assertIn("concat=n=2:v=1:a=1", fc)
        self.assertNotIn("eval=frame", fc)
        self.assertIn("highpass=f=75", fc)
        self.assertIn("acompressor=", fc)
        self.assertIn("pbar", fc)

    def test_transcript_marks_gaps_and_rejects_clips_bridging_ads(self) -> None:
        from viral_clipper.models import SentenceSpan
        from viral_clipper.viral_picker import ViralClipPicker

        cfg = AppConfig(yt_source_url="https://example.com")
        self.assertFalse(cfg.trim_dead_air)
        picker = ViralClipPicker(cfg)

        sentences = [
            SentenceSpan(0.0, 15.0, "Начало истории про безумный трюк."),
            # Вырезанный рекламный блок 15.0..30.0
            SentenceSpan(30.0, 48.0, "А потом наступила развязка."),
        ]
        formatted = picker._format_transcript(sentences)
        self.assertIn("[ПРОПУЩЕНО", formatted)

        # LLM пытается склеить клип [0.0, 48.0] прямо через рекламный блок (15.0..30.0) — должен быть отклонён
        bad_json = json.dumps(
            {
                "clips": [
                    {"start": 0.0, "end": 48.0, "score": 9, "title": "Склеенный клип"},
                ]
            }
        )
        with self.assertRaises(ValueError):
            picker.parse_llm_response(
                bad_json,
                sentences,
                video_duration=60.0,
                max_clips=5,
                blocked_intervals=[(15.0, 30.0)],
            )


if __name__ == "__main__":
    unittest.main()


