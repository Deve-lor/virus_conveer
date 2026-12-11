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
