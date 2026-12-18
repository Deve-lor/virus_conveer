import React, { useState } from "react";
import {
  ArrowUpRight,
  Download,
  Image as ImageIcon,
  Loader2,
  Sparkles,
} from "lucide-react";
import { ApiKeysConfig, BannerConcept, LogEntry } from "../types";
import { apiRequest, getApiBaseUrl } from "../utils/api";
import { exportBannerToPng } from "../utils/canvasExporter";

interface BannerGeneratorTabProps {
  config: ApiKeysConfig;
  banners: BannerConcept[];
  onBannersLoaded: (banners: BannerConcept[]) => void;
  onLogs: (entries: Omit<LogEntry, "id">[]) => void;
}

export const BannerGeneratorTab: React.FC<BannerGeneratorTabProps> = ({
  config,
  banners,
  onBannersLoaded,
  onLogs,
}) => {
  const [offerDescription, setOfferDescription] = useState(
    "Онлайн-сервис автоматизации рилс и рекламы для малого бизнеса — экономия 15 часов в неделю"
  );
  const [targetAudience, setTargetAudience] = useState(
    "Владельцы онлайн-школ, маркетологи и селлеры маркетплейсов"
  );
  const [format, setFormat] = useState<"1080x1080" | "1080x1920">("1080x1080");
  const [loading, setLoading] = useState(false);
  const [downloadingIdx, setDownloadingIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!offerDescription.trim()) return;
    setLoading(true);
    setError(null);

    try {
      const res = await apiRequest<{
        banners: BannerConcept[];
        providerUsed: string;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/generate-banners", {
        method: "POST",
        body: JSON.stringify({
          offerDescription,
          targetAudience,
          format,
          keys: config,
        }),
      });
      if (res.logs) onLogs(res.logs);
      onBannersLoaded(res.banners || []);
    } catch (err) {
      const eObj = err as Error & { logs?: Omit<LogEntry, "id">[] };
      if (eObj.logs) onLogs(eObj.logs);
      setError(eObj.message || "Не удалось сгенерировать баннеры");
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadPng = async (banner: BannerConcept, idx: number) => {
    setDownloadingIdx(idx);
    try {
      if (config.backendMode === "python") {
        const base = getApiBaseUrl(config);
        const resp = await fetch(`${base}/api/render-banner-png`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            format,
            badge: banner.badge,
            headline: banner.headline,
            subheadline: banner.subheadline,
            cta_text: banner.cta_text,
            bg_image_url: banner.bg_image_url || "",
            color_scheme: banner.color_scheme || {},
          }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `banner_${idx + 1}_${format}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      } else {
        await exportBannerToPng(banner, format, idx);
      }

      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "success",
          source: "Banner Studio",
          message: `PNG экспортирован: banner_${idx + 1}_${format}.png`,
        },
      ]);
    } catch (err) {
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "Banner Studio",
          message: err instanceof Error ? err.message : "Ошибка экспорта PNG",
        },
      ]);
    } finally {
      setDownloadingIdx(null);
    }
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100 tracking-tight">
          Генератор рекламных баннеров
        </h1>
        <p className="text-sm text-slate-400 mt-1">
          Генерация 3 рекламных офферов в JSON с подбором фонов Pexels, живым HTML/CSS предпросмотром и экспортом в PNG.
        </p>
      </div>

      {/* Offer Input Form */}
      <form
        onSubmit={handleGenerate}
        className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-4"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label
              htmlFor="offer-input"
              className="block text-xs font-medium text-slate-300"
            >
              Описание оффера / продукта
            </label>
            <textarea
              id="offer-input"
              rows={3}
              value={offerDescription}
              onChange={(e) => setOfferDescription(e.target.value)}
              placeholder="Опишите ключевую ценность продукта, цену или акцию..."
              className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500 resize-none"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="audience-input"
              className="block text-xs font-medium text-slate-300"
            >
              Целевая аудитория
            </label>
            <textarea
              id="audience-input"
              rows={3}
              value={targetAudience}
              onChange={(e) => setTargetAudience(e.target.value)}
              placeholder="Кто покупатель, какие у него боли и задачи..."
              className="w-full px-3.5 py-2.5 text-sm bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500 resize-none"
            />
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium text-slate-300">Формат:</span>
            <div className="inline-flex p-1 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => setFormat("1080x1080")}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  format === "1080x1080"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                1080×1080 (Пост)
              </button>
              <button
                type="button"
                onClick={() => setFormat("1080x1920")}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  format === "1080x1920"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                1080×1920 (Сторис)
              </button>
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
              <Sparkles className="w-4 h-4" />
            )}
            {loading ? "Генерация 3 креативов..." : "Сгенерировать 3 баннера"}
          </button>
        </div>
      </form>

      {error && (
        <div className="bg-rose-950/40 border border-rose-900/70 rounded-xl p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {/* Empty State */}
      {!loading && banners.length === 0 && !error && (
        <div className="bg-[#111827] border border-slate-800/80 rounded-xl p-12 text-center space-y-3">
          <ImageIcon className="w-9 h-9 text-slate-500 mx-auto" />
          <div className="text-base font-semibold text-slate-200">
            Креативы ещё не созданы
          </div>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Опишите продукт и целевую аудиторию, выберите формат 1080×1080 или 1080×1920 и запустите генерацию 3 рекламных концептов.
          </p>
        </div>
      )}

      {/* 3 Banners Live Preview Grid */}
      {!loading && banners.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-start">
          {banners.map((banner, idx) => {
            const accent = banner.color_scheme?.accent || "#6366F1";
            const ctaBg = banner.color_scheme?.cta_bg || "#4F46E5";
            const ctaText = banner.color_scheme?.cta_text || "#FFFFFF";
            const bgTint = banner.color_scheme?.bg_tint || "#0F172A";
            const textPrimary = banner.color_scheme?.text_primary || "#F8FAFC";

            // Distinct visual layout per template index (0, 1, 2)
            const layoutAlign =
              idx === 0
                ? "justify-end text-left"
                : idx === 1
                ? "justify-center text-left"
                : "justify-between text-left";

            return (
              <div key={banner.id || idx} className="space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-400 px-0.5">
                  <span className="truncate">
                    Вариант {idx + 1} · {banner.angle}
                  </span>
                  <span className="font-mono text-slate-500 shrink-0">
                    {format}
                  </span>
                </div>

                {/* Live HTML/CSS Banner Template Preview */}
                <div
                  className={`relative w-full overflow-hidden rounded-xl border border-slate-800 shadow-lg flex flex-col p-6 ${
                    format === "1080x1920" ? "aspect-[9/16]" : "aspect-square"
                  } ${layoutAlign}`}
                  style={{ backgroundColor: bgTint }}
                >
                  {banner.bg_image_url ? (
                    <img
                      src={banner.bg_image_url}
                      alt={banner.bg_keyword}
                      referrerPolicy="no-referrer"
                      className="absolute inset-0 w-full h-full object-cover"
                    />
                  ) : (
                    <div
                      className="absolute inset-0"
                      style={{
                        background: `radial-gradient(circle at 80% 20%, ${accent}44 0%, transparent 60%), linear-gradient(160deg, ${bgTint} 0%, #070B14 100%)`,
                      }}
                    />
                  )}

                  {/* Measured contrast scrim */}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#070B14]/95 via-[#070B14]/65 to-[#070B14]/35" />

                  {/* Inner architectural border */}
                  <div className="absolute inset-3 rounded-lg border border-white/10 pointer-events-none" />

                  <div className="relative z-10 space-y-3 my-auto">
                    {banner.badge && (
                      <div
                        className="text-xs font-semibold tracking-wide"
                        style={{ color: accent }}
                      >
                        {banner.badge}
                      </div>
                    )}

                    <h3
                      className="font-display text-xl sm:text-2xl font-extrabold leading-tight text-balance"
                      style={{ color: textPrimary }}
                    >
                      {banner.headline}
                    </h3>

                    <p className="text-xs sm:text-sm text-slate-200/90 leading-relaxed">
                      {banner.subheadline}
                    </p>
                  </div>

                  <div className="relative z-10 pt-4">
                    <div
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-bold shadow-sm"
                      style={{ backgroundColor: ctaBg, color: ctaText }}
                    >
                      <span>{banner.cta_text}</span>
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => handleDownloadPng(banner, idx)}
                  disabled={downloadingIdx === idx}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-100 bg-[#111827] hover:bg-slate-800 border border-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                >
                  {downloadingIdx === idx ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  Скачать PNG ({format})
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
