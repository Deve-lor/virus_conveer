"""Генерация .ass субтитров и хук-баннера в стиле топовых YouTube Shorts / TikTok."""

from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path

from .models import WordTiming

SENTENCE_BREAK_RE = re.compile(r"[.!?…]+[\"»”\)\]]*$")
CLAUSE_BREAK_RE = re.compile(r"[,;:—–]$")

HIGHLIGHT_COLORS: dict[str, str] = {
    "gold": "&H0000D7FF&",
    "green": "&H0080DE4A&",
    "cyan": "&H00EED322&",
    "white": "&H00FFFFFF&",
}

_FONT_CACHE: str | None = None


def resolve_default_font() -> str:
    """Подбирает аккуратный жирный шрифт с поддержкой кириллицы, доступный в системе."""
    global _FONT_CACHE
    if _FONT_CACHE is not None:
        return _FONT_CACHE

    preferred = ("Montserrat", "Liberation Sans", "DejaVu Sans")
    if shutil.which("fc-list"):
        try:
            out = subprocess.check_output(
                ["fc-list", ":lang=ru", "family"],
                text=True,
                timeout=3,
                stderr=subprocess.DEVNULL,
            )
            installed = {line.strip().split(",")[0] for line in out.splitlines() if line.strip()}
            for name in preferred:
                if name in installed:
                    _FONT_CACHE = name
                    return name
        except Exception:
            pass

    _FONT_CACHE = "DejaVu Sans"
    return _FONT_CACHE


def format_ass_time(seconds: float) -> str:
    """Форматирует секунды (float) в таймкод формата ASS `H:MM:SS.cc`."""
    sec = max(0.0, float(seconds))
    hours = int(sec // 3600)
    minutes = int((sec % 3600) // 60)
    secs = int(sec % 60)
    centisecs = int(round((sec - int(sec)) * 100))
    if centisecs >= 100:
        secs += 1
        centisecs -= 100
    return f"{hours}:{minutes:02d}:{secs:02d}.{centisecs:02d}"


def _escape_ass_text(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace("{", "\\{")
        .replace("}", "\\}")
    )


def _wrap_hook_lines(text: str, max_line_len: int = 22) -> str:
    words = text.upper().split()
    if not words:
        return ""
    lines: list[str] = []
    cur = words[0]
    for word in words[1:]:
        if len(cur) + 1 + len(word) <= max_line_len:
            cur = f"{cur} {word}"
        else:
            lines.append(cur)
            cur = word
    lines.append(cur)
    return r"\N".join(_escape_ass_text(line) for line in lines[:2])


def group_words_into_chunks(
    words: list[WordTiming],
    *,
    words_per_chunk: int = 3,
    pause_break_sec: float = 0.45,
) -> list[list[WordTiming]]:
    """Группирует слова в фразы с учётом пунктуации и естественных пауз, не смешивая разные предложения."""
    if not words:
        return []
    limit = max(1, int(words_per_chunk))
    chunks: list[list[WordTiming]] = []
    current: list[WordTiming] = []

    for idx, word in enumerate(words):
        if current:
            gap = word.start - current[-1].end
            if len(current) >= limit or gap >= pause_break_sec:
                chunks.append(current)
                current = []

        current.append(word)

        is_last = idx == len(words) - 1
        if is_last:
            chunks.append(current)
            break

        if SENTENCE_BREAK_RE.search(word.word):
            chunks.append(current)
            current = []
        elif len(current) >= max(2, limit - 1) and CLAUSE_BREAK_RE.search(word.word):
            chunks.append(current)
            current = []

    return chunks


def generate_ass_subtitles(
    words: list[WordTiming],
    clip_start: float,
    clip_end: float,
    output_ass_path: Path,
    *,
    words_per_chunk: int = 3,
    font_name: str | None = None,
    font_size: int = 68,
    highlight_color: str = "gold",
    hook_text: str = "",
    hook_duration_sec: float = 3.2,
    words_are_relative: bool = False,
) -> Path:
    """Создаёт ASS-файл с анимированными субтитрами в безопасной зоне и опциональным хук-баннером.

    Args:
        words: Список word-level таймингов по всему видео (или уже сдвинутых относительно 0.0).
        clip_start: Начало клипа в секундах.
        clip_end: Конец клипа в секундах.
        output_ass_path: Путь сохранения `.ass` файла.
        words_per_chunk: Максимум слов в одной фразе на экране.
        font_name: Имя шрифта (если `None`, выбирается лучший кириллический шрифт системы).
        font_size: Размер шрифта для `PlayResY=1920`.
        highlight_color: Цвет подсветки активного слова (`gold`, `green`, `cyan`, `white`).
        hook_text: Короткий заголовок-хук на первые секунды (например: «ОН СЛОМАЛ СЕРВЕР»).
        hook_duration_sec: Длительность показа хук-баннера в секундах.
        words_are_relative: True, если тайминги `words` уже пересчитаны под вырезанные паузы (0..duration).

    Returns:
        Путь к созданному `.ass` файлу.
    """
    resolved_font = font_name or resolve_default_font()
    ass_highlight = HIGHLIGHT_COLORS.get(highlight_color, HIGHLIGHT_COLORS["gold"])
    hook_size = max(50, min(68, int(round(font_size * 0.9))))

    header = (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        "PlayResX: 1080\n"
        "PlayResY: 1920\n"
        "WrapStyle: 2\n"
        "ScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
        "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, "
        "BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,{resolved_font},{font_size},&H00FFFFFF,{ass_highlight},&H00000000,&H90000000,"
        "-1,0,0,0,100,100,1,0,1,7,3,2,70,70,420,1\n"
        f"Style: Hook,{resolved_font},{hook_size},&H00000000,{ass_highlight},{ass_highlight},&H99000000,"
        "-1,0,0,0,100,100,1,0,3,16,0,8,70,70,255,1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )

    events: list[str] = []
    clean_hook = hook_text.strip()
    if clean_hook:
        wrapped_hook = _wrap_hook_lines(clean_hook)
        if wrapped_hook:
            hook_end = max(1.5, min(hook_duration_sec, max(1.5, clip_end - clip_start)))
            events.append(
                f"Dialogue: 2,0:00:00.00,{format_ass_time(hook_end)},"
                f"Hook,,0,0,0,,{{\\fad(120,280)\\fscx92\\fscy92\\t(0,120,\\fscx100\\fscy100)}}{wrapped_hook}\n"
            )

    clip_words: list[WordTiming] = []
    if words_are_relative:
        clip_words = list(words)
    else:
        for w in words:
            if w.end <= clip_start or w.start >= clip_end:
                continue
            rel_start = max(0.0, w.start - clip_start)
            rel_end = min(clip_end - clip_start, w.end - clip_start)
            if rel_end <= rel_start:
                rel_end = rel_start + 0.12
            clip_words.append(WordTiming(word=w.word, start=rel_start, end=rel_end))

    for chunk in group_words_into_chunks(clip_words, words_per_chunk=words_per_chunk):
        for active_idx, active_word in enumerate(chunk):
            line_start = active_word.start
            if active_idx + 1 < len(chunk):
                next_start = chunk[active_idx + 1].start
                line_end = next_start if (next_start - active_word.end) < 0.35 else active_word.end
            else:
                line_end = active_word.end

            if line_end <= line_start:
                line_end = line_start + 0.15

            parts: list[str] = []
            for j, item in enumerate(chunk):
                token = _escape_ass_text(item.word.upper())
                if j == active_idx:
                    # Лёгкий pop-акцент только на текущем слове (сброс \rDefault защищает соседние слова)
                    parts.append(
                        r"{\fscx112\fscy112\t(0,85,\fscx100\fscy100)}"
                        "{" + r"\c" + ass_highlight + "}" + token + r"{\c&H00FFFFFF&}{\rDefault}"
                    )
                else:
                    parts.append(token)

            dialogue_text = " ".join(parts)
            events.append(
                f"Dialogue: 0,{format_ass_time(line_start)},{format_ass_time(line_end)},"
                f"Default,,0,0,0,,{dialogue_text}\n"
            )

    output_ass_path.parent.mkdir(parents=True, exist_ok=True)
    output_ass_path.write_text(header + "".join(events), encoding="utf-8")
    return output_ass_path
