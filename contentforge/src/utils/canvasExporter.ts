import { BannerConcept, MusicMood, SubtitleConfig, TikTokScene } from "../types";

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

async function loadCorsImage(url: string): Promise<HTMLImageElement | null> {
  if (!url) return null;
  const proxiedUrl = url.includes("pexels.com")
    ? `/api/pexels/proxy?url=${encodeURIComponent(url)}`
    : url;

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = proxiedUrl;
  });
}

export async function exportBannerToPng(
  banner: BannerConcept,
  format: "1080x1080" | "1080x1920",
  variantIndex: number
): Promise<void> {
  const width = 1080;
  const height = format === "1080x1920" ? 1920 : 1080;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D контекст недоступен");

  // Background fill
  const bgTint = banner.color_scheme?.bg_tint || "#0F172A";
  const accent = banner.color_scheme?.accent || "#6366F1";
  const ctaBg = banner.color_scheme?.cta_bg || "#4F46E5";
  const ctaText = banner.color_scheme?.cta_text || "#FFFFFF";
  const textPrimary = banner.color_scheme?.text_primary || "#F8FAFC";

  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, bgTint);
  grad.addColorStop(1, "#070B14");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Draw Pexels photo if available
  const img = await loadCorsImage(banner.bg_image_url || "");
  if (img) {
    const scale = Math.max(width / img.width, height / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const dx = (width - drawW) / 2;
    const dy = (height - drawH) / 2;
    ctx.drawImage(img, dx, dy, drawW, drawH);
  } else {
    // Subtle radial accent glow for gradient fallback
    const rad = ctx.createRadialGradient(
      width * 0.78,
      height * 0.22,
      40,
      width * 0.78,
      height * 0.22,
      width * 0.75
    );
    rad.addColorStop(0, `${accent}44`);
    rad.addColorStop(1, "transparent");
    ctx.fillStyle = rad;
    ctx.fillRect(0, 0, width, height);
  }

  // Contrast scrim
  const scrim = ctx.createLinearGradient(0, 0, 0, height);
  scrim.addColorStop(0, "rgba(7, 11, 20, 0.45)");
  scrim.addColorStop(0.5, "rgba(7, 11, 20, 0.72)");
  scrim.addColorStop(1, "rgba(7, 11, 20, 0.92)");
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, width, height);

  // Template structural accent frame
  const pad = 88;
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, 40, 40, width - 80, height - 80, 28);
  ctx.stroke();

  let y = variantIndex === 1 ? height * 0.22 : height * 0.26;
  if (format === "1080x1920") {
    y = variantIndex === 1 ? 380 : 480;
  }

  // Badge / kicker
  if (banner.badge) {
    ctx.font = "600 28px 'Plus Jakarta Sans', sans-serif";
    ctx.fillStyle = accent;
    ctx.fillText(banner.badge, pad, y);
    y += 64;
  }

  // Headline
  const headlineSize = format === "1080x1920" ? 82 : 70;
  ctx.font = `800 ${headlineSize}px 'Plus Jakarta Sans', sans-serif`;
  ctx.fillStyle = textPrimary;
  const hLines = wrapText(ctx, banner.headline, width - pad * 2);
  for (const line of hLines.slice(0, 4)) {
    ctx.fillText(line, pad, y);
    y += headlineSize * 1.15;
  }

  y += 28;

  // Subheadline
  const subSize = format === "1080x1920" ? 38 : 34;
  ctx.font = `400 ${subSize}px 'DM Sans', sans-serif`;
  ctx.fillStyle = "rgba(226, 232, 240, 0.9)";
  const sLines = wrapText(ctx, banner.subheadline, width - pad * 2);
  for (const line of sLines.slice(0, 4)) {
    ctx.fillText(line, pad, y);
    y += subSize * 1.42;
  }

  // CTA Button
  const btnW = Math.min(width - pad * 2, Math.max(380, ctx.measureText(banner.cta_text).width + 140));
  const btnH = 104;
  const btnY = height - (format === "1080x1920" ? 260 : 190);

  ctx.fillStyle = ctaBg;
  drawRoundedRect(ctx, pad, btnY, btnW, btnH, 18);
  ctx.fill();

  ctx.font = "700 34px 'Plus Jakarta Sans', sans-serif";
  ctx.fillStyle = ctaText;
  const ctaMetrics = ctx.measureText(banner.cta_text);
  ctx.fillText(
    banner.cta_text,
    pad + (btnW - ctaMetrics.width) / 2,
    btnY + btnH / 2 + 12
  );

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/png", 1.0)
  );
  if (!blob) throw new Error("Не удалось сформировать PNG");

  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `banner_${variantIndex + 1}_${format}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export interface VideoAssemblyProgress {
  stage: "tts" | "pexels" | "subtitles" | "ffmpeg" | "done";
  progress: number;
  message: string;
}

async function decodeBase64WavToBuffer(
  audioCtx: AudioContext,
  base64: string
): Promise<AudioBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return audioCtx.decodeAudioData(bytes.buffer.slice(0));
}

export async function assembleVideoInBrowser(
  scenes: TikTokScene[],
  subtitles: SubtitleConfig,
  musicVolume: number,
  onProgress: (p: VideoAssemblyProgress) => void,
  musicMood: MusicMood = "ambient"
): Promise<{ blobUrl: string; filename: string; mimeType: string }> {
  const width = 720;
  const height = 1280;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D недоступен");

  onProgress({
    stage: "subtitles",
    progress: 72,
    message: "Подготовка видеопотока и субтитров...",
  });

  // Prepare audio context + destination for MediaRecorder
  const audioCtx = new AudioContext();
  const dest = audioCtx.createMediaStreamDestination();

  // Load media elements (video or thumbnail image) via safe proxy
  const preparedScenes: Array<{
    scene: TikTokScene;
    videoEl: HTMLVideoElement | null;
    imgEl: HTMLImageElement | null;
    audioBuf: AudioBuffer | null;
    durationSec: number;
  }> = [];

  for (const scene of scenes) {
    let audioBuf: AudioBuffer | null = null;
    if (scene.audio_base64) {
      try {
        audioBuf = await decodeBase64WavToBuffer(audioCtx, scene.audio_base64);
      } catch {
        audioBuf = null;
      }
    }

    let videoEl: HTMLVideoElement | null = null;
    let imgEl: HTMLImageElement | null = null;

    if (scene.pexels_video_url) {
      const proxied = `/api/pexels/proxy?url=${encodeURIComponent(scene.pexels_video_url)}`;
      videoEl = await new Promise<HTMLVideoElement | null>((resolve) => {
        const v = document.createElement("video");
        v.crossOrigin = "anonymous";
        v.muted = true;
        v.loop = true;
        v.playsInline = true;
        const timer = setTimeout(() => resolve(null), 6000);
        v.onloadeddata = () => {
          clearTimeout(timer);
          resolve(v);
        };
        v.onerror = () => {
          clearTimeout(timer);
          resolve(null);
        };
        v.src = proxied;
      });
    }

    if (!videoEl && scene.pexels_thumbnail) {
      imgEl = await loadCorsImage(scene.pexels_thumbnail);
    }

    const dur = audioBuf ? Math.max(2.2, audioBuf.duration) : Math.max(2.5, scene.duration_sec || 4);
    preparedScenes.push({
      scene,
      videoEl,
      imgEl,
      audioBuf,
      durationSec: dur,
    });
  }

  onProgress({
    stage: "ffmpeg",
    progress: 85,
    message: "Рендеринг 9:16 ролика и сведение аудио...",
  });

  // Schedule quiet royalty-free chord bed if musicVolume > 0 and mood !== "off"
  const activeNodes: OscillatorNode[] = [];
  if (musicVolume > 0 && musicMood !== "off") {
    const chordsByMood: Record<Exclude<MusicMood, "off">, number[][]> = {
      ambient: [
        [110.0, 164.81, 196.0, 261.63],
        [87.31, 130.81, 164.81, 220.0],
        [130.81, 164.81, 196.0, 246.94],
        [98.0, 146.83, 196.0, 220.0],
      ],
      lofi: [
        [146.83, 174.61, 220.0, 261.63],
        [98.0, 146.83, 174.61, 246.94],
        [130.81, 164.81, 196.0, 246.94],
        [110.0, 164.81, 196.0, 246.94],
      ],
      pulse: [
        [82.41, 123.47, 164.81, 196.0],
        [130.81, 164.81, 196.0, 246.94],
        [98.0, 146.83, 196.0, 246.94],
        [146.83, 185.0, 220.0, 246.94],
      ],
    };
    const chords = chordsByMood[musicMood] || chordsByMood.ambient;
    const totalEst = Math.max(
      4,
      preparedScenes.reduce((acc, s) => acc + s.durationSec, 0) + 1.5
    );
    const chordLen = musicMood === "pulse" ? 3.5 : musicMood === "lofi" ? 4.5 : 4.0;
    const lowpass = audioCtx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = musicMood === "lofi" ? 950 : musicMood === "ambient" ? 1300 : 1800;
    const masterGain = audioCtx.createGain();
    masterGain.gain.value = Math.min(0.09, musicVolume * 0.14);
    lowpass.connect(masterGain);
    masterGain.connect(dest);

    const t0 = audioCtx.currentTime;
    for (let t = 0, idx = 0; t < totalEst; t += chordLen, idx++) {
      const chord = chords[idx % chords.length];
      chord.forEach((freq, fIdx) => {
        const osc = audioCtx.createOscillator();
        const noteGain = audioCtx.createGain();
        osc.type = fIdx === 0 ? "triangle" : "sine";
        osc.frequency.value = freq;
        const startAt = t0 + t;
        const endAt = Math.min(t0 + totalEst, startAt + chordLen + 0.2);
        const peak = fIdx === 0 ? 0.36 : 0.22;
        noteGain.gain.setValueAtTime(0.0001, startAt);
        noteGain.gain.linearRampToValueAtTime(peak, startAt + 0.45);
        noteGain.gain.setValueAtTime(peak, Math.max(startAt + 0.5, endAt - 0.55));
        noteGain.gain.exponentialRampToValueAtTime(0.0001, endAt);
        osc.connect(noteGain);
        noteGain.connect(lowpass);
        osc.start(startAt);
        osc.stop(endAt + 0.05);
        activeNodes.push(osc);
      });
    }
  }

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const preferredMime = MediaRecorder.isTypeSupported("video/mp4;codecs=avc1,mp4a.40.2")
    ? "video/mp4;codecs=avc1,mp4a.40.2"
    : MediaRecorder.isTypeSupported("video/webm;codecs=vp9,opus")
    ? "video/webm;codecs=vp9,opus"
    : "video/webm";

  const recorder = new MediaRecorder(combinedStream, {
    mimeType: preferredMime,
    videoBitsPerSecond: 3_500_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise<Blob>((resolve) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: preferredMime }));
    };
  });

  recorder.start(200);

  const totalDur = preparedScenes.reduce((acc, s) => acc + s.durationSec, 0);
  let elapsedTotal = 0;

  for (let i = 0; i < preparedScenes.length; i++) {
    const item = preparedScenes[i];
    if (item.videoEl) {
      item.videoEl.currentTime = 0;
      await item.videoEl.play().catch(() => {});
    }
    if (item.audioBuf) {
      const src = audioCtx.createBufferSource();
      src.buffer = item.audioBuf;
      src.connect(dest);
      src.start();
    }

    const sceneStart = performance.now();
    const sceneMs = item.durationSec * 1000;

    await new Promise<void>((resolveScene) => {
      const renderFrame = () => {
        const now = performance.now();
        const sceneElapsed = now - sceneStart;
        const progressRatio = Math.min(1, sceneElapsed / sceneMs);

        // Background video / image / gradient
        ctx.fillStyle = "#0B0F17";
        ctx.fillRect(0, 0, width, height);

        if (item.videoEl && item.videoEl.readyState >= 2) {
          const vw = item.videoEl.videoWidth || width;
          const vh = item.videoEl.videoHeight || height;
          const sc = Math.max(width / vw, height / vh);
          const dw = vw * sc;
          const dh = vh * sc;
          ctx.drawImage(item.videoEl, (width - dw) / 2, (height - dh) / 2, dw, dh);
        } else if (item.imgEl) {
          const zoom = 1 + progressRatio * 0.08;
          const sc = Math.max(width / item.imgEl.width, height / item.imgEl.height) * zoom;
          const dw = item.imgEl.width * sc;
          const dh = item.imgEl.height * sc;
          ctx.drawImage(item.imgEl, (width - dw) / 2, (height - dh) / 2, dw, dh);
        } else {
          const g = ctx.createLinearGradient(0, 0, width, height);
          g.addColorStop(0, "#111827");
          g.addColorStop(1, "#1E1B4B");
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, width, height);
        }

        // Scrim for legibility
        const scrim = ctx.createLinearGradient(0, 0, 0, height);
        scrim.addColorStop(0, "rgba(0,0,0,0.35)");
        scrim.addColorStop(0.5, "rgba(0,0,0,0.25)");
        scrim.addColorStop(1, "rgba(0,0,0,0.65)");
        ctx.fillStyle = scrim;
        ctx.fillRect(0, 0, width, height);

        // Chunked subtitles synced to scene progress
        const words = item.scene.voice_text.trim().split(/\s+/);
        const chunkSize = 4;
        const textChunks: string[] = [];
        for (let w = 0; w < words.length; w += chunkSize) {
          textChunks.push(words.slice(w, w + chunkSize).join(" "));
        }
        const activeChunkIdx = Math.min(
          textChunks.length - 1,
          Math.floor(progressRatio * Math.max(1, textChunks.length))
        );
        const activeText = textChunks[activeChunkIdx] || item.scene.voice_text;

        const scaledFont = Math.round((subtitles.fontSize / 1080) * width);
        ctx.font = `800 ${scaledFont}px 'Plus Jakarta Sans', sans-serif`;
        ctx.textAlign = "center";
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(6, Math.round(scaledFont * 0.18));
        ctx.strokeStyle = subtitles.outlineColor;
        ctx.fillStyle = subtitles.textColor;

        const subLines = wrapText(ctx, activeText, width - 96);
        const baseSubY = subtitles.centerPosition ? height * 0.52 : height * 0.78;
        const totalBlockH = subLines.length * scaledFont * 1.2;
        subLines.forEach((line, lIdx) => {
          const yPos = baseSubY - totalBlockH / 2 + (lIdx + 0.8) * scaledFont * 1.2;
          ctx.strokeText(line, width / 2, yPos);
          ctx.fillText(line, width / 2, yPos);
        });
        ctx.textAlign = "start";

        const overallProgress = 85 + Math.round(((elapsedTotal + sceneElapsed / 1000) / Math.max(1, totalDur)) * 14);
        onProgress({
          stage: "ffmpeg",
          progress: Math.min(99, overallProgress),
          message: `Рендер сцены ${i + 1} из ${preparedScenes.length}...`,
        });

        if (sceneElapsed >= sceneMs) {
          if (item.videoEl) item.videoEl.pause();
          elapsedTotal += item.durationSec;
          resolveScene();
        } else {
          requestAnimationFrame(renderFrame);
        }
      };
      requestAnimationFrame(renderFrame);
    });
  }

  for (const osc of activeNodes) {
    try {
      osc.stop();
    } catch {
      // ignore already stopped
    }
  }
  recorder.stop();
  const blob = await stopPromise;
  await audioCtx.close().catch(() => {});

  const ext = preferredMime.includes("mp4") ? "mp4" : "webm";
  const blobUrl = URL.createObjectURL(blob);
  onProgress({
    stage: "done",
    progress: 100,
    message: "Ролик готов к просмотру и скачиванию!",
  });

  return {
    blobUrl,
    filename: `contentforge_tiktok.${ext}`,
    mimeType: preferredMime,
  };
}
