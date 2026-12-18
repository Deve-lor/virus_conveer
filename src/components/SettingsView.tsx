import { Check, CloudUpload, RotateCcw, Save } from 'lucide-react';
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
import { summarizeClipperSettings } from '../utils/settings.ts';

interface SettingsViewProps {
  settings: ClipperSettings;
  loading: boolean;
  saving: boolean;
  syncingGitHub: boolean;
  hasGitHubToken: boolean;
  repoSlug: string;
  notice: string | null;
  error: string | null;
  onChange: (next: ClipperSettings) => void;
  onSave: () => void;
  onSyncGitHub: () => void;
  onReset: () => void;
}

const HIGHLIGHT_SWATCH: Record<SubtitleHighlightColor, string> = {
  gold: '#FFD700',
  green: '#4ADE80',
  cyan: '#22D3EE',
  white: '#FFFFFF',
};

export function SettingsView({
  settings,
  loading,
  saving,
  syncingGitHub,
  hasGitHubToken,
  repoSlug,
  notice,
  error,
  onChange,
  onSave,
  onSyncGitHub,
  onReset,
}: SettingsViewProps) {
  const update = <K extends keyof ClipperSettings>(key: K, value: ClipperSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  if (loading) {
    return (
      <div className="space-y-4">
        {[1, 2, 3].map((idx) => (
          <div key={idx} className="h-44 bg-white border border-slate-200 rounded-xl animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
      className="space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Настройки нарезки и публикации
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Параметры источников видео, отбора моментов, субтитров 9:16 и лимитов публикации.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            Сбросить
          </button>

          <button
            type="button"
            onClick={onSyncGitHub}
            disabled={syncingGitHub || !hasGitHubToken}
            title={
              hasGitHubToken
                ? `Записать настройки в ${repoSlug}`
                : 'Задайте GITHUB_TOKEN в секретах среды, чтобы сохранять настройки прямо в репозиторий'
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <CloudUpload className="w-3.5 h-3.5" aria-hidden="true" />
            {syncingGitHub ? 'Сохранение в GitHub...' : 'Сохранить в GitHub'}
          </button>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            {saving ? 'Сохранение...' : 'Сохранить настройки'}
          </button>
        </div>
      </div>

      <div
        data-testid="settings-summary-bar"
        className="px-4 py-3 bg-white border border-slate-200 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <span className="font-medium text-slate-700">Активный профиль:</span>
        <span className="font-mono text-slate-900">{summarizeClipperSettings(settings)}</span>
      </div>

      {notice && (
        <div
          data-testid="settings-notice"
          className="p-4 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-900 flex items-center gap-2"
        >
          <Check className="w-4 h-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
        {/* Раздел 1: Источники и фильтр видео */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">1. Откуда брать видео</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Если поля пустые, при запуске на GitHub используются секреты репозитория YT_SOURCE_URL / YT_SEARCH_QUERY.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cfg-yt-source" className="block text-xs font-medium text-slate-700">
              Каналы, плейлисты или ссылки YouTube (через запятую)
            </label>
            <textarea
              id="cfg-yt-source"
              rows={2}
              value={settings.ytSourceUrl}
              onChange={(e) => update('ytSourceUrl', e.target.value)}
              placeholder="https://www.youtube.com/@TheBrainDit, https://www.youtube.com/playlist?list=..."
              className="w-full px-3 py-2 text-xs font-mono text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cfg-yt-search" className="block text-xs font-medium text-slate-700">
              Автопоиск по темам (через запятую)
            </label>
            <input
              id="cfg-yt-search"
              type="text"
              value={settings.ytSearchQuery}
              onChange={(e) => update('ytSearchQuery', e.target.value)}
              placeholder="подкаст про бизнес, стендап выступление"
              className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-search-sort" className="block text-xs font-medium text-slate-700">
                Сортировка поиска
              </label>
              <select
                id="cfg-search-sort"
                value={settings.ytSearchSort}
                onChange={(e) => update('ytSearchSort', e.target.value as YouTubeSearchSort)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="views_recent">По просмотрам</option>
                <option value="relevance">По релевантности</option>
                <option value="date">Сначала новые</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-search-days" className="block text-xs font-medium text-slate-700">
                Свежесть (дней)
              </label>
              <input
                id="cfg-search-days"
                type="number"
                min={1}
                max={365}
                value={settings.ytSearchDays}
                onChange={(e) => update('ytSearchDays', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-min-views" className="block text-xs font-medium text-slate-700">
                Мин. просмотров
              </label>
              <input
                id="cfg-min-views"
                type="number"
                min={0}
                step={5000}
                max={50000000}
                value={settings.ytMinViews}
                onChange={(e) => update('ytMinViews', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-min-vid" className="block text-xs font-medium text-slate-700">
                Мин. длина исходника (мин)
              </label>
              <input
                id="cfg-min-vid"
                type="number"
                step="0.5"
                min={0.5}
                max={60}
                value={settings.minVideoDurationMin}
                onChange={(e) => update('minVideoDurationMin', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-max-vid" className="block text-xs font-medium text-slate-700">
                Макс. длина исходника (мин)
              </label>
              <input
                id="cfg-max-vid"
                type="number"
                min={5}
                max={360}
                value={settings.maxVideoDurationMin}
                onChange={(e) => update('maxVideoDurationMin', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-scan-limit" className="block text-xs font-medium text-slate-700">
                Глубина проверки канала
              </label>
              <input
                id="cfg-scan-limit"
                type="number"
                min={1}
                max={50}
                value={settings.playlistScanLimit}
                onChange={(e) => update('playlistScanLimit', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-max-videos" className="block text-xs font-medium text-slate-700">
                Видео за один запуск
              </label>
              <input
                id="cfg-max-videos"
                type="number"
                min={1}
                max={5}
                value={settings.maxVideosPerRun}
                onChange={(e) => update('maxVideosPerRun', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>
        </section>

        {/* Раздел 2: Как отбирать и нарезать моменты */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">2. Как отбирать моменты и резать</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Настройте количество клипов, длительность фрагментов и логику выбора сцен.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-selection-mode" className="block text-xs font-medium text-slate-700">
                Режим поиска моментов
              </label>
              <select
                id="cfg-selection-mode"
                value={settings.selectionMode}
                onChange={(e) => update('selectionMode', e.target.value as SelectionMode)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value="ai">Умный AI-отбор (сильный хук + смысл)</option>
                <option value="even">Равномерная нарезка без AI</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-ai-provider" className="block text-xs font-medium text-slate-700">
                AI-провайдер для отбора
              </label>
              <select
                id="cfg-ai-provider"
                disabled={settings.selectionMode === 'even'}
                value={settings.aiProvider}
                onChange={(e) => update('aiProvider', e.target.value as AiProvider)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-50"
              >
                <option value="auto">Авто (Gemini 1M → Groq чанки)</option>
                <option value="gemini">Только Gemini API (весь ролик целиком)</option>
                <option value="groq">Только Groq Llama 3.3 (по всему видео)</option>
              </select>
            </div>
          </div>

          {settings.selectionMode === 'ai' && (
            <div className="space-y-1.5">
              <label htmlFor="cfg-prompt-hint" className="block text-xs font-medium text-slate-700">
                Пожелания для AI-редактора (необязательно)
              </label>
              <textarea
                id="cfg-prompt-hint"
                rows={2}
                value={settings.customPromptHint}
                onChange={(e) => update('customPromptHint', e.target.value)}
                placeholder="Например: выбирай только смешные диалоги, острые споры и неожиданные реакции"
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="flex items-start gap-2.5 p-2.5 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer hover:bg-slate-50">
              <input
                id="cfg-skip-sponsors"
                type="checkbox"
                checked={settings.skipSponsors}
                onChange={(e) => update('skipSponsors', e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
              />
              <span>
                <span className="font-medium block">Вырезать рекламу и спонсоров</span>
                <span className="text-slate-500">SponsorBlock + поиск промокодов и подписок</span>
              </span>
            </label>

            <label className="flex items-start gap-2.5 p-2.5 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer hover:bg-slate-50">
              <input
                id="cfg-trim-dead-air"
                type="checkbox"
                checked={settings.trimDeadAir}
                onChange={(e) => update('trimDeadAir', e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
              />
              <span>
                <span className="font-medium block">Удалять длинные паузы тишины</span>
                <span className="text-slate-500">Вырезает только заминки длиннее 2.5 сек</span>
              </span>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-max-clips" className="block text-xs font-medium text-slate-700">
                Клипов с одного видео (1–10)
              </label>
              <input
                id="cfg-max-clips"
                type="number"
                min={1}
                max={10}
                value={settings.maxClips}
                onChange={(e) => update('maxClips', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-fallback-sec" className="block text-xs font-medium text-slate-700">
                Целевая длина при ровной нарезке (с)
              </label>
              <input
                id="cfg-fallback-sec"
                type="number"
                min={15}
                max={60}
                value={settings.fallbackClipSec}
                onChange={(e) => update('fallbackClipSec', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-min-clip" className="block text-xs font-medium text-slate-700">
                Мин. длина клипа (сек)
              </label>
              <input
                id="cfg-min-clip"
                type="number"
                min={10}
                max={55}
                value={settings.minClipSec}
                onChange={(e) => update('minClipSec', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-max-clip" className="block text-xs font-medium text-slate-700">
                Макс. длина клипа (сек)
              </label>
              <input
                id="cfg-max-clip"
                type="number"
                min={15}
                max={90}
                value={settings.maxClipSec}
                onChange={(e) => update('maxClipSec', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>
        </section>

        {/* Раздел 3: Кадр 9:16, субтитры и качество рендера */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">3. Картинка 9:16 и субтитры</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Кадрирование под вертикальный формат, стиль текста и скорость кодирования FFmpeg.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-1">
            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                id="cfg-enable-subs"
                type="checkbox"
                checked={settings.enableSubtitles}
                onChange={(e) => update('enableSubtitles', e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              <span className="text-xs font-medium text-slate-800">
                Вшивать динамические субтитры в клипы (Shorts/TikTok-стиль)
              </span>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <label className="flex items-start gap-2.5 p-2.5 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer hover:bg-slate-50">
                <input
                  id="cfg-hook-banner"
                  type="checkbox"
                  checked={settings.enableHookBanner}
                  onChange={(e) => update('enableHookBanner', e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
                />
                <span>
                  <span className="font-medium block">Хук-заголовок (первые 3 сек)</span>
                  <span className="text-slate-500">Короткая цепляющая плашка сверху</span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer hover:bg-slate-50">
                <input
                  id="cfg-dynamic-zoom"
                  type="checkbox"
                  checked={settings.dynamicZoom}
                  onChange={(e) => update('dynamicZoom', e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600 shrink-0"
                />
                <span>
                  <span className="font-medium block">Полоса прогресса досмотра</span>
                  <span className="text-slate-500">Плавный индикатор под кадром (без тряски)</span>
                </span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-words-chunk" className="block text-xs font-medium text-slate-700">
                Слов на экране (1–6)
              </label>
              <input
                id="cfg-words-chunk"
                type="number"
                min={1}
                max={6}
                disabled={!settings.enableSubtitles}
                value={settings.wordsPerChunk}
                onChange={(e) => update('wordsPerChunk', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-50"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-font-size" className="block text-xs font-medium text-slate-700">
                Размер шрифта (36–96)
              </label>
              <input
                id="cfg-font-size"
                type="number"
                min={36}
                max={96}
                disabled={!settings.enableSubtitles}
                value={settings.subtitleFontSize}
                onChange={(e) => update('subtitleFontSize', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-50"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-highlight-color" className="block text-xs font-medium text-slate-700">
                Цвет активного слова
              </label>
              <select
                id="cfg-highlight-color"
                disabled={!settings.enableSubtitles}
                value={settings.subtitleHighlightColor}
                onChange={(e) => update('subtitleHighlightColor', e.target.value as SubtitleHighlightColor)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-50"
              >
                <option value="gold">Золотой</option>
                <option value="green">Зелёный</option>
                <option value="cyan">Голубой</option>
                <option value="white">Белый</option>
              </select>
            </div>
          </div>

          {/* Наглядный макет субтитров на тёмном кадре */}
          <div className="p-4 bg-slate-900 rounded-lg space-y-3">
            <div className="flex items-center justify-between gap-4">
              <div className="text-xs text-slate-400">
                <div>
                  Компоновка:{' '}
                  {settings.framingMode === 'blur_bg'
                    ? '16:9 на размытом фоне'
                    : settings.framingMode === 'face_track'
                      ? 'Авто-трекинг лица 9:16'
                      : `Кроп 9:16 (${settings.cropPosition === 'top' ? 'верх' : settings.cropPosition === 'bottom' ? 'низ' : 'центр'})`}
                </div>
                <div className="mt-0.5">
                  Уникализация:{' '}
                  {settings.uniqualizeMode === 'off'
                    ? 'выкл'
                    : settings.uniqualizeMode === 'medium'
                      ? 'средняя (1.04×, тон, зум, зерно)'
                      : 'лёгкая (1.02×, зум, цвет)'}
                </div>
                {settings.enableHookBanner && (
                  <div
                    className="mt-2 inline-block px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-950 rounded-sm"
                    style={{ backgroundColor: HIGHLIGHT_SWATCH[settings.subtitleHighlightColor] }}
                  >
                    ОН НЕ ОЖИДАЛ ТАКОГО
                  </div>
                )}
              </div>
              <div className="text-right font-bold tracking-wide uppercase text-sm text-white shrink-0">
                {settings.enableSubtitles ? (
                  <>
                    ЭТО{' '}
                    <span style={{ color: HIGHLIGHT_SWATCH[settings.subtitleHighlightColor] }}>
                      МОМЕНТ
                    </span>
                    {settings.wordsPerChunk >= 3 ? ' ДНЯ' : ''}
                  </>
                ) : (
                  <span className="text-slate-500 font-normal normal-case">Субтитры отключены</span>
                )}
              </div>
            </div>
            {settings.dynamicZoom && (
              <div className="w-full h-1 bg-slate-700/80 rounded-full overflow-hidden">
                <div
                  className="h-full w-2/3 rounded-full"
                  style={{ backgroundColor: HIGHLIGHT_SWATCH[settings.subtitleHighlightColor] }}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-framing-mode" className="block text-xs font-medium text-slate-700">
                Формат кадра 9:16
              </label>
              <select
                id="cfg-framing-mode"
                value={settings.framingMode}
                onChange={(e) => update('framingMode', e.target.value as FramingMode)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="blur_bg">Размытый фон + весь кадр 16:9 (для шоу/подкастов)</option>
                <option value="face_track">Авто-трекинг лица спикера (OpenCV)</option>
                <option value="crop">Классический кроп 9:16</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-uniqualize" className="block text-xs font-medium text-slate-700">
                Уникализация (анти-дубль)
              </label>
              <select
                id="cfg-uniqualize"
                value={settings.uniqualizeMode}
                onChange={(e) => update('uniqualizeMode', e.target.value as UniqualizeMode)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="off">Выкл (только громкость loudnorm)</option>
                <option value="light">Лёгкая (скорость 1.02×, зум, цвет, без метаданных)</option>
                <option value="medium">Средняя (1.04×, сдвиг тона, зум 1.06×, зерно)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-crop-pos" className="block text-xs font-medium text-slate-700">
                Вертикаль кропа
              </label>
              <select
                id="cfg-crop-pos"
                disabled={settings.framingMode === 'blur_bg'}
                value={settings.cropPosition}
                onChange={(e) => update('cropPosition', e.target.value as CropPosition)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-50"
              >
                <option value="center">По центру</option>
                <option value="top">Ближе к верху</option>
                <option value="bottom">Ближе к низу</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-video-preset" className="block text-xs font-medium text-slate-700">
                Скорость FFmpeg
              </label>
              <select
                id="cfg-video-preset"
                value={settings.videoPreset}
                onChange={(e) => update('videoPreset', e.target.value as VideoPreset)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="medium">Баланс (medium)</option>
                <option value="fast">Быстрее (fast)</option>
                <option value="ultrafast">Макс. скорость (ultrafast)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-video-crf" className="block text-xs font-medium text-slate-700">
                Сжатие CRF (18–28)
              </label>
              <input
                id="cfg-video-crf"
                type="number"
                min={18}
                max={28}
                value={settings.videoCrf}
                onChange={(e) => update('videoCrf', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              />
            </div>
          </div>
        </section>

        {/* Раздел 4: Транскрибация Whisper и автопубликация */}
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">4. Распознавание речи и соцсети</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Баланс скорости/точности Whisper и управление публикацией в подключённые каналы.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-transcribe-backend" className="block text-xs font-medium text-slate-700">
                Движок речи
              </label>
              <select
                id="cfg-transcribe-backend"
                value={settings.transcriptionBackend}
                onChange={(e) => update('transcriptionBackend', e.target.value as TranscriptionBackend)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="auto">Авто (Groq → CPU)</option>
                <option value="groq">Groq Whisper v3</option>
                <option value="local">Локальный Whisper</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-whisper-model" className="block text-xs font-medium text-slate-700">
                Локальная модель
              </label>
              <select
                id="cfg-whisper-model"
                value={settings.whisperModel}
                onChange={(e) => update('whisperModel', e.target.value as WhisperModelSize)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="tiny">tiny (быстро)</option>
                <option value="base">base (в 2× быстрее)</option>
                <option value="small">small (для RU)</option>
                <option value="medium">medium (точнее)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-whisper-lang" className="block text-xs font-medium text-slate-700">
                Язык видео
              </label>
              <select
                id="cfg-whisper-lang"
                value={settings.whisperLanguage}
                onChange={(e) => update('whisperLanguage', e.target.value as WhisperLanguage)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg"
              >
                <option value="auto">Автоопределение</option>
                <option value="ru">Русский (ru)</option>
                <option value="en">Английский (en)</option>
              </select>
            </div>
          </div>

          <div className="pt-1 space-y-2">
            <span className="block text-xs font-medium text-slate-700">
              Куда публиковать готовые клипы (если заданы токены в Secrets)
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={settings.publishTelegram}
                  onChange={(e) => update('publishTelegram', e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>Telegram</span>
              </label>

              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={settings.publishVk}
                  onChange={(e) => update('publishVk', e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>ВКонтакте</span>
              </label>

              <label className="flex items-center gap-2 p-2.5 border border-slate-200 rounded-lg text-xs text-slate-800 cursor-pointer hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={settings.publishYoutube}
                  onChange={(e) => update('publishYoutube', e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600"
                />
                <span>YouTube Shorts</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="cfg-yt-privacy" className="block text-xs font-medium text-slate-700">
                Приватность YouTube Shorts
              </label>
              <select
                id="cfg-yt-privacy"
                disabled={!settings.publishYoutube}
                value={settings.ytPrivacyStatus}
                onChange={(e) => update('ytPrivacyStatus', e.target.value as YouTubePrivacyStatus)}
                className="w-full px-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-50"
              >
                <option value="public">Открытый доступ (public)</option>
                <option value="unlisted">Доступ по ссылке (unlisted)</option>
                <option value="private">Личное (private)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="cfg-yt-limit" className="block text-xs font-medium text-slate-700">
                Дневной лимит Shorts (1–15)
              </label>
              <input
                id="cfg-yt-limit"
                type="number"
                min={1}
                max={15}
                disabled={!settings.publishYoutube}
                value={settings.ytDailyUploadLimit}
                onChange={(e) => update('ytDailyUploadLimit', Number(e.target.value))}
                className="w-full px-3 py-2 text-xs font-mono tabular-nums text-slate-900 bg-slate-50 border border-slate-200 rounded-lg disabled:opacity-50"
              />
            </div>
          </div>
        </section>
      </div>
    </form>
  );
}
