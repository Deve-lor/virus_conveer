import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeRunStatus,
  filterProcessedVideos,
  formatBytes,
  formatDurationSec,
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

test('formatDurationSec formats seconds and minutes cleanly', () => {
  assert.equal(formatDurationSec('2026-12-11T09:00:00Z', '2026-12-11T09:00:45Z'), '45 с');
  assert.equal(formatDurationSec('2026-12-11T09:00:00Z', '2026-12-11T09:02:15Z'), '2 м 15 с');
  assert.equal(formatDurationSec(null, null), '—');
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
