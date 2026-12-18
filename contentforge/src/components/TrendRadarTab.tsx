import React, { useState } from "react";
import {
  ArrowRight,
  Check,
  ExternalLink,
  Flame,
  Loader2,
  Radar,
  Rss,
  Search,
} from "lucide-react";
import { ApiKeysConfig, LogEntry, TrendTopic } from "../types";
import { apiRequest } from "../utils/api";

interface TrendRadarTabProps {
  config: ApiKeysConfig;
  topics: TrendTopic[];
  onTopicsLoaded: (topics: TrendTopic[]) => void;
  onSelectTopic: (topic: TrendTopic, language: "ru" | "en", niche: string) => void;
  onLogs: (entries: Omit<LogEntry, "id">[]) => void;
}

const PRESET_NICHES = [
  "Технологии и AI",
  "Бизнес и стартапы",
  "Наука и будущее",
  "Продуктивность и лайфхаки",
  "Крипто и финансы",
];

const SOURCE_OPTIONS: Array<{
  id: string;
  label: string;
  hint: string;
}> = [
  { id: "reddit", label: "Reddit", hint: "Горячие посты сабреддитов" },
  { id: "google_trends", label: "Google Trends", hint: "Всплески поиска RU/US" },
  { id: "hackernews", label: "Hacker News", hint: "Топ-истории стартапов и IT" },
  { id: "github_trending", label: "GitHub Trending", hint: "Популярные репозитории за 7 дней" },
  { id: "producthunt", label: "Product Hunt", hint: "Новые сервисы и AI-инструменты" },
  { id: "habr_devto", label: "Habr / Dev.to", hint: "Лучшие статьи за день" },
  { id: "rss", label: "Свои RSS", hint: "Произвольные RSS/Atom ленты" },
];

const RSS_PRESETS: Array<{ label: string; url: string }> = [
  { label: "VC.ru", url: "https://vc.ru/rss/all" },
  { label: "TechCrunch", url: "https://techcrunch.com/feed/" },
  { label: "The Verge", url: "https://www.theverge.com/rss/index.xml" },
  { label: "ArXiv AI", url: "https://rss.arxiv.org/rss/cs.AI" },
];

export const TrendRadarTab: React.FC<TrendRadarTabProps> = ({
  config,
  topics,
  onTopicsLoaded,
  onSelectTopic,
  onLogs,
}) => {
  const [selectedSources, setSelectedSources] = useState<string[]>([
    "reddit",
    "google_trends",
    "hackernews",
    "github_trending",
    "habr_devto",
  ]);
  const [subredditsInput, setSubredditsInput] = useState(
    "technology, Futurology, todayilearned"
  );
  const [rssInput, setRssInput] = useState("https://hnrss.org/frontpage");
  const [niche, setNiche] = useState("Технологии и AI");
  const [language, setLanguage] = useState<"ru" | "en">("ru");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providerUsed, setProviderUsed] = useState<string | null>(null);
  const [scrapedCount, setScrapedCount] = useState<number | null>(null);

  const toggleSource = (id: string) => {
    setSelectedSources((prev) =>
      prev.includes(id)
        ? prev.length > 1
          ? prev.filter((item) => item !== id)
          : prev
        : [...prev, id]
    );
  };

  const addRssPreset = (url: string) => {
    if (!selectedSources.includes("rss")) {
      setSelectedSources((prev) => [...prev, "rss"]);
    }
    const existing = rssInput
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!existing.includes(url)) {
      setRssInput([...existing, url].join(", "));
    }
  };

  const handleFindTrends = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const subreddits = subredditsInput
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const rssUrls = rssInput
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const res = await apiRequest<{
        topics: TrendTopic[];
        providerUsed: string;
        scrapedCount: number;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/trends", {
        method: "POST",
        body: JSON.stringify({
          subreddits,
          rssUrls,
          sources: selectedSources,
          niche,
          language,
          keys: config,
        }),
      });

      if (res.logs) onLogs(res.logs);
      setProviderUsed(res.providerUsed);
      setScrapedCount(res.scrapedCount);
      onTopicsLoaded(res.topics || []);
    } catch (err) {
      const eObj = err as Error & { logs?: Omit<LogEntry, "id">[] };
      if (eObj.logs) onLogs(eObj.logs);
      setError(eObj.message || "Не удалось получить тренды");
    } finally {
      setLoading(false);
    }
  };

  const redditEnabled = selectedSources.includes("reddit");
  const rssEnabled = selectedSources.includes("rss");

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 tracking-tight">
          Радар трендов
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Парсинг свежих тем из Google Trends, Reddit, GitHub Trending, Hacker News, Product Hunt, Habr/Dev.to и произвольных RSS-лент.
        </p>
      </div>

      {/* Control Form */}
      <form
        onSubmit={handleFindTrends}
        className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-5"
      >
        {/* Multi-Source Toggle Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">
              Источники парсинга ({selectedSources.length} активно)
            </span>
            <span className="text-[11px] text-slate-500">
              Выберите площадки для сбора свежих инфоповодов
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
            {SOURCE_OPTIONS.map((src) => {
              const active = selectedSources.includes(src.id);
              return (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => toggleSource(src.id)}
                  title={src.hint}
                  className={`flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? "bg-indigo-600/20 border-indigo-500/60 text-indigo-200"
                      : "bg-[#0B0F17] border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                  }`}
                >
                  {active && <Check className="w-3.5 h-3.5 text-indigo-400 shrink-0" />}
                  <span className="truncate">{src.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {(redditEnabled || rssEnabled) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {redditEnabled && (
              <div className="space-y-1.5">
                <label
                  htmlFor="subreddits-input"
                  className="block text-xs font-medium text-slate-300"
                >
                  Сабреддиты Reddit (через запятую)
                </label>
                <input
                  id="subreddits-input"
                  type="text"
                  value={subredditsInput}
                  onChange={(e) => setSubredditsInput(e.target.value)}
                  placeholder="technology, Futurology, todayilearned"
                  className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="rss-input"
                  className="flex items-center gap-1.5 text-xs font-medium text-slate-300"
                >
                  <Rss className="w-3.5 h-3.5 text-slate-400" />
                  Свои RSS-ленты
                </label>
                <div className="flex items-center gap-1.5">
                  {RSS_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => addRssPreset(preset.url)}
                      className="text-[11px] text-indigo-400 hover:text-indigo-300 underline-offset-2 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      +{preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                id="rss-input"
                type="text"
                value={rssInput}
                onChange={(e) => setRssInput(e.target.value)}
                placeholder="https://vc.ru/rss/all, https://techcrunch.com/feed/"
                className="w-full px-3.5 py-2.5 text-sm font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
              />
            </div>
          </div>
        )}

        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pt-1">
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 flex-1">
            <div className="space-y-1.5 flex-1 max-w-xs">
              <label
                htmlFor="niche-select"
                className="block text-xs font-medium text-slate-300"
              >
                Ниша канала
              </label>
              <input
                id="niche-select"
                list="niche-presets"
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
                className="w-full px-3.5 py-2 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
              />
              <datalist id="niche-presets">
                {PRESET_NICHES.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-slate-300">
                Язык генерации
              </span>
              <div className="inline-flex p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setLanguage("ru")}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    language === "ru"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Русский
                </button>
                <button
                  type="button"
                  onClick={() => setLanguage("en")}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    language === "en"
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Английский
                </button>
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
            {loading ? "Сбор и анализ трендов..." : "Найти виральные темы"}
          </button>
        </div>
      </form>

      {error && (
        <div className="bg-rose-950/40 border border-rose-900/70 rounded-xl p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {providerUsed && topics.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 px-1 tabular-nums">
          <span>
            Отобрано тем: {topics.length} (из {scrapedCount ?? topics.length} материалов)
          </span>
          <span>Оценка через: {providerUsed}</span>
        </div>
      )}

      {/* Loading Skeletons */}
      {loading && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div
              key={i}
              className="bg-[#111827] border border-slate-800/80 rounded-xl p-5 space-y-4 animate-pulse"
            >
              <div className="h-3 w-28 bg-slate-800 rounded" />
              <div className="h-5 w-full bg-slate-800 rounded" />
              <div className="h-12 w-full bg-slate-800/70 rounded" />
              <div className="h-9 w-36 bg-slate-800 rounded-lg" />
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && topics.length === 0 && !error && (
        <div className="bg-[#111827] border border-slate-800/80 rounded-xl p-12 text-center space-y-3">
          <Radar className="w-9 h-9 text-slate-500 mx-auto" />
          <div className="text-base font-semibold text-slate-200">
            Темы ещё не загружены
          </div>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Отметьте нужные площадки (Google Trends, Reddit, GitHub Trending, Hacker News, Product Hunt, Habr или RSS) и нажмите «Найти виральные темы».
          </p>
        </div>
      )}

      {/* Results Grid */}
      {!loading && topics.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {topics.map((topic, idx) => {
            const score = Math.min(10, Math.max(1, Number(topic.virality_score) || 7));
            return (
              <article
                key={topic.id || idx}
                className="bg-[#111827] border border-slate-800/90 hover:border-slate-700 rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                    <span className="truncate">{topic.source}</span>
                    <span className="inline-flex items-center gap-1 font-mono font-semibold text-amber-400 tabular-nums shrink-0">
                      <Flame className="w-3.5 h-3.5" />
                      {score}/10
                    </span>
                  </div>

                  <h2 className="text-base font-semibold text-slate-100 leading-snug">
                    {topic.title}
                  </h2>

                  {topic.hook && (
                    <p className="text-xs text-slate-300 leading-relaxed">
                      Хук: {topic.hook}
                    </p>
                  )}

                  {topic.why_viral && (
                    <p className="text-xs text-slate-500 leading-relaxed">
                      {topic.why_viral}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-800/70">
                  {topic.url ? (
                    <a
                      href={topic.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap"
                    >
                      Источник
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ) : (
                    <span />
                  )}

                  <button
                    type="button"
                    onClick={() => onSelectTopic(topic, language, niche)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Взять в работу
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
