"""Unit tests for procedural royalty-free music generation and safe ZIP clip packs."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave
import zipfile
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from clip_pack import (  # noqa: E402
    build_output_zip,
    prettify_clip_title,
    probe_media,
    process_clip_to_vertical,
    resolve_clip_meta,
    safe_extract_zip,
)
from media_assets import (  # noqa: E402
    build_audio_mix_filter,
    ensure_bg_music_track,
    normalize_music_mood,
    synthesize_royalty_free_track,
)


class MediaAssetsTests(unittest.TestCase):
    def test_normalize_music_mood(self) -> None:
        self.assertEqual(normalize_music_mood("Lo-Fi"), "lofi")
        self.assertEqual(normalize_music_mood("tech"), "pulse")
        self.assertEqual(normalize_music_mood("mute"), "off")
        self.assertEqual(normalize_music_mood("unknown"), "ambient")

    def test_synthesize_all_moods_valid_wav(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            assets = Path(tmp)
            self.assertIsNone(ensure_bg_music_track(assets, mood="off"))
            for mood in ("ambient", "lofi", "pulse"):
                track = ensure_bg_music_track(assets, mood=mood)
                self.assertIsNotNone(track)
                assert track is not None
                self.assertTrue(track.exists())
                self.assertGreater(track.stat().st_size, 100_000)
                with wave.open(str(track), "rb") as wf:
                    self.assertEqual(wf.getnchannels(), 1)
                    self.assertEqual(wf.getframerate(), 24000)
                    duration = wf.getnframes() / wf.getframerate()
                    self.assertGreaterEqual(duration, 12.0)

    def test_audio_mix_filter_keeps_voice_first(self) -> None:
        flt = build_audio_mix_filter(1, 2, 0.10, 15.0, output_label="a")
        self.assertIn("highpass=f=75", flt)
        self.assertIn("lowpass=f=4600", flt)
        self.assertIn("amix=inputs=2", flt)
        self.assertIn("volume=0.115", flt)
        self.assertTrue(flt.endswith("[a]"))


class ClipPackTests(unittest.TestCase):
    def test_safe_extract_zip_blocks_traversal_and_sorts_naturally(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            zip_path = root / "pack.zip"
            with zipfile.ZipFile(zip_path, "w") as zf:
                zf.writestr("clips/clip_10.mp4", b"fake-mp4-10")
                zf.writestr("clips/clip_2.mp4", b"fake-mp4-2")
                zf.writestr("clips/clip_2.txt", "Как работают ИИ-агенты\nКонтекст для ролика")
                zf.writestr("music/bg.mp3", b"fake-mp3")
                zf.writestr("pack.json", json.dumps({"niche": "AI", "clips": {"clip_10.mp4": {"title": "Десятый клип"}}}))
                # Dangerous or junk entries that MUST be skipped
                zf.writestr("../escape.mp4", b"bad")
                zf.writestr("/abs/evil.mp4", b"bad")
                zf.writestr("clips/script.sh", b"echo pwn")
                zf.writestr("__MACOSX/._clip_2.mp4", b"junk")
                zf.writestr(".hidden.mp4", b"junk")

            out_dir = root / "out"
            inv = safe_extract_zip(zip_path, out_dir)
            self.assertEqual([p.name for p in inv.videos], ["clip_2.mp4", "clip_10.mp4"])
            self.assertEqual([p.name for p in inv.music_files], ["bg.mp3"])
            self.assertIn("../escape.mp4", inv.skipped)
            self.assertIn("/abs/evil.mp4", inv.skipped)
            self.assertIn("clips/script.sh", inv.skipped)
            self.assertFalse((root / "escape.mp4").exists())

            meta2 = resolve_clip_meta(inv.videos[0], inv, "Технологии", "ru")
            self.assertEqual(meta2["title"], "Как работают ИИ-агенты")
            self.assertEqual(meta2["context"], "Контекст для ролика")
            self.assertEqual(meta2["niche"], "AI")

            meta10 = resolve_clip_meta(inv.videos[1], inv, "Технологии", "ru")
            self.assertEqual(meta10["title"], "Десятый клип")

    def test_prettify_clip_title(self) -> None:
        self.assertEqual(prettify_clip_title("01_how-ai_agents-work"), "How ai agents work")

    def test_build_output_zip_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            site = Path(tmp) / "site"
            (site / "videos").mkdir(parents=True)
            (site / "captions").mkdir(parents=True)
            (site / "videos" / "01.mp4").write_bytes(b"mp4-bytes")
            (site / "captions" / "01.txt").write_text("Описание", encoding="utf-8")
            (site / "manifest.json").write_text("{}", encoding="utf-8")
            out_zip = Path(tmp) / "result.zip"
            build_output_zip(site, out_zip)
            self.assertTrue(out_zip.exists())
            with zipfile.ZipFile(out_zip, "r") as zf:
                names = set(zf.namelist())
                self.assertEqual(names, {"videos/01.mp4", "captions/01.txt", "manifest.json"})

    def test_ffmpeg_landscape_clip_to_vertical_with_music(self) -> None:
        if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
            self.skipTest("ffmpeg/ffprobe not available")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "sample_16x9.mp4"
            dst = root / "out_9x16.mp4"
            music = synthesize_royalty_free_track(root / "ambient.wav", mood="ambient")
            subprocess.run(
                [
                    "ffmpeg", "-y",
                    "-f", "lavfi", "-i", "color=c=#1E293B:s=1280x720:d=2:r=30",
                    "-f", "lavfi", "-i", "sine=frequency=320:duration=2",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-shortest", str(src),
                ],
                check=True,
                capture_output=True,
            )
            dur = process_clip_to_vertical(src, dst, music_path=music, music_volume=0.10)
            self.assertTrue(dst.exists())
            self.assertGreater(dst.stat().st_size, 10_000)
            self.assertGreaterEqual(dur, 1.8)
            w, h, out_dur, has_audio = probe_media(dst)
            self.assertEqual((w, h), (1080, 1920))
            self.assertTrue(has_audio)
            self.assertGreaterEqual(out_dur, 1.8)


if __name__ == "__main__":
    unittest.main()
