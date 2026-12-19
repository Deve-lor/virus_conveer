import asyncio
import ipaddress
import json
import os
import re
import shutil
import subprocess
import time
import uuid
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional
from urllib.parse import urlparse

import edge_tts
import feedparser
import httpx
from dotenv import load_dotenv

try:
    from gtts import gTTS
except Exception:  # pragma: no cover - optional fallback
    gTTS = None
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageDraw, ImageFont
from pydantic import BaseModel, Field

try:
    from backend.social_copy import format_captions_txt, normalize_social_copy
    from backend.media_assets import (
        build_audio_mix_filter,
        ensure_bg_music_track,
        normalize_music_mood,
    )
    from backend.clip_pack import (
        build_output_zip,
        process_clip_to_vertical,
        resolve_clip_meta,
        safe_extract_zip,
    )
except ImportError:
    from social_copy import format_captions_txt, normalize_social_copy
    from media_assets import (
        build_audio_mix_filter,
        ensure_bg_music_track,
        normalize_music_mood,
    )
    from clip_pack import (
        build_output_zip,
        process_clip_to_vertical,
        resolve_clip_meta,
        safe_extract_zip,
    )

BASE_DIR = Path(__file__).resolve().parent
ENV_PATH = BASE_DIR / ".env"
ROOT_ENV_PATH = BASE_DIR.parent / ".env"
load_dotenv(dotenv_path=ROOT_ENV_PATH, override=False)
load_dotenv(dotenv_path=ENV_PATH, override=True)

WORK_DIR = BASE_DIR / "workspace"
OUTPUT_DIR = BASE_DIR / "outputs"
ASSETS_DIR = BASE_DIR / "assets"
QUEUE_FILE = BASE_DIR / "queue.json"

WORK_DIR.mkdir(parents=True, exist_ok=True)
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
ASSETS_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="ContentForge Studio — Python Media Engine", version="2.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/outputs", StaticFiles(directory=str(OUTPUT_DIR)), name="outputs")

LOG_HISTORY: List[Dict[str, str]] = []
LOG_SUBSCRIBERS: List[asyncio.Queue] = []
RENDER_JOBS: Dict[str, Dict[str, Any]] = {}


def emit_log(level: str, source: str, message: str) -> Dict[str, str]:
    entry = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "level": level,
        "source": source,
        "message": message,
    }
    LOG_HISTORY.append(entry)
    if len(LOG_HISTORY) > 300:
        del LOG_HISTORY[:50]
    for q in list(LOG_SUBSCRIBERS):
        try:
            q.put_nowait(entry)
        except asyncio.QueueFull:
            pass
    return entry


class ApiKeysConfig(BaseModel):
    geminiKey: Optional[str] = ""
    groqKey: Optional[str] = ""
    openrouterKey: Optional[str] = ""
    pexelsKey: Optional[str] = ""
    localGatewayUrl: Optional[str] = ""
    localGatewayKey: Optional[str] = ""
    autoFallback: bool = True


class SaveEnvRequest(BaseModel):
    keys: ApiKeysConfig = Field(default_factory=ApiKeysConfig)


class TestConnectionsRequest(BaseModel):
    keys: ApiKeysConfig = Field(default_factory=ApiKeysConfig)


class TrendsRequest(BaseModel):
    subreddits: List[str] = ["technology", "Futurology", "todayilearned"]
    rssUrls: List[str] = []
    sources: List[str] = ["reddit", "google_trends", "hackernews", "github_trending", "habr_devto"]
    niche: str = "Технологии и AI"
    language: Literal["ru", "en"] = "ru"
    keys: ApiKeysConfig = Field(default_factory=ApiKeysConfig)


class ScriptRequest(BaseModel):
    topicTitle: str
    topicContext: str = ""
    niche: str = "Технологии"
    language: Literal["ru", "en"] = "ru"
    keys: ApiKeysConfig = Field(default_factory=ApiKeysConfig)


class SceneInput(BaseModel):
    id: str
    voice_text: str
    video_query: str
    duration_sec: float = 5.0


class SubtitleStyle(BaseModel):
    fontSize: int = 58
    textColor: str = "#FFFFFF"
    outlineColor: str = "#000000"
    centerPosition: bool = True


class RenderVideoRequest(BaseModel):
    voice: str = "ru-RU-DmitryNeural"
    scenes: List[SceneInput]
    subtitles: SubtitleStyle = Field(default_factory=SubtitleStyle)
    musicVolume: float = 0.10
    musicMood: Literal["ambient", "lofi", "pulse", "off"] = "ambient"
    keys: ApiKeysConfig = Field(default_factory=ApiKeysConfig)


class BannerGenerateRequest(BaseModel):
    offerDescription: str
    targetAudience: str = ""
    format: Literal["1080x1080", "1080x1920"] = "1080x1080"
    keys: ApiKeysConfig = Field(default_factory=ApiKeysConfig)


class BannerRenderPngRequest(BaseModel):
    format: Literal["1080x1080", "1080x1920"] = "1080x1080"
    badge: str = ""
    headline: str
    subheadline: str
    cta_text: str
    bg_image_url: str = ""
    color_scheme: Dict[str, str] = Field(default_factory=dict)


class QueueAddRequest(BaseModel):
    topics: List[str]


class QueueSettingsRequest(BaseModel):
    pauseSeconds: Optional[int] = None
    fallbackToTrends: Optional[bool] = None
    niche: Optional[str] = None
    language: Optional[Literal["ru", "en"]] = None
    voice: Optional[str] = None
    keys: Optional[ApiKeysConfig] = None


class QueueStartRequest(BaseModel):
    pauseSeconds: Optional[int] = None
    fallbackToTrends: Optional[bool] = None
    niche: Optional[str] = None
    language: Optional[Literal["ru", "en"]] = None
    voice: Optional[str] = None
    keys: Optional[ApiKeysConfig] = None


def split_keys(raw: Optional[str]) -> List[str]:
    if not raw:
        return []
    parts = re.split(r"[,\n]+", raw)
    return [p.strip() for p in parts if p.strip() and p.strip() != "MY_GEMINI_API_KEY"]


def get_keys_list(val: Optional[str], env_name: str) -> List[str]:
    user_list = split_keys(val)
    if user_list:
        return user_list
    return split_keys(os.getenv(env_name, ""))


def extract_json(raw: str) -> Any:
    text = raw.strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        m = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, re.IGNORECASE)
        if m:
            return json.loads(m.group(1).strip())
        first = min([i for i in (text.find("{"), text.find("[")) if i != -1], default=-1)
        last = max(text.rfind("}"), text.rfind("]"))
        if first != -1 and last > first:
            return json.loads(text[first : last + 1])
        raise ValueError("Не удалось извлечь JSON из ответа LLM")


async def call_gemini(api_key: str, prompt: str, system_prompt: str) -> str:
    url = (
        "https://generativelanguage.googleapis.com/v1beta/models/"
        f"gemini-2.5-flash:generateContent?key={api_key}"
    )
    payload = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json"},
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(url, json=payload)
        if resp.status_code != 200:
            raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:160]}")
        data = resp.json()
        return data["candidates"][0]["content"]["parts"][0]["text"]


async def call_openai_compatible(
    endpoint: str,
    api_key: str,
    model: str,
    prompt: str,
    system_prompt: str,
) -> str:
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.7,
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.post(endpoint, headers=headers, json=payload)
        if resp.status_code != 200:
            raise RuntimeError(f"HTTP {resp.status_code}: {resp.text[:160]}")
        data = resp.json()
        return data["choices"][0]["message"]["content"]


async def call_llm_router(
    keys: ApiKeysConfig, prompt: str, system_prompt: str
) -> Dict[str, Any]:
    local_logs: List[Dict[str, str]] = []
    attempts = []

    gemini_keys = get_keys_list(keys.geminiKey, "GEMINI_API_KEY")
    groq_keys = get_keys_list(keys.groqKey, "GROQ_API_KEY")
    openrouter_keys = get_keys_list(keys.openrouterKey, "OPENROUTER_API_KEY")
    local_url = (keys.localGatewayUrl or os.getenv("LOCAL_GATEWAY_URL", "")).strip()
    local_key = (keys.localGatewayKey or os.getenv("LOCAL_GATEWAY_KEY", "")).strip()

    for idx, k in enumerate(gemini_keys):
        tag = f" [ключ {idx + 1}/{len(gemini_keys)}]" if len(gemini_keys) > 1 else ""
        attempts.append((f"Google Gemini{tag}", lambda key=k: call_gemini(key, prompt, system_prompt)))

    for idx, k in enumerate(groq_keys):
        tag = f" [ключ {idx + 1}/{len(groq_keys)}]" if len(groq_keys) > 1 else ""
        attempts.append(
            (
                f"Groq (llama-3.3-70b-versatile){tag}",
                lambda key=k: call_openai_compatible(
                    "https://api.groq.com/openai/v1/chat/completions",
                    key,
                    "llama-3.3-70b-versatile",
                    prompt,
                    system_prompt,
                ),
            )
        )

    for idx, k in enumerate(openrouter_keys):
        tag = f" [ключ {idx + 1}/{len(openrouter_keys)}]" if len(openrouter_keys) > 1 else ""
        attempts.append(
            (
                f"OpenRouter (llama-3.3-70b-instruct:free){tag}",
                lambda key=k: call_openai_compatible(
                    "https://openrouter.ai/api/v1/chat/completions",
                    key,
                    "meta-llama/llama-3.3-70b-instruct:free",
                    prompt,
                    system_prompt,
                ),
            )
        )

    if local_url:
        base = local_url.rstrip("/")
        ep = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
        attempts.append(
            (
                f"Local Gateway ({base})",
                lambda: call_openai_compatible(ep, local_key, "default", prompt, system_prompt),
            )
        )

    if not attempts:
        raise HTTPException(
            status_code=400,
            detail="Не настроен ни один LLM-провайдер. Укажите API-ключи во вкладке «Free LLM API Hub & Ключи».",
        )

    last_err = None
    for idx, (label, runner) in enumerate(attempts):
        local_logs.append(emit_log("info", "LLM Router", f"Запрос → {label}"))
        try:
            raw = await runner()
            parsed = extract_json(raw)
            local_logs.append(emit_log("success", "LLM Router", f"Успех ← {label}"))
            return {"parsed": parsed, "providerUsed": label, "logs": local_logs}
        except Exception as exc:
            last_err = exc
            local_logs.append(emit_log("warn", "LLM Router", f"Сбой {label}: {exc}"))
            if not keys.autoFallback:
                local_logs.append(
                    emit_log("error", "LLM Router", "Авто-фолбэк выключен, остановка.")
                )
                break
            if idx < len(attempts) - 1:
                next_label = attempts[idx + 1][0]
                local_logs.append(
                    emit_log("info", "LLM Router", f"Ротация / фолбэк на: {next_label}")
                )

    raise HTTPException(status_code=502, detail=str(last_err or "Ошибка всех LLM-провайдеров"))


def hex_to_ass_color(hex_color: str) -> str:
    clean = hex_color.strip().lstrip("#")
    if len(clean) != 6:
        return "&H00FFFFFF"
    r, g, b = clean[0:2], clean[2:4], clean[4:6]
    return f"&H00{b.upper()}{g.upper()}{r.upper()}"


def format_ass_time(seconds: float) -> str:
    cs = int(round(seconds * 100))
    hrs = cs // 360000
    mins = (cs // 6000) % 60
    secs = (cs // 100) % 60
    rem = cs % 100
    return f"{hrs}:{mins:02d}:{secs:02d}.{rem:02d}"


def get_audio_duration(audio_path: Path) -> float:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(audio_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    try:
        return max(1.5, float(res.stdout.strip()))
    except ValueError:
        return 4.5


async def _synth_with_provider(
    provider: str, text: str, voice: str, lang: str, raw_path: Path
) -> Path:
    if provider == "gtts":
        if gTTS is None:
            raise RuntimeError("gTTS не установлен")
        candidate = raw_path.with_suffix(".gtts.mp3")
        await asyncio.to_thread(
            lambda: gTTS(text=text, lang=lang, slow=False).save(str(candidate))
        )
    elif provider == "edge":
        candidate = raw_path.with_suffix(".edge.mp3")
        last_exc: Optional[Exception] = None
        for attempt in range(2):
            try:
                comm = edge_tts.Communicate(text, voice)
                await comm.save(str(candidate))
                last_exc = None
                break
            except Exception as exc:
                last_exc = exc
                candidate.unlink(missing_ok=True)
                if attempt == 0:
                    await asyncio.sleep(1.0)
        if last_exc is not None:
            raise last_exc
    elif provider == "espeak":
        espeak = shutil.which("espeak-ng") or shutil.which("espeak")
        if not espeak:
            raise RuntimeError("espeak-ng не найден")
        candidate = raw_path.with_suffix(".espeak.wav")
        subprocess.run(
            [espeak, "-v", lang, "-s", "150", "-w", str(candidate), text],
            check=True,
            capture_output=True,
        )
    else:
        raise RuntimeError(f"Неизвестный TTS-провайдер: {provider}")

    if not candidate.exists() or candidate.stat().st_size == 0:
        candidate.unlink(missing_ok=True)
        raise RuntimeError("пустой аудиофайл")
    return candidate


async def synthesize_voice_clips(
    scenes: List[SceneInput], voice: str, job_dir: Path
) -> List[Path]:
    """Synthesize every scene with one consistent provider per video.

    Provider order: gTTS -> edge-tts -> espeak-ng. If a provider fails on any
    scene, the whole batch is retried with the next one so voices don't mix.
    """
    lang = "ru" if voice.lower().startswith("ru-") else "en"
    providers: List[str] = []
    if gTTS is not None:
        providers.append("gtts")
    providers.append("edge")
    if shutil.which("espeak-ng") or shutil.which("espeak"):
        providers.append("espeak")
    labels = {
        "gtts": f"gTTS ({lang})",
        "edge": f"edge-tts ({voice})",
        "espeak": f"espeak-ng ({lang})",
    }
    errors: List[str] = []

    for provider in providers:
        raw_files: List[Path] = []
        try:
            for idx, scene in enumerate(scenes):
                raw_files.append(
                    await _synth_with_provider(
                        provider,
                        scene.voice_text,
                        voice,
                        lang,
                        job_dir / f"raw_voice_{idx}",
                    )
                )
            emit_log("success", "TTS", f"Озвучка: {labels[provider]}")
            return raw_files
        except Exception as exc:
            errors.append(f"{provider}: {exc}")
            emit_log(
                "warn",
                "TTS",
                f"{labels[provider]} недоступен ({str(exc)[:160]}) — пробую следующий",
            )

    raise RuntimeError(
        "Не удалось синтезировать озвучку: " + "; ".join(errors[-3:])
    )


async def assemble_mp4_pipeline(
    job_id: str,
    voice: str,
    scenes: List[SceneInput],
    subtitles: SubtitleStyle,
    music_volume: float,
    keys: ApiKeysConfig,
    progress_cb=None,
    music_mood: str = "ambient",
    local_bg_videos: Optional[List[Path]] = None,
    custom_music_path: Optional[Path] = None,
) -> str:
    job_dir = WORK_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    pexels_keys = get_keys_list(keys.pexelsKey, "PEXELS_API_KEY")

    if progress_cb:
        progress_cb("tts", 15, "Генерация озвучки (gTTS / edge-tts / espeak-ng)...")

    raw_audio_files = await synthesize_voice_clips(scenes, voice, job_dir)
    audio_clips: List[Path] = []
    scene_durations: List[float] = []
    for idx, raw_audio in enumerate(raw_audio_files):
        wav_path = job_dir / f"voice_{idx}.wav"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(raw_audio),
                "-ar",
                "24000",
                "-ac",
                "1",
                "-c:a",
                "pcm_s16le",
                str(wav_path),
            ],
            check=True,
            capture_output=True,
        )
        dur = get_audio_duration(wav_path)
        audio_clips.append(wav_path)
        scene_durations.append(dur)

    voice_list = job_dir / "voice_list.txt"
    voice_list.write_text(
        "\n".join(f"file '{p.as_posix()}'" for p in audio_clips), encoding="utf-8"
    )
    full_voice = job_dir / "full_voice.wav"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(voice_list),
            "-ar",
            "24000",
            "-ac",
            "1",
            "-c:a",
            "pcm_s16le",
            str(full_voice),
        ],
        check=True,
        capture_output=True,
    )

    if progress_cb:
        progress_cb("pexels", 40, "Скачивание футажей Pexels...")

    raw_clips: List[Path] = []
    async with httpx.AsyncClient(timeout=30.0) as client:
        for idx, scene in enumerate(scenes):
            clip_path = job_dir / f"clip_{idx}.mp4"
            downloaded = False
            if local_bg_videos:
                chosen = local_bg_videos[idx % len(local_bg_videos)]
                if chosen.exists():
                    shutil.copy2(chosen, clip_path)
                    downloaded = True
                    emit_log("success", "Clip Pack", f"Сцена {idx + 1}: фон из ZIP ({chosen.name})")
            for pk in ([] if downloaded else pexels_keys):
                if downloaded:
                    break
                try:
                    pr = await client.get(
                        "https://api.pexels.com/videos/search",
                        params={"query": scene.video_query, "orientation": "portrait", "per_page": 3},
                        headers={"Authorization": pk},
                    )
                    if pr.status_code == 200:
                        videos = pr.json().get("videos", [])
                        for v in videos:
                            files = sorted(
                                v.get("video_files", []),
                                key=lambda f: abs((f.get("height") or 0) - 1920),
                            )
                            if files and files[0].get("link"):
                                vr = await client.get(files[0]["link"])
                                if vr.status_code == 200:
                                    clip_path.write_bytes(vr.content)
                                    downloaded = True
                                    emit_log("success", "Pexels", f"Сцена {idx + 1}: футаж скачан")
                                    break
                except Exception as exc:
                    emit_log("warn", "Pexels", f"Сцена {idx + 1}: {exc}")

            if not downloaded:
                dur = scene_durations[idx]
                subprocess.run(
                    [
                        "ffmpeg",
                        "-y",
                        "-f",
                        "lavfi",
                        "-i",
                        f"color=c=#0F172A:s=1080x1920:d={dur:.2f}",
                        "-c:v",
                        "libx264",
                        "-pix_fmt",
                        "yuv420p",
                        str(clip_path),
                    ],
                    check=True,
                    capture_output=True,
                )

            norm_clip = job_dir / f"norm_{idx}.mp4"
            dur = scene_durations[idx]
            subprocess.run(
                [
                    "ffmpeg",
                    "-y",
                    "-stream_loop",
                    "-1",
                    "-i",
                    str(clip_path),
                    "-t",
                    f"{dur:.2f}",
                    "-vf",
                    "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30",
                    "-an",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-pix_fmt",
                    "yuv420p",
                    str(norm_clip),
                ],
                check=True,
                capture_output=True,
            )
            raw_clips.append(norm_clip)

    if progress_cb:
        progress_cb("subtitles", 70, "Генерация ASS субтитров...")

    ass_path = job_dir / "subs.ass"
    primary_col = hex_to_ass_color(subtitles.textColor)
    outline_col = hex_to_ass_color(subtitles.outlineColor)
    alignment = 5 if subtitles.centerPosition else 2
    margin_v = 0 if subtitles.centerPosition else 240

    ass_header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,{subtitles.fontSize},{primary_col},&H000000FF,{outline_col},&H80000000,-1,0,0,0,100,100,0,0,1,4,2,{alignment},60,60,{margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events = []
    cursor = 0.0
    for idx, scene in enumerate(scenes):
        dur = scene_durations[idx]
        words = scene.voice_text.strip().split()
        if not words:
            cursor += dur
            continue
        chunks = [" ".join(words[i : i + 3]) for i in range(0, len(words), 3)]
        chunk_dur = dur / max(1, len(chunks))
        for c_idx, chunk in enumerate(chunks):
            st = cursor + c_idx * chunk_dur
            en = st + chunk_dur
            events.append(
                f"Dialogue: 0,{format_ass_time(st)},{format_ass_time(en)},Default,,0,0,0,,{chunk}"
            )
        cursor += dur
    ass_path.write_text(ass_header + "\n".join(events), encoding="utf-8")

    if progress_cb:
        progress_cb("ffmpeg", 85, "Сборка финального MP4 через FFmpeg...")

    video_list = job_dir / "video_list.txt"
    video_list.write_text(
        "\n".join(f"file '{p.as_posix()}'" for p in raw_clips), encoding="utf-8"
    )
    concat_video = job_dir / "concat.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(video_list),
            "-c",
            "copy",
            str(concat_video),
        ],
        check=True,
        capture_output=True,
    )

    out_name = f"tiktok_{job_id}.mp4"
    out_path = OUTPUT_DIR / out_name
    total_voice_dur = sum(scene_durations) if scene_durations else 10.0
    norm_mood = normalize_music_mood(music_mood)
    bg_music = (
        ensure_bg_music_track(ASSETS_DIR, mood=norm_mood, custom_path=custom_music_path)
        if music_volume > 0 and norm_mood != "off"
        else None
    )
    ass_escaped = ass_path.as_posix().replace(":", "\\:")

    if bg_music and bg_music.exists() and music_volume > 0:
        audio_mix = build_audio_mix_filter(
            voice_input_idx=1,
            music_input_idx=2,
            music_volume=music_volume,
            duration_sec=total_voice_dur,
            output_label="a",
        )
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(concat_video),
                "-i",
                str(full_voice),
                "-stream_loop",
                "-1",
                "-i",
                str(bg_music),
                "-filter_complex",
                f"[0:v]ass='{ass_escaped}'[v];{audio_mix}",
                "-map",
                "[v]",
                "-map",
                "[a]",
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
                "-shortest",
                str(out_path),
            ],
            check=True,
            capture_output=True,
        )
    else:
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(concat_video),
                "-i",
                str(full_voice),
                "-vf",
                f"ass='{ass_escaped}'",
                "-map",
                "0:v",
                "-map",
                "1:a",
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-shortest",
                str(out_path),
            ],
            check=True,
            capture_output=True,
        )

    return out_name


# Persistent Queue State (backend/queue.json)
def load_queue_state() -> Dict[str, Any]:
    defaults: Dict[str, Any] = {
        "running": False,
        "paused": False,
        "pauseSeconds": 45,
        "fallbackToTrends": True,
        "niche": "Технологии и AI",
        "language": "ru",
        "voice": "ru-RU-DmitryNeural",
        "nextResumeAt": None,
        "items": [],
    }
    if not QUEUE_FILE.exists():
        return defaults
    try:
        data = json.loads(QUEUE_FILE.read_text(encoding="utf-8"))
        defaults.update(data)
        return defaults
    except Exception:
        return defaults


QUEUE_STATE: Dict[str, Any] = load_queue_state()
QUEUE_KEYS: ApiKeysConfig = ApiKeysConfig()
QUEUE_WORKER_TASK: Optional[asyncio.Task] = None


def save_queue_state():
    QUEUE_FILE.write_text(json.dumps(QUEUE_STATE, ensure_ascii=False, indent=2), encoding="utf-8")


async def scrape_trends_internal(req: TrendsRequest) -> Dict[str, Any]:
    logs: List[Dict[str, str]] = []
    posts: List[Dict[str, str]] = []
    enabled = set(req.sources or ["reddit", "hackernews"])

    async with httpx.AsyncClient(
        timeout=10.0, headers={"User-Agent": "ContentForgeStudio/2.0"}
    ) as client:
        if "reddit" in enabled:
            for sub in req.subreddits[:6]:
                clean_sub = re.sub(r"[^a-zA-Z0-9_]", "", sub.replace("r/", ""))
                if not clean_sub:
                    continue
                try:
                    r = await client.get(f"https://www.reddit.com/r/{clean_sub}/hot.json?limit=6")
                    if r.status_code == 200:
                        children = r.json().get("data", {}).get("children", [])
                        cnt = 0
                        for c in children:
                            d = c.get("data", {})
                            if d and not d.get("stickied") and d.get("title"):
                                posts.append(
                                    {
                                        "title": d["title"],
                                        "summary": (d.get("selftext") or "")[:240],
                                        "url": f"https://www.reddit.com{d.get('permalink', '')}",
                                        "source": f"r/{clean_sub} ({d.get('score', 0)} pts)",
                                    }
                                )
                                cnt += 1
                        logs.append(emit_log("success", "Trend Radar", f"r/{clean_sub}: {cnt} постов"))
                        continue
                except Exception:
                    pass

                try:
                    r_rss = await client.get(f"https://www.reddit.com/r/{clean_sub}/.rss")
                    if r_rss.status_code == 200:
                        feed = feedparser.parse(r_rss.text)
                        for entry in feed.entries[:5]:
                            posts.append(
                                {
                                    "title": entry.get("title", ""),
                                    "summary": re.sub(r"<[^>]+>", " ", entry.get("summary", ""))[:220],
                                    "url": entry.get("link", ""),
                                    "source": f"r/{clean_sub}",
                                }
                            )
                        logs.append(emit_log("success", "Trend Radar", f"r/{clean_sub} (RSS): {len(feed.entries[:5])}"))
                except Exception as exc:
                    logs.append(emit_log("warn", "Trend Radar", f"r/{clean_sub}: {exc}"))

        if "google_trends" in enabled:
            geo = "RU" if req.language == "ru" else "US"
            try:
                r = await client.get(f"https://trends.google.com/trending/rss?geo={geo}")
                if r.status_code == 200:
                    feed = feedparser.parse(r.text)
                    for entry in feed.entries[:6]:
                        posts.append(
                            {
                                "title": entry.get("title", ""),
                                "summary": re.sub(r"<[^>]+>", " ", entry.get("summary", ""))[:200],
                                "url": entry.get("link", ""),
                                "source": f"Google Trends ({geo})",
                            }
                        )
                    logs.append(emit_log("success", "Trend Radar", f"Google Trends ({geo}): {len(feed.entries[:6])}"))
            except Exception as exc:
                logs.append(emit_log("warn", "Trend Radar", f"Google Trends: {exc}"))

        if "hackernews" in enabled:
            try:
                top_r = await client.get("https://hacker-news.firebaseio.com/v0/topstories.json")
                if top_r.status_code == 200:
                    ids = top_r.json()[:7]
                    stories = await asyncio.gather(
                        *[client.get(f"https://hacker-news.firebaseio.com/v0/item/{sid}.json") for sid in ids],
                        return_exceptions=True,
                    )
                    cnt = 0
                    for sr in stories:
                        if isinstance(sr, httpx.Response) and sr.status_code == 200:
                            item = sr.json() or {}
                            if item.get("title"):
                                posts.append(
                                    {
                                        "title": item["title"],
                                        "summary": f"Score: {item.get('score', 0)}",
                                        "url": item.get("url") or "https://news.ycombinator.com",
                                        "source": f"Hacker News ({item.get('score', 0)} pts)",
                                    }
                                )
                                cnt += 1
                    logs.append(emit_log("success", "Trend Radar", f"Hacker News: {cnt} историй"))
            except Exception as exc:
                logs.append(emit_log("warn", "Trend Radar", f"Hacker News: {exc}"))

        if "github_trending" in enabled:
            try:
                since_date = datetime.fromtimestamp(time.time() - 7 * 86400, tz=timezone.utc).strftime("%Y-%m-%d")
                r = await client.get(
                    f"https://api.github.com/search/repositories?q=created:>{since_date}&sort=stars&order=desc&per_page=7",
                    headers={"Accept": "application/vnd.github+json"},
                )
                if r.status_code == 200:
                    items = r.json().get("items", [])
                    for it in items:
                        posts.append(
                            {
                                "title": f"{it.get('full_name')}: {it.get('description') or 'Trending repo'}",
                                "summary": f"{it.get('stargazers_count', 0)} stars",
                                "url": it.get("html_url", ""),
                                "source": f"GitHub ({it.get('stargazers_count', 0)} ★)",
                            }
                        )
                    logs.append(emit_log("success", "Trend Radar", f"GitHub Trending: {len(items)} репозиториев"))
            except Exception as exc:
                logs.append(emit_log("warn", "Trend Radar", f"GitHub Trending: {exc}"))

        if "producthunt" in enabled:
            try:
                r = await client.get("https://www.producthunt.com/feed")
                if r.status_code == 200:
                    feed = feedparser.parse(r.text)
                    for entry in feed.entries[:6]:
                        posts.append(
                            {
                                "title": entry.get("title", ""),
                                "summary": re.sub(r"<[^>]+>", " ", entry.get("summary", ""))[:220],
                                "url": entry.get("link", ""),
                                "source": "Product Hunt",
                            }
                        )
                    logs.append(emit_log("success", "Trend Radar", f"Product Hunt: {len(feed.entries[:6])} запусков"))
            except Exception as exc:
                logs.append(emit_log("warn", "Trend Radar", f"Product Hunt: {exc}"))

        if "habr_devto" in enabled:
            loaded_habr = False
            if req.language == "ru":
                try:
                    r = await client.get("https://habr.com/ru/rss/best/daily/?fl=ru")
                    if r.status_code == 200:
                        feed = feedparser.parse(r.text)
                        for entry in feed.entries[:6]:
                            posts.append(
                                {
                                    "title": entry.get("title", ""),
                                    "summary": re.sub(r"<[^>]+>", " ", entry.get("summary", ""))[:220],
                                    "url": entry.get("link", ""),
                                    "source": "Habr Best",
                                }
                            )
                        loaded_habr = len(feed.entries) > 0
                        if loaded_habr:
                            logs.append(emit_log("success", "Trend Radar", f"Habr: {len(feed.entries[:6])} статей"))
                except Exception:
                    pass
            if not loaded_habr:
                try:
                    r = await client.get("https://dev.to/api/articles?top=1&per_page=6")
                    if r.status_code == 200:
                        arr = r.json()
                        for a in arr:
                            posts.append(
                                {
                                    "title": a.get("title", ""),
                                    "summary": (a.get("description") or "")[:220],
                                    "url": a.get("url", ""),
                                    "source": f"Dev.to ({a.get('public_reactions_count', 0)} ❤)",
                                }
                            )
                        logs.append(emit_log("success", "Trend Radar", f"Dev.to: {len(arr)} статей"))
                except Exception as exc:
                    logs.append(emit_log("warn", "Trend Radar", f"Dev.to: {exc}"))

        if "rss" in enabled:
            for rss_url in req.rssUrls[:5]:
                parsed_url = urlparse(rss_url.strip())
                if parsed_url.scheme not in ("http", "https"):
                    continue
                try:
                    r = await client.get(rss_url.strip())
                    if r.status_code == 200:
                        feed = feedparser.parse(r.text)
                        for entry in feed.entries[:5]:
                            posts.append(
                                {
                                    "title": entry.get("title", ""),
                                    "summary": re.sub(r"<[^>]+>", " ", entry.get("summary", ""))[:220],
                                    "url": entry.get("link", ""),
                                    "source": parsed_url.netloc,
                                }
                            )
                        logs.append(emit_log("success", "Trend Radar", f"RSS {parsed_url.netloc}: загружено"))
                except Exception as exc:
                    logs.append(emit_log("warn", "Trend Radar", f"RSS {parsed_url.netloc}: {exc}"))

    if not posts:
        raise HTTPException(status_code=502, detail="Не удалось получить посты из источников")

    lang_label = "Russian (Русский)" if req.language == "ru" else "English"
    sys_prompt = "You are a viral short-form video strategist. Return ONLY valid JSON array."
    posts_text = "\n".join(
        f"{i+1}. [{p['source']}] {p['title']} — {p['summary'][:140]} ({p['url']})"
        for i, p in enumerate(posts[:28])
    )
    prompt = f"""Analyze these {len(posts)} fresh posts across multiple trend sources for niche "{req.niche}".
Pick 6 most viral, diverse topics for 30-45s TikTok/Shorts videos. Language: {lang_label}.
Posts:
{posts_text}

Return JSON array with fields: id, title, original_title, source, url, virality_score (1-10 int), hook, why_viral."""

    llm_res = await call_llm_router(req.keys, prompt, sys_prompt)
    logs.extend(llm_res["logs"])
    parsed = llm_res["parsed"]
    topics = parsed if isinstance(parsed, list) else parsed.get("topics", [])
    return {
        "topics": topics,
        "providerUsed": llm_res["providerUsed"],
        "scrapedCount": len(posts),
        "logs": logs,
    }


async def queue_worker_loop():
    emit_log("info", "Queue Worker", "Фоновый воркер очереди запущен (queue.json)")
    while QUEUE_STATE["running"] and not QUEUE_STATE["paused"]:
        pending = next((it for it in QUEUE_STATE["items"] if it["status"] == "pending"), None)

        if not pending and QUEUE_STATE["fallbackToTrends"]:
            emit_log("info", "Queue Worker", "Очередь пуста — подтягиваю темы из Радара трендов...")
            try:
                tr = await scrape_trends_internal(
                    TrendsRequest(
                        subreddits=["technology", "Futurology", "todayilearned"],
                        rssUrls=["https://hnrss.org/frontpage"],
                        niche=QUEUE_STATE["niche"],
                        language=QUEUE_STATE["language"],
                        keys=QUEUE_KEYS,
                    )
                )
                existing = {x["topic"].lower() for x in QUEUE_STATE["items"]}
                fresh = [
                    t.get("title", "").strip()
                    for t in tr["topics"]
                    if t.get("title", "").strip() and t.get("title", "").strip().lower() not in existing
                ][:3]
                now = datetime.now(timezone.utc).isoformat()
                for idx, title in enumerate(fresh):
                    QUEUE_STATE["items"].append(
                        {
                            "id": f"q_{uuid.uuid4().hex[:8]}",
                            "topic": title,
                            "source": "trends",
                            "status": "pending",
                            "createdAt": now,
                            "updatedAt": now,
                        }
                    )
                save_queue_state()
                pending = next((it for it in QUEUE_STATE["items"] if it["status"] == "pending"), None)
            except Exception as exc:
                emit_log("warn", "Queue Worker", f"Не удалось получить тренды: {exc}")

        if not pending:
            QUEUE_STATE["running"] = False
            QUEUE_STATE["nextResumeAt"] = None
            save_queue_state()
            emit_log("info", "Queue Worker", "Все задачи выполнены, конвейер остановлен.")
            break

        try:
            pending["status"] = "script"
            pending["updatedAt"] = datetime.now(timezone.utc).isoformat()
            save_queue_state()
            emit_log("info", "Queue Worker", f"Генерация сценария: {pending['topic']}")

            lang_label = "Russian (Русский)" if QUEUE_STATE["language"] == "ru" else "English"
            script_res = await call_llm_router(
                QUEUE_KEYS,
                f"""Create a 5-6 scene vertical video script AND ready-to-publish social media captions about "{pending["topic"]}" for niche "{QUEUE_STATE["niche"]}". Language: {lang_label}.
Return JSON:
{{
  "video_title": "Short catchy title",
  "cover_text": "2-5 bold words for thumbnail",
  "hashtags": ["#tag1", "#tag2"],
  "tiktok_caption": "Punchy 1-2 line hook + crisp takeaway + comment-bait question/CTA + light emojis (no hashtag spam inside body)",
  "tiktok_hashtags": ["#... 5-7 relevant TikTok hashtags"],
  "instagram_caption": "Engaging Reels hook line + 2-3 short bullet takeaways + save/share CTA + tasteful emojis (no hashtags inside body)",
  "instagram_hashtags": ["#... 8-12 relevant Instagram Reels hashtags"],
  "pinned_comment": "Short engaging question to pin as the first comment",
  "scenes": [{{ "id": "scene_1", "voice_text": "...", "video_query": "english query", "duration_sec": 5 }}]
}}.""",
                "You are an expert TikTok & Instagram Reels scriptwriter and social media copywriter. Return ONLY valid JSON.",
            )
            sc_data = script_res["parsed"]
            social = normalize_social_copy(
                sc_data if isinstance(sc_data, dict) else {},
                topic=pending["topic"],
                language=QUEUE_STATE["language"],
                niche=QUEUE_STATE["niche"],
            )
            pending["providerUsed"] = script_res["providerUsed"]
            pending["videoTitle"] = sc_data.get("video_title", pending["topic"])
            pending["hashtags"] = social["hashtags"]
            pending["tiktokCaption"] = social["tiktok_caption"]
            pending["tiktokHashtags"] = social["tiktok_hashtags"]
            pending["instagramCaption"] = social["instagram_caption"]
            pending["instagramHashtags"] = social["instagram_hashtags"]
            pending["pinnedComment"] = social["pinned_comment"]
            pending["coverText"] = social["cover_text"]

            scenes_input = [
                SceneInput(
                    id=s.get("id", f"scene_{i+1}"),
                    voice_text=s.get("voice_text", ""),
                    video_query=s.get("video_query", "technology dark"),
                    duration_sec=float(s.get("duration_sec", 5)),
                )
                for i, s in enumerate(sc_data.get("scenes", []))
            ]
            pending["scenes"] = [s.model_dump() for s in scenes_input]

            def on_prog(st_name, _pct, _msg):
                pending["status"] = st_name if st_name in ("tts", "pexels") else "rendering"
                pending["updatedAt"] = datetime.now(timezone.utc).isoformat()
                save_queue_state()

            out_name = await assemble_mp4_pipeline(
                pending["id"],
                QUEUE_STATE["voice"],
                scenes_input,
                SubtitleStyle(),
                0.2,
                QUEUE_KEYS,
                progress_cb=on_prog,
            )
            pending["status"] = "done"
            pending["outputUrl"] = f"/outputs/{out_name}"
            pending["updatedAt"] = datetime.now(timezone.utc).isoformat()
            save_queue_state()
            emit_log("success", "Queue Worker", f"Ролик готов: {out_name}")

        except Exception as exc:
            pending["status"] = "error"
            pending["error"] = str(exc)
            pending["updatedAt"] = datetime.now(timezone.utc).isoformat()
            save_queue_state()
            emit_log("error", "Queue Worker", f"Ошибка задачи {pending['topic']}: {exc}")

        has_more = any(it["status"] == "pending" for it in QUEUE_STATE["items"]) or QUEUE_STATE["fallbackToTrends"]
        pause_sec = int(QUEUE_STATE.get("pauseSeconds", 45))
        if has_more and QUEUE_STATE["running"] and not QUEUE_STATE["paused"] and pause_sec > 0:
            resume_ts = time.time() + pause_sec
            QUEUE_STATE["nextResumeAt"] = datetime.fromtimestamp(resume_ts, tz=timezone.utc).isoformat()
            save_queue_state()
            emit_log("info", "Queue Worker", f"Пауза {pause_sec} сек. до следующего ролика...")
            while time.time() < resume_ts and QUEUE_STATE["running"] and not QUEUE_STATE["paused"]:
                await asyncio.sleep(1)
            QUEUE_STATE["nextResumeAt"] = None
            save_queue_state()


@app.on_event("startup")
async def on_startup():
    global QUEUE_WORKER_TASK
    if QUEUE_STATE.get("running") and not QUEUE_STATE.get("paused"):
        QUEUE_WORKER_TASK = asyncio.create_task(queue_worker_loop())


@app.get("/api/health")
async def health():
    return {"ok": True, "engine": "python-fastapi"}


@app.get("/api/logs")
async def get_logs():
    return {"logs": LOG_HISTORY[-120:]}


@app.get("/api/logs/stream")
async def stream_logs():
    queue: asyncio.Queue = asyncio.Queue(maxsize=100)
    LOG_SUBSCRIBERS.append(queue)

    async def event_gen():
        try:
            for item in LOG_HISTORY[-30:]:
                yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"
            while True:
                item = await queue.get()
                yield f"data: {json.dumps(item, ensure_ascii=False)}\n\n"
        finally:
            if queue in LOG_SUBSCRIBERS:
                LOG_SUBSCRIBERS.remove(queue)

    return StreamingResponse(event_gen(), media_type="text/event-stream")


@app.get("/api/free-llm-hub")
async def free_llm_hub():
    emit_log("info", "GitHub Hub", "Обновление каталога github.com/topics/free-llm-api...")
    curated_providers = [
        {
            "name": "Google AI Studio (Gemini)",
            "keyField": "geminiKey",
            "signupUrl": "https://aistudio.google.com/app/apikey",
            "baseUrl": "https://generativelanguage.googleapis.com/v1beta",
            "models": "gemini-2.5-flash, gemini-4-hydrogen",
            "limits": "Высокие бесплатные лимиты RPM/TPM без привязки карты",
            "description": "Официальный бесплатный шлюз Google для быстрой генерации JSON и текста.",
        },
        {
            "name": "Groq Cloud",
            "keyField": "groqKey",
            "signupUrl": "https://console.groq.com/keys",
            "baseUrl": "https://api.groq.com/openai/v1",
            "models": "llama-3.3-70b-versatile, llama-3.1-8b-instant, qwen-qwq-32b",
            "limits": "До 14 400 req/day · 30 RPM на бесплатном тарифе",
            "description": "Сверхнизкая задержка (LPU), полная совместимость с OpenAI SDK.",
        },
        {
            "name": "OpenRouter (:free)",
            "keyField": "openrouterKey",
            "signupUrl": "https://openrouter.ai/keys",
            "baseUrl": "https://openrouter.ai/api/v1",
            "models": "meta-llama/llama-3.3-70b-instruct:free, google/gemma-3-27b-it:free",
            "limits": "До 50–1000 req/day на моделях с суффиксом :free",
            "description": "Единый роутер к десяткам бесплатных open-weight моделей.",
        },
        {
            "name": "Cerebras Inference",
            "keyField": "localGatewayKey",
            "signupUrl": "https://cloud.cerebras.ai/",
            "baseUrl": "https://api.cerebras.ai/v1",
            "models": "llama-3.3-70b, llama3.1-8b",
            "limits": "Бесплатный tier · 30 RPM / до 1M токенов в день",
            "description": "OpenAI-совместимый API — подключается в поле локального/OpenAI шлюза.",
        },
        {
            "name": "GitHub Models",
            "keyField": "localGatewayKey",
            "signupUrl": "https://github.com/marketplace/models",
            "baseUrl": "https://models.inference.ai.azure.com",
            "models": "gpt-4o-mini, Llama-3.3-70B-Instruct, DeepSeek-R1",
            "limits": "Бесплатно с GitHub Personal Access Token",
            "description": "OpenAI-совместимый эндпоинт Azure/GitHub для тестирования и прототипов.",
        },
        {
            "name": "Mistral AI (La Plateforme)",
            "keyField": "localGatewayKey",
            "signupUrl": "https://console.mistral.ai/api-keys/",
            "baseUrl": "https://api.mistral.ai/v1",
            "models": "mistral-small-latest, open-mistral-nemo",
            "limits": "Бесплатный Experiment-план (1 RPS)",
            "description": "Быстрая европейская LLM с поддержкой OpenAI API формата.",
        },
    ]

    repos = []
    readme_highlights = []
    async with httpx.AsyncClient(
        timeout=10.0,
        headers={"Accept": "application/vnd.github+json", "User-Agent": "ContentForgeStudio/2.0"},
    ) as client:
        try:
            r = await client.get(
                "https://api.github.com/search/repositories?q=topic:free-llm-api&sort=stars&order=desc&per_page=10"
            )
            if r.status_code == 200:
                for item in r.json().get("items", []):
                    repos.append(
                        {
                            "full_name": item.get("full_name", ""),
                            "description": item.get("description") or "Репозиторий free-llm-api",
                            "stars": item.get("stargazers_count", 0),
                            "url": item.get("html_url", ""),
                            "updated_at": item.get("updated_at", ""),
                        }
                    )
                emit_log("success", "GitHub Hub", f"Загружено {len(repos)} репозиториев free-llm-api")
        except Exception as exc:
            emit_log("warn", "GitHub Hub", f"Ошибка GitHub API: {exc}")

        try:
            rm = await client.get(
                "https://raw.githubusercontent.com/cheahjs/free-llm-api-resources/main/README.md"
            )
            if rm.status_code == 200:
                headings = re.findall(r"^###\s+(.+)$", rm.text, re.MULTILINE)
                readme_highlights = [
                    re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", h).strip() for h in headings[:12]
                ]
        except Exception:
            pass

    return {
        "providers": curated_providers,
        "repositories": repos,
        "readmeHighlights": readme_highlights,
        "topicUrl": "https://github.com/topics/free-llm-api",
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "logs": LOG_HISTORY[-5:],
    }


@app.post("/api/save-env")
async def save_env(req: SaveEnvRequest):
    global QUEUE_KEYS
    keys = req.keys
    QUEUE_KEYS = keys

    def clean(val: Optional[str]) -> str:
        return re.sub(r'[\r\n"]', "", val or "").strip()

    lines = [
        f'GEMINI_API_KEY="{clean(keys.geminiKey)}"',
        f'GROQ_API_KEY="{clean(keys.groqKey)}"',
        f'OPENROUTER_API_KEY="{clean(keys.openrouterKey)}"',
        f'PEXELS_API_KEY="{clean(keys.pexelsKey)}"',
        f'LOCAL_GATEWAY_URL="{clean(keys.localGatewayUrl) or "http://localhost:3001/v1"}"',
        f'LOCAL_GATEWAY_KEY="{clean(keys.localGatewayKey)}"',
    ]
    ENV_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")
    load_dotenv(dotenv_path=ENV_PATH, override=True)
    log = emit_log("success", "API Hub", "Ключи сохранены в backend/.env")
    return {"ok": True, "path": "backend/.env", "logs": [log]}


@app.post("/api/test-connections")
async def test_connections(req: TestConnectionsRequest):
    keys = req.keys
    results: Dict[str, Any] = {}

    async with httpx.AsyncClient(timeout=8.0) as client:
        # Gemini
        g_list = get_keys_list(keys.geminiKey, "GEMINI_API_KEY")
        if not g_list:
            results["gemini"] = {"status": "unconfigured", "message": "Ключ не указан"}
        else:
            t0 = time.monotonic()
            ok_cnt, last_err = 0, ""
            for gk in g_list[:5]:
                try:
                    r = await client.get(f"https://generativelanguage.googleapis.com/v1beta/models?key={gk}")
                    if r.status_code == 200:
                        ok_cnt += 1
                    else:
                        last_err = f"HTTP {r.status_code}"
                except Exception as e:
                    last_err = str(e)
            ms = int((time.monotonic() - t0) * 1000)
            results["gemini"] = (
                {
                    "status": "ok",
                    "message": f"Подключено ({ok_cnt}/{len(g_list)} ключей)" if len(g_list) > 1 else "Подключено",
                    "latencyMs": ms,
                }
                if ok_cnt > 0
                else {"status": "error", "message": last_err, "latencyMs": ms}
            )

        # Groq
        gr_list = get_keys_list(keys.groqKey, "GROQ_API_KEY")
        if not gr_list:
            results["groq"] = {"status": "unconfigured", "message": "Ключ не указан"}
        else:
            t0 = time.monotonic()
            ok_cnt, last_err = 0, ""
            for grk in gr_list[:5]:
                try:
                    r = await client.get("https://api.groq.com/openai/v1/models", headers={"Authorization": f"Bearer {grk}"})
                    if r.status_code == 200:
                        ok_cnt += 1
                    else:
                        last_err = f"HTTP {r.status_code}"
                except Exception as e:
                    last_err = str(e)
            ms = int((time.monotonic() - t0) * 1000)
            results["groq"] = (
                {
                    "status": "ok",
                    "message": f"Подключено ({ok_cnt}/{len(gr_list)} ключей)" if len(gr_list) > 1 else "Подключено (Groq)",
                    "latencyMs": ms,
                }
                if ok_cnt > 0
                else {"status": "error", "message": last_err, "latencyMs": ms}
            )

        # OpenRouter
        or_list = get_keys_list(keys.openrouterKey, "OPENROUTER_API_KEY")
        if not or_list:
            results["openrouter"] = {"status": "unconfigured", "message": "Ключ не указан"}
        else:
            t0 = time.monotonic()
            ok_cnt, last_err = 0, ""
            for ork in or_list[:5]:
                try:
                    r = await client.get("https://openrouter.ai/api/v1/auth/key", headers={"Authorization": f"Bearer {ork}"})
                    if r.status_code == 200:
                        ok_cnt += 1
                    else:
                        last_err = f"HTTP {r.status_code}"
                except Exception as e:
                    last_err = str(e)
            ms = int((time.monotonic() - t0) * 1000)
            results["openrouter"] = (
                {
                    "status": "ok",
                    "message": f"Подключено ({ok_cnt}/{len(or_list)} ключей)" if len(or_list) > 1 else "Подключено (OpenRouter)",
                    "latencyMs": ms,
                }
                if ok_cnt > 0
                else {"status": "error", "message": last_err, "latencyMs": ms}
            )

        # Pexels
        pk_list = get_keys_list(keys.pexelsKey, "PEXELS_API_KEY")
        if not pk_list:
            results["pexels"] = {"status": "unconfigured", "message": "Ключ не указан"}
        else:
            t0 = time.monotonic()
            ok_cnt, last_err = 0, ""
            for pk in pk_list[:5]:
                try:
                    r = await client.get("https://api.pexels.com/v1/search?query=tech&per_page=1", headers={"Authorization": pk})
                    if r.status_code == 200:
                        ok_cnt += 1
                    else:
                        last_err = f"HTTP {r.status_code}"
                except Exception as e:
                    last_err = str(e)
            ms = int((time.monotonic() - t0) * 1000)
            results["pexels"] = (
                {
                    "status": "ok",
                    "message": f"Подключено ({ok_cnt}/{len(pk_list)} ключей)" if len(pk_list) > 1 else "Подключено (Pexels)",
                    "latencyMs": ms,
                }
                if ok_cnt > 0
                else {"status": "error", "message": last_err, "latencyMs": ms}
            )

        # Local Gateway
        lurl = (keys.localGatewayUrl or os.getenv("LOCAL_GATEWAY_URL", "")).strip()
        if not lurl:
            results["localGateway"] = {"status": "unconfigured", "message": "URL не задан"}
        else:
            t0 = time.monotonic()
            try:
                hdrs = {}
                lk = (keys.localGatewayKey or os.getenv("LOCAL_GATEWAY_KEY", "")).strip()
                if lk:
                    hdrs["Authorization"] = f"Bearer {lk}"
                r = await client.get(lurl.rstrip("/") + "/models", headers=hdrs)
                ms = int((time.monotonic() - t0) * 1000)
                results["localGateway"] = (
                    {"status": "ok", "message": "Шлюз доступен", "latencyMs": ms}
                    if r.status_code == 200
                    else {"status": "error", "message": f"HTTP {r.status_code}", "latencyMs": ms}
                )
            except Exception as e:
                results["localGateway"] = {"status": "error", "message": str(e)}

    return {"results": results}


@app.post("/api/trends")
async def find_trends(req: TrendsRequest):
    return await scrape_trends_internal(req)


async def build_script(req: ScriptRequest) -> Dict[str, Any]:
    """Generate a video script plus ready-to-publish TikTok & Instagram captions."""
    lang_label = "Russian (Русский)" if req.language == "ru" else "English"
    sys_prompt = (
        "You are an expert TikTok & Instagram Reels scriptwriter and social media copywriter. "
        "Return ONLY valid JSON."
    )
    prompt = f"""Create a 5-6 scene vertical video script AND ready-to-publish social media captions about "{req.topicTitle}" (context: {req.topicContext}, niche: {req.niche}).
Spoken voiceover and caption language: {lang_label}.

Rules:
- Scene 1 MUST be a punchy scroll-stopping hook.
- Each scene has "id", "voice_text" (10-22 natural spoken words in {lang_label}), "video_query" (2-4 English keywords for Pexels stock video), "duration_sec" (4-8).
- "tiktok_caption": 1-2 punchy hook lines + crisp value + comment-bait question/CTA + tasteful emojis. Do NOT put hashtags inside the caption body.
- "tiktok_hashtags": 5-7 targeted TikTok hashtags in {lang_label} (plus 1-2 broad discovery tags like #рек or #fyp).
- "instagram_caption": engaging hook + 2-3 short bullet takeaways + save/share CTA + tasteful emojis. Do NOT put hashtags inside the caption body.
- "instagram_hashtags": 8-12 relevant Instagram Reels hashtags (mix of niche + broad).
- "pinned_comment": short debate/question comment to pin first under the video.
- "cover_text": 2-5 bold words for the thumbnail/cover.

Return JSON object:
{{
  "video_title": "...",
  "cover_text": "...",
  "hashtags": ["#..."],
  "tiktok_caption": "...",
  "tiktok_hashtags": ["#..."],
  "instagram_caption": "...",
  "instagram_hashtags": ["#..."],
  "pinned_comment": "...",
  "scenes": [...]
}}."""

    llm_res = await call_llm_router(req.keys, prompt, sys_prompt)
    parsed = llm_res["parsed"] if isinstance(llm_res["parsed"], dict) else {}
    social = normalize_social_copy(
        parsed,
        topic=req.topicTitle,
        language=req.language,
        niche=req.niche,
    )
    script = {**parsed, **social}
    return {
        "script": script,
        "providerUsed": llm_res["providerUsed"],
        "logs": llm_res["logs"],
    }


@app.post("/api/generate-script")
async def generate_script(req: ScriptRequest):
    return await build_script(req)


async def run_video_pipeline_job(job_id: str, req: RenderVideoRequest):
    job = RENDER_JOBS[job_id]
    try:
        def on_prog(st_name, pct, msg):
            job["stage"] = st_name
            job["progress"] = pct
            job["message"] = msg

        out_name = await assemble_mp4_pipeline(
            job_id,
            req.voice,
            req.scenes,
            req.subtitles,
            req.musicVolume,
            req.keys,
            progress_cb=on_prog,
            music_mood=req.musicMood,
        )
        job["stage"] = "done"
        job["progress"] = 100
        job["message"] = "MP4-ролик успешно собран!"
        job["outputUrl"] = f"/outputs/{out_name}"
        job["filename"] = out_name
        emit_log("success", "Video Pipeline", f"[{job_id}] Готово: {out_name}")
    except Exception as exc:
        job["stage"] = "error"
        job["message"] = f"Ошибка сборки: {exc}"
        emit_log("error", "Video Pipeline", f"[{job_id}] Ошибка: {exc}")


@app.post("/api/render-video")
async def start_render_video(req: RenderVideoRequest):
    if not req.scenes:
        raise HTTPException(status_code=400, detail="Добавьте хотя бы одну сцену")
    job_id = uuid.uuid4().hex[:10]
    RENDER_JOBS[job_id] = {
        "jobId": job_id,
        "stage": "queued",
        "progress": 0,
        "message": "Задача поставлена в очередь...",
        "outputUrl": None,
        "filename": None,
    }
    asyncio.create_task(run_video_pipeline_job(job_id, req))
    return {"jobId": job_id}


@app.get("/api/render-status/{job_id}")
async def get_render_status(job_id: str):
    job = RENDER_JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    return job


@app.get("/api/music-preview/{mood}")
async def preview_music(mood: str):
    norm_mood = normalize_music_mood(mood)
    if norm_mood == "off":
        raise HTTPException(status_code=404, detail="Музыка отключена")
    track = ensure_bg_music_track(ASSETS_DIR, mood=norm_mood)
    if not track or not track.exists():
        raise HTTPException(status_code=404, detail="Трек недоступен")
    media_type = "audio/mpeg" if track.suffix.lower() == ".mp3" else "audio/wav"
    return FileResponse(path=str(track), filename=track.name, media_type=media_type)


async def run_clip_pack_job(
    job_id: str,
    zip_path: Path,
    mode: str,
    niche: str,
    language: str,
    music_volume: float,
    music_mood: str,
    voice: str,
    make_banners: bool,
    keys: ApiKeysConfig,
):
    job = RENDER_JOBS[job_id]
    pack_root = WORK_DIR / f"pack_{job_id}"
    extract_dir = pack_root / "in"
    site_dir = pack_root / "site"
    videos_dir = site_dir / "videos"
    captions_dir = site_dir / "captions"
    banners_dir = site_dir / "banners"
    videos_dir.mkdir(parents=True, exist_ok=True)
    captions_dir.mkdir(parents=True, exist_ok=True)
    banners_dir.mkdir(parents=True, exist_ok=True)

    try:
        job["stage"] = "extract"
        job["progress"] = 8
        job["message"] = "Безопасная распаковка ZIP-архива..."
        inventory = safe_extract_zip(zip_path, extract_dir)
        if not inventory.videos:
            raise RuntimeError("В архиве не найдено видеофайлов (.mp4, .mov, .mkv, .webm)")

        custom_music = inventory.music_files[0] if inventory.music_files else None
        norm_mood = normalize_music_mood(music_mood)
        music_path = (
            ensure_bg_music_track(ASSETS_DIR, mood=norm_mood, custom_path=custom_music)
            if (music_volume > 0 and norm_mood != "off") or custom_music
            else None
        )
        items_out: List[Dict[str, Any]] = []
        total = len(inventory.videos)
        has_keys = bool(
            get_keys_list(keys.geminiKey, "GEMINI_API_KEY")
            or get_keys_list(keys.groqKey, "GROQ_API_KEY")
            or get_keys_list(keys.openrouterKey, "OPENROUTER_API_KEY")
            or (keys.localGatewayUrl or os.getenv("LOCAL_GATEWAY_URL", "")).strip()
        )

        if mode == "broll":
            topic_list = inventory.metadata.get("topics") or []
            if isinstance(topic_list, str):
                topic_list = [ln.strip() for ln in topic_list.splitlines() if ln.strip()]
            if not topic_list:
                topic_list = [resolve_clip_meta(v, inventory, niche, language)["title"] for v in inventory.videos[:3]]
            total = max(1, len(topic_list))
            for idx, topic in enumerate(topic_list, start=1):
                job["stage"] = "rendering"
                job["progress"] = 15 + int(70 * (idx - 1) / total)
                job["message"] = f"Сборка ролика {idx}/{total} с фонами из ZIP..."
                script_data: Dict[str, Any] = {}
                provider_used = "offline-template"
                try:
                    if not has_keys:
                        raise RuntimeError("LLM-ключи не заданы")
                    built = await build_script(
                        ScriptRequest(topicTitle=str(topic), niche=niche, language=language, keys=keys)
                    )
                    script_data = built["script"]
                    provider_used = built["providerUsed"]
                except Exception:
                    script_data = {}
                social = normalize_social_copy(script_data, topic=str(topic), language=language, niche=niche)
                raw_scenes = script_data.get("scenes") or [
                    {"id": "scene_1", "voice_text": str(topic), "video_query": "tech", "duration_sec": 5},
                    {"id": "scene_2", "voice_text": social["tiktok_caption"].splitlines()[0], "video_query": "code", "duration_sec": 5},
                ]
                scene_inputs = [
                    SceneInput(
                        id=str(s.get("id") or f"scene_{si+1}"),
                        voice_text=str(s.get("voice_text") or "").strip() or str(topic),
                        video_query=str(s.get("video_query") or "technology"),
                        duration_sec=float(s.get("duration_sec") or 5),
                    )
                    for si, s in enumerate(raw_scenes)
                ]
                out_mp4 = await assemble_mp4_pipeline(
                    job_id=f"{job_id}_{idx}",
                    voice=voice,
                    scenes=scene_inputs,
                    subtitles=SubtitleStyle(),
                    music_volume=music_volume,
                    keys=keys,
                    music_mood=norm_mood,
                    local_bg_videos=inventory.videos,
                    custom_music_path=custom_music,
                )
                slug = f"{idx:02d}-{re.sub(r'[^a-z0-9]+', '-', str(topic).lower()).strip('-')[:40] or 'clip'}"
                final_mp4 = videos_dir / f"{slug}.mp4"
                shutil.move(str(OUTPUT_DIR / out_mp4), str(final_mp4))
                cap_path = captions_dir / f"{slug}.txt"
                cap_path.write_text(
                    format_captions_txt(title=str(script_data.get("video_title") or topic), topic=str(topic), social=social, language=language),
                    encoding="utf-8",
                )
                items_out.append({
                    "id": slug,
                    "topic": str(topic),
                    "title": str(script_data.get("video_title") or topic),
                    "hashtags": social["hashtags"],
                    "captions": {
                        "tiktok": social["tiktok_caption"],
                        "tiktokHashtags": social["tiktok_hashtags"],
                        "tiktokPost": social["tiktok_post"],
                        "instagram": social["instagram_caption"],
                        "instagramHashtags": social["instagram_hashtags"],
                        "instagramPost": social["instagram_post"],
                        "pinnedComment": social["pinned_comment"],
                        "coverText": social["cover_text"],
                        "file": f"captions/{cap_path.name}",
                    },
                    "providerUsed": provider_used,
                    "video": f"videos/{final_mp4.name}",
                    "banners": [],
                    "createdAt": datetime.now(timezone.utc).isoformat(),
                })
        else:
            for idx, vpath in enumerate(inventory.videos, start=1):
                meta = resolve_clip_meta(vpath, inventory, niche, language)
                slug = f"{idx:02d}-{re.sub(r'[^a-z0-9]+', '-', vpath.stem.lower()).strip('-')[:40] or 'clip'}"
                job["stage"] = "rendering"
                job["progress"] = 15 + int(70 * (idx - 1) / total)
                job["message"] = f"Обработка клипа {idx}/{total}: {vpath.name}"
                final_mp4 = videos_dir / f"{slug}.mp4"
                dur = await asyncio.to_thread(
                    process_clip_to_vertical,
                    vpath,
                    final_mp4,
                    music_path,
                    music_volume,
                )

                script_hint: Dict[str, Any] = dict(meta["entry"]) if isinstance(meta["entry"], dict) else {}
                script_hint.setdefault("video_title", meta["title"])
                provider_used = "pack-template"
                if has_keys and not script_hint.get("tiktok_caption"):
                    try:
                        built = await build_script(
                            ScriptRequest(
                                topicTitle=meta["topic"],
                                topicContext=meta["context"],
                                niche=meta["niche"],
                                language=meta["language"],
                                keys=keys,
                            )
                        )
                        script_hint = {**built["script"], **script_hint}
                        provider_used = built["providerUsed"]
                    except Exception:
                        pass

                social = normalize_social_copy(
                    script_hint,
                    topic=meta["topic"],
                    language=meta["language"],
                    niche=meta["niche"],
                )
                cap_path = captions_dir / f"{slug}.txt"
                cap_path.write_text(
                    format_captions_txt(title=meta["title"], topic=meta["topic"], social=social, language=meta["language"]),
                    encoding="utf-8",
                )
                banners_out: List[Dict[str, str]] = []
                if make_banners:
                    try:
                        png = await build_banner_png(
                            BannerRenderPngRequest(
                                format="1080x1920",
                                badge="REELS / TIKTOK" if meta["language"] == "en" else "РАЗБОР",
                                headline=social["cover_text"] or meta["title"][:48],
                                subheadline=meta["title"][:80],
                                cta_text="Watch now" if meta["language"] == "en" else "Смотреть",
                            )
                        )
                        b_path = banners_dir / f"{slug}-cover.png"
                        b_path.write_bytes(png)
                        banners_out.append({"file": f"banners/{b_path.name}", "headline": social["cover_text"], "angle": "cover"})
                    except Exception:
                        pass

                items_out.append({
                    "id": slug,
                    "topic": meta["topic"],
                    "title": meta["title"],
                    "durationSec": round(dur, 1),
                    "hashtags": social["hashtags"],
                    "captions": {
                        "tiktok": social["tiktok_caption"],
                        "tiktokHashtags": social["tiktok_hashtags"],
                        "tiktokPost": social["tiktok_post"],
                        "instagram": social["instagram_caption"],
                        "instagramHashtags": social["instagram_hashtags"],
                        "instagramPost": social["instagram_post"],
                        "pinnedComment": social["pinned_comment"],
                        "coverText": social["cover_text"],
                        "file": f"captions/{cap_path.name}",
                    },
                    "providerUsed": provider_used,
                    "video": f"videos/{final_mp4.name}",
                    "banners": banners_out,
                    "createdAt": datetime.now(timezone.utc).isoformat(),
                })

        manifest = {
            "runId": f"pack-{job_id}",
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "mode": mode,
            "language": language,
            "niche": niche,
            "musicMood": norm_mood,
            "musicVolume": music_volume,
            "customMusic": custom_music.name if custom_music else None,
            "items": items_out,
            "skipped": inventory.skipped[:30],
        }
        (site_dir / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
        )

        job["stage"] = "zipping"
        job["progress"] = 92
        job["message"] = "Упаковка готовых роликов и описаний в ZIP..."
        out_zip_name = f"contentforge_pack_{job_id}.zip"
        out_zip_path = OUTPUT_DIR / out_zip_name
        await asyncio.to_thread(build_output_zip, site_dir, out_zip_path)

        job["stage"] = "done"
        job["progress"] = 100
        job["message"] = f"Готово! Обработано роликов: {len(items_out)}"
        job["outputUrl"] = f"/api/download/{out_zip_name}"
        job["filename"] = out_zip_name
        job["items"] = items_out
        job["skipped"] = inventory.skipped[:20]
        emit_log("success", "Clip Pack", f"[{job_id}] Готов архив: {out_zip_name} ({len(items_out)} шт.)")
    except Exception as exc:
        job["stage"] = "error"
        job["message"] = f"Ошибка обработки пака: {exc}"
        emit_log("error", "Clip Pack", f"[{job_id}] Ошибка: {exc}")
    finally:
        try:
            zip_path.unlink(missing_ok=True)
        except Exception:
            pass


@app.post("/api/process-clip-pack")
async def process_clip_pack(
    file: UploadFile = File(...),
    mode: str = Form("clips"),
    niche: str = Form("Технологии и AI"),
    language: str = Form("ru"),
    musicVolume: float = Form(0.10),
    musicMood: str = Form("ambient"),
    voice: str = Form("ru-RU-DmitryNeural"),
    makeBanners: bool = Form(True),
    keysJson: str = Form("{}"),
):
    filename = (file.filename or "").lower()
    if not filename.endswith(".zip"):
        raise HTTPException(status_code=400, detail="Загрузите файл в формате .zip")

    job_id = uuid.uuid4().hex[:10]
    upload_path = WORK_DIR / f"upload_{job_id}.zip"
    max_upload = 1024 * 1024 * 1024  # 1 GB upload cap
    written = 0
    try:
        with open(upload_path, "wb") as dst:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                if written > max_upload:
                    raise HTTPException(status_code=413, detail="Архив превышает лимит 1 ГБ")
                dst.write(chunk)
    except HTTPException:
        upload_path.unlink(missing_ok=True)
        raise

    try:
        keys = ApiKeysConfig(**(json.loads(keysJson) if keysJson else {}))
    except Exception:
        keys = ApiKeysConfig()

    safe_mode = "broll" if mode == "broll" else "clips"
    safe_lang = "en" if language == "en" else "ru"
    safe_vol = max(0.0, min(1.0, float(musicVolume)))
    safe_mood = normalize_music_mood(musicMood)

    RENDER_JOBS[job_id] = {
        "jobId": job_id,
        "stage": "queued",
        "progress": 2,
        "message": "Архив принят, запускаю обработку...",
        "outputUrl": None,
        "filename": None,
        "items": [],
    }
    asyncio.create_task(
        run_clip_pack_job(
            job_id=job_id,
            zip_path=upload_path,
            mode=safe_mode,
            niche=niche,
            language=safe_lang,
            music_volume=safe_vol,
            music_mood=safe_mood,
            voice=voice,
            make_banners=bool(makeBanners),
            keys=keys,
        )
    )
    return {"jobId": job_id}


@app.get("/api/download/{filename}")
async def download_output(filename: str):
    safe_name = os.path.basename(filename)
    file_path = OUTPUT_DIR / safe_name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Файл не найден")
    ext = file_path.suffix.lower()
    mime_map = {
        ".mp4": "video/mp4",
        ".zip": "application/zip",
        ".png": "image/png",
        ".txt": "text/plain; charset=utf-8",
        ".wav": "audio/wav",
        ".mp3": "audio/mpeg",
    }
    return FileResponse(
        path=str(file_path),
        filename=safe_name,
        media_type=mime_map.get(ext, "application/octet-stream"),
    )


async def build_banner_concepts(req: BannerGenerateRequest) -> Dict[str, Any]:
    """Generate and enrich banner concepts. Shared by the HTTP route and the Actions runner."""
    sys_prompt = "You are a senior performance-marketing designer. Return ONLY valid JSON array."
    prompt = f"""Generate 3 distinct ad banner offers for:
Offer: "{req.offerDescription}"
Target Audience: "{req.targetAudience or 'General audience'}"
Format: {req.format}

Return JSON array of 3 objects with fields: id, angle, badge, headline, subheadline, cta_text, bg_keyword (in English), color_scheme ({{bg_tint, accent, cta_bg, cta_text, text_primary}})."""

    llm_res = await call_llm_router(req.keys, prompt, sys_prompt)
    parsed = llm_res["parsed"]
    raw_banners = parsed if isinstance(parsed, list) else parsed.get("banners", [])
    pexels_keys = get_keys_list(req.keys.pexelsKey, "PEXELS_API_KEY")
    orientation = "portrait" if req.format == "1080x1920" else "square"

    enriched = []
    async with httpx.AsyncClient(timeout=10.0) as client:
        for idx, b in enumerate(raw_banners[:3]):
            bg_url = ""
            kw = b.get("bg_keyword", "abstract dark tech")
            for pk in pexels_keys:
                try:
                    pr = await client.get(
                        "https://api.pexels.com/v1/search",
                        params={"query": kw, "orientation": orientation, "per_page": 2},
                        headers={"Authorization": pk},
                    )
                    if pr.status_code == 200:
                        photos = pr.json().get("photos", [])
                        if photos:
                            src = photos[0].get("src", {})
                            bg_url = src.get("portrait" if orientation == "portrait" else "large2x") or src.get("large", "")
                            break
                except Exception:
                    pass
            b["id"] = b.get("id") or f"banner_{idx + 1}"
            b["bg_image_url"] = bg_url
            enriched.append(b)

    return {
        "banners": enriched,
        "providerUsed": llm_res["providerUsed"],
        "logs": llm_res["logs"],
    }


@app.post("/api/generate-banners")
async def generate_banners(req: BannerGenerateRequest):
    return await build_banner_concepts(req)


def _safe_hex(value: Optional[str], fallback: str) -> str:
    if isinstance(value, str):
        candidate = value.strip()
        if re.fullmatch(r"#[0-9a-fA-F]{6}", candidate):
            return candidate
    return fallback


def _is_public_http_url(raw_url: str) -> bool:
    """Basic SSRF guard for user/LLM supplied image URLs."""
    try:
        parsed = urlparse((raw_url or "").strip())
    except Exception:
        return False
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return False
    host = parsed.hostname.lower()
    if host in ("localhost", "127.0.0.1", "::1", "0.0.0.0") or host.endswith(".local"):
        return False
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return True
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
    )


def _load_font(size: int, bold: bool = False):
    """Pick a real font with Cyrillic support, falling back to Pillow's default."""
    candidates = (
        [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
            "C:/Windows/Fonts/arialbd.ttf",
            "C:/Windows/Fonts/segoeuib.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        ]
        if bold
        else [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "C:/Windows/Fonts/arial.ttf",
            "C:/Windows/Fonts/segoeui.ttf",
            "/System/Library/Fonts/Supplemental/Arial.ttf",
        ]
    )
    for candidate in candidates:
        try:
            if Path(candidate).exists():
                return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _wrap_text(draw, text: str, font, max_width: int) -> List[str]:
    words = (text or "").split()
    if not words:
        return []
    lines: List[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if not current or draw.textlength(candidate, font=font) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = word
    if current:
        lines.append(current)
    return lines


def _text_height(draw, font) -> int:
    bbox = draw.textbbox((0, 0), "Ag", font=font)
    return max(1, bbox[3] - bbox[1])


async def build_banner_png(req: BannerRenderPngRequest) -> bytes:
    """Render a banner PNG. Shared by the HTTP route and the Actions runner."""
    width, height = (1080, 1920) if req.format == "1080x1920" else (1080, 1080)
    scheme = req.color_scheme or {}
    accent = _safe_hex(scheme.get("accent"), "#6366F1")
    cta_bg = _safe_hex(scheme.get("cta_bg"), "#4F46E5")
    cta_text_color = _safe_hex(scheme.get("cta_text"), "#FFFFFF")
    text_primary = _safe_hex(scheme.get("text_primary"), "#FFFFFF")
    bg_tint = _safe_hex(scheme.get("bg_tint"), "#0F172A")
    canvas = Image.new("RGBA", (width, height), (11, 15, 23, 255))
    has_background = False

    bg_url = (req.bg_image_url or "").strip()
    if bg_url and _is_public_http_url(bg_url):
        try:
            async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
                r = await client.get(bg_url)
                if r.status_code == 200:
                    bg = Image.open(BytesIO(r.content)).convert("RGBA")
                    ratio = max(width / bg.width, height / bg.height)
                    resized = bg.resize(
                        (int(bg.width * ratio), int(bg.height * ratio)),
                        Image.Resampling.LANCZOS,
                    )
                    left = (resized.width - width) // 2
                    top = (resized.height - height) // 2
                    canvas = resized.crop((left, top, left + width, top + height))
                    has_background = True
        except Exception:
            pass

    if not has_background:
        top_rgb = tuple(int(bg_tint[i : i + 2], 16) for i in (1, 3, 5))
        bottom_rgb = (7, 11, 20)
        gradient = Image.new("RGBA", (width, height), (11, 15, 23, 255))
        gradient_draw = ImageDraw.Draw(gradient)
        for y in range(height):
            t = y / max(1, height - 1)
            color = tuple(
                int(top_rgb[i] + (bottom_rgb[i] - top_rgb[i]) * t) for i in range(3)
            ) + (255,)
            gradient_draw.line([(0, y), (width, y)], fill=color)
        canvas = gradient

    overlay = Image.new("RGBA", (width, height), (10, 14, 24, 120 if has_background else 0))
    canvas = Image.alpha_composite(canvas, overlay)
    draw = ImageDraw.Draw(canvas)

    font_headline = _load_font(72 if height == 1920 else 64, bold=True)
    font_sub = _load_font(34)
    font_cta = _load_font(32, bold=True)

    pad = 96
    max_width = width - 2 * pad
    y_cursor = int(height * 0.28) if height == 1920 else int(height * 0.22)

    if req.badge:
        for line in _wrap_text(draw, req.badge.upper(), font_cta, max_width)[:2]:
            draw.text((pad, y_cursor), line, fill=accent, font=font_cta)
            y_cursor += _text_height(draw, font_cta) + 8
        y_cursor += 20

    for line in _wrap_text(draw, req.headline, font_headline, max_width)[:4]:
        draw.text((pad, y_cursor), line, fill=text_primary, font=font_headline)
        y_cursor += int(_text_height(draw, font_headline) * 1.18)

    y_cursor += 24
    for line in _wrap_text(draw, req.subheadline, font_sub, max_width)[:5]:
        draw.text((pad, y_cursor), line, fill="#CBD5E1", font=font_sub)
        y_cursor += int(_text_height(draw, font_sub) * 1.35)

    cta_label = req.cta_text or "Подробнее"
    cta_bbox = draw.textbbox((0, 0), cta_label, font=font_cta)
    cta_w = max(420, cta_bbox[2] - cta_bbox[0] + 96)
    cta_h = max(96, cta_bbox[3] - cta_bbox[1] + 56)
    btn_y = height - cta_h - 120
    draw.rounded_rectangle([pad, btn_y, pad + cta_w, btn_y + cta_h], radius=16, fill=cta_bg)
    draw.text(
        (pad + 48, btn_y + (cta_h - (cta_bbox[3] - cta_bbox[1])) / 2 - cta_bbox[1]),
        cta_label,
        fill=cta_text_color,
        font=font_cta,
    )

    buf = BytesIO()
    canvas.convert("RGB").save(buf, format="PNG")
    return buf.getvalue()


@app.post("/api/render-banner-png")
async def render_banner_png(req: BannerRenderPngRequest):
    png = await build_banner_png(req)
    return StreamingResponse(
        BytesIO(png),
        media_type="image/png",
        headers={"Content-Disposition": f'attachment; filename="banner_{req.format}.png"'},
    )


# Queue Endpoints
@app.get("/api/queue")
async def get_queue():
    return {"queue": QUEUE_STATE, "logs": LOG_HISTORY[-60:]}


@app.post("/api/queue/add")
async def add_to_queue(req: QueueAddRequest):
    now = datetime.now(timezone.utc).isoformat()
    clean = [t.strip() for t in req.topics if t.strip()]
    for t in clean:
        QUEUE_STATE["items"].append(
            {
                "id": f"q_{uuid.uuid4().hex[:8]}",
                "topic": t,
                "source": "manual",
                "status": "pending",
                "createdAt": now,
                "updatedAt": now,
            }
        )
    save_queue_state()
    log = emit_log("info", "Queue", f"Добавлено тем в очередь: {len(clean)}")
    return {"queue": QUEUE_STATE, "logs": [log]}


@app.post("/api/queue/settings")
async def update_queue_settings(req: QueueSettingsRequest):
    global QUEUE_KEYS
    if req.pauseSeconds is not None:
        QUEUE_STATE["pauseSeconds"] = max(0, min(3600, req.pauseSeconds))
    if req.fallbackToTrends is not None:
        QUEUE_STATE["fallbackToTrends"] = req.fallbackToTrends
    if req.niche:
        QUEUE_STATE["niche"] = req.niche
    if req.language:
        QUEUE_STATE["language"] = req.language
    if req.voice:
        QUEUE_STATE["voice"] = req.voice
    if req.keys:
        QUEUE_KEYS = req.keys
    save_queue_state()
    return {"queue": QUEUE_STATE}


@app.post("/api/queue/start")
async def start_queue(req: QueueStartRequest):
    global QUEUE_KEYS, QUEUE_WORKER_TASK
    if req.keys:
        QUEUE_KEYS = req.keys
    if req.pauseSeconds is not None:
        QUEUE_STATE["pauseSeconds"] = max(0, req.pauseSeconds)
    if req.fallbackToTrends is not None:
        QUEUE_STATE["fallbackToTrends"] = req.fallbackToTrends
    if req.niche:
        QUEUE_STATE["niche"] = req.niche
    if req.language:
        QUEUE_STATE["language"] = req.language
    if req.voice:
        QUEUE_STATE["voice"] = req.voice
    QUEUE_STATE["running"] = True
    QUEUE_STATE["paused"] = False
    save_queue_state()
    if QUEUE_WORKER_TASK is None or QUEUE_WORKER_TASK.done():
        QUEUE_WORKER_TASK = asyncio.create_task(queue_worker_loop())
    return {"queue": QUEUE_STATE}


@app.post("/api/queue/pause")
async def pause_queue():
    QUEUE_STATE["paused"] = True
    QUEUE_STATE["running"] = False
    QUEUE_STATE["nextResumeAt"] = None
    save_queue_state()
    log = emit_log("warn", "Queue Worker", "Очередь поставлена на паузу")
    return {"queue": QUEUE_STATE, "logs": [log]}


@app.post("/api/queue/clear-completed")
async def clear_completed_queue():
    before = len(QUEUE_STATE["items"])
    QUEUE_STATE["items"] = [
        it for it in QUEUE_STATE["items"] if it["status"] not in ("done", "error")
    ]
    save_queue_state()
    removed = before - len(QUEUE_STATE["items"])
    log = emit_log("info", "Queue", f"Очищено завершенных задач: {removed}")
    return {"queue": QUEUE_STATE, "logs": [log]}
