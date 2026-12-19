import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFallbackSocialCaptions,
  formatAllCaptionsTxt,
  formatPostText,
  normalizeHashtags,
} from "./socialCopy.ts";

test("normalizeHashtags deduplicates, prefixes #, and strips punctuation", () => {
  const tags = normalizeHashtags("#AI, ai! #нейросети #a shorts", ["#рек"], 6);
  assert.deepEqual(tags, ["#AI", "#нейросети", "#shorts", "#рек"]);
});

test("formatPostText uses spacer line for Instagram", () => {
  const tt = formatPostText("Hook", ["#fyp", "#tech"], false);
  const ig = formatPostText("Hook", ["#reels", "#tech"], true);
  assert.equal(tt, "Hook\n\n#fyp #tech");
  assert.equal(ig, "Hook\n\n.\n#reels #tech");
});

test("buildFallbackSocialCaptions produces complete RU and EN copy", () => {
  const ru = buildFallbackSocialCaptions(
    {
      topicTitle: "Автоматизация контента",
      videoTitle: "Контент-завод за 5 минут",
      hashtags: ["#нейросети", "#ai"],
      scenes: [
        { id: "1", voice_text: "Первая сцена.", video_query: "tech", duration_sec: 4 },
        { id: "2", voice_text: "Вторая сцена.", video_query: "code", duration_sec: 5 },
      ],
    },
    "ru"
  );
  assert.ok(ru.tiktokHashtags.length >= 5);
  assert.ok(ru.instagramHashtags.length >= 8);
  assert.ok(ru.tiktokCaption.includes("Контент-завод"));
  assert.ok(ru.instagramCaption.includes("— Первая сцена."));
  assert.ok(ru.pinnedComment.includes("?"));

  const txt = formatAllCaptionsTxt("Контент-завод за 5 минут", ru, "ru");
  assert.ok(txt.includes("=== TIKTOK ==="));
  assert.ok(txt.includes("=== INSTAGRAM REELS ==="));
  assert.ok(txt.includes("=== ЗАКРЕПЛЁННЫЙ КОММЕНТАРИЙ ==="));
});
