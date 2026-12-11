import type { ProcessedVideoRecord } from '../types/dashboard.ts';

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export function isValidRepoSlug(value: string): boolean {
  return REPO_PATTERN.test(value.trim());
}

export function pluralizeRuns(count: number): string {
  const abs = Math.abs(count) % 100;
  const mod10 = abs % 10;
  if (abs >= 11 && abs <= 14) {
    return `${count} запусков`;
  }
  if (mod10 === 1) {
    return `${count} запуск`;
  }
  if (mod10 >= 2 && mod10 <= 4) {
    return `${count} запуска`;
  }
  return `${count} запусков`;
}

export function formatDurationSec(startedAt?: string | null, finishedAt?: string | null): string {
  if (!startedAt || !finishedAt) {
    return '—';
  }
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(finishedAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs < startMs) {
    return '—';
  }
  const totalSec = Math.round((endMs - startMs) / 1000);
  if (totalSec < 60) {
    return `${totalSec} с`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins} м ${secs} с`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 Б';
  }
  if (bytes < 1024) {
    return `${bytes} Б`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} КБ`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function formatDateTimeRu(iso?: string | null): string {
  if (!iso) {
    return '—';
  }
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) {
    return iso;
  }
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

export interface RunStatusMeta {
  label: string;
  tone: 'success' | 'danger' | 'active' | 'neutral';
}

export function describeRunStatus(status: string, conclusion: string | null): RunStatusMeta {
  if (status === 'in_progress') {
    return { label: 'Выполняется', tone: 'active' };
  }
  if (status === 'queued' || status === 'waiting' || status === 'pending') {
    return { label: 'В очереди', tone: 'active' };
  }
  if (conclusion === 'success') {
    return { label: 'Успешно', tone: 'success' };
  }
  if (conclusion === 'failure') {
    return { label: 'Ошибка', tone: 'danger' };
  }
  if (conclusion === 'cancelled') {
    return { label: 'Отменён', tone: 'neutral' };
  }
  if (conclusion === 'skipped') {
    return { label: 'Пропущен', tone: 'neutral' };
  }
  return { label: status || 'Неизвестно', tone: 'neutral' };
}

export function describeProcessedStatus(status: string): RunStatusMeta {
  if (status === 'done') {
    return { label: 'Обработано', tone: 'success' };
  }
  if (status === 'skipped_too_long') {
    return { label: 'Длиннее 3 ч', tone: 'neutral' };
  }
  if (status === 'skipped_too_short') {
    return { label: 'Короче 90 с', tone: 'neutral' };
  }
  if (status === 'no_clips') {
    return { label: 'Нет фрагментов', tone: 'danger' };
  }
  return { label: status, tone: 'neutral' };
}

export function filterProcessedVideos(
  items: ProcessedVideoRecord[],
  query: string,
  statusFilter: 'all' | 'done' | 'skipped',
): ProcessedVideoRecord[] {
  const normalizedQuery = query.trim().toLowerCase();
  return items.filter((item) => {
    if (statusFilter === 'done' && item.status !== 'done') {
      return false;
    }
    if (statusFilter === 'skipped' && item.status === 'done') {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    return (
      item.title.toLowerCase().includes(normalizedQuery) ||
      item.id.toLowerCase().includes(normalizedQuery)
    );
  });
}

export function parseProcessedStateJson(raw: unknown): {
  videos: ProcessedVideoRecord[];
  youtubeDailyUploads: Record<string, number>;
} {
  if (!raw || typeof raw !== 'object') {
    return { videos: [], youtubeDailyUploads: {} };
  }
  const obj = raw as Record<string, unknown>;
  const processedMap =
    obj.processed_videos && typeof obj.processed_videos === 'object'
      ? (obj.processed_videos as Record<string, Record<string, unknown>>)
      : {};

  const videos: ProcessedVideoRecord[] = Object.entries(processedMap)
    .map(([id, entry]) => ({
      id,
      title: typeof entry?.title === 'string' ? entry.title : id,
      status: typeof entry?.status === 'string' ? entry.status : 'unknown',
      clips_count: typeof entry?.clips_count === 'number' ? entry.clips_count : 0,
      processed_at: typeof entry?.processed_at === 'string' ? entry.processed_at : '',
    }))
    .sort((a, b) => Date.parse(b.processed_at || '0') - Date.parse(a.processed_at || '0'));

  const dailyRaw =
    obj.youtube_daily_uploads && typeof obj.youtube_daily_uploads === 'object'
      ? (obj.youtube_daily_uploads as Record<string, unknown>)
      : {};
  const youtubeDailyUploads: Record<string, number> = {};
  for (const [day, count] of Object.entries(dailyRaw)) {
    if (typeof count === 'number') {
      youtubeDailyUploads[day] = count;
    }
  }

  return { videos, youtubeDailyUploads };
}

export function formatSecondsCompact(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  if (sec < 60) {
    return `${sec} с`;
  }
  const hours = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const remSec = sec % 60;
  if (hours > 0) {
    return `${hours} ч ${mins} м`;
  }
  return `${mins} м ${remSec} с`;
}

export interface RunProgressEstimate {
  active: boolean;
  elapsedText: string;
  remainingText: string;
  stageLabel: string;
  progressPct: number;
  detailText: string;
}

const GITHUB_TIMEOUT_SEC = 90 * 60;
const SETUP_STEP_ESTIMATE_SEC = 135;
const POST_PIPELINE_ESTIMATE_SEC = 25;

export function estimateGitHubRunProgress(
  run: {
    status: string;
    created_at: string;
    run_started_at?: string;
  },
  jobs: Array<{
    steps: Array<{
      number: number;
      name: string;
      status: string;
      conclusion: string | null;
      started_at?: string | null;
      completed_at?: string | null;
    }>;
  }>,
  historicalRuns: Array<{
    status: string;
    conclusion: string | null;
    run_started_at?: string;
    created_at: string;
    updated_at: string;
  }>,
  nowMs: number,
): RunProgressEstimate {
  const startIso = run.run_started_at ?? run.created_at;
  const startMs = Date.parse(startIso);
  const elapsedSec = Number.isNaN(startMs) ? 0 : Math.max(0, Math.round((nowMs - startMs) / 1000));
  const elapsedText = formatSecondsCompact(elapsedSec);

  if (run.status === 'queued' || run.status === 'waiting' || run.status === 'pending') {
    return {
      active: true,
      elapsedText,
      remainingText: 'Ожидает свободный раннер',
      stageLabel: 'В очереди GitHub Actions',
      progressPct: 4,
      detailText: 'Обычно старт занимает 5–30 секунд, затем начнётся сборка.',
    };
  }

  if (run.status !== 'in_progress') {
    return {
      active: false,
      elapsedText,
      remainingText: 'Завершён',
      stageLabel: 'Готово',
      progressPct: 100,
      detailText: '',
    };
  }

  const allSteps = jobs.flatMap((j) => j.steps ?? []);
  const maxStepNumber = allSteps.reduce((max, step) => Math.max(max, step.number || 0), 0);
  const totalSteps = Math.max(allSteps.length || 10, maxStepNumber);
  const completedSteps = allSteps.filter((s) => s.status === 'completed').length;
  const activeStep = allSteps.find((s) => s.status === 'in_progress');
  const stepPrefix = activeStep ? `Шаг ${activeStep.number}/${totalSteps}: ${activeStep.name}` : 'Выполняется на раннере';

  // Реальные успешные запуски с нарезкой длятся >= 120 с
  const baselineDurations = historicalRuns
    .filter((r) => r.status === 'completed' && r.conclusion === 'success')
    .map((r) => {
      const s = Date.parse(r.run_started_at ?? r.created_at);
      const e = Date.parse(r.updated_at);
      return Number.isNaN(s) || Number.isNaN(e) ? 0 : Math.round((e - s) / 1000);
    })
    .filter((sec) => sec >= 120);

  const avgBaselineSec =
    baselineDurations.length > 0
      ? Math.round(baselineDurations.reduce((acc, v) => acc + v, 0) / baselineDurations.length)
      : null;

  const timeoutLeftSec = Math.max(0, GITHUB_TIMEOUT_SEC - elapsedSec);
  const activeStepName = (activeStep?.name ?? '').toLowerCase();
  const isPipelineStep =
    activeStepName.includes('viral clipper') ||
    activeStepName.includes('pipeline') ||
    (activeStep ? activeStep.number === 8 : false);
  const isPostStep =
    activeStepName.includes('persist') ||
    activeStepName.includes('upload') ||
    (activeStep ? activeStep.number >= 9 : false);

  if (isPostStep) {
    return {
      active: true,
      elapsedText,
      remainingText: `~${formatSecondsCompact(POST_PIPELINE_ESTIMATE_SEC)}`,
      stageLabel: stepPrefix,
      progressPct: Math.min(96, Math.round((completedSteps / totalSteps) * 100)),
      detailText: 'Финальное сохранение processed.json и загрузка архива клипов.',
    };
  }

  if (!isPipelineStep && (activeStep?.number ?? 0) < 8) {
    const setupRemaining = Math.max(15, SETUP_STEP_ESTIMATE_SEC - elapsedSec);
    const totalEst = avgBaselineSec
      ? `~${formatSecondsCompact(Math.max(setupRemaining, avgBaselineSec - elapsedSec))}`
      : `~${formatSecondsCompact(setupRemaining)} подготовка + 5–30 м нарезка`;
    return {
      active: true,
      elapsedText,
      remainingText: totalEst,
      stageLabel: stepPrefix,
      progressPct: Math.max(8, Math.min(30, Math.round((completedSteps / totalSteps) * 100))),
      detailText: `До лимита GitHub Actions осталось: ${formatSecondsCompact(timeoutLeftSec)}.`,
    };
  }

  if (avgBaselineSec !== null) {
    const rem = Math.max(30, avgBaselineSec - elapsedSec);
    const pct = Math.max(28, Math.min(92, Math.round((elapsedSec / avgBaselineSec) * 100)));
    return {
      active: true,
      elapsedText,
      remainingText: `~${formatSecondsCompact(rem)}`,
      stageLabel: stepPrefix,
      progressPct: pct,
      detailText: `По среднему прошлых успешных запусков (~${formatSecondsCompact(avgBaselineSec)}). До таймаута: ${formatSecondsCompact(timeoutLeftSec)}.`,
    };
  }

  // Первый запуск без истории: честная оценка по времени транскрибации + потолок 90 мин
  const fallbackRange = elapsedSec < 600 ? '~8–30 м' : elapsedSec < 1800 ? '~5–25 м' : '~5–20 м';
  const pct = Math.max(25, Math.min(88, Math.round(25 + (elapsedSec / 2400) * 60)));
  return {
    active: true,
    elapsedText,
    remainingText: fallbackRange,
    stageLabel: stepPrefix,
    progressPct: pct,
    detailText: `GitHub не отдаёт логи до конца шага. До таймаута раннера: ${formatSecondsCompact(timeoutLeftSec)}.`,
  };
}

export function estimateLocalRunProgress(
  params: {
    running: boolean;
    activeMode: 'pipeline' | 'tests' | null;
    startedAt: string | null;
    logs: string[];
  },
  nowMs: number,
): RunProgressEstimate {
  const startMs = params.startedAt ? Date.parse(params.startedAt) : NaN;
  const elapsedSec = Number.isNaN(startMs) ? 0 : Math.max(0, Math.round((nowMs - startMs) / 1000));
  const elapsedText = formatSecondsCompact(elapsedSec);

  if (!params.running) {
    return {
      active: false,
      elapsedText,
      remainingText: '—',
      stageLabel: 'Ожидание запуска',
      progressPct: 0,
      detailText: '',
    };
  }

  if (params.activeMode === 'tests') {
    const rem = Math.max(1, 5 - elapsedSec);
    return {
      active: true,
      elapsedText,
      remainingText: `~${formatSecondsCompact(rem)}`,
      stageLabel: 'Выполнение модульных тестов',
      progressPct: Math.min(90, Math.round((elapsedSec / 5) * 100)),
      detailText: 'Быстрая проверка модулей Python.',
    };
  }

  const joined = params.logs.join('\n');
  const durationMatch = joined.match(/Скачивание нового видео:[^\n]*?\((?:[^)\n]*?,\s*)?(\d+(?:\.\d+)?)\s*сек\)/);
  const videoDurationSec = durationMatch ? Number(durationMatch[1]) : null;

  let stage: 'discover' | 'download' | 'transcribe' | 'pick' | 'render' | 'publish' = 'discover';
  if (/публикац|telegram|вконтакте|youtube shorts/i.test(joined)) {
    stage = 'publish';
  } else if (/рендер|ffmpeg|создано клипов/i.test(joined)) {
    stage = 'render';
  } else if (/groq|llama|поиск виральных/i.test(joined)) {
    stage = 'pick';
  } else if (/faster-whisper|транскрибац/i.test(joined)) {
    stage = /транскрибация завершена/i.test(joined) ? 'pick' : 'transcribe';
  } else if (/скачивание нового видео/i.test(joined)) {
    stage = 'download';
  }

  const estTranscribeSec = videoDurationSec ? Math.max(30, Math.round(videoDurationSec * 0.45)) : 360;
  const estTotalSec = videoDurationSec ? Math.round(60 + estTranscribeSec + 110) : 540;

  if (stage === 'publish') {
    return {
      active: true,
      elapsedText,
      remainingText: '~15–45 с',
      stageLabel: 'Публикация готовых клипов',
      progressPct: 92,
      detailText: 'Отправка роликов и сохранение состояния.',
    };
  }
  if (stage === 'render') {
    return {
      active: true,
      elapsedText,
      remainingText: '~1–2 м',
      stageLabel: 'Рендеринг клипов 9:16 и субтитров',
      progressPct: 78,
      detailText: 'Сборка 1080×1920 и сжатие версии для Telegram.',
    };
  }
  if (stage === 'pick') {
    return {
      active: true,
      elapsedText,
      remainingText: '~2–3 м',
      stageLabel: 'Отбор виральных моментов (Groq)',
      progressPct: 65,
      detailText: 'Анализ транскрипта и подготовка нарезки.',
    };
  }
  if (stage === 'transcribe') {
    const rem = Math.max(20, estTotalSec - elapsedSec);
    return {
      active: true,
      elapsedText,
      remainingText: videoDurationSec ? `~${formatSecondsCompact(rem)}` : '~3–15 м',
      stageLabel: 'Распознавание речи (Whisper)',
      progressPct: Math.max(25, Math.min(62, Math.round((elapsedSec / estTotalSec) * 100))),
      detailText: videoDurationSec
        ? `Длина исходного видео: ${formatSecondsCompact(videoDurationSec)}.`
        : 'Скорость зависит от длительности ролика.',
    };
  }
  if (stage === 'download') {
    const rem = Math.max(30, estTotalSec - elapsedSec);
    return {
      active: true,
      elapsedText,
      remainingText: videoDurationSec ? `~${formatSecondsCompact(rem)}` : '~5–15 м',
      stageLabel: 'Скачивание видео с YouTube',
      progressPct: 16,
      detailText: videoDurationSec
        ? `Длина исходного видео: ${formatSecondsCompact(videoDurationSec)}.`
        : 'Загружается исходное видео.',
    };
  }

  return {
    active: true,
    elapsedText,
    remainingText: 'Уточняется после выбора видео',
    stageLabel: 'Поиск нового видео в источниках',
    progressPct: 8,
    detailText: 'Точный таймер появится сразу после начала скачивания.',
  };
}

