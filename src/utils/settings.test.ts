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
    cropPosition: 'top',
    enableSubtitles: false,
    publishYoutube: false,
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
  assert.equal(sanitized.cropPosition, 'top');
  assert.equal(sanitized.enableSubtitles, false);
  assert.equal(sanitized.publishYoutube, false);
});

test('summarizeClipperSettings formats concise Russian overview string', () => {
  const summary = summarizeClipperSettings({
    ...DEFAULT_CLIPPER_SETTINGS,
    selectionMode: 'even',
    enableSubtitles: false,
    publishTelegram: false,
    publishVk: false,
    publishYoutube: false,
  });
  assert.match(summary, /равномерно/);
  assert.match(summary, /без субтитров/);
  assert.match(summary, /только артефакты/);
});
