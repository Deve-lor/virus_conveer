"""Главный оркестратор конвейера нарезки и публикации."""

from __future__ import annotations

import logging
import shutil
from datetime import datetime, timezone
from pathlib import Path

from .clipper import VideoClipper, compute_keep_segments, remap_words_to_segments
from .config import AppConfig
from .downloader import VideoDownloader
from .models import RenderedClip
from .posters import BasePoster, build_posters
from .state import StateStore
from .subtitles import generate_ass_subtitles
from .transcriber import AudioTranscriber
from .viral_picker import ViralClipPicker

logger = logging.getLogger(__name__)


class ViralPipeline:
    """Координирует скачивание, транскрибацию, выбор фрагментов, рендеринг и публикацию."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self.state = StateStore(config.state_file)
        self.downloader = VideoDownloader(config, self.state)
        self.transcriber = AudioTranscriber(
            model_size=config.whisper_model,
            backend=config.transcription_backend,
            groq_api_key=config.groq_api_key,
        )
        self.picker = ViralClipPicker(config)
        self.clipper = VideoClipper(config)
        self.posters: list[BasePoster] = build_posters(config, self.state)

    def log_failed_posting(self, clip: RenderedClip, platform: str, error: Exception) -> None:
        """Записывает ошибку публикации в `failed_postings.log`, не прерывая пайплайн."""
        timestamp = datetime.now(timezone.utc).isoformat()
        line = (
            f"[{timestamp}] platform={platform} video_id={clip.video_id} "
            f"clip={clip.clip_index} title={clip.spec.title!r} error={error}\n"
        )
        self.config.failed_log_file.parent.mkdir(parents=True, exist_ok=True)
        with self.config.failed_log_file.open("a", encoding="utf-8") as f:
            f.write(line)
        logger.error(
            "Ошибка публикации на %s (записано в %s): %s",
            platform,
            self.config.failed_log_file,
            error,
        )

    def _is_publish_enabled(self, platform_name: str) -> bool:
        mapping = {
            "telegram": self.config.publish_telegram,
            "vk": self.config.publish_vk,
            "youtube": self.config.publish_youtube,
        }
        return mapping.get(platform_name, True)

    def _publish_clip(self, clip: RenderedClip) -> None:
        for poster in self.posters:
            if not self._is_publish_enabled(poster.name):
                logger.info("Платформа %s отключена в настройках панели.", poster.name)
                continue
            if not poster.is_configured():
                logger.info("Платформа %s пропущена: не заданы переменные окружения.", poster.name)
                continue

            allowed, reason = poster.can_publish(clip)
            if not allowed:
                logger.warning("Платформа %s пропущена для клипа %d: %s.", poster.name, clip.clip_index, reason)
                continue

            try:
                poster.publish(clip)
            except Exception as exc:
                self.log_failed_posting(clip, poster.name, exc)

    def process_next_video(self) -> bool:
        """Выполняет полный цикл обработки для одного нового видео."""
        self.config.work_dir.mkdir(parents=True, exist_ok=True)
        (self.config.output_dir / "tiktok").mkdir(parents=True, exist_ok=True)
        (self.config.output_dir / "instagram").mkdir(parents=True, exist_ok=True)

        video = self.downloader.download_next(self.config.work_dir / "downloads")
        if video is None:
            logger.info("Новых подходящих видео для обработки нет.")
            return False

        logger.info("Обработка видео: %s (%s, %.1f сек)", video.title, video.video_id, video.duration)
        clips_temp_dir = self.config.work_dir / "clips" / video.video_id

        try:
            logger.info("Шаг 1/4: Транскрибация аудио (%s)...", self.config.transcription_backend)
            transcript = self.transcriber.transcribe(
                video.filepath,
                language=self.config.whisper_language,
            )

            logger.info("Шаг 2/4: Выбор виральных фрагментов (%s)...", self.config.selection_mode)
            clip_specs = self.picker.pick_clips(
                transcript,
                video.title,
                video.duration,
                video_id=video.video_id,
            )
            if not clip_specs:
                logger.warning("Подходящие фрагменты не найдены для %s.", video.video_id)
                self.state.mark_video(video.video_id, video.title, status="no_clips")
                return True

            logger.info("Выбрано фрагментов: %d", len(clip_specs))
            for idx, spec in enumerate(clip_specs, start=1):
                keep_segments = (
                    compute_keep_segments(transcript.words, spec.start, spec.end)
                    if self.config.trim_dead_air
                    else [(spec.start, spec.end)]
                )
                trimmed_count = len(keep_segments) - 1
                if trimmed_count > 0:
                    kept_dur = sum(e - s for s, e in keep_segments)
                    logger.info(
                        "Динамичный монтаж клипа %d: вырезано %d длинных пауз (%.1f → %.1f сек).",
                        idx,
                        trimmed_count,
                        spec.duration,
                        kept_dur,
                    )

                logger.info(
                    "Шаг 3/4: Нарезка клипа %d/%d [%.2f–%.2f сек]: %s",
                    idx,
                    len(clip_specs),
                    spec.start,
                    spec.end,
                    spec.title,
                )
                ass_path: Path | None = None
                if self.config.enable_subtitles or (self.config.enable_hook_banner and spec.hook):
                    ass_path = clips_temp_dir / f"{video.video_id}_clip_{idx}.ass"
                    use_relative = len(keep_segments) > 1
                    sub_words = (
                        remap_words_to_segments(transcript.words, keep_segments)
                        if use_relative
                        else transcript.words
                    )
                    effective_end = (
                        spec.start + sum(e - s for s, e in keep_segments)
                        if use_relative
                        else spec.end
                    )
                    generate_ass_subtitles(
                        words=sub_words if self.config.enable_subtitles else [],
                        clip_start=spec.start,
                        clip_end=effective_end,
                        output_ass_path=ass_path,
                        words_per_chunk=self.config.words_per_chunk,
                        font_size=self.config.subtitle_font_size,
                        highlight_color=self.config.subtitle_highlight_color,
                        hook_text=spec.hook if self.config.enable_hook_banner else "",
                        words_are_relative=use_relative,
                    )
                rendered = self.clipper.render(
                    source_video=video.filepath,
                    ass_path=ass_path,
                    video_id=video.video_id,
                    clip_index=idx,
                    spec=spec,
                    temp_dir=clips_temp_dir,
                    keep_segments=keep_segments if len(keep_segments) > 1 else None,
                )

                logger.info("Шаг 4/4: Публикация клипа %d/%d...", idx, len(clip_specs))
                self._publish_clip(rendered)

            self.state.mark_video(
                video.video_id,
                video.title,
                status="done",
                clips_count=len(clip_specs),
            )
            logger.info("Видео %s успешно обработано.", video.video_id)
            return True
        finally:
            if video.filepath.exists():
                video.filepath.unlink(missing_ok=True)
            shutil.rmtree(clips_temp_dir, ignore_errors=True)

    def run(self) -> int:
        """Запускает обработку до `config.max_videos_per_run` новых видео."""
        processed_count = 0
        try:
            for _ in range(self.config.max_videos_per_run):
                if not self.process_next_video():
                    break
                processed_count += 1
        finally:
            shutil.rmtree(self.config.work_dir, ignore_errors=True)

        if processed_count == 0:
            logger.warning(
                "Работа конвейера завершена без новых клипов: все найденные видео уже обработаны или отфильтрованы."
            )
        else:
            logger.info("Работа конвейера завершена. Обработано видео за запуск: %d", processed_count)
        return processed_count
