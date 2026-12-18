import React, { useEffect, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FolderGit2,
  Loader2,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  Star,
} from "lucide-react";
import {
  ApiKeysConfig,
  FreeLlmHubData,
  HubProvider,
  LogEntry,
  ProviderStatus,
} from "../types";
import { apiRequest, saveApiConfig } from "../utils/api";

interface ApiRouterTabProps {
  config: ApiKeysConfig;
  onChange: (next: ApiKeysConfig) => void;
  onLogs: (entries: Omit<LogEntry, "id">[]) => void;
}

interface ProviderField {
  key: keyof ApiKeysConfig;
  statusKey: string;
  label: string;
  placeholder: string;
  helper: string;
  isSecret?: boolean;
}

const PROVIDER_FIELDS: ProviderField[] = [
  {
    key: "geminiKey",
    statusKey: "gemini",
    label: "Google AI Studio (Gemini API Key)",
    placeholder: "AIzaSy..., AIzaSy... (несколько ключей через запятую)",
    helper: "Основной бесплатный провайдер · поддерживает пул ключей для ротации",
    isSecret: true,
  },
  {
    key: "groqKey",
    statusKey: "groq",
    label: "Groq API Key",
    placeholder: "gsk_..., gsk_...",
    helper: "Резерв #1 · Llama 3.3 70B · ротация нескольких ключей через запятую",
    isSecret: true,
  },
  {
    key: "openrouterKey",
    statusKey: "openrouter",
    label: "OpenRouter API Key",
    placeholder: "sk-or-v1-..., sk-or-v1-...",
    helper: "Резерв #2 · бесплатные модели :free · ротация ключей через запятую",
    isSecret: true,
  },
  {
    key: "pexelsKey",
    statusKey: "pexels",
    label: "Pexels API Key",
    placeholder: "563492ad6f91700001000001...",
    helper: "Поиск футажей 9:16 и фотофонов · поддержка нескольких ключей",
    isSecret: true,
  },
];

export const ApiRouterTab: React.FC<ApiRouterTabProps> = ({
  config,
  onChange,
  onLogs,
}) => {
  const [statuses, setStatuses] = useState<Record<string, ProviderStatus>>({});
  const [testing, setTesting] = useState(false);
  const [savingEnv, setSavingEnv] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  const [hubData, setHubData] = useState<FreeLlmHubData | null>(null);
  const [loadingHub, setLoadingHub] = useState(false);
  const [hubView, setHubView] = useState<"providers" | "repos">("providers");

  const updateField = <K extends keyof ApiKeysConfig>(
    field: K,
    value: ApiKeysConfig[K]
  ) => {
    onChange({ ...config, [field]: value });
  };

  const countKeys = (raw: string) =>
    raw
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean).length;

  const handleLoadHub = async () => {
    setLoadingHub(true);
    try {
      const res = await apiRequest<
        FreeLlmHubData & { logs?: Omit<LogEntry, "id">[] }
      >(config, "/api/free-llm-hub");
      setHubData(res);
      if (res.logs) onLogs(res.logs);
    } catch (err) {
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "GitHub Hub",
          message: err instanceof Error ? err.message : "Ошибка загрузки каталога",
        },
      ]);
    } finally {
      setLoadingHub(false);
    }
  };

  useEffect(() => {
    handleLoadHub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveEnvAndStorage = async () => {
    setSavingEnv(true);
    setSavedNotice(null);
    saveApiConfig(config);
    try {
      const res = await apiRequest<{
        ok: boolean;
        path: string;
        logs?: Omit<LogEntry, "id">[];
      }>(config, "/api/save-env", {
        method: "POST",
        body: JSON.stringify({ keys: config }),
      });
      if (res.logs) onLogs(res.logs);
      setSavedNotice(`Сохранено в localStorage и ${res.path}`);
      setTimeout(() => setSavedNotice(null), 3500);
    } catch (err) {
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "API Hub",
          message: err instanceof Error ? err.message : "Ошибка сохранения .env",
        },
      ]);
    } finally {
      setSavingEnv(false);
    }
  };

  const handleTestConnections = async () => {
    setTesting(true);
    setStatuses({
      gemini: { status: "checking", message: "Проверка..." },
      groq: { status: "checking", message: "Проверка..." },
      openrouter: { status: "checking", message: "Проверка..." },
      pexels: { status: "checking", message: "Проверка..." },
      localGateway: { status: "checking", message: "Проверка..." },
    });

    onLogs([
      {
        timestamp: new Date().toISOString(),
        level: "info",
        source: "API Hub",
        message: "Проверка доступности ключей и пула ротации...",
      },
    ]);

    try {
      const res = await apiRequest<{
        results: Record<string, ProviderStatus>;
      }>(config, "/api/test-connections", {
        method: "POST",
        body: JSON.stringify({ keys: config }),
      });

      setStatuses(res.results);

      const newLogs: Omit<LogEntry, "id">[] = Object.entries(res.results).map(
        ([name, info]) => ({
          timestamp: new Date().toISOString(),
          level:
            info.status === "ok"
              ? "success"
              : info.status === "error"
              ? "error"
              : "info",
          source: "Key Check",
          message: `${name}: ${info.message}${
            info.latencyMs ? ` (${info.latencyMs} мс)` : ""
          }`,
        })
      );
      onLogs(newLogs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Ошибка проверки";
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "error",
          source: "Key Check",
          message: msg,
        },
      ]);
    } finally {
      setTesting(false);
    }
  };

  const applyGatewayProvider = (provider: HubProvider) => {
    if (provider.keyField === "localGatewayKey") {
      updateField("localGatewayUrl", provider.baseUrl);
      onLogs([
        {
          timestamp: new Date().toISOString(),
          level: "info",
          source: "GitHub Hub",
          message: `Базовый URL ${provider.name} подставлен в поле шлюза: ${provider.baseUrl}`,
        },
      ]);
    }
  };

  const renderStatus = (statusKey: string) => {
    const st = statuses[statusKey];
    if (!st) {
      return (
        <span className="text-xs text-slate-500 whitespace-nowrap">
          Не проверено
        </span>
      );
    }
    if (st.status === "checking") {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs text-indigo-400 whitespace-nowrap">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Проверка
        </span>
      );
    }
    if (st.status === "ok") {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{st.message}</span>
          {st.latencyMs !== undefined && (
            <span className="font-mono text-slate-400 tabular-nums">
              · {st.latencyMs} мс
            </span>
          )}
        </span>
      );
    }
    if (st.status === "unconfigured") {
      return (
        <span className="text-xs text-slate-500 whitespace-nowrap">
          {st.message}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-400 whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate max-w-[220px]">{st.message}</span>
      </span>
    );
  };

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 tracking-tight">
            Free LLM API Hub и ключи
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Каталог бесплатных API с GitHub (free-llm-api), ротация нескольких ключей через запятую и автоматический фолбэк.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleLoadHub}
            disabled={loadingHub}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800/90 hover:bg-slate-800 border border-slate-700/80 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loadingHub ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <FolderGit2 className="w-3.5 h-3.5 text-indigo-400" />
            )}
            Обновить каталог из GitHub (free-llm-api)
          </button>

          <button
            type="button"
            onClick={handleSaveEnvAndStorage}
            disabled={savingEnv}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-200 bg-slate-800/90 hover:bg-slate-800 border border-slate-700/80 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {savingEnv ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5 text-emerald-400" />
            )}
            Сохранить в .env и localStorage
          </button>

          <button
            type="button"
            onClick={handleTestConnections}
            disabled={testing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Проверить ключи
          </button>
        </div>
      </div>

      {savedNotice && (
        <div className="bg-emerald-950/40 border border-emerald-800/60 rounded-xl px-4 py-2.5 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{savedNotice}</span>
        </div>
      )}

      {/* Auto-Fallback & Execution Engine Card */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <ShieldCheck className="w-4 h-4 text-indigo-400" />
              Авто-фолбэк и ротация ключей при 429 / таймауте
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              При указании нескольких ключей через запятую роутер перебирает все ключи провайдера, а при исчерпании лимитов переключается по цепочке: Gemini → Groq → OpenRouter → Шлюз.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.autoFallback}
            onClick={() => updateField("autoFallback", !config.autoFallback)}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
              config.autoFallback ? "bg-indigo-600" : "bg-slate-700"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition duration-200 ${
                config.autoFallback ? "translate-x-5" : "translate-x-0"
              }`}
            />
          </button>
        </div>

        <div className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Server className="w-4 h-4 text-indigo-400" />
              Сервер обработки медиа
            </div>
            <div className="flex items-center gap-1 p-0.5 bg-[#0B0F17] border border-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => updateField("backendMode", "integrated")}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  config.backendMode === "integrated"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Встроенный веб-сервер
              </button>
              <button
                type="button"
                onClick={() => updateField("backendMode", "python")}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  config.backendMode === "python"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Python FastAPI
              </button>
            </div>
          </div>
          {config.backendMode === "python" ? (
            <input
              type="url"
              value={config.pythonBackendUrl}
              onChange={(e) => updateField("pythonBackendUrl", e.target.value)}
              placeholder="http://localhost:8000"
              className="w-full px-3 py-2 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 focus:outline-none focus:border-indigo-500"
            />
          ) : (
            <p className="text-xs text-slate-400">
              Активен встроенный веб-сервер (порт 3000) с поддержкой queue.json. Для локального FFmpeg и edge-tts переключите на Python FastAPI (`http://localhost:8000`).
            </p>
          )}
        </div>
      </div>

      {/* API Keys Table */}
      <div className="bg-[#111827] border border-slate-800/90 rounded-xl divide-y divide-slate-800/80">
        {PROVIDER_FIELDS.map((field) => {
          const val = String(config[field.key] || "");
          const isVisible = Boolean(revealed[field.key]);
          const keyCnt = countKeys(val);
          return (
            <div
              key={field.key}
              className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4"
            >
              <div className="md:w-[38%] space-y-1">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor={`input-${field.key}`}
                    className="text-sm font-medium text-slate-100"
                  >
                    {field.label}
                  </label>
                  {keyCnt > 1 && (
                    <span className="text-[11px] font-mono text-indigo-400 tabular-nums">
                      · {keyCnt} ключа в ротации
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400">{field.helper}</p>
              </div>

              <div className="md:w-[38%] relative">
                <input
                  id={`input-${field.key}`}
                  type={field.isSecret && !isVisible ? "password" : "text"}
                  value={val}
                  onChange={(e) => updateField(field.key, e.target.value)}
                  placeholder={field.placeholder}
                  autoComplete="off"
                  className="w-full pr-10 pl-3.5 py-2.5 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
                />
                {field.isSecret && (
                  <button
                    type="button"
                    onClick={() =>
                      setRevealed((prev) => ({
                        ...prev,
                        [field.key]: !prev[field.key],
                      }))
                    }
                    aria-label="Показать или скрыть ключ"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    {isVisible ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                )}
              </div>

              <div className="md:w-[24%] flex md:justify-end">
                {renderStatus(field.statusKey)}
              </div>
            </div>
          );
        })}

        {/* Local / Custom OpenAI Gateway */}
        <div className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="md:w-[38%] space-y-1">
            <label
              htmlFor="input-localGatewayUrl"
              className="block text-sm font-medium text-slate-100"
            >
              Локальный / OpenAI-совместимый шлюз
            </label>
            <p className="text-xs text-slate-400">
              Например http://localhost:3001/v1, Cerebras, GitHub Models или Mistral
            </p>
          </div>

          <div className="md:w-[38%] grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              id="input-localGatewayUrl"
              type="url"
              value={config.localGatewayUrl}
              onChange={(e) => updateField("localGatewayUrl", e.target.value)}
              placeholder="http://localhost:3001/v1"
              className="w-full px-3 py-2.5 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
            />
            <input
              type="password"
              value={config.localGatewayKey}
              onChange={(e) => updateField("localGatewayKey", e.target.value)}
              placeholder="Ключ шлюза (опц.)"
              className="w-full px-3 py-2.5 text-xs font-mono bg-[#0B0F17] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-indigo-500"
            />
          </div>

          <div className="md:w-[24%] flex md:justify-end">
            {renderStatus("localGateway")}
          </div>
        </div>
      </div>

      {/* GitHub Free LLM API Hub Directory */}
      <section className="bg-[#111827] border border-slate-800/90 rounded-xl p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-indigo-400" />
              <h2 className="text-base font-semibold text-slate-100">
                Каталог бесплатных провайдеров (GitHub free-llm-api)
              </h2>
            </div>
            <p className="text-xs text-slate-400">
              Актуальные бесплатные LLM API, лимиты, base_url и репозитории из{" "}
              <a
                href="https://github.com/topics/free-llm-api"
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-400 hover:underline"
              >
                github.com/topics/free-llm-api
              </a>
            </p>
          </div>

          <div className="inline-flex p-1 bg-[#0B0F17] border border-slate-800 rounded-lg shrink-0">
            <button
              type="button"
              onClick={() => setHubView("providers")}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                hubView === "providers"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Провайдеры ({hubData?.providers.length || 0})
            </button>
            <button
              type="button"
              onClick={() => setHubView("repos")}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                hubView === "repos"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Репозитории GitHub ({hubData?.repositories.length || 0})
            </button>
          </div>
        </div>

        {loadingHub && !hubData ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-36 bg-[#0B0F17] border border-slate-800/80 rounded-xl animate-pulse"
              />
            ))}
          </div>
        ) : hubView === "providers" && hubData ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {hubData.providers.map((p) => (
              <div
                key={p.name}
                className="bg-[#0B0F17] border border-slate-800/90 rounded-xl p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-100">
                      {p.name}
                    </h3>
                    <a
                      href={p.signupUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-indigo-400 hover:text-indigo-300 whitespace-nowrap shrink-0"
                    >
                      Получить ключ
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    {p.description}
                  </p>
                  <div className="text-[11px] text-slate-300 space-y-1 pt-1">
                    <div className="font-mono text-slate-400 truncate">
                      base_url: {p.baseUrl}
                    </div>
                    <div className="text-slate-400 truncate">
                      Модели: <span className="text-slate-300">{p.models}</span>
                    </div>
                    <div className="text-emerald-400/90">{p.limits}</div>
                  </div>
                </div>

                {p.keyField === "localGatewayKey" && (
                  <button
                    type="button"
                    onClick={() => applyGatewayProvider(p)}
                    className="w-full py-1.5 px-3 text-xs font-medium text-indigo-300 hover:text-white bg-indigo-950/50 hover:bg-indigo-600/30 border border-indigo-800/50 rounded-lg transition-colors cursor-pointer"
                  >
                    Подставить base_url в шлюз
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : hubData ? (
          <div className="space-y-4">
            {hubData.readmeHighlights.length > 0 && (
              <div className="text-xs text-slate-400 bg-[#0B0F17] border border-slate-800 rounded-lg p-3">
                <span className="font-medium text-slate-200">
                  Из справочника free-llm-api-resources:{" "}
                </span>
                {hubData.readmeHighlights.join(" · ")}
              </div>
            )}

            <div className="divide-y divide-slate-800/80 border border-slate-800/90 rounded-xl bg-[#0B0F17]">
              {hubData.repositories.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  Репозитории GitHub не загружены. Нажмите «Обновить каталог из GitHub (free-llm-api)».
                </div>
              ) : (
                hubData.repositories.map((repo) => (
                  <div
                    key={repo.full_name}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <a
                        href={repo.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-300 hover:text-indigo-200"
                      >
                        <span className="truncate">{repo.full_name}</span>
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      </a>
                      <p className="text-xs text-slate-400 line-clamp-2">
                        {repo.description}
                      </p>
                    </div>

                    <div className="flex items-center gap-3 text-xs font-mono text-slate-400 tabular-nums shrink-0">
                      <span className="inline-flex items-center gap-1 text-amber-400">
                        <Star className="w-3.5 h-3.5" />
                        {repo.stars.toLocaleString("ru-RU")}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
};
