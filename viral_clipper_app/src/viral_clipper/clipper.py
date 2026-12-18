"""Рендеринг 9:16 в стиле топовых Shorts: размытый фон/трекинг лица, вырезка пауз, динамичный зум, прогресс-бар и мастеринг звука."""

from __future__ import annotations

import logging
import shutil
import statistics
import subprocess
from pathlib import Path

from .config import AppConfig
from .exceptions import RenderError
from .models import ClipSpec, RenderedClip, WordTiming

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


def compute_keep_segments(
    words: list[WordTiming],
    clip_start: float,
    clip_end: float,
    *,
    min_silence_sec: float = 1.25,
    pad_sec: float = 0.14,
    max_segments: int = 12,
) -> list[tuple[float, float]]:
    """Находит рабочие сегменты внутри клипа, вырезая только длинные мёртвые паузы тишины.

    Если длинных пауз нет (или слишком много мелких разрывов), возвращает единый исходный отрезок.
    """
    clip_start = float(clip_start)
    clip_end = float(clip_end)
    if clip_end <= clip_start:
        return [(clip_start, clip_end)]

    relevant = sorted(
        (max(clip_start, w.start), min(clip_end, w.end))
        for w in words
        if w.end > clip_start and w.start < clip_end and w.end > w.start
    )
    if not relevant:
        return [(clip_start, clip_end)]

    segments: list[tuple[float, float]] = []
    cur_start = max(clip_start, relevant[0][0] - pad_sec)
    cur_end = min(clip_end, relevant[0][1] + pad_sec)

    for w_start, w_end in relevant[1:]:
        gap = w_start - cur_end
        if gap >= min_silence_sec - pad_sec:
            segments.append((round(cur_start, 3), round(cur_end, 3)))
            cur_start = max(clip_start, w_start - pad_sec)
            cur_end = min(clip_end, w_end + pad_sec)
        else:
            cur_end = max(cur_end, min(clip_end, w_end + pad_sec))

    segments.append((round(cur_start, 3), round(cur_end, 3)))

    # Фильтруем слишком короткие обрезки и ограничиваем сложность concat-графа
    valid = [(s, e) for s, e in segments if (e - s) >= 0.45]
    if len(valid) <= 1 or len(valid) > max_segments:
        return [(round(clip_start, 3), round(clip_end, 3))]

    total_kept = sum(e - s for s, e in valid)
    saved = (clip_end - clip_start) - total_kept
    if saved < 1.0 or total_kept < 4.0:
        return [(round(clip_start, 3), round(clip_end, 3))]

    return valid


def remap_words_to_segments(
    words: list[WordTiming],
    keep_segments: list[tuple[float, float]],
) -> list[WordTiming]:
    """Пересчитывает тайминги слов под новую шкалу времени после вырезки пауз."""
    remapped: list[WordTiming] = []
    offset = 0.0
    for seg_start, seg_end in keep_segments:
        seg_dur = max(0.0, seg_end - seg_start)
        for w in words:
            if w.end <= seg_start or w.start >= seg_end:
                continue
            local_start = max(0.0, w.start - seg_start)
            local_end = min(seg_dur, w.end - seg_start)
            if local_end <= local_start:
                local_end = min(seg_dur, local_start + 0.1)
            remapped.append(
                WordTiming(
                    word=w.word,
                    start=round(offset + local_start, 3),
                    end=round(offset + local_end, 3),
                )
            )
        offset += seg_dur
    return remapped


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
            fx, _, fw, _ = max(faces, key=lambda rect: rect[2] * rect[3])
            x_centers.append(min(1.0, max(0.0, (fx + fw / 2.0) / float(w))))
    finally:
        cap.release()

    if not x_centers:
        return None
    return float(statistics.median(x_centers))


def _highlight_hex(color_name: str) -> str:
    return {
        "gold": "0xFFD700",
        "green": "0x4ADE80",
        "cyan": "0x22D3EE",
        "white": "0xFFFFFF",
    }.get(color_name, "0xFFD700")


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
    dynamic_zoom: bool = False,
    highlight_color: str = "gold",
    keep_segments: list[tuple[float, float]] | None = None,
) -> list[str]:
    """Собирает аргументы FFmpeg для 9:16 монтажа, пауз, динамичного зума, прогресс-бара, ASS и мастеринга звука."""
    crop_y_expr = {
        "top": "0",
        "bottom": "ih-oh",
        "center": "(ih-oh)/2",
    }.get(crop_position, "(ih-oh)/2")

    use_concat = bool(keep_segments and len(keep_segments) > 1)
    effective_dur = (
        sum(max(0.0, e - s) for s, e in keep_segments)
        if use_concat and keep_segments
        else max(1.0, float(duration_sec))
    )

    # Лёгкая цветокоррекция + резкость делают картинку чёткой и сочной
    post_crop_filters: list[str] = [
        "eq=contrast=1.05:saturation=1.08",
        "unsharp=5:5:0.45:3:3:0.0",
    ]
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

    # Студийная аудиоцепь: фильтр гула + компрессор речи + EBU loudnorm + микро-фейды (без щелчков на стыках)
    fade_out_start = max(0.0, effective_dur - 0.14)
    base_af = (
        "highpass=f=75,"
        "acompressor=threshold=-20dB:ratio=3:attack=5:release=60:makeup=2,"
        f"afade=t=in:st=0:d=0.04,afade=t=out:st={fade_out_start:.3f}:d=0.14,"
        "loudnorm=I=-14:TP=-1.0:LRA=9"
    )
    if uniqualize_mode == "light":
        af_chain = f"atempo=1.02,{base_af}"
    elif uniqualize_mode == "medium":
        af_chain = f"aresample=44100,asetrate=44100*1.02,aresample=44100,atempo=1.0196,{base_af}"
    else:
        af_chain = base_af

    bar_color = _highlight_hex(highlight_color)
    out_dur_for_bar = max(1.0, effective_dur / speed)

    def _build_layout_graph(v_in: str, v_out: str) -> str:
        tail = ",".join(["format=yuv420p", *post_crop_filters])
        if framing_mode == "blur_bg":
            fg_filters = (
                "scale=1080:-2:force_original_aspect_ratio=decrease"
            )
            if dynamic_zoom:
                # Плавный «дышащий» зум (100%–103.2%) без рывков и без сильного среза краёв
                fg_filters += (
                    ",scale=w='trunc(1080*(1+0.032*max(0,sin(2*PI*t/8.5)))/2)*2':h=-2:eval=frame"
                    ",crop=1080:'min(ih,640)':(iw-ow)/2:(ih-oh)/2"
                )
            graph = (
                f"[{v_in}]split=2[bg_in][fg_in];"
                "[bg_in]scale=1080:1920:force_original_aspect_ratio=increase,"
                "crop=1080:1920:(iw-ow)/2:(ih-oh)/2,boxblur=24:2,eq=brightness=-0.18:saturation=1.15[bg];"
                f"[fg_in]{fg_filters}[fg];"
                "[bg][fg]overlay=(W-w)/2:(H-h)/2[comp]"
            )
        else:
            if framing_mode == "face_track" and face_x_ratio is not None:
                crop_x_expr = f"clip(iw*{face_x_ratio:.3f}-ow/2\\,0\\,iw-ow)"
            else:
                crop_x_expr = "(iw-ow)/2"
            zoom_tail = (
                ",scale=w='trunc(1080*(1+0.032*max(0,sin(2*PI*t/8.5)))/2)*2':h=-2:eval=frame,"
                "crop=1080:1920:(iw-ow)/2:(ih-oh)/2"
                if dynamic_zoom
                else ""
            )
            graph = (
                f"[{v_in}]scale=1080:1920:force_original_aspect_ratio=increase,"
                f"crop=1080:1920:{crop_x_expr}:{crop_y_expr}{zoom_tail}[comp]"
            )

        if dynamic_zoom:
            # Аккуратная полоса прогресса досмотра с тёмной подложкой строго под кадром 16:9 (или в безопасной зоне)
            bar_y = 1280 if framing_mode == "blur_bg" else 1560
            return (
                f"{graph};"
                f"color=c={bar_color}@0.95:s=1080x10:d={out_dur_for_bar:.3f}[pbar];"
                f"[comp]{tail},drawbox=x=0:y={bar_y}:w=1080:h=10:color=black@0.55:t=fill[vsub];"
                f"[vsub][pbar]overlay=x='-w+(w*min(t/{out_dur_for_bar:.3f},1))':y={bar_y}:shortest=1[{v_out}]"
            )
        return f"{graph};[comp]{tail}[{v_out}]"

    if use_concat and keep_segments:
        # Вырезаем мёртвые паузы за один проход без двойного пережатия
        seg_start_0 = max(0.0, keep_segments[0][0])
        seg_end_n = max(seg_start_0 + 0.5, keep_segments[-1][1])
        args = [
            "-ss",
            f"{seg_start_0:.3f}",
            "-i",
            str(source_video),
            "-t",
            f"{(seg_end_n - seg_start_0):.3f}",
        ]
        fc_parts: list[str] = []
        concat_inputs: list[str] = []
        for idx, (s, e) in enumerate(keep_segments):
            rel_s = max(0.0, s - seg_start_0)
            rel_e = max(rel_s + 0.1, e - seg_start_0)
            dur_s = rel_e - rel_s
            fade_d = min(0.04, dur_s / 6.0)
            fc_parts.append(f"[0:v]trim=start={rel_s:.3f}:end={rel_e:.3f},setpts=PTS-STARTPTS[cv{idx}]")
            fc_parts.append(
                f"[0:a]atrim=start={rel_s:.3f}:end={rel_e:.3f},asetpts=PTS-STARTPTS,"
                f"afade=t=in:st=0:d={fade_d:.3f},"
                f"afade=t=out:st={max(0.0, dur_s - fade_d):.3f}:d={fade_d:.3f}[ca{idx}]"
            )
            concat_inputs.append(f"[cv{idx}][ca{idx}]")
        fc_parts.append(f"{''.join(concat_inputs)}concat=n={len(keep_segments)}:v=1:a=1[vcat][acat]")
        fc_parts.append(_build_layout_graph("vcat", "vout"))
        fc_parts.append(f"[acat]{af_chain}[aout]")
        args.extend(["-filter_complex", ";".join(fc_parts), "-map", "[vout]", "-map", "[aout]"])
    else:
        args = [
            "-ss",
            f"{start_sec:.3f}",
            "-i",
            str(source_video),
            "-t",
            f"{effective_dur:.3f}",
        ]
        if framing_mode == "blur_bg" or dynamic_zoom:
            filter_complex = _build_layout_graph("0:v", "vout")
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
        args.extend(["-af", af_chain])

    args.extend(
        [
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
    """Выполняет нарезку 9:16, вырезку пауз, динамичный монтаж, уникализацию, ASS и сжатие под Telegram."""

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
        keep_segments: list[tuple[float, float]] | None = None,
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
            dynamic_zoom=self.config.dynamic_zoom,
            highlight_color=self.config.subtitle_highlight_color,
            keep_segments=keep_segments,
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
