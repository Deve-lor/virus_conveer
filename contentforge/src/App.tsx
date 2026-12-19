import { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  Clapperboard,
  Layers,
  LayoutTemplate,
  Menu,
  Radar,
  Settings2,
  Terminal,
  X,
} from "lucide-react";
import {
  ApiKeysConfig,
  BannerConcept,
  LogEntry,
  QueueItem,
  TabId,
  TikTokProject,
  TrendTopic,
} from "./types";
import { apiRequest, loadApiConfig, saveApiConfig } from "./utils/api";
import { buildFallbackSocialCaptions } from "./utils/socialCopy";
import { ApiRouterTab } from "./components/ApiRouterTab";
import { TrendRadarTab } from "./components/TrendRadarTab";
import { TikTokGeneratorTab } from "./components/TikTokGeneratorTab";
import { ClipPackTab } from "./components/ClipPackTab";
import { BannerGeneratorTab } from "./components/BannerGeneratorTab";
import { QueuePipelineTab } from "./components/QueuePipelineTab";
import { LogConsoleDrawer } from "./components/LogConsoleDrawer";

const NAV_ITEMS: Array<{
  id: TabId;
  label: string;
  icon: typeof Settings2;
}> = [
  { id: "router", label: "Free LLM API Hub & Ключи", icon: Settings2 },
  { id: "trends", label: "Радар трендов", icon: Radar },
  { id: "tiktok", label: "Генератор TikTok", icon: Clapperboard },
  { id: "packs", label: "ZIP-паки нарезки", icon: Archive },
  { id: "banners", label: "Генератор баннеров", icon: LayoutTemplate },
  { id: "queue", label: "Очередь и Конвейер", icon: Layers },
];

const INITIAL_PROJECT: TikTokProject = {
  topicTitle: "Как нейросети автоматизируют создание контента в 2026 году",
  topicContext: "Кейс автоматизации коротких вертикальных видео и рекламы",
  videoTitle: "Как запустить контент-завод на бесплатных LLM за 5 минут",
  hashtags: ["#нейросети", "#контентзавод", "#автоматизация", "#shorts", "#ai"],
  voice: "ru-RU-DmitryNeural",
  musicVolume: 0.1,
  musicMood: "ambient",
  subtitles: {
    fontSize: 58,
    textColor: "#FFFFFF",
    outlineColor: "#000000",
    centerPosition: true,
  },
  scenes: [
    {
      id: "scene_1",
      voice_text:
        "Пока одни тратят часы на монтаж, другие запускают контент-завод за пару кликов.",
      video_query: "futuristic computer screen coding dark",
      duration_sec: 4,
    },
    {
      id: "scene_2",
      voice_text:
        "Сначала радар трендов находит самые виральные обсуждения на Reddit и в RSS.",
      video_query: "data analytics dashboard monitor",
      duration_sec: 5,
    },
    {
      id: "scene_3",
      voice_text:
        "Затем бесплатный пул LLM расписывает цепляющий сценарий на 5 динамичных сцен.",
      video_query: "person typing laptop neon light",
      duration_sec: 5,
    },
    {
      id: "scene_4",
      voice_text:
        "Нейроголос озвучивает текст, а система автоматически подбирает футажи.",
      video_query: "video editing studio timeline",
      duration_sec: 5,
    },
    {
      id: "scene_5",
      voice_text:
        "Сохраняй этот пайплайн, чтобы тестировать десятки гипотез каждую неделю.",
      video_query: "smartphone social media feed vertical",
      duration_sec: 4,
    },
  ],
};
INITIAL_PROJECT.social = buildFallbackSocialCaptions(INITIAL_PROJECT, "ru");

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>("router");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [apiConfig, setApiConfig] = useState<ApiKeysConfig>(() => loadApiConfig());
  const [topics, setTopics] = useState<TrendTopic[]>([]);
  const [selectedLang, setSelectedLang] = useState<"ru" | "en">("ru");
  const [selectedNiche, setSelectedNiche] = useState("Технологии и AI");
  const [tiktokProject, setTiktokProject] = useState<TikTokProject>(INITIAL_PROJECT);
  const [banners, setBanners] = useState<BannerConcept[]>([]);

  const [logs, setLogs] = useState<LogEntry[]>([
    {
      id: "init_log",
      timestamp: new Date().toISOString(),
      level: "info",
      source: "Studio",
      message:
        "Рабочая среда ContentForge готова. Обновите каталог Free LLM API Hub или выберите тренды.",
    },
  ]);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const seenServerLogKeysRef = useRef<Set<string>>(new Set());

  const appendLogs = useCallback((entries: Omit<LogEntry, "id">[]) => {
    if (!entries.length) return;
    setLogs((prev) => [
      ...prev.slice(-180),
      ...entries.map((e, i) => ({
        ...e,
        id: `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
      })),
    ]);
  }, []);

  const handleConfigChange = (next: ApiKeysConfig) => {
    setApiConfig(next);
    saveApiConfig(next);
  };

  const handleTakeTopicToWork = (
    topic: TrendTopic,
    language: "ru" | "en",
    niche: string
  ) => {
    setSelectedLang(language);
    setSelectedNiche(niche);
    setTiktokProject((prev) => ({
      ...prev,
      topicTitle: topic.title,
      topicContext: `${topic.hook} ${topic.why_viral}`.trim(),
      voice:
        language === "en"
          ? "en-US-ChristopherNeural"
          : prev.voice === "en-US-ChristopherNeural"
          ? "ru-RU-DmitryNeural"
          : prev.voice,
    }));
    appendLogs([
      {
        timestamp: new Date().toISOString(),
        level: "info",
        source: "Workflow",
        message: `Тема передана в Генератор TikTok: "${topic.title}"`,
      },
    ]);
    setActiveTab("tiktok");
  };

  const handleOpenQueueItemInTikTok = (item: QueueItem) => {
    setTiktokProject((prev) => {
      const next: TikTokProject = {
        ...prev,
        topicTitle: item.topic,
        videoTitle: item.videoTitle || item.topic,
        hashtags: item.hashtags || prev.hashtags,
        scenes: item.scenes && item.scenes.length > 0 ? item.scenes : prev.scenes,
      };
      const fallback = buildFallbackSocialCaptions(next, selectedLang);
      next.social = {
        tiktokCaption: item.tiktokCaption || fallback.tiktokCaption,
        tiktokHashtags:
          item.tiktokHashtags && item.tiktokHashtags.length > 0
            ? item.tiktokHashtags
            : fallback.tiktokHashtags,
        instagramCaption: item.instagramCaption || fallback.instagramCaption,
        instagramHashtags:
          item.instagramHashtags && item.instagramHashtags.length > 0
            ? item.instagramHashtags
            : fallback.instagramHashtags,
        pinnedComment: item.pinnedComment || fallback.pinnedComment,
        coverText: item.coverText || fallback.coverText,
      };
      return next;
    });
    setActiveTab("tiktok");
  };

  // Sync server-side background logs (especially Queue Worker & Key Rotation)
  useEffect(() => {
    if (apiConfig.backendMode === "python" && apiConfig.pythonBackendUrl) {
      const base = apiConfig.pythonBackendUrl.replace(/\/+$/, "");
      let es: EventSource | null = null;
      try {
        es = new EventSource(`${base}/api/logs/stream`);
        es.onmessage = (ev) => {
          try {
            const parsed = JSON.parse(ev.data) as Omit<LogEntry, "id">;
            const sig = `${parsed.timestamp}|${parsed.source}|${parsed.message}`;
            if (!seenServerLogKeysRef.current.has(sig)) {
              seenServerLogKeysRef.current.add(sig);
              appendLogs([parsed]);
            }
          } catch {
            // ignore
          }
        };
      } catch {
        // ignore
      }
      return () => {
        es?.close();
      };
    }

    const timer = window.setInterval(async () => {
      try {
        const res = await apiRequest<{ logs: Omit<LogEntry, "id">[] }>(
          apiConfig,
          "/api/logs"
        );
        const fresh: Omit<LogEntry, "id">[] = [];
        for (const item of res.logs || []) {
          const sig = `${item.timestamp}|${item.source}|${item.message}`;
          if (!seenServerLogKeysRef.current.has(sig)) {
            seenServerLogKeysRef.current.add(sig);
            fresh.push(item);
          }
        }
        if (fresh.length > 0) {
          appendLogs(fresh);
        }
      } catch {
        // ignore polling error
      }
    }, 3500);

    return () => window.clearInterval(timer);
  }, [apiConfig, appendLogs]);

  const currentNav =
    NAV_ITEMS.find((item) => item.id === activeTab) || NAV_ITEMS[0];

  return (
    <div className="h-screen w-full flex flex-col bg-[#0B0F17] text-slate-100 overflow-hidden">
      <div className="flex-1 flex min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden md:flex md:w-68 shrink-0 flex-col bg-[#0E131D] border-r border-slate-800/90">
          <div className="h-14 px-5 flex items-center border-b border-slate-800/80">
            <span className="font-display text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
              ContentForge Studio
            </span>
          </div>

          <nav className="flex-1 p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? "bg-indigo-600/15 text-indigo-300 border border-indigo-500/30"
                      : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/50 border border-transparent"
                  }`}
                >
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      isActive ? "text-indigo-400" : "text-slate-500"
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-slate-800/80 text-xs text-slate-500 space-y-1">
            <div className="font-medium text-slate-400">
              {apiConfig.backendMode === "python"
                ? "Движок: Python FastAPI"
                : "Движок: Веб-студия"}
            </div>
            <div>
              Ротация и фолбэк: {apiConfig.autoFallback ? "включены" : "выключены"}
            </div>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 md:hidden flex">
            <div
              className="fixed inset-0 bg-black/70"
              onClick={() => setMobileMenuOpen(false)}
            />
            <aside className="relative w-72 max-w-[85vw] bg-[#0E131D] border-r border-slate-800 flex flex-col z-10">
              <div className="h-14 px-5 flex items-center justify-between border-b border-slate-800">
                <span className="font-display text-base font-bold text-slate-100">
                  ContentForge Studio
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Закрыть меню"
                  className="p-1.5 text-slate-400 hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="p-3 space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg whitespace-nowrap ${
                        isActive
                          ? "bg-indigo-600/15 text-indigo-300 border border-indigo-500/30"
                          : "text-slate-400 hover:text-slate-100"
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </aside>
          </div>
        )}

        {/* Main Workspace Column */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {/* Top Bar */}
          <header className="h-14 px-4 sm:px-6 border-b border-slate-800/80 bg-[#0B0F17] flex items-center justify-between gap-4 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Открыть меню"
                className="md:hidden p-1.5 text-slate-400 hover:text-white"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="flex items-center gap-2 text-xs text-slate-400 truncate">
                <span className="hidden sm:inline">Студия</span>
                <span className="hidden sm:inline text-slate-600">/</span>
                <span className="text-sm font-medium text-slate-100 truncate">
                  {currentNav.label}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setConsoleOpen((o) => !o)}
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-[#111827] hover:bg-slate-800 border border-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Terminal className="w-3.5 h-3.5 text-indigo-400" />
              <span>{consoleOpen ? "Скрыть логи" : "Логи"}</span>
            </button>
          </header>

          {/* Scrollable Tab Viewport */}
          <main className="flex-1 overflow-y-auto p-5 sm:p-8">
            {activeTab === "router" && (
              <ApiRouterTab
                config={apiConfig}
                onChange={handleConfigChange}
                onLogs={appendLogs}
              />
            )}
            {activeTab === "trends" && (
              <TrendRadarTab
                config={apiConfig}
                topics={topics}
                onTopicsLoaded={setTopics}
                onSelectTopic={handleTakeTopicToWork}
                onLogs={appendLogs}
              />
            )}
            {activeTab === "tiktok" && (
              <TikTokGeneratorTab
                config={apiConfig}
                project={tiktokProject}
                language={selectedLang}
                niche={selectedNiche}
                onChange={setTiktokProject}
                onLogs={appendLogs}
              />
            )}
            {activeTab === "packs" && (
              <ClipPackTab
                config={apiConfig}
                defaultLanguage={selectedLang}
                defaultNiche={selectedNiche}
                defaultVoice={tiktokProject.voice}
                onLogs={appendLogs}
              />
            )}
            {activeTab === "banners" && (
              <BannerGeneratorTab
                config={apiConfig}
                banners={banners}
                onBannersLoaded={setBanners}
                onLogs={appendLogs}
              />
            )}
            {activeTab === "queue" && (
              <QueuePipelineTab
                config={apiConfig}
                onLogs={appendLogs}
                onOpenInTikTok={handleOpenQueueItemInTikTok}
                defaultProject={tiktokProject}
              />
            )}
          </main>

          {/* Collapsible Bottom Console Drawer */}
          <LogConsoleDrawer
            logs={logs}
            isOpen={consoleOpen}
            onToggle={() => setConsoleOpen((o) => !o)}
            onClear={() => setLogs([])}
          />
        </div>
      </div>
    </div>
  );
}
