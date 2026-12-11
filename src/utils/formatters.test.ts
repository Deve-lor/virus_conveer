import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeRunStatus,
  estimateGitHubRunProgress,
  estimateLocalRunProgress,
  filterProcessedVideos,
  formatBytes,
  formatDurationSec,
  formatSecondsCompact,
  isValidRepoSlug,
  parseProcessedStateJson,
  pluralizeRuns,
} from './formatters.ts';

test('pluralizeRuns formats Russian singular and plural forms', () => {
  assert.equal(pluralizeRuns(1), '1 запуск');
  assert.equal(pluralizeRuns(2), '2 запуска');
  assert.equal(pluralizeRuns(5), '5 запусков');
  assert.equal(pluralizeRuns(11), '11 запусков');
});

test('isValidRepoSlug accepts owner/repo and rejects invalid paths', () => {
  assert.equal(isValidRepoSlug('Deve-lor/virus_conveer'), true);
  assert.equal(isValidRepoSlug('Deve-lor/virus_conveer/extra'), false);
  assert.equal(isValidRepoSlug('https://github.com/a/b'), false);
});

test('formatDurationSec and formatSecondsCompact format seconds, minutes, and hours cleanly', () => {
  assert.equal(formatDurationSec('2026-12-11T09:00:00Z', '2026-12-11T09:00:45Z'), '45 с');
  assert.equal(formatDurationSec('2026-12-11T09:00:00Z', '2026-12-11T09:02:15Z'), '2 м 15 с');
  assert.equal(formatDurationSec(null, null), '—');
  assert.equal(formatSecondsCompact(3665), '1 ч 1 м');
});

test('formatBytes renders B, KB, and MB in Russian', () => {
  assert.equal(formatBytes(512), '512 Б');
  assert.equal(formatBytes(2048), '2.0 КБ');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 МБ');
});

test('describeRunStatus maps GitHub status and conclusion accurately', () => {
  assert.deepEqual(describeRunStatus('in_progress', null), { label: 'Выполняется', tone: 'active' });
  assert.deepEqual(describeRunStatus('completed', 'success'), { label: 'Успешно', tone: 'success' });
  assert.deepEqual(describeRunStatus('completed', 'failure'), { label: 'Ошибка', tone: 'danger' });
});

test('parseProcessedStateJson sorts newest first and extracts YouTube quota', () => {
  const parsed = parseProcessedStateJson({
    processed_videos: {
      old1: { title: 'Старое', status: 'done', clips_count: 3, processed_at: '2026-12-10T10:00:00Z' },
      new1: { title: 'Новое', status: 'skipped_too_long', clips_count: 0, processed_at: '2026-12-11T10:00:00Z' },
    },
    youtube_daily_uploads: { '2026-12-11': 4 },
  });

  assert.equal(parsed.videos[0].id, 'new1');
  assert.equal(parsed.videos[1].id, 'old1');
  assert.equal(parsed.youtubeDailyUploads['2026-12-11'], 4);

  const onlyDone = filterProcessedVideos(parsed.videos, '', 'done');
  assert.equal(onlyDone.length, 1);
  assert.equal(onlyDone[0].id, 'old1');
});

test('estimateGitHubRunProgress computes elapsed and remaining estimates with and without history', () => {
  const start = '2026-12-11T09:00:00Z';
  const now = Date.parse('2026-12-11T09:05:00Z');
  const jobs = [
    {
      steps: [
        { number: 1, name: 'Checkout repository', status: 'completed', conclusion: 'success' },
        { number: 8, name: 'Run modular viral clipper pipeline', status: 'in_progress', conclusion: null },
        { number: 9, name: 'Persist processed.json state', status: 'queued', conclusion: null },
        { number: 10, name: 'Upload TikTok & Instagram clips artifact', status: 'queued', conclusion: null },
      ],
    },
  ];

  const withHistory = estimateGitHubRunProgress(
    { status: 'in_progress', created_at: start, run_started_at: start },
    jobs,
    [
      {
        status: 'completed',
        conclusion: 'success',
        created_at: '2026-12-10T09:00:00Z',
        run_started_at: '2026-12-10T09:00:00Z',
        updated_at: '2026-12-10T09:15:00Z',
      },
    ],
    now,
  );
  assert.equal(withHistory.active, true);
  assert.equal(withHistory.elapsedText, '5 м 0 с');
  assert.equal(withHistory.remainingText, '~10 м 0 с');
  assert.equal(withHistory.progressPct, 33);

  const withoutHistory = estimateGitHubRunProgress(
    { status: 'in_progress', created_at: start, run_started_at: start },
    jobs,
    [],
    now,
  );
  assert.equal(withoutHistory.remainingText, '~8–30 м');
});

test('estimateLocalRunProgress parses video duration and pipeline stage from logs', () => {
  const start = '2026-12-11T09:00:00Z';
  const now = Date.parse('2026-12-11T09:02:00Z');
  const est = estimateLocalRunProgress(
    {
      running: true,
      activeMode: 'pipeline',
      startedAt: start,
      logs: [
        'Скачивание нового видео: Тест (abc123, 1000.0 сек)',
        'Загрузка модели faster-whisper (small, cpu/int8)...',
      ],
    },
    now,
  );
  assert.equal(est.active, true);
  assert.equal(est.elapsedText, '2 м 0 с');
  assert.equal(est.stageLabel, 'Распознавание речи (Whisper)');
  assert.equal(est.remainingText, '~8 м 20 с');
});

