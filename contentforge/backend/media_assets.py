"""Royalty-free procedural background music generator and FFmpeg mix helpers.

All generated tracks are synthesized mathematically from scratch in pure Python
so they are 100% copyright-free, require zero network downloads, and always work
in GitHub Actions, Docker, and local environments.
"""

from __future__ import annotations

import math
import random
import wave
from pathlib import Path
from typing import Dict, List, Optional, Tuple

SAMPLE_RATE = 24000
VALID_MOODS = ("ambient", "lofi", "pulse", "off")

# Soft chord progressions in Hz (warm mid-low voicings that leave room for voice)
CHORD_PROGRESSIONS: Dict[str, List[Tuple[float, ...]]] = {
    "ambient": [
        (110.00, 164.81, 196.00, 261.63),  # Am7
        (87.31, 130.81, 164.81, 220.00),   # Fmaj7
        (130.81, 164.81, 196.00, 246.94),  # Cmaj7
        (98.00, 146.83, 196.00, 220.00),   # G6
    ],
    "lofi": [
        (146.83, 174.61, 220.00, 261.63),  # Dm7
        (98.00, 146.83, 174.61, 246.94),   # G7
        (130.81, 164.81, 196.00, 246.94),  # Cmaj7
        (110.00, 164.81, 196.00, 246.94),  # Am9-ish
    ],
    "pulse": [
        (82.41, 123.47, 164.81, 196.00),   # Em
        (130.81, 164.81, 196.00, 246.94),  # Cmaj7
        (98.00, 146.83, 196.00, 246.94),   # G
        (146.83, 185.00, 220.00, 246.94),  # D6
    ],
}

MOOD_TEMPO_SEC: Dict[str, float] = {
    "ambient": 4.0,  # 16s loop
    "lofi": 4.5,     # 18s loop
    "pulse": 3.5,    # 14s loop
}


def normalize_music_mood(raw: Optional[str]) -> str:
    value = (raw or "ambient").strip().lower()
    if value in ("none", "mute", "silent", "false", "0", "off"):
        return "off"
    if value in ("chill", "lofi", "lo-fi", "jazz"):
        return "lofi"
    if value in ("upbeat", "tech", "energy", "energetic", "pulse"):
        return "pulse"
    if value in ("ambient", "calm", "soft", "default", ""):
        return "ambient"
    return "ambient"


def _one_pole_lowpass(samples: List[float], alpha: float) -> List[float]:
    if not samples:
        return samples
    out = [0.0] * len(samples)
    y = 0.0
    for i, x in enumerate(samples):
        y += alpha * (x - y)
        out[i] = y
    return out


def synthesize_royalty_free_track(out_path: Path, mood: str = "ambient") -> Path:
    """Write a seamless, warm, voice-friendly royalty-free WAV loop."""
    norm_mood = normalize_music_mood(mood)
    if norm_mood == "off":
        norm_mood = "ambient"

    chords = CHORD_PROGRESSIONS[norm_mood]
    chord_sec = MOOD_TEMPO_SEC[norm_mood]
    total_sec = chord_sec * len(chords)
    total_samples = int(total_sec * SAMPLE_RATE)

    rng = random.Random(42 if norm_mood == "lofi" else 7)
    samples = [0.0] * total_samples
    chord_len = int(chord_sec * SAMPLE_RATE)
    two_pi = 2.0 * math.pi

    for c_idx, freqs in enumerate(chords):
        start = c_idx * chord_len
        for local_i in range(chord_len):
            t = local_i / SAMPLE_RATE
            pos = local_i / max(1, chord_len)

            # Smooth overlapping envelope per chord so transitions are soft
            attack = min(1.0, t / 0.45)
            release = min(1.0, (chord_sec - t) / 0.55)
            env = math.sin(0.5 * math.pi * attack) * math.sin(0.5 * math.pi * release)

            val = 0.0
            for f_idx, freq in enumerate(freqs):
                # Subtle chorus-like warmth with tiny detune
                detune = 1.0 + (0.0018 if f_idx % 2 == 0 else -0.0015)
                tone = 0.65 * math.sin(two_pi * freq * t) + 0.25 * math.sin(two_pi * freq * detune * t)
                if norm_mood == "lofi":
                    # Gentle Rhodes-like 2nd harmonic decay
                    tone += 0.14 * math.sin(two_pi * freq * 2.0 * t) * math.exp(-t * 1.4)
                elif norm_mood == "pulse":
                    # Soft rhythmic sidechain-like swell (8 gentle pulses per chord)
                    pulse = 0.55 + 0.45 * (0.5 - 0.5 * math.cos(two_pi * 8.0 * pos))
                    tone *= pulse
                else:
                    # Ambient slow shimmer
                    shimmer = 0.85 + 0.15 * math.sin(two_pi * 0.5 * t + f_idx)
                    tone *= shimmer
                val += tone * (0.34 if f_idx == 0 else 0.22)

            sample = val * env

            # Add delicate muted pulse on pulse/lofi moods
            if norm_mood == "lofi":
                # Subtle soft vinyl hiss
                sample += (rng.random() * 2.0 - 1.0) * 0.004
                # Soft gentle kick every half-chord
                beat_t = t % (chord_sec / 2.0)
                if beat_t < 0.18:
                    kick_freq = 58.0 + 42.0 * math.exp(-beat_t * 28.0)
                    sample += 0.16 * math.sin(two_pi * kick_freq * beat_t) * math.exp(-beat_t * 18.0)
            elif norm_mood == "pulse":
                beat_t = t % (chord_sec / 4.0)
                if beat_t < 0.16:
                    kick_freq = 60.0 + 55.0 * math.exp(-beat_t * 32.0)
                    sample += 0.18 * math.sin(two_pi * kick_freq * beat_t) * math.exp(-beat_t * 20.0)
                # Very soft high-end pluck arpeggio
                arp_step = int(pos * 8) % len(freqs)
                arp_t = t % (chord_sec / 8.0)
                arp_freq = freqs[arp_step] * 2.0
                sample += 0.07 * math.sin(two_pi * arp_freq * arp_t) * math.exp(-arp_t * 9.0)

            samples[start + local_i] = sample

    # Warm low-pass smoothing so the bed sits comfortably underneath speech
    alpha = 0.18 if norm_mood == "lofi" else 0.24 if norm_mood == "ambient" else 0.30
    samples = _one_pole_lowpass(samples, alpha)

    # Normalize cleanly to -6 dBFS (~0.50 peak) so user volume slider is intuitive
    peak = max((abs(s) for s in samples), default=1.0) or 1.0
    gain = 0.50 / peak

    # Short loop-edge cross-fade (40ms) to guarantee click-free looping
    fade_n = min(int(0.04 * SAMPLE_RATE), total_samples // 10)
    pcm = bytearray()
    for i, s in enumerate(samples):
        edge = 1.0
        if i < fade_n:
            edge = i / fade_n
        elif i >= total_samples - fade_n:
            edge = (total_samples - 1 - i) / fade_n
        clamped = max(-1.0, min(1.0, s * gain * edge))
        pcm.extend(int(clamped * 32767.0).to_bytes(2, "little", signed=True))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(bytes(pcm))
    return out_path


def ensure_bg_music_track(
    assets_dir: Path,
    mood: str = "ambient",
    custom_path: Optional[Path] = None,
) -> Optional[Path]:
    """Return a royalty-free music file path for FFmpeg, generating one if absent."""
    if custom_path and Path(custom_path).exists():
        return Path(custom_path)

    norm_mood = normalize_music_mood(mood)
    if norm_mood == "off":
        return None

    # Allow user to drop their own bg_music.mp3 into assets/
    legacy_custom = assets_dir / "bg_music.mp3"
    if norm_mood == "ambient" and legacy_custom.exists() and legacy_custom.stat().st_size > 1024:
        return legacy_custom

    music_dir = assets_dir / "music"
    music_dir.mkdir(parents=True, exist_ok=True)
    track_path = music_dir / f"{norm_mood}.wav"
    if not track_path.exists() or track_path.stat().st_size < 1024:
        synthesize_royalty_free_track(track_path, norm_mood)
    return track_path


def build_audio_mix_filter(
    voice_input_idx: int,
    music_input_idx: int,
    music_volume: float,
    duration_sec: float,
    output_label: str = "aout",
) -> str:
    """Build an FFmpeg 4.4+ compatible voice-first audio mixing filter graph.

    Keeps the background music quiet and filtered so spoken voice remains crisp.
    """
    vol = max(0.0, min(1.0, float(music_volume)))
    # Scale slider nicely so 0.10 = quiet background bed (~0.11 relative weight),
    # never overpowering speech even when someone nudges it to 0.25.
    bg_gain = round(vol * 1.15, 3)
    fade_out_dur = min(1.2, max(0.25, duration_sec * 0.12))
    fade_out_start = max(0.0, duration_sec - fade_out_dur)

    return (
        f"[{voice_input_idx}:a]highpass=f=75,acompressor=threshold=-20dB:ratio=2.5:attack=10:release=120,"
        f"volume=1.0[voice_clean];"
        f"[{music_input_idx}:a]highpass=f=45,lowpass=f=4600,"
        f"afade=t=in:st=0:d=0.6,afade=t=out:st={fade_out_start:.2f}:d={fade_out_dur:.2f},"
        f"volume={bg_gain:.3f}[bg_clean];"
        f"[voice_clean][bg_clean]amix=inputs=2:duration=first:dropout_transition=0:weights=1.0 0.85,"
        f"alimiter=limit=0.95[{output_label}]"
    )
