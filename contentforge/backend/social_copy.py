"""Pure helpers for generating and normalizing TikTok & Instagram Reels post copy."""

from __future__ import annotations

import hashlib
import re
from typing import Any, Dict, Iterable, List, Sequence

DEFAULT_TIKTOK_TAGS = {
    "ru": ["#рек", "#рекомендации", "#тикток", "#технологии", "#ai", "#тренды"],
    "en": ["#fyp", "#viral", "#tiktok", "#tech", "#ai", "#trending"],
}

DEFAULT_INSTAGRAM_TAGS = {
    "ru": [
        "#reels",
        "#рилс",
        "#инстаграм",
        "#технологии",
        "#нейросети",
        "#ai",
        "#тренды",
        "#полезно",
        "#контент",
        "#идеи",
    ],
    "en": [
        "#reels",
        "#instagramreels",
        "#tech",
        "#ai",
        "#artificialintelligence",
        "#trending",
        "#tips",
        "#contentcreator",
        "#innovation",
        "#explore",
    ],
}

RU_HOOKS = [
    "🔥 Об этом сейчас говорят почти все — {topic}",
    "⚡ Короткий разбор за 30 секунд: {topic}",
    "👀 Мало кто замечает эту деталь: {topic}",
    "🚀 Сохраняй, пока не потерял: {topic}",
]

EN_HOOKS = [
    "🔥 Everyone is talking about this right now: {topic}",
    "⚡ 30-second breakdown: {topic}",
    "👀 Almost nobody notices this detail: {topic}",
    "🚀 Save this before you scroll past: {topic}",
]

RU_TIKTOK_CTAS = [
    "А ты уже пробовал это? Напиши в комментах 👇",
    "Согласен или спорно? Делись мнением ниже 💬",
    "Сохраняй, чтобы не потерять, и скинь другу 🔁",
    "Напиши «+», если нужен разбор подробнее ✨",
]

EN_TIKTOK_CTAS = [
    "Would you try this? Drop a comment below 👇",
    "Agree or disagree? Let's talk in the comments 💬",
    "Save this for later and send it to a friend 🔁",
    "Comment '+' if you want a deeper breakdown ✨",
]

RU_IG_CTAS = [
    "💾 Сохрани пост, чтобы вернуться к идее позже, и отправь тому, кому это сейчас актуально.\nА как ты относишься к этой теме? Напиши в комментариях 👇",
    "🔖 Забери в закладки и поделись с коллегой или другом.\nЧто думаешь по этому поводу? Обсудим в комментах 👇",
]

EN_IG_CTAS = [
    "💾 Save this post for later and share it with someone who needs to see it.\nWhat's your take? Drop it in the comments 👇",
    "🔖 Bookmark this breakdown and send it to a friend.\nCurious to hear your thoughts below 👇",
]

RU_PINNED = [
    "Вопрос для своих: с какой стороны ты смотришь на «{short}» — это реальная польза или просто хайп? 👇",
    "Кто уже тестировал что-то похожее по теме «{short}»? Поделитесь опытом в ответах! 🙌",
]

EN_PINNED = [
    "Honest question: with \"{short}\", is this real long-term value or just hype? 👇",
    "Has anyone tried something like \"{short}\" yet? Share your experience below! 🙌",
]

STOP_WORDS = {
    "как", "что", "это", "для", "или", "при", "без", "под", "над", "про",
    "уже", "еще", "ещё", "его", "она", "они", "так", "все", "всё", "там",
    "the", "and", "for", "with", "that", "this", "from", "your", "about",
    "into", "how", "why", "what", "when", "are", "was", "will", "not",
}


def _pick(options: Sequence[str], seed: str) -> str:
    digest = hashlib.sha256(seed.encode("utf-8", errors="ignore")).digest()
    return options[digest[0] % len(options)]


def _short_label(text: str, max_len: int = 48) -> str:
    clean = " ".join((text or "").split())
    if len(clean) <= max_len:
        return clean
    return clean[: max_len - 3].rstrip(" ,.;:-") + "..."


def _derive_cover_text(title: str, language: str) -> str:
    words = [w.strip("«»\"'.,!?;:()[]") for w in (title or "").split()]
    words = [w for w in words if w]
    if not words:
        return "ГЛАВНОЕ СЕГОДНЯ" if language == "ru" else "WHAT MATTERS NOW"
    short = " ".join(words[:4])
    if len(short) > 34:
        short = " ".join(words[:3])
    return short.upper()


def _tag_from_phrase(phrase: str) -> str:
    cleaned = re.sub(r"[^0-9A-Za-zА-Яа-яЁё_]+", "", (phrase or "").lower())
    if len(cleaned) < 2:
        return ""
    return f"#{cleaned[:28]}"


def _extract_keyword_tags(text: str, limit: int = 3) -> List[str]:
    tokens = re.findall(r"[0-9A-Za-zА-Яа-яЁё]{4,}", (text or "").lower())
    result: List[str] = []
    seen = set()
    for token in tokens:
        if token in STOP_WORDS or token.isdigit() or token in seen:
            continue
        seen.add(token)
        result.append(f"#{token[:24]}")
        if len(result) >= limit:
            break
    return result


def normalize_hashtags(
    raw_tags: Any,
    fallback: Iterable[str] = (),
    max_count: int = 12,
) -> List[str]:
    """Return deduplicated hashtags formatted as `#word`."""
    candidates: List[str] = []
    if isinstance(raw_tags, str):
        parts = re.split(r"[\s,;]+", raw_tags)
        candidates.extend(parts)
    elif isinstance(raw_tags, (list, tuple, set)):
        for item in raw_tags:
            if isinstance(item, str):
                candidates.extend(re.split(r"[\s,;]+", item))

    candidates.extend(fallback)

    result: List[str] = []
    seen = set()
    for raw in candidates:
        cleaned = re.sub(r"[^0-9A-Za-zА-Яа-яЁё_]+", "", str(raw or "").lstrip("#"))
        if not cleaned or len(cleaned) < 2:
            continue
        key = cleaned.lower()
        if key in seen:
            continue
        seen.add(key)
        result.append(f"#{cleaned[:32]}")
        if len(result) >= max_count:
            break
    return result


def _strip_trailing_hashtags(text: str) -> str:
    """Keep caption body clean so hashtags can be edited/copied cleanly in one block."""
    lines = [line.rstrip() for line in (text or "").strip().splitlines()]
    while lines:
        last = lines[-1].strip()
        if not last:
            lines.pop()
            continue
        tokens = last.split()
        if tokens and all(tok.startswith("#") for tok in tokens):
            lines.pop()
            continue
        break
    return "\n".join(lines).strip()


def _scene_bullets(scenes: Sequence[Any], limit: int = 3) -> List[str]:
    bullets: List[str] = []
    for raw in scenes:
        if isinstance(raw, dict):
            text = str(raw.get("voice_text") or "").strip()
        else:
            text = str(getattr(raw, "voice_text", "") or "").strip()
        if not text:
            continue
        compact = " ".join(text.split())
        if len(compact) > 120:
            compact = compact[:117].rstrip(" ,.;:") + "..."
        if compact not in bullets:
            bullets.append(compact)
        if len(bullets) >= limit:
            break
    return bullets


def format_social_post(caption: str, hashtags: Sequence[str], instagram_spacing: bool = False) -> str:
    body = (caption or "").strip()
    tags_line = " ".join(t for t in hashtags if t).strip()
    if not tags_line:
        return body
    if not body:
        return tags_line
    sep = "\n\n.\n" if instagram_spacing else "\n\n"
    return f"{body}{sep}{tags_line}"


def build_offline_social_copy(
    topic: str,
    title: str,
    language: str = "ru",
    niche: str = "",
    scenes: Sequence[Any] = (),
    base_hashtags: Iterable[str] = (),
) -> Dict[str, Any]:
    """Generate ready-to-publish TikTok & Instagram Reels copy without an LLM."""
    lang = "en" if language == "en" else "ru"
    display_title = " ".join((title or topic or "").split())
    display_topic = " ".join((topic or display_title).split())
    short_title = _short_label(display_title, 48)
    seed = f"{lang}|{display_title}|{niche}"

    niche_tag = _tag_from_phrase(niche.split()[0] if niche.strip() else "")
    topic_tags = _extract_keyword_tags(f"{display_title} {display_topic}", limit=3)

    tt_seed_tags = [
        *list(base_hashtags),
        *topic_tags,
        *([niche_tag] if niche_tag else []),
        *DEFAULT_TIKTOK_TAGS[lang],
    ]
    ig_seed_tags = [
        *list(base_hashtags),
        *topic_tags,
        *([niche_tag] if niche_tag else []),
        *DEFAULT_INSTAGRAM_TAGS[lang],
    ]

    tiktok_hashtags = normalize_hashtags(tt_seed_tags, max_count=7)
    instagram_hashtags = normalize_hashtags(ig_seed_tags, max_count=12)

    bullets = _scene_bullets(scenes, limit=3)
    if lang == "ru":
        hook = _pick(RU_HOOKS, seed).format(topic=display_title)
        tt_body = bullets[1] if len(bullets) > 1 else (
            bullets[0] if bullets else f"Разбираем тему в нише «{niche or 'Технологии'}» без воды."
        )
        tt_cta = _pick(RU_TIKTOK_CTAS, seed)
        tiktok_caption = f"{hook}\n{tt_body}\n{tt_cta}"

        ig_lines = [hook, ""]
        if bullets:
            ig_lines.append("Коротко, что внутри ролика:")
            for b in bullets:
                ig_lines.append(f"— {b}")
        else:
            ig_lines.append(f"Собрали главное по теме «{display_title}» в одном коротком ролике.")
        ig_lines.append("")
        ig_lines.append(_pick(RU_IG_CTAS, seed))
        instagram_caption = "\n".join(ig_lines)

        pinned_comment = _pick(RU_PINNED, seed).format(short=short_title)
    else:
        hook = _pick(EN_HOOKS, seed).format(topic=display_title)
        tt_body = bullets[1] if len(bullets) > 1 else (
            bullets[0] if bullets else f"A quick, no-fluff take for {niche or 'tech'}."
        )
        tt_cta = _pick(EN_TIKTOK_CTAS, seed)
        tiktok_caption = f"{hook}\n{tt_body}\n{tt_cta}"

        ig_lines = [hook, ""]
        if bullets:
            ig_lines.append("What's inside this Reel:")
            for b in bullets:
                ig_lines.append(f"— {b}")
        else:
            ig_lines.append(f"Everything you need to know about \"{display_title}\" in 30 seconds.")
        ig_lines.append("")
        ig_lines.append(_pick(EN_IG_CTAS, seed))
        instagram_caption = "\n".join(ig_lines)

        pinned_comment = _pick(EN_PINNED, seed).format(short=short_title)

    cover_text = _derive_cover_text(display_title, lang)
    merged_hashtags = normalize_hashtags(
        [*list(base_hashtags), *tiktok_hashtags, *instagram_hashtags],
        max_count=10,
    )

    return {
        "tiktok_caption": tiktok_caption.strip(),
        "tiktok_hashtags": tiktok_hashtags,
        "tiktok_post": format_social_post(tiktok_caption, tiktok_hashtags, instagram_spacing=False),
        "instagram_caption": instagram_caption.strip(),
        "instagram_hashtags": instagram_hashtags,
        "instagram_post": format_social_post(instagram_caption, instagram_hashtags, instagram_spacing=True),
        "pinned_comment": pinned_comment.strip(),
        "cover_text": cover_text,
        "hashtags": merged_hashtags,
    }


def normalize_social_copy(
    script: Dict[str, Any],
    topic: str,
    language: str = "ru",
    niche: str = "",
) -> Dict[str, Any]:
    """Merge LLM social fields with deterministic fallbacks so nothing is ever missing."""
    data = script if isinstance(script, dict) else {}
    title = str(data.get("video_title") or topic or "").strip()
    scenes = data.get("scenes") if isinstance(data.get("scenes"), list) else []
    base_hashtags = normalize_hashtags(data.get("hashtags"), max_count=10)

    fallback = build_offline_social_copy(
        topic=topic,
        title=title,
        language=language,
        niche=niche,
        scenes=scenes,
        base_hashtags=base_hashtags,
    )

    raw_tt_caption = _strip_trailing_hashtags(str(data.get("tiktok_caption") or ""))
    raw_ig_caption = _strip_trailing_hashtags(str(data.get("instagram_caption") or ""))
    raw_pinned = str(data.get("pinned_comment") or "").strip()
    raw_cover = str(data.get("cover_text") or "").strip()

    tt_caption = raw_tt_caption if len(raw_tt_caption) >= 15 else fallback["tiktok_caption"]
    ig_caption = raw_ig_caption if len(raw_ig_caption) >= 25 else fallback["instagram_caption"]
    pinned = raw_pinned if len(raw_pinned) >= 8 else fallback["pinned_comment"]
    cover = raw_cover[:48] if raw_cover else fallback["cover_text"]

    # Extract any inline hashtags the LLM placed in the caption itself as hints
    inline_tt_tags = re.findall(r"#[0-9A-Za-zА-Яа-яЁё_]{2,}", str(data.get("tiktok_caption") or ""))
    inline_ig_tags = re.findall(r"#[0-9A-Za-zА-Яа-яЁё_]{2,}", str(data.get("instagram_caption") or ""))

    tt_tags = normalize_hashtags(
        data.get("tiktok_hashtags") or inline_tt_tags,
        fallback=fallback["tiktok_hashtags"],
        max_count=8,
    )
    ig_tags = normalize_hashtags(
        data.get("instagram_hashtags") or inline_ig_tags,
        fallback=fallback["instagram_hashtags"],
        max_count=12,
    )
    merged_tags = normalize_hashtags(
        [*base_hashtags, *tt_tags],
        fallback=fallback["hashtags"],
        max_count=10,
    )

    return {
        "tiktok_caption": tt_caption,
        "tiktok_hashtags": tt_tags,
        "tiktok_post": format_social_post(tt_caption, tt_tags, instagram_spacing=False),
        "instagram_caption": ig_caption,
        "instagram_hashtags": ig_tags,
        "instagram_post": format_social_post(ig_caption, ig_tags, instagram_spacing=True),
        "pinned_comment": pinned,
        "cover_text": cover,
        "hashtags": merged_tags,
    }


def format_captions_txt(title: str, topic: str, social: Dict[str, Any], language: str = "ru") -> str:
    """Build a clean copy-pasteable text file with TikTok & Instagram Reels descriptions."""
    if language == "en":
        sections = [
            f"TITLE: {title}",
            f"TOPIC: {topic}",
            f"COVER TEXT: {social.get('cover_text', '')}",
            "",
            "=== TIKTOK ===",
            str(social.get("tiktok_post") or "").strip(),
            "",
            "=== INSTAGRAM REELS ===",
            str(social.get("instagram_post") or "").strip(),
            "",
            "=== PINNED COMMENT ===",
            str(social.get("pinned_comment") or "").strip(),
            "",
        ]
    else:
        sections = [
            f"ЗАГОЛОВОК: {title}",
            f"ТЕМА: {topic}",
            f"ТЕКСТ НА ОБЛОЖКУ: {social.get('cover_text', '')}",
            "",
            "=== TIKTOK ===",
            str(social.get("tiktok_post") or "").strip(),
            "",
            "=== INSTAGRAM REELS ===",
            str(social.get("instagram_post") or "").strip(),
            "",
            "=== ЗАКРЕПЛЁННЫЙ КОММЕНТАРИЙ ===",
            str(social.get("pinned_comment") or "").strip(),
            "",
        ]
    return "\n".join(sections)
