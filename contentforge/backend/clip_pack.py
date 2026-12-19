"""Safe ZIP clip-pack extraction, metadata resolution, and 9:16 FFmpeg processing."""

from __future__ import annotations

import json
import re
import shutil
import stat
import subprocess
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    from backend.media_assets import build_audio_mix_filter
except ImportError:
    from media_assets import build_audio_mix_filter

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v"}
AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".ogg", ".flac"}
META_EXTS = {".txt", ".json"}

MAX_ZIP_FILES = 60
MAX_SINGLE_FILE_BYTES = 600 * 1024 * 1024  # 600 MB per file
MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024   # 2 GB extracted limit
CHUNK_SIZE = 1024 * 1024                   # 1 MB stream copy chunks


@dataclass
class PackInventory:
    videos: List[Path] = field(default_factory=list)
    music_files: List[Path] = field(default_factory=list)
    sidecar_texts: Dict[str, str] = field(default_factory=dict)
    metadata: Dict[str, Any] = field(default_factory=dict)
    skipped: List[str] = field(default_factory=list)


def _natural_key(path: Path) -> List[Any]:
    parts = re.split(r"(\d+)", path.name.lower())
    return [int(p) if p.isdigit() else p for p in parts]


def _is_safe_member_name(name: str) -> bool:
    if not name or name.startswith("/") or name.startswith("\\"):
        return False
    # Block Windows drive letters like C:\foo
    if re.match(r"^[A-Za-z]:", name):
        return False
    normalized = name.replace("\\", "/")
    parts = [p for p in normalized.split("/") if p]
    if not parts:
        return False
    if any(p == ".." or p == "." for p in parts):
        return False
    if "__MACOSX" in parts or parts[-1].startswith("."):
        return False
    return True


def _is_symlink(info: zipfile.ZipInfo) -> bool:
    mode = info.external_attr >> 16
    return stat.S_ISLNK(mode)


def safe_extract_zip(zip_path: Path, dest_dir: Path) -> PackInventory:
    """Safely extract allowed media & metadata files from a user ZIP archive.

    Guards against Zip Slip (path traversal), symlinks, encrypted members,
    oversized files, zip bombs (streaming byte cap), and macOS metadata junk.
    """
    if not zip_path.exists() or not zipfile.is_zipfile(zip_path):
        raise ValueError("Файл не является корректным ZIP-архивом")

    dest_root = dest_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)

    inventory = PackInventory()
    extracted_count = 0
    total_bytes = 0

    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            raw_name = info.filename
            if not _is_safe_member_name(raw_name):
                inventory.skipped.append(raw_name)
                continue
            if _is_symlink(info) or (info.flag_bits & 0x1):
                inventory.skipped.append(raw_name)
                continue

            ext = Path(raw_name).suffix.lower()
            if ext not in VIDEO_EXTS and ext not in AUDIO_EXTS and ext not in META_EXTS:
                inventory.skipped.append(raw_name)
                continue

            extracted_count += 1
            if extracted_count > MAX_ZIP_FILES:
                raise ValueError(f"В архиве слишком много файлов (максимум {MAX_ZIP_FILES})")

            rel_parts = [p for p in raw_name.replace("\\", "/").split("/") if p]
            target_path = (dest_root / Path(*rel_parts)).resolve()
            if dest_root not in target_path.parents:
                inventory.skipped.append(raw_name)
                continue

            target_path.parent.mkdir(parents=True, exist_ok=True)
            file_bytes = 0
            try:
                with zf.open(info, "r") as src, open(target_path, "wb") as dst:
                    while True:
                        chunk = src.read(CHUNK_SIZE)
                        if not chunk:
                            break
                        file_bytes += len(chunk)
                        total_bytes += len(chunk)
                        if file_bytes > MAX_SINGLE_FILE_BYTES:
                            raise ValueError(f"Файл «{rel_parts[-1]}» превышает лимит 600 МБ")
                        if total_bytes > MAX_TOTAL_BYTES:
                            raise ValueError("Суммарный размер распакованных файлов превышает 2 ГБ")
                        dst.write(chunk)
            except Exception:
                target_path.unlink(missing_ok=True)
                raise

            if ext in VIDEO_EXTS:
                inventory.videos.append(target_path)
            elif ext in AUDIO_EXTS:
                inventory.music_files.append(target_path)
            elif ext == ".txt":
                text = target_path.read_text(encoding="utf-8", errors="ignore").strip()
                if text:
                    inventory.sidecar_texts[target_path.stem.lower()] = text[:4000]
            elif ext == ".json" and target_path.name.lower() in ("pack.json", "topics.json", "manifest.json"):
                try:
                    parsed = json.loads(target_path.read_text(encoding="utf-8"))
                    if isinstance(parsed, dict):
                        inventory.metadata.update(parsed)
                except Exception:
                    pass

    inventory.videos.sort(key=_natural_key)
    inventory.music_files.sort(key=_natural_key)
    return inventory


def prettify_clip_title(stem: str) -> str:
    """Turn filenames like '01_how-ai_agents-work' into readable topic titles."""
    cleaned = re.sub(r"^\d+[\s._-]+", "", (stem or "").strip())
    cleaned = re.sub(r"[_\-]+", " ", cleaned)
    cleaned = " ".join(cleaned.split())
    if not cleaned:
        return "Готовый клип"
    return cleaned[0].upper() + cleaned[1:]


def resolve_clip_meta(
    video_path: Path,
    inventory: PackInventory,
    default_niche: str,
    default_language: str,
) -> Dict[str, Any]:
    """Find title/topic/context/captions for a clip inside the extracted ZIP pack."""
    stem_key = video_path.stem.lower()
    name_key = video_path.name.lower()
    entry: Dict[str, Any] = {}

    clips_meta = inventory.metadata.get("clips") or inventory.metadata.get("items") or {}
    if isinstance(clips_meta, dict):
        candidate = clips_meta.get(video_path.name) or clips_meta.get(video_path.stem) or clips_meta.get(name_key) or clips_meta.get(stem_key)
        if isinstance(candidate, dict):
            entry = candidate
    elif isinstance(clips_meta, list):
        for item in clips_meta:
            if not isinstance(item, dict):
                continue
            ref = str(item.get("file") or item.get("filename") or item.get("id") or "").lower()
            if ref and (ref.endswith(name_key) or Path(ref).stem == stem_key):
                entry = item
                break

    sidecar = inventory.sidecar_texts.get(stem_key, "")
    sidecar_lines = [line.strip() for line in sidecar.splitlines() if line.strip()]
    default_title = prettify_clip_title(video_path.stem)

    title = str(
        entry.get("title")
        or entry.get("video_title")
        or (sidecar_lines[0] if sidecar_lines else "")
        or default_title
    ).strip()
    topic = str(entry.get("topic") or title).strip()
    context = str(
        entry.get("context")
        or ("\n".join(sidecar_lines[1:6]) if len(sidecar_lines) > 1 else "")
    ).strip()
    niche = str(entry.get("niche") or inventory.metadata.get("niche") or default_niche).strip()
    language = str(entry.get("language") or inventory.metadata.get("language") or default_language).strip().lower()
    language = "en" if language == "en" else "ru"

    return {
        "title": title,
        "topic": topic,
        "context": context,
        "niche": niche,
        "language": language,
        "entry": entry,
    }


def probe_media(media_path: Path) -> Tuple[int, int, float, bool]:
    """Return (width, height, duration_sec, has_audio) via ffprobe."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_streams",
        "-show_format",
        str(media_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    width, height, duration, has_audio = 1080, 1920, 10.0, False
    try:
        data = json.loads(res.stdout or "{}")
        streams = data.get("streams") or []
        for s in streams:
            codec_type = s.get("codec_type")
            if codec_type == "video":
                width = int(s.get("width") or width)
                height = int(s.get("height") or height)
            elif codec_type == "audio":
                has_audio = True
        fmt = data.get("format") or {}
        if fmt.get("duration"):
            duration = max(1.0, float(fmt["duration"]))
    except Exception:
        pass
    return width, height, duration, has_audio


def process_clip_to_vertical(
    src_path: Path,
    dst_path: Path,
    music_path: Optional[Path] = None,
    music_volume: float = 0.10,
) -> float:
    """Normalize any clip to steady 1080x1920 30fps MP4 with quiet background music."""
    width, height, duration, has_audio = probe_media(src_path)
    dst_path.parent.mkdir(parents=True, exist_ok=True)

    is_landscape = width > int(height * 1.05)
    if is_landscape:
        video_filter = (
            "[0:v]split=2[bg][fg];"
            "[bg]scale=1080:1920:force_original_aspect_ratio=increase,"
            "crop=1080:1920,boxblur=20:2,eq=brightness=-0.12[b];"
            "[fg]scale=1080:-2[f];"
            "[b][f]overlay=(W-w)/2:(H-h)/2,fps=30,format=yuv420p[vout]"
        )
    else:
        video_filter = (
            "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,"
            "crop=1080:1920,fps=30,format=yuv420p[vout]"
        )

    use_music = bool(music_path and Path(music_path).exists() and music_volume > 0)
    cmd = ["ffmpeg", "-y", "-i", str(src_path)]
    if use_music:
        cmd.extend(["-stream_loop", "-1", "-i", str(music_path)])

    if use_music and has_audio:
        audio_filter = build_audio_mix_filter(
            voice_input_idx=0,
            music_input_idx=1,
            music_volume=music_volume,
            duration_sec=duration,
            output_label="aout",
        )
        cmd.extend([
            "-filter_complex", f"{video_filter};{audio_filter}",
            "-map", "[vout]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest",
            str(dst_path),
        ])
    elif use_music and not has_audio:
        bg_gain = min(0.45, max(0.08, float(music_volume) * 2.2))
        fade_out = min(1.2, max(0.25, duration * 0.12))
        fade_st = max(0.0, duration - fade_out)
        audio_filter = (
            f"[1:a]highpass=f=45,lowpass=f=5000,"
            f"afade=t=in:st=0:d=0.6,afade=t=out:st={fade_st:.2f}:d={fade_out:.2f},"
            f"volume={bg_gain:.3f}[aout]"
        )
        cmd.extend([
            "-filter_complex", f"{video_filter};{audio_filter}",
            "-map", "[vout]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest",
            str(dst_path),
        ])
    elif has_audio:
        cmd.extend([
            "-filter_complex", f"{video_filter};[0:a]highpass=f=75,alimiter=limit=0.95[aout]",
            "-map", "[vout]", "-map", "[aout]",
            "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
            str(dst_path),
        ])
    else:
        cmd.extend([
            "-filter_complex", video_filter,
            "-map", "[vout]", "-an",
            "-c:v", "libx264", "-preset", "fast", "-crf", "22", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            str(dst_path),
        ])

    subprocess.run(cmd, check=True, capture_output=True)
    return duration


def build_output_zip(site_dir: Path, out_zip_path: Path) -> Path:
    """Package processed site folder (videos, captions, banners, manifest, index) into a ZIP."""
    out_zip_path.parent.mkdir(parents=True, exist_ok=True)
    if out_zip_path.exists():
        out_zip_path.unlink()
    with zipfile.ZipFile(out_zip_path, "w", compression=zipfile.ZIP_STORED) as zf:
        for path in sorted(site_dir.rglob("*")):
            if not path.is_file():
                continue
            rel = path.relative_to(site_dir).as_posix()
            # Keep MP4/PNG stored (already compressed) for speed; deflate text files
            comp = zipfile.ZIP_DEFLATED if path.suffix.lower() in (".html", ".json", ".txt") else zipfile.ZIP_STORED
            zf.write(path, arcname=rel, compress_type=comp)
    return out_zip_path
