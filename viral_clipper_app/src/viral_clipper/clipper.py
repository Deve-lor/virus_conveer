"""Рендеринг 9:16 (размытый фон / авто-трекинг лица / кроп), уникализация и сжатие под Telegram."""

from __future__ import annotations

import logging
import shutil
import statistics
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


def detect_face_x_ratio(video_path: Path, start_sec: float, end_sec: float, samples: int = 7) -> float | None:
    """Определяет медианную горизонтальную позицию лица [0..1] на участке видео через OpenCV."""
    try:
        import cv2
    except ImportError:
        return None

    cascade_path = Path(cv2.data.haarcascades) / "haarcascade_frontalface_default.xml"
    if not cascade_path.exists():
        return None

    detector = cv2.CascadeClassifier(str(cascade_path))
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return None

    x_centers: list[float] = []
    try:
        span = max(0.5, end_sec - start_sec)
        for i in range(samples):
            t_ms = (start_sec + span * (i + 0.5) / samples) * 1000.0
            cap.set(cv2.CAP_PROP_POS_MSEC, t_ms)
            ok, frame = cap.read()
            if not ok or frame is None:
                continue
            h, w = frame.shape[:2]
            if w <= 0 or h <= 0:
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            faces = detector.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=5, minSize=(40, 40))
            if len(faces) == 0:
                continue
            # Берём самое крупное лицо в кадре
            fx, _, fw, _ = max(faces, key=lambda rect: rect[2] * rect[3])
            x_centers.append(min(1.0, max(0.0, (fx + fw / 2.0) / float(w))))
    finally:
        cap.release()

    if not x_centers:
        return None
    return float(statistics.median(x_centers))


def build_ffmpeg_render_args(
    *,
    source_video: Path,
    output_path: Path,
    start_sec: float,
    duration_sec: float,
    ass_path: Path | None,
    framing_mode: str,
    crop_position: str,
    uniqualize_mode: str,
    video_preset: str,
    video_crf: int,
    face_x_ratio: float | None = None,
) -> list[str]:
    """Собирает аргументы FFmpeg для 9:16 кадрирования, уникализации и наложения субтитров."""
    crop_y_expr = {
        "top": "0",
        "bottom": "ih-oh",
        "center": "(ih-oh)/2",
    }.get(crop_position, "(ih-oh)/2")

    # Дополнительные фильтры уникализации применяются до субтитров, а setpts — после субтитров
    post_crop_filters: list[str] = []
    speed = 1.0
    if uniqualize_mode == "light":
        speed = 1.02
        post_crop_filters.extend(
            [
                "scale=iw*1.03:ih*1.03",
                "crop=1080:1920:(iw-ow)/2:(ih-oh)/2",
                "eq=contrast=1.03:saturation=1.05",
            ]
        )
    elif uniqualize_mode == "medium":
        speed = 1.04
        post_crop_filters.extend(
            [
                "scale=iw*1.06:ih*1.06",
                "crop=1080:1920:(iw-ow)/2:(ih-oh)/2",
                "eq=contrast=1.05:saturation=1.08:brightness=0.01",
                "noise=alls=3:allf=t",
            ]
        )

    if ass_path is not None and ass_path.exists():
        escaped_ass = _escape_ffmpeg_filter_path(ass_path)
        post_crop_filters.append(f"ass='{escaped_ass}'")

    if speed > 1.0:
        post_crop_filters.append(f"setpts=PTS/{speed:.4f}")

    # Аудиоцепь: нормализация громкости + синхронная подстройка скорости/тона при уникализации
    if uniqualize_mode == "light":
        af_chain = "atempo=1.02,loudnorm=I=-14:TP=-1.5:LRA=11"
    elif uniqualize_mode == "medium":
        af_chain = "aresample=44100,asetrate=44100*1.02,aresample=44100,atempo=1.0196,loudnorm=I=-14:TP=-1.5:LRA=11"
    else:
        af_chain = "loudnorm=I=-14:TP=-1.5:LRA=11"

    args = [
        "-ss",
        f"{start_sec:.3f}",
        "-i",
        str(source_video),
        "-t",
        f"{duration_sec:.3f}",
    ]

    if framing_mode == "blur_bg":
        tail = ",".join(["format=yuv420p", *post_crop_filters])
        filter_complex = (
            "[0:v]split=2[bg_in][fg_in];"
            "[bg_in]scale=1080:1920:force_original_aspect_ratio=increase,"
            "crop=1080:1920:(iw-ow)/2:(ih-oh)/2,boxblur=24:2,eq=brightness=-0.12[bg];"
            "[fg_in]scale=1080:-2:force_original_aspect_ratio=decrease[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2,{tail}[vout]"
        )
        args.extend(["-filter_complex", filter_complex, "-map", "[vout]", "-map", "0:a?"])
    else:
        if framing_mode == "face_track" and face_x_ratio is not None:
            crop_x_expr = f"clip(iw*{face_x_ratio:.3f}-ow/2\\,0\\,iw-ow)"
        else:
            crop_x_expr = "(iw-ow)/2"
        vf_parts = [
            "scale=1080:1920:force_original_aspect_ratio=increase",
            f"crop=1080:1920:{crop_x_expr}:{crop_y_expr}",
            *post_crop_filters,
        ]
        args.extend(["-vf", ",".join(vf_parts)])

    args.extend(
        [
            "-af",
            af_chain,
            "-c:v",
            "libx264",
            "-preset",
            video_preset,
            "-crf",
            str(video_crf),
            "-g",
            "48",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-map_metadata",
            "-1",
            "-movflags",
            "+faststart",
            str(output_path),
        ]
    )
    return args


class VideoClipper:
    """Выполняет нарезку 9:16, уникализацию, вшивание ASS и сжатие под Telegram."""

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
        """Рендерит мастер-версию 1080x1920 и сжатую 720p версию для Telegram."""
        clip_slug = f"{video_id}_clip_{clip_index}"
        duration = round(max(1.0, spec.duration), 3)
        temp_dir.mkdir(parents=True, exist_ok=True)

        face_x_ratio: float | None = None
        if self.config.framing_mode == "face_track":
            face_x_ratio = detect_face_x_ratio(source_video, spec.start, spec.end)
            if face_x_ratio is not None:
                logger.info("Face-track для %s: позиция спикера x=%.2f", clip_slug, face_x_ratio)

        full_temp_path = temp_dir / f"{clip_slug}_1080p.mp4"
        render_args = build_ffmpeg_render_args(
            source_video=source_video,
            output_path=full_temp_path,
            start_sec=spec.start,
            duration_sec=duration,
            ass_path=ass_path,
            framing_mode=self.config.framing_mode,
            crop_position=self.config.crop_position,
            uniqualize_mode=self.config.uniqualize_mode,
            video_preset=self.config.video_preset,
            video_crf=self.config.video_crf,
            face_x_ratio=face_x_ratio,
        )
        _run_ffmpeg(render_args)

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
                    "-map_metadata",
                    "-1",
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
