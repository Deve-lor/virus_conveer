import type {
  AiProvider,
  ClipperSettings,
  CropPosition,
  FramingMode,
  SelectionMode,
  SubtitleHighlightColor,
  TranscriptionBackend,
  UniqualizeMode,
  VideoPreset,
  WhisperLanguage,
  WhisperModelSize,
  YouTubePrivacyStatus,
  YouTubeSearchSort,
} from '../types/dashboard.ts';

export const DEFAULT_CLIPPER_SETTINGS: ClipperSettings = {
  ytSourceUrl: '',
  ytSearchQuery: '',
  ytSearchSort: 'views_recent',
  ytSearchDays: 14,
  ytMinViews: 0,
  minVideoDurationMin: 1.5,
  maxVideoDurationMin: 180,
  playlistScanLimit: 15,
  maxVideosPerRun: 1,
  selectionMode: 'ai',
  aiProvider: 'auto',
  customPromptHint: '',
  maxClips: 5,
  minClipSec: 30,
  maxClipSec: 59,
  fallbackClipSec: 45,
  enableSubtitles: true,
  wordsPerChunk: 3,
  subtitleFontSize: 68,
  subtitleHighlightColor: 'gold',
  framingMode: 'blur_bg',
  cropPosition: 'center',
  uniqualizeMode: 'light',
  videoPreset: 'medium',
  videoCrf: 21,
  skipSponsors: true,
  enableHookBanner: true,
  dynamicZoom: true,
  trimDeadAir: true,
  transcriptionBackend: 'auto',
  whisperModel: 'small',
  whisperLanguage: 'auto',
  publishTelegram: true,
  publishVk: true,
  publishYoutube: true,
  ytPrivacyStatus: 'public',
  ytDailyUploadLimit: 6,
};

function clampNumber(value: unknown, fallback: number, min: number, max: number, integer = true): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(num)) {
    return fallback;
  }
  const bounded = Math.min(max, Math.max(min, num));
  return integer ? Math.round(bounded) : Math.round(bounded * 10) / 10;
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function sanitizeClipperSettings(raw: unknown): ClipperSettings {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_CLIPPER_SETTINGS;

  const minVideoDurationMin = clampNumber(obj.minVideoDurationMin, d.minVideoDurationMin, 0.5, 60, false);
  const maxVideoDurationMin = Math.max(
    minVideoDurationMin + 1,
    clampNumber(obj.maxVideoDurationMin, d.maxVideoDurationMin, 5, 360, true),
  );

  const minClipSec = clampNumber(obj.minClipSec, d.minClipSec, 10, 55, true);
  const maxClipSec = Math.max(minClipSec + 3, clampNumber(obj.maxClipSec, d.maxClipSec, 15, 90, true));
  const fallbackClipSec = clampNumber(obj.fallbackClipSec, d.fallbackClipSec, minClipSec, maxClipSec, true);

  return {
    ytSourceUrl: typeof obj.ytSourceUrl === 'string' ? obj.ytSourceUrl.trim().slice(0, 1000) : d.ytSourceUrl,
    ytSearchQuery: typeof obj.ytSearchQuery === 'string' ? obj.ytSearchQuery.trim().slice(0, 500) : d.ytSearchQuery,
    ytSearchSort: pickEnum<YouTubeSearchSort>(
      obj.ytSearchSort,
      ['views_recent', 'relevance', 'date'],
      d.ytSearchSort,
    ),
    ytSearchDays: clampNumber(obj.ytSearchDays, d.ytSearchDays, 1, 365, true),
    ytMinViews: clampNumber(obj.ytMinViews, d.ytMinViews, 0, 50_000_000, true),
    minVideoDurationMin,
    maxVideoDurationMin,
    playlistScanLimit: clampNumber(obj.playlistScanLimit, d.playlistScanLimit, 1, 50, true),
    maxVideosPerRun: clampNumber(obj.maxVideosPerRun, d.maxVideosPerRun, 1, 5, true),
    selectionMode: pickEnum<SelectionMode>(obj.selectionMode, ['ai', 'even'], d.selectionMode),
    aiProvider: pickEnum<AiProvider>(obj.aiProvider, ['auto', 'gemini', 'groq'], d.aiProvider),
    customPromptHint:
      typeof obj.customPromptHint === 'string' ? obj.customPromptHint.trim().slice(0, 400) : d.customPromptHint,
    maxClips: clampNumber(obj.maxClips, d.maxClips, 1, 10, true),
    minClipSec,
    maxClipSec,
    fallbackClipSec,
    enableSubtitles: typeof obj.enableSubtitles === 'boolean' ? obj.enableSubtitles : d.enableSubtitles,
    wordsPerChunk: clampNumber(obj.wordsPerChunk, d.wordsPerChunk, 1, 6, true),
    subtitleFontSize: clampNumber(obj.subtitleFontSize, d.subtitleFontSize, 36, 96, true),
    subtitleHighlightColor: pickEnum<SubtitleHighlightColor>(
      obj.subtitleHighlightColor,
      ['gold', 'green', 'cyan', 'white'],
      d.subtitleHighlightColor,
    ),
    framingMode: pickEnum<FramingMode>(obj.framingMode, ['blur_bg', 'face_track', 'crop'], d.framingMode),
    cropPosition: pickEnum<CropPosition>(obj.cropPosition, ['center', 'top', 'bottom'], d.cropPosition),
    uniqualizeMode: pickEnum<UniqualizeMode>(obj.uniqualizeMode, ['off', 'light', 'medium'], d.uniqualizeMode),
    videoPreset: pickEnum<VideoPreset>(obj.videoPreset, ['ultrafast', 'fast', 'medium'], d.videoPreset),
    videoCrf: clampNumber(obj.videoCrf, d.videoCrf, 18, 28, true),
    skipSponsors: typeof obj.skipSponsors === 'boolean' ? obj.skipSponsors : d.skipSponsors,
    enableHookBanner: typeof obj.enableHookBanner === 'boolean' ? obj.enableHookBanner : d.enableHookBanner,
    dynamicZoom: typeof obj.dynamicZoom === 'boolean' ? obj.dynamicZoom : d.dynamicZoom,
    trimDeadAir: typeof obj.trimDeadAir === 'boolean' ? obj.trimDeadAir : d.trimDeadAir,
    transcriptionBackend: pickEnum<TranscriptionBackend>(
      obj.transcriptionBackend,
      ['auto', 'groq', 'local'],
      d.transcriptionBackend,
    ),
    whisperModel: pickEnum<WhisperModelSize>(obj.whisperModel, ['tiny', 'base', 'small', 'medium'], d.whisperModel),
    whisperLanguage: pickEnum<WhisperLanguage>(obj.whisperLanguage, ['auto', 'ru', 'en'], d.whisperLanguage),
    publishTelegram: typeof obj.publishTelegram === 'boolean' ? obj.publishTelegram : d.publishTelegram,
    publishVk: typeof obj.publishVk === 'boolean' ? obj.publishVk : d.publishVk,
    publishYoutube: typeof obj.publishYoutube === 'boolean' ? obj.publishYoutube : d.publishYoutube,
    ytPrivacyStatus: pickEnum<YouTubePrivacyStatus>(
      obj.ytPrivacyStatus,
      ['public', 'unlisted', 'private'],
      d.ytPrivacyStatus,
    ),
    ytDailyUploadLimit: clampNumber(obj.ytDailyUploadLimit, d.ytDailyUploadLimit, 1, 15, true),
  };
}

export function summarizeClipperSettings(settings: ClipperSettings): string {
  const aiLabel =
    settings.selectionMode === 'even'
      ? 'равномерно'
      : settings.aiProvider === 'gemini'
        ? 'Gemini AI'
        : settings.aiProvider === 'groq'
          ? 'Groq AI'
          : 'AI (Gemini→Groq)';

  const frameLabel =
    settings.framingMode === 'blur_bg'
      ? 'размытый фон'
      : settings.framingMode === 'face_track'
        ? 'трекинг лица'
        : 'кроп 9:16';

  const uniqLabel =
    settings.uniqualizeMode === 'off'
      ? 'без уникал.'
      : settings.uniqualizeMode === 'medium'
        ? 'уникал. средн.'
        : 'уникал. лёгк.';

  const targets = [
    settings.publishTelegram ? 'TG' : null,
    settings.publishVk ? 'VK' : null,
    settings.publishYoutube ? 'Shorts' : null,
  ].filter(Boolean);
  const pubLabel = targets.length > 0 ? targets.join(' + ') : 'только артефакты';
  const proFlags = [
    settings.skipSponsors ? 'анти-реклама' : null,
    settings.trimDeadAir ? 'без пауз' : null,
    settings.dynamicZoom ? 'динамичный зум' : null,
    settings.enableHookBanner ? 'хук-баннер' : null,
  ].filter(Boolean);
  const proPart = proFlags.length > 0 ? ` · ${proFlags.join(' + ')}` : '';
  return `До ${settings.maxClips} клипов (${settings.minClipSec}–${settings.maxClipSec} с) · ${aiLabel} · ${frameLabel} · ${uniqLabel}${proPart} · ${pubLabel}`;
}
