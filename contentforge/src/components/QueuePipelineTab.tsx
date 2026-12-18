import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Download,
  FileUp,
  Loader2,
  Pause,
  Play,
  Plus,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  ApiKeysConfig,
  LogEntry,
  QueueItem,
  QueueState,
  TikTokProject,
} from "../types";
import { apiRequest, getApiBaseUrl } from "../utils/api";

interface QueuePipelineTabProps {
  config: ApiKeysConfig;
  onLogs: (entries: Omit<LogEntry, "id">[]) => void;
  onOpenInTikTok: (item: QueueItem) => void;
  defaultProject: TikTokProject;
}

const STATUS_LABELS: Record<QueueItem["status"], string> = {
  pending: "В очереди",
  script: "Сценарий (LLM)",
  tts: "Озвучка",
  pexels: "Футажи Pexels",
  rendering: "Рендер FFmpeg",
  done: "Готово",
  error: "Ошибка",
};

export const QueuePipelineTab: React.FC<QueuePipelineTabProps> = ({
  config,
  onLogs,
  onOpenInTikTok,
  defaultProject,
}) => {
  const [queue, setQueue] = useState<QueueState>({
    running: false,
    paused: false,
    pauseSeconds: 45,
    fallbackToTrends: true,
    niche: "Технологии и AI",
    language: "ru",
    voice: defaultProject.voice,
    nextResumeAt: null,
    items: [],
  });
  const [topicsText, setTopicsText] = useState(
    "Почему ИИ-агенты заменят рутинный софт в 2026\n3 скрытые функции нейросетей для бизнеса\nКак автоматизировать монтаж вертикальных видео"
  );
  const [busyAction, setBusyAction] = useState(false);
  const [countdownSec, setCountdownSec] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const fetchQueue = useCallback(async () => {
    try {
      const res = await apiRequest<{
        queue: QueueState;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/queue");
      setQueue(res.queue);
    } catch {
      // silent polling error
    }
  }, [config]);

  useEffect(() => {
    fetchQueue();
    const timer = window.setInterval(fetchQueue, 2500);
    return () => window.clearInterval(timer);
  }, [fetchQueue]);

  useEffect(() => {
    if (!queue.nextResumeAt) {
      setCountdownSec(null);
      return;
    }
    const updateCountdown = () => {
      const diff = Math.max(
        0,
        Math.ceil((new Date(queue.nextResumeAt!).getTime() - Date.now()) / 1000)
      );
      setCountdownSec(diff);
    };
    updateCountdown();
    const t = window.setInterval(updateCountdown, 500);
    return () => window.clearInterval(t);
  }, [queue.nextResumeAt]);

  const handleAddTopics = async () => {
    const lines = topicsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return;
    setBusyAction(true);
    try {
      const res = await apiRequest<{
        queue: QueueState;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/queue/add", {
        method: "POST",
        body: JSON.stringify({ topics: lines }),
      });
      setQueue(res.queue);
      if (res.logs) onLogs(res.logs);
      setTopicsText("");
    } catch (err) {
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "Queue",
          message: err instanceof Error ? err.message : "Ошибка добавления тем",
        },
      ]);
    } finally {
      setBusyAction(false);
    }
  };

  const handleUploadTxt = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setTopicsText((prev) => (prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim()));
    e.target.value = "";
  };

  const handleUpdateSettings = async (patch: Partial<QueueState>) => {
    const next = { ...queue, ...patch };
    setQueue(next);
    try {
      await apiRequest(config, "/api/queue/settings", {
        method: "POST",
        body: JSON.stringify({
          pauseSeconds: next.pauseSeconds,
          fallbackToTrends: next.fallbackToTrends,
          niche: next.niche,
          language: next.language,
          voice: next.voice,
          keys: config,
        }),
      });
    } catch {
      // ignore
    }
  };

  const handleStartQueue = async () => {
    setBusyAction(true);
    try {
      // If textarea still has un-added topics, add them automatically on start
      const pendingLines = topicsText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (pendingLines.length > 0 && queue.items.filter((i) => i.status === "pending").length === 0) {
        await apiRequest(config, "/api/queue/add", {
          method: "POST",
          body: JSON.stringify({ topics: pendingLines }),
        });
        setTopicsText("");
      }

      const res = await apiRequest<{ queue: QueueState }>(
        config,
        "/api/queue/start",
        {
          method: "POST",
          body: JSON.stringify({
            pauseSeconds: queue.pauseSeconds,
            fallbackToTrends: queue.fallbackToTrends,
            niche: queue.niche,
            language: queue.language,
            voice: queue.voice,
            keys: config,
          }),
        }
      );
      setQueue(res.queue);
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "success",
          source: "Queue Worker",
          message: "Конвейер запущен в фоновом режиме (сохранение в queue.json)",
        },
      ]);
    } catch (err) {
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "Queue Worker",
          message: err instanceof Error ? err.message : "Ошибка запуска очереди",
        },
      ]);
    } finally {
      setBusyAction(false);
    }
  };

  const handlePauseQueue = async () => {
    setBusyAction(true);
    try {
      const res = await apiRequest<{
        queue: QueueState;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/queue/pause", { method: "POST" });
      setQueue(res.queue);
      if (res.logs) onLogs(res.logs);
    } finally {
      setBusyAction(false);
    }
  };

  const handleClearCompleted = async () => {
    setBusyAction(true);
    try {
      const res = await apiRequest<{
        queue: QueueState;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/queue/clear-completed", { method: "POST" });
      setQueue(res.queue);
      if (res.logs) onLogs(res.logs);
    } finally {
      setBusyAction(false);
    }
  };

  const apiBase = getApiBaseUrl(config);
  const pendingCount = queue.items.filter((i) => i.status === "pending").length;
  const doneCount = queue.items.filter((i) => i.status === "done").length;

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 tracking-tight">
            Очередь и фоновый конвейер
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Пакетная генерация роликов в фоне с сохранением состояния в queue.json и паузой между запусками.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {queue.running && !queue.paused ? (
            <button
              type="button"
              onClick={handlePauseQueue}
              disabled={busyAction}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-amber-200 bg-amber-950/60 hover:bg-amber-900/60 border border-amber-700/60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Pause className="w-3.5 h-3.5" />
              Пауза
            </button>
          ) : (
            <button
              type="button"
              onClick={handleStartQueue}
              disabled={busyAction}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Запустить очередь
            </button>
          )}

          <button
            type="button"
            onClick={handleClearCompleted}
            disabled={busyAction}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-800 border border-slate-700/80 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Очистить завершенные
          </button>
        </div>
      </div>

      {/* Input & Pipeline Configuration */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-7 bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="queue-topics-input"
              className="text-sm font-semibold text-slate-100"
            >
              Список тем (1 строка = 1 тема)
            </label>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,text/plain"
                onChange={handleUploadTxt}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-[#0B0F17] hover:bg-slate-800 border border-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <FileUp className="w-3.5 h-3.5 text-indigo-400" />
                Загрузить из .txt
              </button>
            </div>
          </div>

          <textarea
            id="queue-topics-input"
            rows={5}
            value={topicsText}
            onChange={(e) => setTopicsText(e.target.value)}
            placeholder="Введите по одной теме на строку..."
            className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500 resize-y"
          />

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              Строк к добавлению:{" "}
              {topicsText.split(/\r?\n/).filter((l) => l.trim()).length}
            </span>
            <button
              type="button"
              onClick={handleAddTopics}
              disabled={busyAction || !topicsText.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-100 bg-slate-800 hover:bg-slate-700 border border-slate-700/80 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Добавить в очередь
            </button>
          </div>
        </div>

        {/* Right: Settings */}
        <div className="lg:col-span-5 bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-100">
            Параметры конвейера
          </h2>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="pause-sec-input"
                className="block text-xs text-slate-400"
              >
                Пауза между роликами (сек)
              </label>
              <input
                id="pause-sec-input"
                type="number"
                min={0}
                max={3600}
                value={queue.pauseSeconds}
                onChange={(e) =>
                  handleUpdateSettings({
                    pauseSeconds: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500 tabular-nums"
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="queue-lang-select"
                className="block text-xs text-slate-400"
              >
                Язык сценариев
              </label>
              <select
                id="queue-lang-select"
                value={queue.language}
                onChange={(e) =>
                  handleUpdateSettings({
                    language: e.target.value as "ru" | "en",
                  })
                }
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                <option value="ru">Русский</option>
                <option value="en">English</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="queue-voice-select"
                className="block text-xs text-slate-400"
              >
                Голос озвучки
              </label>
              <select
                id="queue-voice-select"
                value={queue.voice}
                onChange={(e) =>
                  handleUpdateSettings({
                    voice: e.target.value as QueueState["voice"],
                  })
                }
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
              >
                <option value="ru-RU-DmitryNeural">ru-RU-DmitryNeural</option>
                <option value="ru-RU-SvetlanaNeural">ru-RU-SvetlanaNeural</option>
                <option value="en-US-ChristopherNeural">en-US-ChristopherNeural</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="queue-niche-input"
                className="block text-xs text-slate-400"
              >
                Ниша для трендов
              </label>
              <input
                id="queue-niche-input"
                type="text"
                value={queue.niche}
                onChange={(e) => handleUpdateSettings({ niche: e.target.value })}
                className="w-full px-3 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
            <div className="space-y-0.5">
              <div className="text-xs font-medium text-slate-200">
                Если своих тем нет — брать из Радара трендов
              </div>
              <div className="text-[11px] text-slate-400">
                Автоматический поиск виральных тем при пустой очереди
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={queue.fallbackToTrends}
              onClick={() =>
                handleUpdateSettings({
                  fallbackToTrends: !queue.fallbackToTrends,
                })
              }
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
                queue.fallbackToTrends ? "bg-indigo-600" : "bg-slate-700"
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                  queue.fallbackToTrends ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400 px-1">
        <div className="flex items-center gap-3 tabular-nums">
          <span>
            Статус воркера:{" "}
            <strong className={queue.running ? "text-emerald-400" : "text-slate-300"}>
              {queue.running ? "Работает в фоне" : queue.paused ? "На паузе" : "Остановлен"}
            </strong>
          </span>
          <span>·</span>
          <span>В очереди: {pendingCount}</span>
          <span>·</span>
          <span>Готово: {doneCount}</span>
        </div>

        {countdownSec !== null && countdownSec > 0 && (
          <div className="inline-flex items-center gap-1.5 font-mono text-amber-300 tabular-nums">
            <Clock className="w-3.5 h-3.5" />
            Следующий запуск через {countdownSec}с
          </div>
        )}
      </div>

      {/* Queue Items Table */}
      <div className="bg-[#111827] border border-slate-800/90 rounded-xl overflow-hidden">
        {queue.items.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            Очередь пуста. Добавьте темы выше или включите авто-подбор из Радара трендов и нажмите «Запустить очередь».
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {queue.items.map((item, idx) => {
              const isProcessing =
                item.status === "script" ||
                item.status === "tts" ||
                item.status === "pexels" ||
                item.status === "rendering";
              return (
                <div
                  key={item.id}
                  className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 hover:bg-slate-800/20 transition-colors"
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <span className="font-mono tabular-nums text-slate-500">
                        #{String(idx + 1).padStart(2, "0")}
                      </span>
                      <span>·</span>
                      <span>
                        {item.source === "trends" ? "Радар трендов" : "Вручную"}
                      </span>
                      {item.providerUsed && (
                        <>
                          <span>·</span>
                          <span className="truncate">{item.providerUsed}</span>
                        </>
                      )}
                    </div>
                    <div className="text-sm font-medium text-slate-100 truncate">
                      {item.videoTitle || item.topic}
                    </div>
                    {item.error && (
                      <div className="text-xs text-rose-400">{item.error}</div>
                    )}
                  </div>

                  <div className="flex items-center gap-4 shrink-0">
                    <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
                      {isProcessing && (
                        <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
                      )}
                      {item.status === "done" && (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      )}
                      {item.status === "error" && (
                        <XCircle className="w-3.5 h-3.5 text-rose-400" />
                      )}
                      {item.status === "pending" && (
                        <Clock className="w-3.5 h-3.5 text-slate-500" />
                      )}
                      <span
                        className={
                          item.status === "done"
                            ? "text-emerald-400 font-medium"
                            : item.status === "error"
                            ? "text-rose-400 font-medium"
                            : isProcessing
                            ? "text-indigo-300 font-medium"
                            : "text-slate-400"
                        }
                      >
                        {STATUS_LABELS[item.status]}
                      </span>
                    </div>

                    {item.status === "done" && (
                      <div className="flex items-center gap-2">
                        {item.outputUrl && (
                          <a
                            href={`${apiBase}${item.outputUrl}`}
                            download
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-500 rounded-lg transition-colors whitespace-nowrap"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Скачать MP4
                          </a>
                        )}
                        {item.scenes && item.scenes.length > 0 && (
                          <button
                            type="button"
                            onClick={() => onOpenInTikTok(item)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700/80 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Открыть в редакторе
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
