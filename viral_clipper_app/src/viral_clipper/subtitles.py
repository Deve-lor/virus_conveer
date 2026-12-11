"""Генерация .ass субтитров в стиле TikTok из word-level таймингов."""

from __future__ import annotations

from pathlib import Path

from .models import WordTiming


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


HIGHLIGHT_COLORS: dict[str, str] = {
    "gold": "&H0000D7FF&",
    "green": "&H0080DE4A&",
    "cyan": "&H00EED322&",
    "white": "&H00FFFFFF&",
}


def generate_ass_subtitles(
    words: list[WordTiming],
    clip_start: float,
    clip_end: float,
    output_ass_path: Path,
    *,
    words_per_chunk: int = 3,
    font_name: str = "DejaVu Sans",
    font_size: int = 68,
    highlight_color: str = "gold",
) -> Path:
    """Создаёт ASS-файл с крупными жирными субтитрами в нижней трети экрана 1080x1920.

    Args:
        words: Список word-level таймингов по всему видео.
        clip_start: Начало клипа в секундах.
        clip_end: Конец клипа в секундах.
        output_ass_path: Путь сохранения `.ass` файла.
        words_per_chunk: Количество слов в одной группе на экране.
        font_name: Имя шрифта (по умолчанию `DejaVu Sans`, доступный в Linux CI).
        font_size: Размер шрифта для `PlayResY=1920`.
        highlight_color: Цвет подсветки активного слова (`gold`, `green`, `cyan`, `white`).

    Returns:
        Путь к созданному `.ass` файлу.
    """
    ass_highlight = HIGHLIGHT_COLORS.get(highlight_color, HIGHLIGHT_COLORS["gold"])
    header = (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        "PlayResX: 1080\n"
        "PlayResY: 1920\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, "
        "BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, "
        "BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,{font_name},{font_size},&H00FFFFFF,{ass_highlight},&H00000000,&H80000000,"
        "-1,0,0,0,100,100,0,0,1,6,2,2,60,60,380,1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )

    clip_words: list[WordTiming] = []
    for w in words:
        if w.end <= clip_start or w.start >= clip_end:
            continue
        rel_start = max(0.0, w.start - clip_start)
        rel_end = min(clip_end - clip_start, w.end - clip_start)
        if rel_end <= rel_start:
            rel_end = rel_start + 0.12
        clip_words.append(WordTiming(word=w.word, start=rel_start, end=rel_end))

    events: list[str] = []
    for i in range(0, len(clip_words), words_per_chunk):
        chunk = clip_words[i : i + words_per_chunk]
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
                    parts.append("{" + r"\c" + ass_highlight + "}" + token + r"{\c&H00FFFFFF&}")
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
