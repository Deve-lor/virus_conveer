import { SocialCaptions, TikTokProject } from "../types";

export function normalizeHashtags(
  raw: string[] | string | undefined,
  fallback: string[] = [],
  maxCount = 12
): string[] {
  const parts: string[] = [];
  if (typeof raw === "string") {
    parts.push(...raw.split(/[\s,;]+/));
  } else if (Array.isArray(raw)) {
    raw.forEach((item) => {
      if (typeof item === "string") parts.push(...item.split(/[\s,;]+/));
    });
  }
  parts.push(...fallback);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of parts) {
    const cleaned = String(item || "")
      .replace(/^#+/, "")
      .replace(/[^0-9A-Za-zА-Яа-яЁё_]+/g, "");
    if (cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`#${cleaned.slice(0, 32)}`);
    if (out.length >= maxCount) break;
  }
  return out;
}

export function formatPostText(
  caption: string,
  hashtags: string[],
  instagramSpacing = false
): string {
  const body = (caption || "").trim();
  const tagsLine = normalizeHashtags(hashtags, [], 15).join(" ");
  if (!tagsLine) return body;
  if (!body) return tagsLine;
  return `${body}${instagramSpacing ? "\n\n.\n" : "\n\n"}${tagsLine}`;
}

export function buildFallbackSocialCaptions(
  project: Pick<TikTokProject, "topicTitle" | "videoTitle" | "hashtags" | "scenes">,
  language: "ru" | "en" = "ru"
): SocialCaptions {
  const title = (project.videoTitle || project.topicTitle || "").trim();
  const bullets = (project.scenes || [])
    .map((s) => s.voice_text.trim())
    .filter(Boolean)
    .slice(0, 3);
  const words = title
    .split(/\s+/)
    .map((w) => w.replace(/[«»"'.,!?;:()[\]]/g, ""))
    .filter(Boolean);
  const coverText = (words.slice(0, 4).join(" ") || title).toUpperCase().slice(0, 38);

  if (language === "en") {
    const ttTags = normalizeHashtags(
      project.hashtags,
      ["#fyp", "#viral", "#tech", "#ai", "#shorts"],
      7
    );
    const igTags = normalizeHashtags(
      project.hashtags,
      ["#reels", "#instagramreels", "#tech", "#ai", "#tips", "#trending", "#contentcreator", "#explore"],
      12
    );
    const ttBody =
      bullets[1] || bullets[0] || "A quick 30-second breakdown worth saving.";
    const tiktokCaption = `🔥 ${title}\n${ttBody}\nWould you try this? Drop a comment below 👇`;
    const instagramCaption = [
      `🔥 ${title}`,
      "",
      ...(bullets.length > 0
        ? ["What's inside this Reel:", ...bullets.map((b) => `— ${b}`)]
        : ["Everything you need to know in 30 seconds."]),
      "",
      "💾 Save this post and share it with a friend.\nWhat's your take? Let's talk below 👇",
    ].join("\n");
    const pinnedComment = `Honest question: with "${title.slice(0, 48)}", is this real value or just hype? 👇`;
    return {
      tiktokCaption,
      tiktokHashtags: ttTags,
      instagramCaption,
      instagramHashtags: igTags,
      pinnedComment,
      coverText,
    };
  }

  const ttTags = normalizeHashtags(
    project.hashtags,
    ["#рек", "#рекомендации", "#нейросети", "#технологии", "#ai"],
    7
  );
  const igTags = normalizeHashtags(
    project.hashtags,
    ["#reels", "#рилс", "#нейросети", "#технологии", "#тренды", "#полезно", "#контент", "#идеи"],
    12
  );
  const ttBody =
    bullets[1] || bullets[0] || "Короткий разбор без воды — сохраняй, чтобы не потерять.";
  const tiktokCaption = `🔥 ${title}\n${ttBody}\nА ты бы попробовал? Напиши в комментах 👇`;
  const instagramCaption = [
    `🔥 ${title}`,
    "",
    ...(bullets.length > 0
      ? ["Коротко, что внутри ролика:", ...bullets.map((b) => `— ${b}`)]
      : ["Собрали главное по теме в одном коротком ролике."]),
    "",
    "💾 Сохрани пост, чтобы не потерять, и отправь другу.\nКак думаешь, сработает? Пиши ниже 👇",
  ].join("\n");
  const pinnedComment = `Вопрос для своих: «${title.slice(0, 48)}» — это реальная польза или просто хайп? 👇`;

  return {
    tiktokCaption,
    tiktokHashtags: ttTags,
    instagramCaption,
    instagramHashtags: igTags,
    pinnedComment,
    coverText,
  };
}

export function formatAllCaptionsTxt(
  title: string,
  social: SocialCaptions,
  language: "ru" | "en" = "ru"
): string {
  const ttPost = formatPostText(social.tiktokCaption, social.tiktokHashtags, false);
  const igPost = formatPostText(social.instagramCaption, social.instagramHashtags, true);
  if (language === "en") {
    return [
      `TITLE: ${title}`,
      `COVER TEXT: ${social.coverText}`,
      "",
      "=== TIKTOK ===",
      ttPost,
      "",
      "=== INSTAGRAM REELS ===",
      igPost,
      "",
      "=== PINNED COMMENT ===",
      social.pinnedComment.trim(),
    ].join("\n");
  }
  return [
    `ЗАГОЛОВОК: ${title}`,
    `ТЕКСТ НА ОБЛОЖКУ: ${social.coverText}`,
    "",
    "=== TIKTOK ===",
    ttPost,
    "",
    "=== INSTAGRAM REELS ===",
    igPost,
    "",
    "=== ЗАКРЕПЛЁННЫЙ КОММЕНТАРИЙ ===",
    social.pinnedComment.trim(),
  ].join("\n");
}
