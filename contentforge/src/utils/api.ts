import { ApiKeysConfig, LogEntry } from "../types";

const STORAGE_KEY = "contentforge_api_config_v1";

export const DEFAULT_API_CONFIG: ApiKeysConfig = {
  geminiKey: "",
  groqKey: "",
  openrouterKey: "",
  pexelsKey: "",
  localGatewayUrl: "http://localhost:3001/v1",
  localGatewayKey: "",
  autoFallback: true,
  backendMode: "integrated",
  pythonBackendUrl: "http://localhost:8000",
};

export function loadApiConfig(): ApiKeysConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_API_CONFIG;
    const parsed = JSON.parse(raw) as Partial<ApiKeysConfig>;
    return { ...DEFAULT_API_CONFIG, ...parsed };
  } catch {
    return DEFAULT_API_CONFIG;
  }
}

export function saveApiConfig(config: ApiKeysConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // ignore quota errors
  }
}

export function getApiBaseUrl(config: ApiKeysConfig): string {
  if (config.backendMode === "python" && config.pythonBackendUrl.trim()) {
    return config.pythonBackendUrl.trim().replace(/\/+$/, "");
  }
  return "";
}

export async function apiRequest<T>(
  config: ApiKeysConfig,
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const base = getApiBaseUrl(config);
  const url = `${base}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg =
      (json as { error?: string; detail?: string }).error ||
      (json as { detail?: string }).detail ||
      `HTTP ${res.status}`;
    const err = new Error(errMsg) as Error & { logs?: LogEntry[] };
    if (Array.isArray((json as { logs?: LogEntry[] }).logs)) {
      err.logs = (json as { logs?: LogEntry[] }).logs;
    }
    throw err;
  }
  return json as T;
}

export function buildEnvExportText(config: ApiKeysConfig): string {
  return [
    `GEMINI_API_KEY="${config.geminiKey || ""}"`,
    `GROQ_API_KEY="${config.groqKey || ""}"`,
    `OPENROUTER_API_KEY="${config.openrouterKey || ""}"`,
    `PEXELS_API_KEY="${config.pexelsKey || ""}"`,
    `LOCAL_GATEWAY_URL="${config.localGatewayUrl || "http://localhost:3001/v1"}"`,
    `LOCAL_GATEWAY_KEY="${config.localGatewayKey || ""}"`,
  ].join("\n");
}
