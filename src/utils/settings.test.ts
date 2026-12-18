import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CLIPPER_SETTINGS,
  sanitizeClipperSettings,
  summarizeClipperSettings,
} from './settings.ts';

test('sanitizeClipperSettings clamps out-of-range bounds and preserves valid invariants', () => {
  const sanitized = sanitizeClipperSettings({
    ytSourceUrl: '  https://www.youtube.com/@TheBrainDit  ',
    minVideoDurationMin: 20,
    maxVideoDurationMin: 10, // меньше минимума — должно подтянуться выше минимума
    maxClips: 99,
    minClipSec: 45,
    maxClipSec: 40, // меньше minClipSec — должно скорректироваться
    fallbackClipSec: 120,
    wordsPerChunk: 0,
    subtitleFontSize: 200,
    subtitleHighlightColor: 'invalid-color',
    framingMode: 'face_track',
    cropPosition: 'top',
    uniqualizeMode: 'medium',
    aiProvider: 'gemini',
    transcriptionBackend: 'groq',
    ytSearchSort: 'views_recent',
    ytSearchDays: 999,
    ytMinViews: -50,
    enableSubtitles: false,
    publishYoutube: false,
    skipSponsors: false,
    enableHookBanner: true,
    dynamicZoom: true,
    trimDeadAir: false,
  });

  assert.equal(sanitized.ytSourceUrl, 'https://www.youtube.com/@TheBrainDit');
  assert.ok(sanitized.maxVideoDurationMin > sanitized.minVideoDurationMin);
  assert.equal(sanitized.maxClips, 10);
  assert.equal(sanitized.minClipSec, 45);
  assert.ok(sanitized.maxClipSec >= sanitized.minClipSec + 3);
  assert.ok(sanitized.fallbackClipSec <= sanitized.maxClipSec);
  assert.equal(sanitized.wordsPerChunk, 1);
  assert.equal(sanitized.subtitleFontSize, 96);
  assert.equal(sanitized.subtitleHighlightColor, DEFAULT_CLIPPER_SETTINGS.subtitleHighlightColor);
  assert.equal(sanitized.framingMode, 'face_track');
  assert.equal(sanitized.cropPosition, 'top');
  assert.equal(sanitized.uniqualizeMode, 'medium');
  assert.equal(sanitized.aiProvider, 'gemini');
  assert.equal(sanitized.transcriptionBackend, 'groq');
  assert.equal(sanitized.ytSearchSort, 'views_recent');
  assert.equal(sanitized.ytSearchDays, 365);
  assert.equal(sanitized.ytMinViews, 0);
  assert.equal(sanitized.enableSubtitles, false);
  assert.equal(sanitized.publishYoutube, false);
  assert.equal(sanitized.skipSponsors, false);
  assert.equal(sanitized.enableHookBanner, true);
  assert.equal(sanitized.dynamicZoom, true);
  assert.equal(sanitized.trimDeadAir, false);
});

test('summarizeClipperSettings formats concise Russian overview string', () => {
  const summary = summarizeClipperSettings({
    ...DEFAULT_CLIPPER_SETTINGS,
    selectionMode: 'even',
    framingMode: 'face_track',
    uniqualizeMode: 'medium',
    enableSubtitles: false,
    publishTelegram: false,
    publishVk: false,
    publishYoutube: false,
    skipSponsors: true,
    trimDeadAir: true,
    dynamicZoom: true,
    enableHookBanner: true,
  });
  assert.match(summary, /равномерно/);
  assert.match(summary, /трекинг лица/);
  assert.match(summary, /уникал\. средн\./);
  assert.match(summary, /анти-реклама/);
  assert.match(summary, /без пауз/);
  assert.match(summary, /динамичный зум/);
  assert.match(summary, /хук-баннер/);
  assert.match(summary, /только артефакты/);
});
