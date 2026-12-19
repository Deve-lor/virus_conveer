import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Film,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Volume2,
  Wand2,
} from "lucide-react";
import { ApiKeysConfig, LogEntry, MusicMood, SocialCaptions, TikTokProject, TikTokScene } from "../types";
import { apiRequest, getApiBaseUrl } from "../utils/api";
import { assembleVideoInBrowser } from "../utils/canvasExporter";
import {
  buildFallbackSocialCaptions,
  formatAllCaptionsTxt,
  formatPostText,
  normalizeHashtags,
} from "../utils/socialCopy";

interface TikTokGeneratorTabProps {
  config: ApiKeysConfig;
  project: TikTokProject;
  language: "ru" | "en";
  niche: string;
  onChange: (next: TikTokProject) => void;
  onLogs: (entries: Omit<LogEntry, "id">[]) => void;
}

type PipelineStage = "idle" | "tts" | "pexels" | "subtitles" | "ffmpeg" | "done" | "error";

const STAGES: Array<{ id: PipelineStage; label: string }> = [
  { id: "tts", label: "Озвучка" },
  { id: "pexels", label: "Поиск видео Pexels" },
  { id: "subtitles", label: "Наложение субтитров" },
  { id: "ffmpeg", label: "Сборка MP4" },
];

export const TikTokGeneratorTab: React.FC<TikTokGeneratorTabProps> = ({
  config,
  project,
  language,
  niche,
  onChange,
  onLogs,
}) => {
  const [generatingScript, setGeneratingScript] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [stage, setStage] = useState<PipelineStage>("idle");
  const [progress, setProgress] = useState(0);
  const [stageMessage, setStageMessage] = useState("");
  const [outputVideoUrl, setOutputVideoUrl] = useState<string | null>(null);
  const [outputFilename, setOutputFilename] = useState("tiktok_video.mp4");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [socialTab, setSocialTab] = useState<"tiktok" | "instagram" | "pinned">("tiktok");

  // Interactive 9:16 live preview state
  const [activeSceneIdx, setActiveSceneIdx] = useState(0);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const previewTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isPlayingPreview || project.scenes.length === 0) {
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
      return;
    }
    const current = project.scenes[activeSceneIdx] || project.scenes[0];
    const ms = Math.max(1800, (current?.duration_sec || 4) * 1000);
    previewTimerRef.current = window.setTimeout(() => {
      setActiveSceneIdx((prev) => (prev + 1) % project.scenes.length);
    }, ms);
    return () => {
      if (previewTimerRef.current) window.clearTimeout(previewTimerRef.current);
    };
  }, [isPlayingPreview, activeSceneIdx, project.scenes]);

  const activeScene = project.scenes[activeSceneIdx] || project.scenes[0];

  const handleGenerateScript = async () => {
    if (!project.topicTitle.trim()) return;
    setGeneratingScript(true);
    setOutputVideoUrl(null);
    setStage("idle");

    try {
      const res = await apiRequest<{
        script: {
          video_title?: string;
          hashtags?: string[];
          tiktok_caption?: string;
          tiktok_hashtags?: string[];
          instagram_caption?: string;
          instagram_hashtags?: string[];
          pinned_comment?: string;
          cover_text?: string;
          scenes?: TikTokScene[];
        };
        providerUsed: string;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/generate-script", {
        method: "POST",
        body: JSON.stringify({
          topicTitle: project.topicTitle,
          topicContext: project.topicContext,
          niche,
          language,
          keys: config,
        }),
      });

      if (res.logs) onLogs(res.logs);
      const scenes = (res.script?.scenes || []).map((s, idx) => ({
        id: s.id || `scene_${idx + 1}`,
        voice_text: s.voice_text || "",
        video_query: s.video_query || "technology dark abstract",
        duration_sec: Number(s.duration_sec) || 5,
      }));
      const nextVideoTitle = res.script?.video_title || project.topicTitle;
      const nextHashtags = Array.isArray(res.script?.hashtags) ? res.script.hashtags : [];
      const fallbackSocial = buildFallbackSocialCaptions(
        {
          topicTitle: project.topicTitle,
          videoTitle: nextVideoTitle,
          hashtags: nextHashtags,
          scenes,
        },
        language
      );
      const nextSocial: SocialCaptions = {
        tiktokCaption: res.script?.tiktok_caption?.trim() || fallbackSocial.tiktokCaption,
        tiktokHashtags:
          Array.isArray(res.script?.tiktok_hashtags) && res.script.tiktok_hashtags.length > 0
            ? res.script.tiktok_hashtags
            : fallbackSocial.tiktokHashtags,
        instagramCaption:
          res.script?.instagram_caption?.trim() || fallbackSocial.instagramCaption,
        instagramHashtags:
          Array.isArray(res.script?.instagram_hashtags) && res.script.instagram_hashtags.length > 0
            ? res.script.instagram_hashtags
            : fallbackSocial.instagramHashtags,
        pinnedComment: res.script?.pinned_comment?.trim() || fallbackSocial.pinnedComment,
        coverText: res.script?.cover_text?.trim() || fallbackSocial.coverText,
      };

      onChange({
        ...project,
        videoTitle: nextVideoTitle,
        hashtags: nextHashtags,
        social: nextSocial,
        scenes,
      });
      setActiveSceneIdx(0);
    } catch (err) {
      const eObj = err as Error & { logs?: Omit<LogEntry, "id">[] };
      if (eObj.logs) onLogs(eObj.logs);
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "Script Generator",
          message: eObj.message || "Ошибка генерации сценария",
        },
      ]);
    } finally {
      setGeneratingScript(false);
    }
  };

  const fetchPexelsForScene = async (sceneIndex: number) => {
    const target = project.scenes[sceneIndex];
    if (!target) return;
    try {
      const res = await apiRequest<{
        data: {
          videos?: Array<{
            image?: string;
            video_files?: Array<{ link?: string; height?: number }>;
          }>;
        };
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/pexels/search", {
        method: "POST",
        body: JSON.stringify({
          query: target.video_query,
          type: "video",
          orientation: "portrait",
          perPage: 3,
          keys: config,
        }),
      });
      if (res.logs) onLogs(res.logs);

      const firstVid = res.data?.videos?.[0];
      if (firstVid) {
        const files = [...(firstVid.video_files || [])].sort(
          (a, b) => Math.abs((a.height || 0) - 1280) - Math.abs((b.height || 0) - 1280)
        );
        const videoLink = files[0]?.link || "";
        const nextScenes = project.scenes.map((s, idx) =>
          idx === sceneIndex
            ? {
                ...s,
                pexels_video_url: videoLink,
                pexels_thumbnail: firstVid.image || "",
              }
            : s
        );
        onChange({ ...project, scenes: nextScenes });
        setActiveSceneIdx(sceneIndex);
      }
    } catch (err) {
      const eObj = err as Error & { logs?: Omit<LogEntry, "id">[] };
      if (eObj.logs) onLogs(eObj.logs);
    }
  };

  const handleAssembleVideo = async () => {
    if (project.scenes.length === 0) return;
    setRendering(true);
    setOutputVideoUrl(null);

    // If Python FastAPI mode is active, run real server FFmpeg + edge-tts job
    if (config.backendMode === "python") {
      try {
        setStage("tts");
        setProgress(5);
        setStageMessage("Отправка задачи в Python FastAPI (edge-tts + FFmpeg)...");

        const startRes = await apiRequest<{ jobId: string }>(
          config,
          "/api/render-video",
          {
            method: "POST",
            body: JSON.stringify({
              voice: project.voice,
              scenes: project.scenes,
              subtitles: project.subtitles,
              musicVolume: project.musicVolume,
              musicMood: project.musicMood || "ambient",
              keys: config,
            }),
          }
        );

        const base = getApiBaseUrl(config);
        let finished = false;
        while (!finished) {
          await new Promise((r) => setTimeout(r, 1200));
          const st = await apiRequest<{
            stage: PipelineStage;
            progress: number;
            message: string;
            outputUrl?: string;
            filename?: string;
          }>(config, `/api/render-status/${startRes.jobId}`);

          setStage(st.stage);
          setProgress(st.progress);
          setStageMessage(st.message);

          if (st.stage === "done" && st.outputUrl) {
            setOutputVideoUrl(`${base}${st.outputUrl}`);
            setOutputFilename(st.filename || "tiktok_video.mp4");
            finished = true;
          } else if (st.stage === "error") {
            throw new Error(st.message);
          }
        }
      } catch (err) {
        setStage("error");
        setStageMessage(err instanceof Error ? err.message : "Ошибка сборки");
      } finally {
        setRendering(false);
      }
      return;
    }

    // Integrated Studio Mode: Real TTS + Pexels Search + Canvas 9:16 Assembly
    try {
      setStage("tts");
      setProgress(10);
      setStageMessage("Синтез голосовой озвучки...");
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "info",
          source: "Video Pipeline",
          message: `Этап 1/4: Озвучка (${project.voice}) для ${project.scenes.length} сцен`,
        },
      ]);

      const updatedScenes = [...project.scenes];
      for (let i = 0; i < updatedScenes.length; i++) {
        try {
          const ttsRes = await apiRequest<{
            audioBase64: string;
            logs?: Omit<LogEntry, "id">[];
          }>(config, "/api/tts", {
            method: "POST",
            body: JSON.stringify({
              text: updatedScenes[i].voice_text,
              voice: project.voice,
              keys: config,
            }),
          });
          if (ttsRes.logs) onLogs(ttsRes.logs);
          updatedScenes[i] = {
            ...updatedScenes[i],
            audio_base64: ttsRes.audioBase64,
          };
        } catch (err) {
          const eObj = err as Error & { logs?: Omit<LogEntry, "id">[] };
          if (eObj.logs) onLogs(eObj.logs);
        }
        setProgress(10 + Math.round((25 * (i + 1)) / updatedScenes.length));
      }

      // Stage 2: Pexels video search
      setStage("pexels");
      setProgress(38);
      setStageMessage("Поиск вертикальных футажей Pexels...");
      for (let i = 0; i < updatedScenes.length; i++) {
        if (!updatedScenes[i].pexels_video_url && config.pexelsKey.trim()) {
          try {
            const pRes = await apiRequest<{
              data: {
                videos?: Array<{
                  image?: string;
                  video_files?: Array<{ link?: string; height?: number }>;
                }>;
              };
              logs?: Omit<LogEntry, "id">[];
            }>(config, "/api/pexels/search", {
              method: "POST",
              body: JSON.stringify({
                query: updatedScenes[i].video_query,
                type: "video",
                orientation: "portrait",
                perPage: 2,
                keys: config,
              }),
            });
            if (pRes.logs) onLogs(pRes.logs);
            const firstVid = pRes.data?.videos?.[0];
            if (firstVid) {
              const files = [...(firstVid.video_files || [])].sort(
                (a, b) => Math.abs((a.height || 0) - 1280) - Math.abs((b.height || 0) - 1280)
              );
              updatedScenes[i] = {
                ...updatedScenes[i],
                pexels_video_url: files[0]?.link || "",
                pexels_thumbnail: firstVid.image || "",
              };
            }
          } catch {
            // continue with gradient fallback if Pexels unavailable
          }
        }
        setProgress(38 + Math.round((30 * (i + 1)) / updatedScenes.length));
      }

      onChange({ ...project, scenes: updatedScenes });

      // Stage 3 & 4: Subtitles + Canvas/WebAudio Assembly
      const assembled = await assembleVideoInBrowser(
        updatedScenes,
        project.subtitles,
        project.musicVolume,
        (p) => {
          setStage(p.stage);
          setProgress(p.progress);
          setStageMessage(p.message);
        },
        project.musicMood || "ambient"
      );

      setOutputVideoUrl(assembled.blobUrl);
      setOutputFilename(assembled.filename);
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "success",
          source: "Video Pipeline",
          message: `Ролик собран и готов к скачиванию (${assembled.filename})`,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Ошибка сборки видео";
      setStage("error");
      setStageMessage(msg);
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "Video Pipeline",
          message: msg,
        },
      ]);
    } finally {
      setRendering(false);
    }
  };

  const updateScene = (idx: number, patch: Partial<TikTokScene>) => {
    const next = project.scenes.map((s, i) => (i === idx ? { ...s, ...patch } : s));
    onChange({ ...project, scenes: next });
  };

  const addScene = () => {
    const next: TikTokScene = {
      id: `scene_${Date.now()}`,
      voice_text: "Новый тезис для следующей сцены ролика.",
      video_query: "futuristic abstract technology",
      duration_sec: 5,
    };
    onChange({ ...project, scenes: [...project.scenes, next] });
  };

  const removeScene = (idx: number) => {
    if (project.scenes.length <= 1) return;
    const next = project.scenes.filter((_, i) => i !== idx);
    onChange({ ...project, scenes: next });
    if (activeSceneIdx >= next.length) {
      setActiveSceneIdx(Math.max(0, next.length - 1));
    }
  };

  const social: SocialCaptions =
    project.social || buildFallbackSocialCaptions(project, language);

  const updateSocial = (patch: Partial<SocialCaptions>) => {
    onChange({
      ...project,
      social: { ...social, ...patch },
    });
  };

  const regenerateLocalCaptions = () => {
    onChange({
      ...project,
      social: buildFallbackSocialCaptions(project, language),
    });
  };

  const copyTextWithFeedback = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  };

  const copyCurrentPost = () => {
    if (socialTab === "tiktok") {
      return copyTextWithFeedback(
        "tiktok",
        formatPostText(social.tiktokCaption, social.tiktokHashtags, false)
      );
    }
    if (socialTab === "instagram") {
      return copyTextWithFeedback(
        "instagram",
        formatPostText(social.instagramCaption, social.instagramHashtags, true)
      );
    }
    return copyTextWithFeedback("pinned", social.pinnedComment.trim());
  };

  const copyAllSocial = () =>
    copyTextWithFeedback(
      "all",
      formatAllCaptionsTxt(project.videoTitle || project.topicTitle, social, language)
    );

  const activeStageIndex = STAGES.findIndex((s) => s.id === stage);

  return (
    <div className="max-w-7xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 tracking-tight">
            Генератор TikTok и Shorts (9:16)
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Редактор сценария, озвучка edge-tts, подбор футажей Pexels и автоматическая сборка вертикального ролика.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleGenerateScript}
            disabled={generatingScript || !project.topicTitle.trim()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700/80 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {generatingScript ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wand2 className="w-3.5 h-3.5 text-indigo-400" />
            )}
            Сгенерировать сценарий
          </button>

          <button
            type="button"
            onClick={handleAssembleVideo}
            disabled={rendering || project.scenes.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {rendering ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Film className="w-3.5 h-3.5" />
            )}
            Собрать MP4-ролик
          </button>
        </div>
      </div>

      {/* Main 2-column Editor + Preview Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Editor */}
        <div className="lg:col-span-7 space-y-5">
          {/* Topic & Voice Settings */}
          <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="tiktok-topic"
                className="block text-xs font-medium text-slate-300"
              >
                Тема ролика
              </label>
              <input
                id="tiktok-topic"
                type="text"
                value={project.topicTitle}
                onChange={(e) =>
                  onChange({ ...project, topicTitle: e.target.value })
                }
                placeholder="Введите тему или выберите идею в «Радаре трендов»"
                className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="voice-select"
                  className="block text-xs font-medium text-slate-300"
                >
                  Голос озвучки (edge-tts)
                </label>
                <select
                  id="voice-select"
                  value={project.voice}
                  onChange={(e) =>
                    onChange({
                      ...project,
                      voice: e.target.value as TikTokProject["voice"],
                    })
                  }
                  className="w-full px-3.5 py-2 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  <option value="ru-RU-DmitryNeural">
                    ru-RU-DmitryNeural (Мужской · RU)
                  </option>
                  <option value="ru-RU-SvetlanaNeural">
                    ru-RU-SvetlanaNeural (Женский · RU)
                  </option>
                  <option value="en-US-ChristopherNeural">
                    en-US-ChristopherNeural (Мужской · EN)
                  </option>
                </select>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-slate-300">
                  <span className="inline-flex items-center gap-1.5">
                    <Volume2 className="w-3.5 h-3.5 text-slate-400" />
                    Фоновая музыка (тихо)
                  </span>
                  <span className="font-mono text-slate-400 tabular-nums">
                    {project.musicMood === "off" ? "выкл." : `${Math.round(project.musicVolume * 100)}%`}
                  </span>
                </div>
                <select
                  value={project.musicMood || "ambient"}
                  onChange={(e) =>
                    onChange({
                      ...project,
                      musicMood: e.target.value as MusicMood,
                    })
                  }
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
                >
                  <option value="ambient">Спокойный Ambient</option>
                  <option value="lofi">Тёплый Lo-Fi</option>
                  <option value="pulse">Лёгкий Tech Pulse</option>
                  <option value="off">Без музыки</option>
                </select>
                <input
                  type="range"
                  min={0}
                  max={0.4}
                  step={0.01}
                  disabled={project.musicMood === "off"}
                  value={project.musicVolume}
                  onChange={(e) =>
                    onChange({
                      ...project,
                      musicVolume: parseFloat(e.target.value),
                    })
                  }
                  className="w-full accent-indigo-500 cursor-pointer disabled:opacity-40"
                />
              </div>
            </div>
          </div>

          {/* Subtitle Style Controls */}
          <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">
                Настройки субтитров
              </h2>
              <button
                type="button"
                onClick={() =>
                  onChange({
                    ...project,
                    subtitles: {
                      ...project.subtitles,
                      centerPosition: !project.subtitles.centerPosition,
                    },
                  })
                }
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  project.subtitles.centerPosition
                    ? "bg-indigo-600/20 border-indigo-500/60 text-indigo-300"
                    : "bg-[#0B0F17] border-slate-800 text-slate-400"
                }`}
              >
                {project.subtitles.centerPosition
                  ? "Позиция: по центру"
                  : "Позиция: снизу"}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-slate-400">
                  <span>Размер шрифта</span>
                  <span className="font-mono tabular-nums">
                    {project.subtitles.fontSize}px
                  </span>
                </div>
                <input
                  type="range"
                  min={36}
                  max={92}
                  step={2}
                  value={project.subtitles.fontSize}
                  onChange={(e) =>
                    onChange({
                      ...project,
                      subtitles: {
                        ...project.subtitles,
                        fontSize: Number(e.target.value),
                      },
                    })
                  }
                  className="w-full accent-indigo-500 cursor-pointer"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs text-slate-400">
                  Цвет текста
                </label>
                <div className="flex items-center gap-2 bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-1.5">
                  <input
                    type="color"
                    value={project.subtitles.textColor}
                    onChange={(e) =>
                      onChange({
                        ...project,
                        subtitles: {
                          ...project.subtitles,
                          textColor: e.target.value,
                        },
                      })
                    }
                    className="w-6 h-6 bg-transparent border-0 cursor-pointer"
                  />
                  <span className="text-xs font-mono text-slate-300">
                    {project.subtitles.textColor.toUpperCase()}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs text-slate-400">
                  Цвет обводки
                </label>
                <div className="flex items-center gap-2 bg-[#0B0F17] border border-slate-800 rounded-lg px-2.5 py-1.5">
                  <input
                    type="color"
                    value={project.subtitles.outlineColor}
                    onChange={(e) =>
                      onChange({
                        ...project,
                        subtitles: {
                          ...project.subtitles,
                          outlineColor: e.target.value,
                        },
                      })
                    }
                    className="w-6 h-6 bg-transparent border-0 cursor-pointer"
                  />
                  <span className="text-xs font-mono text-slate-300">
                    {project.subtitles.outlineColor.toUpperCase()}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Scenes List */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">
                Сцены сценария ({project.scenes.length})
              </h2>
              <button
                type="button"
                onClick={addScene}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-300 hover:text-indigo-200 bg-indigo-950/50 border border-indigo-800/50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Добавить сцену
              </button>
            </div>

            <div className="space-y-3">
              {project.scenes.map((scene, idx) => (
                <div
                  key={scene.id}
                  onClick={() => setActiveSceneIdx(idx)}
                  className={`bg-[#111827] border rounded-xl p-4 space-y-3 transition-colors cursor-pointer ${
                    activeSceneIdx === idx
                      ? "border-indigo-500/70"
                      : "border-slate-800/90 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono font-medium text-slate-400 tabular-nums">
                      Сцена {String(idx + 1).padStart(2, "0")} · ~{scene.duration_sec}с
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          fetchPexelsForScene(idx);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-300 hover:text-white bg-[#0B0F17] border border-slate-800 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Подобрать фон
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeScene(idx);
                        }}
                        disabled={project.scenes.length <= 1}
                        aria-label="Удалить сцену"
                        className="p-1.5 text-slate-500 hover:text-rose-400 disabled:opacity-30 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-400">
                      Текст озвучки (voice_text)
                    </label>
                    <textarea
                      rows={2}
                      value={scene.voice_text}
                      onChange={(e) =>
                        updateScene(idx, { voice_text: e.target.value })
                      }
                      className="w-full px-3 py-2 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500 resize-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-slate-400">
                      Запрос видеофона Pexels (video_query)
                    </label>
                    <input
                      type="text"
                      value={scene.video_query}
                      onChange={(e) =>
                        updateScene(idx, { video_query: e.target.value })
                      }
                      className="w-full px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-200 focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: 9:16 Player Preview + Render Pipeline + Output */}
        <div className="lg:col-span-5 space-y-5 lg:sticky lg:top-6">
          {/* Render Pipeline Stages */}
          {stage !== "idle" && (
            <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-200">
                  {stageMessage || "Выполнение пайплайна"}
                </span>
                <span className="font-mono text-indigo-400 tabular-nums">
                  {progress}%
                </span>
              </div>

              <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    stage === "error"
                      ? "bg-rose-500"
                      : stage === "done"
                      ? "bg-emerald-500"
                      : "bg-indigo-500"
                  }`}
                  style={{ width: `${progress}%` }}
                />
              </div>

              <div className="grid grid-cols-4 gap-1.5 pt-1">
                {STAGES.map((st, idx) => {
                  const isDone =
                    stage === "done" ||
                    (activeStageIndex !== -1 && idx < activeStageIndex);
                  const isActive = stage === st.id;
                  return (
                    <div
                      key={st.id}
                      className={`text-[11px] px-2 py-1 rounded text-center truncate ${
                        isDone
                          ? "bg-emerald-950/60 text-emerald-300"
                          : isActive
                          ? "bg-indigo-950/80 text-indigo-300 font-medium"
                          : "bg-[#0B0F17] text-slate-500"
                      }`}
                    >
                      {st.label}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 9:16 Preview or Final Video Player */}
          <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-4 flex flex-col items-center gap-4">
            <div className="w-full flex items-center justify-between text-xs text-slate-400">
              <span>
                {outputVideoUrl ? "Готовый ролик" : "Превью 9:16 (1080×1920)"}
              </span>
              {!outputVideoUrl && (
                <button
                  type="button"
                  onClick={() => setIsPlayingPreview((p) => !p)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                >
                  {isPlayingPreview ? (
                    <>
                      <Pause className="w-3 h-3" /> Пауза
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3" /> Проиграть сцены
                    </>
                  )}
                </button>
              )}
            </div>

            {outputVideoUrl ? (
              <div className="w-full max-w-[310px] space-y-3">
                <video
                  src={outputVideoUrl}
                  controls
                  autoPlay
                  playsInline
                  className="w-full aspect-[9/16] rounded-xl bg-black border border-slate-800 object-cover"
                />
                <a
                  href={outputVideoUrl}
                  download={outputFilename}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Download className="w-4 h-4" />
                  Скачать MP4
                </a>
              </div>
            ) : (
              <div className="relative w-full max-w-[310px] aspect-[9/16] rounded-xl overflow-hidden bg-[#070B14] border border-slate-800 flex items-center justify-center">
                {activeScene?.pexels_video_url ? (
                  <video
                    key={activeScene.pexels_video_url}
                    src={activeScene.pexels_video_url}
                    autoPlay
                    muted
                    loop
                    playsInline
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                ) : activeScene?.pexels_thumbnail ? (
                  <img
                    src={activeScene.pexels_thumbnail}
                    alt={activeScene.video_query}
                    referrerPolicy="no-referrer"
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                ) : (
                  <div className="absolute inset-0 bg-gradient-to-b from-slate-900 via-[#101729] to-indigo-950/70" />
                )}

                <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-black/40" />

                {/* Top Scene Indicator */}
                <div className="absolute top-3 left-3 right-3 flex items-center justify-between text-[11px] font-mono text-slate-200/90 tabular-nums">
                  <span>
                    Сцена {activeSceneIdx + 1}/{project.scenes.length}
                  </span>
                  <span className="truncate max-w-[160px] text-slate-400">
                    {activeScene?.video_query}
                  </span>
                </div>

                {/* Live Subtitle Preview */}
                <div
                  className={`absolute left-4 right-4 text-center px-2 ${
                    project.subtitles.centerPosition
                      ? "top-1/2 -translate-y-1/2"
                      : "bottom-12"
                  }`}
                >
                  <p
                    className="font-display font-extrabold leading-tight break-words"
                    style={{
                      fontSize: `${Math.max(15, Math.round(project.subtitles.fontSize * 0.34))}px`,
                      color: project.subtitles.textColor,
                      WebkitTextStroke: `1.5px ${project.subtitles.outlineColor}`,
                      textShadow: `0 2px 10px ${project.subtitles.outlineColor}`,
                    }}
                  >
                    {activeScene?.voice_text || "Текст субтитров..."}
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Social Captions & Hashtags Block (TikTok + Instagram Reels) */}
          <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200">
                Посты для публикации
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={regenerateLocalCaptions}
                  title="Пересобрать описания из сценария"
                  className="inline-flex items-center justify-center p-1.5 text-slate-400 hover:text-slate-100 bg-slate-800/80 hover:bg-slate-700 rounded-md transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={copyAllSocial}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedKey === "all" ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-400" />
                      Всё скопировано
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Всё (.txt)
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "tiktok", label: "TikTok" },
                  { id: "instagram", label: "Instagram" },
                  { id: "pinned", label: "Закреп" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSocialTab(tab.id)}
                  className={`py-1.5 px-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                    socialTab === tab.id
                      ? "bg-indigo-600/20 border-indigo-500/70 text-indigo-200"
                      : "bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] text-slate-400">
                Текст на обложку
              </label>
              <input
                type="text"
                value={social.coverText}
                onChange={(e) => updateSocial({ coverText: e.target.value })}
                className="w-full px-3 py-1.5 text-xs font-semibold uppercase tracking-wide bg-[#0B0F17] border border-slate-800 rounded-lg text-amber-300 focus:outline-none focus:border-indigo-500"
              />
            </div>

            {socialTab === "tiktok" && (
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Описание для TikTok</span>
                    <span className="font-mono tabular-nums">
                      {social.tiktokCaption.length} симв.
                    </span>
                  </div>
                  <textarea
                    rows={4}
                    value={social.tiktokCaption}
                    onChange={(e) =>
                      updateSocial({ tiktokCaption: e.target.value })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500 resize-y leading-relaxed"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Хэштеги TikTok</span>
                    <span className="font-mono tabular-nums">
                      {social.tiktokHashtags.length} шт.
                    </span>
                  </div>
                  <input
                    type="text"
                    value={social.tiktokHashtags.join(" ")}
                    onChange={(e) =>
                      updateSocial({
                        tiktokHashtags: normalizeHashtags(e.target.value, [], 15),
                      })
                    }
                    className="w-full px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-indigo-300 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            )}

            {socialTab === "instagram" && (
              <div className="space-y-2.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Описание для Instagram Reels</span>
                    <span className="font-mono tabular-nums">
                      {social.instagramCaption.length} симв.
                    </span>
                  </div>
                  <textarea
                    rows={6}
                    value={social.instagramCaption}
                    onChange={(e) =>
                      updateSocial({ instagramCaption: e.target.value })
                    }
                    className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500 resize-y leading-relaxed"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Хэштеги Instagram</span>
                    <span className="font-mono tabular-nums">
                      {social.instagramHashtags.length} шт.
                    </span>
                  </div>
                  <input
                    type="text"
                    value={social.instagramHashtags.join(" ")}
                    onChange={(e) =>
                      updateSocial({
                        instagramHashtags: normalizeHashtags(e.target.value, [], 20),
                      })
                    }
                    className="w-full px-3 py-1.5 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-indigo-300 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            )}

            {socialTab === "pinned" && (
              <div className="space-y-1">
                <label className="block text-[11px] text-slate-400">
                  Закреплённый комментарий (поднимает вовлечённость)
                </label>
                <textarea
                  rows={3}
                  value={social.pinnedComment}
                  onChange={(e) =>
                    updateSocial({ pinnedComment: e.target.value })
                  }
                  className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500 resize-y leading-relaxed"
                />
              </div>
            )}

            <button
              type="button"
              onClick={copyCurrentPost}
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors cursor-pointer"
            >
              {copiedKey === socialTab ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  Скопировано!
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  {socialTab === "tiktok"
                    ? "Скопировать пост для TikTok"
                    : socialTab === "instagram"
                    ? "Скопировать пост для Instagram"
                    : "Скопировать коммент"}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
