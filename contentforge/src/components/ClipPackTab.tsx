import React, { useRef, useState } from "react";
import {
  Archive,
  Check,
  Copy,
  Download,
  FileArchive,
  Loader2,
  Music,
  Upload,
  Volume2,
} from "lucide-react";
import { ApiKeysConfig, LogEntry, MusicMood } from "../types";
import { apiRequest, getApiBaseUrl } from "../utils/api";

interface ProcessedPackItem {
  id: string;
  topic: string;
  title: string;
  durationSec?: number;
  hashtags?: string[];
  captions?: {
    tiktokPost?: string;
    instagramPost?: string;
    pinnedComment?: string;
    coverText?: string;
  };
  providerUsed?: string;
}

interface ClipPackTabProps {
  config: ApiKeysConfig;
  defaultLanguage: "ru" | "en";
  defaultNiche: string;
  defaultVoice: string;
  onLogs: (entries: Omit<LogEntry, "id">[]) => void;
}

const MUSIC_MOODS: Array<{ id: MusicMood; label: string }> = [
  { id: "ambient", label: "Спокойный Ambient" },
  { id: "lofi", label: "Тёплый Lo-Fi" },
  { id: "pulse", label: "Лёгкий Tech Pulse" },
  { id: "off", label: "Без музыки" },
];

export const ClipPackTab: React.FC<ClipPackTabProps> = ({
  config,
  defaultLanguage,
  defaultNiche,
  defaultVoice,
  onLogs,
}) => {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [mode, setMode] = useState<"clips" | "broll">("clips");
  const [musicMood, setMusicMood] = useState<MusicMood>("ambient");
  const [musicVolume, setMusicVolume] = useState(0.1);
  const [language, setLanguage] = useState<"ru" | "en">(defaultLanguage);
  const [niche, setNiche] = useState(defaultNiche);
  const [makeBanners, setMakeBanners] = useState(true);

  const [processing, setProcessing] = useState(false);
  const [stageMessage, setStageMessage] = useState("");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [outputZipUrl, setOutputZipUrl] = useState<string | null>(null);
  const [outputFilename, setOutputFilename] = useState("contentforge_pack.zip");
  const [items, setItems] = useState<ProcessedPackItem[]>([]);
  const [activeCardTabs, setActiveCardTabs] = useState<Record<string, "tt" | "ig" | "pin">>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const apiBase = getApiBaseUrl(config);

  const handlePickFile = (file: File | null) => {
    setError(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setError("Нужен архив в формате .zip");
      return;
    }
    setSelectedFile(file);
  };

  const handleProcessPack = async () => {
    if (!selectedFile) return;
    if (config.backendMode !== "python") {
      setError(
        "Для распаковки и сборки ZIP-паков через FFmpeg переключите движок на «Python FastAPI» во вкладке «Free LLM API Hub & Ключи» или запускайте через GitHub Actions (Content Factory)."
      );
      return;
    }

    setProcessing(true);
    setError(null);
    setOutputZipUrl(null);
    setItems([]);
    setProgress(2);
    setStageMessage("Загрузка ZIP-архива на сервер...");

    try {
      const form = new FormData();
      form.append("file", selectedFile);
      form.append("mode", mode);
      form.append("niche", niche);
      form.append("language", language);
      form.append("musicVolume", String(musicVolume));
      form.append("musicMood", musicMood);
      form.append("voice", defaultVoice);
      form.append("makeBanners", String(makeBanners));
      form.append("keysJson", JSON.stringify(config));

      const uploadRes = await fetch(`${apiBase}/api/process-clip-pack`, {
        method: "POST",
        body: form,
      });
      const uploadJson = (await uploadRes.json().catch(() => ({}))) as {
        jobId?: string;
        detail?: string;
        error?: string;
      };
      if (!uploadRes.ok || !uploadJson.jobId) {
        throw new Error(uploadJson.detail || uploadJson.error || `HTTP ${uploadRes.status}`);
      }

      const jobId = uploadJson.jobId;
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "info",
          source: "Clip Pack",
          message: `ZIP-архив «${selectedFile.name}» отправлен в обработку (job ${jobId})`,
        },
      ]);

      let done = false;
      while (!done) {
        await new Promise((r) => setTimeout(r, 1400));
        const st = await apiRequest<{
          stage: string;
          progress: number;
          message: string;
          outputUrl?: string;
          filename?: string;
          items?: ProcessedPackItem[];
        }>(config, `/api/render-status/${jobId}`);

        setProgress(st.progress || 0);
        setStageMessage(st.message || "");
        if (st.stage === "done" && st.outputUrl) {
          setOutputZipUrl(`${apiBase}${st.outputUrl}`);
          setOutputFilename(st.filename || "contentforge_pack.zip");
          setItems(st.items || []);
          onLogs([
            {
              timestamp: new Date().toISOString(),
              level: "success",
              source: "Clip Pack",
              message: `Пак готов: ${st.filename || "pack.zip"} (${(st.items || []).length} рол.)`,
            },
          ]);
          done = true;
        } else if (st.stage === "error") {
          throw new Error(st.message || "Ошибка обработки архива");
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Ошибка загрузки ZIP";
      setError(msg);
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "Clip Pack",
          message: msg,
        },
      ]);
    } finally {
      setProcessing(false);
    }
  };

  const copyCaption = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedId(key);
    setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1600);
  };

  const formatMb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 tracking-tight">
            Обработка ZIP-паков нарезки
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Загрузите архив с готовыми клипами или B-roll фонами — сервис приведёт всё к 9:16,
            подложит тихую музыку без авторских прав, соберёт описания для TikTok/Instagram и вернёт готовый ZIP.
          </p>
        </div>

        <button
          type="button"
          onClick={handleProcessPack}
          disabled={processing || !selectedFile}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {processing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Archive className="w-3.5 h-3.5" />
          )}
          Обработать ZIP-пак
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Upload Dropzone */}
        <div className="lg:col-span-7 bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              handlePickFile(e.dataTransfer.files?.[0] || null);
            }}
            onClick={() => inputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors cursor-pointer ${
              dragOver
                ? "border-indigo-400 bg-indigo-950/30"
                : "border-slate-700/90 bg-[#0B0F17] hover:border-indigo-500/70"
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".zip,application/zip"
              onChange={(e) => {
                handlePickFile(e.target.files?.[0] || null);
                e.target.value = "";
              }}
              className="hidden"
            />
            {selectedFile ? (
              <div className="space-y-1.5">
                <FileArchive className="w-9 h-9 text-emerald-400 mx-auto" />
                <div className="text-sm font-semibold text-slate-100 truncate">
                  {selectedFile.name}
                </div>
                <div className="text-xs text-slate-400 font-mono">
                  {formatMb(selectedFile.size)} · нажмите, чтобы выбрать другой архив
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <Upload className="w-9 h-9 text-indigo-400 mx-auto" />
                <div className="text-sm font-semibold text-slate-200">
                  Перетащите .zip архив сюда или нажмите для выбора
                </div>
                <div className="text-xs text-slate-400">
                  Поддерживаются .mp4, .mov, .mkv, .webm внутри архива (до 60 файлов)
                </div>
              </div>
            )}
          </div>

          <div className="bg-[#0B0F17] border border-slate-800/80 rounded-lg p-3.5 text-xs text-slate-400 space-y-1.5 leading-relaxed">
            <div className="font-semibold text-slate-200">Что можно положить внутрь ZIP:</div>
            <div>• Готовые нарезки (<span className="font-mono text-slate-300">.mp4 / .mov / .mkv / .webm</span>) — любые, включая 16:9 (автоматически оформятся в 9:16 с размытым фоном).</div>
            <div>• Рядом с клипом файл <span className="font-mono text-slate-300">имя_клипа.txt</span> (1-я строка — заголовок, дальше контекст) или <span className="font-mono text-slate-300">pack.json</span>.</div>
            <div>• Свой трек (<span className="font-mono text-slate-300">.mp3 / .wav</span>) — если хотите заменить встроенную бесплатную музыку.</div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-200">
              {error}
            </div>
          )}

          {(processing || outputZipUrl) && (
            <div className="space-y-2.5 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-200 font-medium">{stageMessage}</span>
                <span className="font-mono text-indigo-400 tabular-nums">{progress}%</span>
              </div>
              <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    outputZipUrl ? "bg-emerald-500" : "bg-indigo-500"
                  }`}
                  style={{ width: `${progress}%` }}
                />
              </div>
              {outputZipUrl && (
                <a
                  href={outputZipUrl}
                  download={outputFilename}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors"
                >
                  <Download className="w-4 h-4" />
                  Скачать готовый архив ({outputFilename})
                </a>
              )}
            </div>
          )}
        </div>

        {/* Settings Column */}
        <div className="lg:col-span-5 bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">
            Параметры конвейера
          </h2>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setMode("clips")}
              className={`py-2 px-3 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                mode === "clips"
                  ? "bg-indigo-600/20 border-indigo-500/70 text-indigo-200"
                  : "bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              Готовые клипы
            </button>
            <button
              type="button"
              onClick={() => setMode("broll")}
              className={`py-2 px-3 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                mode === "broll"
                  ? "bg-indigo-600/20 border-indigo-500/70 text-indigo-200"
                  : "bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              Фоны B-roll
            </button>
          </div>
          <p className="text-[11px] text-slate-400 -mt-2">
            {mode === "clips"
              ? "Каждый ролик из ZIP получит формат 9:16, тихую музыку, описания для TikTok/Instagram и обложку."
              : "Клипы из ZIP будут использоваться как видеофоны для новых роликов с ИИ-сценарием и озвучкой."}
          </p>

          <div className="space-y-2 pt-2 border-t border-slate-800/80">
            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
              <Music className="w-3.5 h-3.5 text-indigo-400" />
              Бесплатная фоновая музыка
            </label>
            <select
              value={musicMood}
              onChange={(e) => setMusicMood(e.target.value as MusicMood)}
              className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
            >
              {MUSIC_MOODS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>

            {config.backendMode === "python" && musicMood !== "off" && (
              <audio
                key={musicMood}
                controls
                preload="none"
                src={`${apiBase}/api/music-preview/${musicMood}`}
                className="w-full h-8 opacity-90"
              />
            )}

            <div className="space-y-1 pt-1">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <Volume2 className="w-3.5 h-3.5" />
                  Громкость музыки (по умолч. тихо)
                </span>
                <span className="font-mono tabular-nums text-slate-200">
                  {Math.round(musicVolume * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={0.4}
                step={0.01}
                value={musicVolume}
                onChange={(e) => setMusicVolume(parseFloat(e.target.value))}
                className="w-full accent-indigo-500 cursor-pointer"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800/80">
            <div className="space-y-1">
              <label className="block text-xs text-slate-400">Язык постов</label>
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as "ru" | "en")}
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                <option value="ru">Русский</option>
                <option value="en">English</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-xs text-slate-400">Ниша</label>
              <input
                type="text"
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <label className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800/80 text-xs text-slate-200 cursor-pointer">
            <span>Генерировать обложки PNG (1080×1920)</span>
            <input
              type="checkbox"
              checked={makeBanners}
              onChange={(e) => setMakeBanners(e.target.checked)}
              className="w-4 h-4 accent-indigo-500"
            />
          </label>
        </div>
      </div>

      {/* Processed Results List */}
      {items.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-sm font-semibold text-slate-100">
            Обработанные ролики ({items.length})
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {items.map((item) => {
              const tab = activeCardTabs[item.id] || "tt";
              const text =
                tab === "tt"
                  ? item.captions?.tiktokPost || ""
                  : tab === "ig"
                  ? item.captions?.instagramPost || ""
                  : item.captions?.pinnedComment || "";
              const cKey = `${item.id}_${tab}`;
              return (
                <div
                  key={item.id}
                  className="bg-[#111827] border border-slate-800/90 rounded-xl p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-100 truncate">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        {item.durationSec ? `${item.durationSec}с · ` : ""}
                        {item.providerUsed || "pack"}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: "tt", label: "TikTok" },
                        { id: "ig", label: "Instagram" },
                        { id: "pin", label: "Закреп" },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() =>
                          setActiveCardTabs((prev) => ({ ...prev, [item.id]: t.id }))
                        }
                        className={`py-1 text-[11px] font-semibold rounded-md border cursor-pointer ${
                          tab === t.id
                            ? "bg-indigo-600/20 border-indigo-500/70 text-indigo-200"
                            : "bg-[#0B0F17] border-slate-800 text-slate-400"
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <pre className="bg-[#0B0F17] border border-slate-800 rounded-lg p-2.5 text-[11px] text-slate-200 whitespace-pre-wrap max-h-40 overflow-y-auto font-mono">
                    {text}
                  </pre>
                  <button
                    type="button"
                    onClick={() => copyCaption(cKey, text)}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
                  >
                    {copiedId === cKey ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        Скопировано!
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Скопировать
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
