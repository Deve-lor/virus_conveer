"""Рендеринг вертикальных 9:16 клипов и сжатие версии для Telegram через ffmpeg."""

from __future__ import annotations

import logging
import shutil
import subprocess
from pathlib import Path

from .config import AppConfig
from .exceptions import RenderError
from .models import ClipSpec, RenderedClip

logger = logging.getLogger(__name__)


def _escape_ffmpeg_filter_path(path: Path) -> str:
    resolved = path.resolve().as_posix()
    return (
        resolved.replace("\\", "/")
        .replace(":", "\\:")
        .replace("'", "\\'")
    )


def _run_ffmpeg(args: list[str]) -> None:
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", *args]
    try:
        subprocess.run(cmd, check=True)
    except subprocess.CalledProcessError as exc:
        raise RenderError(f"Ошибка ffmpeg (код {exc.returncode}): {' '.join(cmd)}") from exc


class VideoClipper:
    """Выполняет нарезку, центральный кроп 9:16, вшивание ASS и сжатие под Telegram."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config

    def render(
        self,
        *,
        source_video: Path,
        ass_path: Path | None,
        video_id: str,
        clip_index: int,
        spec: ClipSpec,
        temp_dir: Path,
    ) -> RenderedClip:
        """Рендерит мастер-версию 1080x1920 (TikTok/Instagram/VK/YouTube) и 720p (Telegram).

        В первые секунды ролика дополнительные плашки или интро не добавляются.
        """
        clip_slug = f"{video_id}_clip_{clip_index}"
        duration = round(max(1.0, spec.duration), 3)
        temp_dir.mkdir(parents=True, exist_ok=True)

        full_temp_path = temp_dir / f"{clip_slug}_1080p.mp4"

        crop_y_expr = {
            "top": "0",
            "bottom": "ih-oh",
            "center": "(ih-oh)/2",
        }.get(self.config.crop_position, "(ih-oh)/2")

        filter_parts = [
            "scale=1080:1920:force_original_aspect_ratio=increase",
            f"crop=1080:1920:(iw-ow)/2:{crop_y_expr}",
        ]
        if ass_path is not None and ass_path.exists():
            escaped_ass = _escape_ffmpeg_filter_path(ass_path)
            filter_parts.append(f"ass='{escaped_ass}'")
        vf_1080p = ",".join(filter_parts)

        _run_ffmpeg(
            [
                "-ss",
                f"{spec.start:.3f}",
                "-i",
                str(source_video),
                "-t",
                f"{duration:.3f}",
                "-vf",
                vf_1080p,
                "-c:v",
                "libx264",
                "-preset",
                self.config.video_preset,
                "-crf",
                str(self.config.video_crf),
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "160k",
                "-movflags",
                "+faststart",
                str(full_temp_path),
            ]
        )

        tiktok_dir = self.config.output_dir / "tiktok"
        instagram_dir = self.config.output_dir / "instagram"
        tiktok_dir.mkdir(parents=True, exist_ok=True)
        instagram_dir.mkdir(parents=True, exist_ok=True)

        tiktok_path = tiktok_dir / f"{clip_slug}.mp4"
        instagram_path = instagram_dir / f"{clip_slug}.mp4"
        shutil.copy2(full_temp_path, tiktok_path)
        shutil.copy2(full_temp_path, instagram_path)

        tg_720p_path = temp_dir / f"{clip_slug}_tg_720p.mp4"
        crf = max(28, self.config.video_crf + 5)
        audio_bitrate = "128k"
        while crf <= 36:
            _run_ffmpeg(
                [
                    "-i",
                    str(full_temp_path),
                    "-vf",
                    "scale=720:1280",
                    "-c:v",
                    "libx264",
                    "-preset",
                    self.config.video_preset,
                    "-crf",
                    str(crf),
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    audio_bitrate,
                    "-movflags",
                    "+faststart",
                    str(tg_720p_path),
                ]
            )
            if tg_720p_path.stat().st_size <= self.config.tg_max_bytes:
                break
            logger.warning(
                "Telegram-файл %s превышает лимит (%d байт) при CRF %d, пережимаем...",
                clip_slug,
                tg_720p_path.stat().st_size,
                crf,
            )
            crf += 3
            audio_bitrate = "96k"

        return RenderedClip(
            video_id=video_id,
            clip_index=clip_index,
            spec=spec,
            full_1080p_path=tiktok_path,
            tiktok_path=tiktok_path,
            instagram_path=instagram_path,
            telegram_720p_path=tg_720p_path,
        )
