import "dotenv/config";
import express, { Request, Response } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const QUEUE_FILE = path.resolve(__dirname, "queue.json");
const BACKEND_ENV_FILE = path.resolve(__dirname, "backend", ".env");

interface ApiKeysConfig {
  geminiKey?: string;
  groqKey?: string;
  openrouterKey?: string;
  pexelsKey?: string;
  localGatewayUrl?: string;
  localGatewayKey?: string;
  autoFallback?: boolean;
}

interface LogEntry {
  timestamp: string;
  level: "info" | "success" | "warn" | "error";
  source: string;
  message: string;
}

interface QueueScene {
  id: string;
  voice_text: string;
  video_query: string;
  duration_sec: number;
  pexels_video_url?: string;
  pexels_thumbnail?: string;
  audio_base64?: string;
}

interface QueueItem {
  id: string;
  topic: string;
  source: "manual" | "trends";
  status: "pending" | "script" | "tts" | "pexels" | "done" | "error";
  createdAt: string;
  updatedAt: string;
  providerUsed?: string;
  videoTitle?: string;
  hashtags?: string[];
  tiktokCaption?: string;
  tiktokHashtags?: string[];
  instagramCaption?: string;
  instagramHashtags?: string[];
  pinnedComment?: string;
  coverText?: string;
  scenes?: QueueScene[];
  error?: string;
}

interface QueueState {
  running: boolean;
  paused: boolean;
  pauseSeconds: number;
  fallbackToTrends: boolean;
  niche: string;
  language: "ru" | "en";
  voice: "ru-RU-DmitryNeural" | "ru-RU-SvetlanaNeural" | "en-US-ChristopherNeural";
  nextResumeAt: string | null;
  items: QueueItem[];
}

const LOG_BUFFER: LogEntry[] = [];

function pushLog(
  level: LogEntry["level"],
  source: string,
  message: string
): LogEntry {
  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    level,
    source,
    message,
  };
  LOG_BUFFER.push(entry);
  if (LOG_BUFFER.length > 300) {
    LOG_BUFFER.splice(0, LOG_BUFFER.length - 250);
  }
  return entry;
}

function splitKeys(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(/[,\n]+/)
    .map((k) => k.trim())
    .filter((k) => Boolean(k) && k !== "MY_GEMINI_API_KEY");
}

function getEffectiveGeminiKeys(keys?: ApiKeysConfig): string[] {
  const userKeys = splitKeys(keys?.geminiKey);
  if (userKeys.length > 0) return userKeys;
  const envKeys = splitKeys(process.env.GEMINI_API_KEY);
  return envKeys;
}

function getEffectivePexelsKeys(keys?: ApiKeysConfig): string[] {
  const userKeys = splitKeys(keys?.pexelsKey);
  if (userKeys.length > 0) return userKeys;
  return splitKeys(process.env.PEXELS_API_KEY);
}

function isBlockedPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }
  const parts = lower.split(".").map((n) => Number(n));
  if (
    parts.length === 4 &&
    parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  ) {
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function validateExternalUrl(rawUrl: string, allowLocalhost = false): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === "169.254.169.254") return null;
    if (!allowLocalhost && isBlockedPrivateHost(host)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) {
      return JSON.parse(fenced[1].trim());
    }
    const firstBracket = trimmed.search(/[\[{]/);
    const lastCurly = trimmed.lastIndexOf("}");
    const lastSquare = trimmed.lastIndexOf("]");
    const lastIdx = Math.max(lastCurly, lastSquare);
    if (firstBracket !== -1 && lastIdx > firstBracket) {
      return JSON.parse(trimmed.slice(firstBracket, lastIdx + 1));
    }
    throw new Error("РќРµ СѓРґР°Р»РѕСЃСЊ РёР·РІР»РµС‡СЊ РІР°Р»РёРґРЅС‹Р№ JSON РёР· РѕС‚РІРµС‚Р° LLM");
  }
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 15000
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini(
  apiKey: string,
  prompt: string,
  systemPrompt: string
): Promise<string> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });

  const response = await ai.models.generateContent({
    model: "gemini-2.5-flash",
    contents: prompt,
    config: {
      systemInstruction: systemPrompt,
      responseMimeType: "application/json",
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error("Gemini РІРµСЂРЅСѓР» РїСѓСЃС‚РѕР№ РѕС‚РІРµС‚");
  }
  return text;
}

async function callOpenAICompatible(
  endpoint: string,
  apiKey: string,
  model: string,
  prompt: string,
  systemPrompt: string,
  extraHeaders: Record<string, string> = {}
): Promise<string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...extraHeaders,
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }

  const res = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
        temperature: 0.7,
      }),
    },
    20000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${errText.slice(0, 160)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data?.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("РџСѓСЃС‚РѕР№ РѕС‚РІРµС‚ РѕС‚ OpenAI-СЃРѕРІРјРµСЃС‚РёРјРѕРіРѕ С€Р»СЋР·Р°");
  }
  return content;
}

// Unified LLM Router with multi-key rotation & cross-provider auto-fallback
async function callLLMWithRouter(
  keys: ApiKeysConfig | undefined,
  prompt: string,
  systemPrompt: string
): Promise<{
  parsed: unknown;
  providerUsed: string;
  logs: LogEntry[];
}> {
  const logs: LogEntry[] = [];
  const autoFallback = keys?.autoFallback !== false;

  const geminiKeys = getEffectiveGeminiKeys(keys);
  const groqKeys =
    splitKeys(keys?.groqKey).length > 0
      ? splitKeys(keys?.groqKey)
      : splitKeys(process.env.GROQ_API_KEY);
  const openrouterKeys =
    splitKeys(keys?.openrouterKey).length > 0
      ? splitKeys(keys?.openrouterKey)
      : splitKeys(process.env.OPENROUTER_API_KEY);
  const localUrl = keys?.localGatewayUrl?.trim();
  const localKey = keys?.localGatewayKey?.trim() || "";

  type Attempt = {
    label: string;
    run: () => Promise<string>;
  };

  const attempts: Attempt[] = [];

  geminiKeys.forEach((k, idx) => {
    const tag = geminiKeys.length > 1 ? ` [РєР»СЋС‡ ${idx + 1}/${geminiKeys.length}]` : "";
    attempts.push({
      label: `Google Gemini (gemini-2.5-flash)${tag}`,
      run: () => callGemini(k, prompt, systemPrompt),
    });
  });

  groqKeys.forEach((k, idx) => {
    const tag = groqKeys.length > 1 ? ` [РєР»СЋС‡ ${idx + 1}/${groqKeys.length}]` : "";
    attempts.push({
      label: `Groq (llama-3.3-70b-versatile)${tag}`,
      run: () =>
        callOpenAICompatible(
          "https://api.groq.com/openai/v1/chat/completions",
          k,
          "llama-3.3-70b-versatile",
          prompt,
          systemPrompt
        ),
    });
  });

  openrouterKeys.forEach((k, idx) => {
    const tag =
      openrouterKeys.length > 1 ? ` [РєР»СЋС‡ ${idx + 1}/${openrouterKeys.length}]` : "";
    attempts.push({
      label: `OpenRouter (llama-3.3-70b-instruct:free)${tag}`,
      run: () =>
        callOpenAICompatible(
          "https://openrouter.ai/api/v1/chat/completions",
          k,
          "meta-llama/llama-3.3-70b-instruct:free",
          prompt,
          systemPrompt,
          { "HTTP-Referer": process.env.APP_URL || "http://localhost:3000" }
        ),
    });
  });

  if (localUrl) {
    const validLocal = validateExternalUrl(localUrl, true);
    if (validLocal) {
      const normalized = validLocal.toString().replace(/\/+$/, "");
      const endpoint = normalized.endsWith("/chat/completions")
        ? normalized
        : `${normalized}/chat/completions`;
      attempts.push({
        label: `Local Gateway (${normalized})`,
        run: () =>
          callOpenAICompatible(
            endpoint,
            localKey,
            "default",
            prompt,
            systemPrompt
          ),
      });
    }
  }

  if (attempts.length === 0) {
    throw new Error(
      "РќРµ РЅР°СЃС‚СЂРѕРµРЅ РЅРё РѕРґРёРЅ LLM-РїСЂРѕРІР°Р№РґРµСЂ. РЈРєР°Р¶РёС‚Рµ API-РєР»СЋС‡Рё РІРѕ РІРєР»Р°РґРєРµ В«Free LLM API Hub & РљР»СЋС‡РёВ»."
    );
  }

  let lastErr: Error | null = null;

  for (let i = 0; i < attempts.length; i++) {
    const item = attempts[i];
    logs.push(pushLog("info", "LLM Router", `Р—Р°РїСЂРѕСЃ в†’ ${item.label}`));
    try {
      const rawText = await item.run();
      const parsed = extractJsonFromText(rawText);
      logs.push(pushLog("success", "LLM Router", `РЈСЃРїРµС… в†ђ ${item.label}`));
      return { parsed, providerUsed: item.label, logs };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastErr = err instanceof Error ? err : new Error(msg);
      logs.push(pushLog("warn", "LLM Router", `РЎР±РѕР№ ${item.label}: ${msg}`));
      if (!autoFallback) {
        logs.push(
          pushLog("error", "LLM Router", "РђРІС‚Рѕ-С„РѕР»Р±СЌРє РѕС‚РєР»СЋС‡РµРЅ, СЂРѕС‚Р°С†РёСЏ РѕСЃС‚Р°РЅРѕРІР»РµРЅР°.")
        );
        break;
      }
      if (i < attempts.length - 1) {
        logs.push(
          pushLog(
            "info",
            "LLM Router",
            `Р РѕС‚Р°С†РёСЏ / С„РѕР»Р±СЌРє РЅР°: ${attempts[i + 1].label}`
          )
        );
      }
    }
  }

  throw lastErr || new Error("Р’СЃРµ РєР»СЋС‡Рё Рё РїСЂРѕРІР°Р№РґРµСЂС‹ РІ РїСѓР»Рµ РІРµСЂРЅСѓР»Рё РѕС€РёР±РєСѓ");
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseRssOrAtom(xml: string, sourceLabel: string) {
  const items: Array<{
    title: string;
    summary: string;
    url: string;
    source: string;
  }> = [];

  const itemMatches = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const block of itemMatches.slice(0, 6)) {
    const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const linkMatch = block.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const descMatch = block.match(/<description[^>]*>([\s\S]*?)<\/description>/i);
    const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : "";
    const url = linkMatch ? decodeXmlEntities(linkMatch[1]) : "";
    const summary = descMatch
      ? decodeXmlEntities(descMatch[1]).slice(0, 260)
      : "";
    if (title) items.push({ title, summary, url, source: sourceLabel });
  }

  if (items.length === 0) {
    const entryMatches = xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
    for (const block of entryMatches.slice(0, 6)) {
      const titleMatch = block.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const linkMatch = block.match(
        /<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i
      );
      const contentMatch = block.match(
        /<(?:content|summary)[^>]*>([\s\S]*?)<\/(?:content|summary)>/i
      );
      const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : "";
      const url = linkMatch ? linkMatch[1].trim() : "";
      const summary = contentMatch
        ? decodeXmlEntities(contentMatch[1]).slice(0, 260)
        : "";
      if (title) items.push({ title, summary, url, source: sourceLabel });
    }
  }

  return items;
}

async function fetchRedditSubreddit(sub: string) {
  const cleanSub = sub.replace(/^r\//i, "").replace(/[^a-zA-Z0-9_]/g, "");
  if (!cleanSub) return { items: [], method: "skip" };

  try {
    const res = await fetchWithTimeout(
      `https://www.reddit.com/r/${cleanSub}/hot.json?limit=6`,
      {
        headers: {
          "User-Agent": "ContentForgeStudio/1.0 (trend-radar)",
          Accept: "application/json",
        },
      },
      9000
    );
    if (res.ok) {
      const json = (await res.json()) as {
        data?: {
          children?: Array<{
            data?: {
              title?: string;
              selftext?: string;
              permalink?: string;
              score?: number;
              stickied?: boolean;
            };
          }>;
        };
      };
      const children = json?.data?.children || [];
      const items = children
        .filter((c) => c.data && !c.data.stickied && c.data.title)
        .slice(0, 5)
        .map((c) => ({
          title: c.data!.title!,
          summary: (c.data!.selftext || "").slice(0, 240),
          url: `https://www.reddit.com${c.data!.permalink || ""}`,
          source: `r/${cleanSub} (${c.data!.score ?? 0} pts)`,
        }));
      if (items.length > 0) return { items, method: "reddit-json" };
    }
  } catch {
    // fallback
  }

  try {
    const rssRes = await fetchWithTimeout(
      `https://www.reddit.com/r/${cleanSub}/.rss`,
      {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; ContentForgeStudio/1.0)",
          Accept: "application/rss+xml, application/xml, text/xml",
        },
      },
      9000
    );
    if (rssRes.ok) {
      const xml = await rssRes.text();
      const items = parseRssOrAtom(xml, `r/${cleanSub}`);
      if (items.length > 0)
        return { items: items.slice(0, 5), method: "reddit-rss" };
    }
  } catch {
    // ignore
  }

  return { items: [], method: "failed" };
}

async function fetchGoogleTrends(geo: "RU" | "US") {
  try {
    const r = await fetchWithTimeout(
      `https://trends.google.com/trending/rss?geo=${geo}`,
      { headers: { "User-Agent": "ContentForgeStudio/1.0" } },
      9000
    );
    if (!r.ok) return [];
    const xml = await r.text();
    const items = parseRssOrAtom(xml, `Google Trends (${geo})`);
    return items.slice(0, 6);
  } catch {
    return [];
  }
}

async function fetchHackerNews() {
  try {
    const topRes = await fetchWithTimeout(
      "https://hacker-news.firebaseio.com/v0/topstories.json",
      {},
      7000
    );
    if (!topRes.ok) return [];
    const ids = ((await topRes.json()) as number[]).slice(0, 7);
    const stories = await Promise.all(
      ids.map(async (id) => {
        const sr = await fetchWithTimeout(
          `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
          {},
          5000
        );
        return sr.ok
          ? ((await sr.json()) as {
              title?: string;
              url?: string;
              score?: number;
            })
          : null;
      })
    );
    return stories
      .filter((s) => Boolean(s?.title))
      .map((s) => ({
        title: s!.title!,
        summary: `Score: ${s!.score ?? 0}`,
        url: s!.url || "https://news.ycombinator.com",
        source: `Hacker News (${s!.score ?? 0} pts)`,
      }));
  } catch {
    return [];
  }
}

async function fetchGitHubTrending() {
  try {
    const d = new Date(Date.now() - 7 * 86400 * 1000).toISOString().slice(0, 10);
    const r = await fetchWithTimeout(
      `https://api.github.com/search/repositories?q=created:>${d}&sort=stars&order=desc&per_page=7`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "ContentForgeStudio/1.0",
        },
      },
      9000
    );
    if (!r.ok) return [];
    const json = (await r.json()) as {
      items?: Array<{
        full_name?: string;
        description?: string;
        html_url?: string;
        stargazers_count?: number;
      }>;
    };
    return (json.items || [])
      .filter((it) => it.full_name)
      .map((it) => ({
        title: `${it.full_name}: ${it.description || "Trending GitHub repository"}`,
        summary: `${it.stargazers_count ?? 0} stars Р·Р° РЅРµРґРµР»СЋ`,
        url: it.html_url || "https://github.com/trending",
        source: `GitHub (${it.stargazers_count ?? 0} в…)`,
      }));
  } catch {
    return [];
  }
}

async function fetchProductHunt() {
  try {
    const r = await fetchWithTimeout(
      "https://www.producthunt.com/feed",
      { headers: { "User-Agent": "Mozilla/5.0 (compatible; ContentForgeStudio/1.0)" } },
      9000
    );
    if (!r.ok) return [];
    const xml = await r.text();
    return parseRssOrAtom(xml, "Product Hunt").slice(0, 6);
  } catch {
    return [];
  }
}

async function fetchHabrOrDevTo(language: "ru" | "en") {
  if (language === "ru") {
    try {
      const r = await fetchWithTimeout(
        "https://habr.com/ru/rss/best/daily/?fl=ru",
        { headers: { "User-Agent": "ContentForgeStudio/1.0" } },
        9000
      );
      if (r.ok) {
        const xml = await r.text();
        const items = parseRssOrAtom(xml, "Habr Best");
        if (items.length > 0) return { items: items.slice(0, 6), label: "Habr" };
      }
    } catch {
      // fallback to dev.to below
    }
  }
  try {
    const r = await fetchWithTimeout(
      "https://dev.to/api/articles?top=1&per_page=6",
      { headers: { "User-Agent": "ContentForgeStudio/1.0" } },
      9000
    );
    if (!r.ok) return { items: [], label: "Dev.to" };
    const arr = (await r.json()) as Array<{
      title?: string;
      description?: string;
      url?: string;
      public_reactions_count?: number;
    }>;
    return {
      label: "Dev.to",
      items: arr
        .filter((a) => a.title)
        .map((a) => ({
          title: a.title!,
          summary: (a.description || "").slice(0, 220),
          url: a.url || "https://dev.to",
          source: `Dev.to (${a.public_reactions_count ?? 0} вќ¤)`,
        })),
    };
  } catch {
    return { items: [], label: "Dev.to" };
  }
}

async function scrapeTrendsInternal(
  subreddits: string[],
  rssUrls: string[],
  niche: string,
  language: "ru" | "en",
  keys: ApiKeysConfig,
  sources: string[] = ["reddit", "google_trends", "hackernews", "github_trending", "habr_devto"]
) {
  const logs: LogEntry[] = [];
  const rawPosts: Array<{
    title: string;
    summary: string;
    url: string;
    source: string;
  }> = [];

  const enabled = new Set(sources.length > 0 ? sources : ["reddit", "hackernews"]);
  const tasks: Array<Promise<void>> = [];

  if (enabled.has("reddit")) {
    const cleanSubs = subreddits.map((s) => s.trim()).filter(Boolean).slice(0, 6);
    if (cleanSubs.length > 0) {
      logs.push(
        pushLog("info", "Trend Radar", `РџР°СЂСЃРёРЅРі Reddit: ${cleanSubs.join(", ")}`)
      );
      tasks.push(
        Promise.all(cleanSubs.map(fetchRedditSubreddit)).then((subResults) => {
          subResults.forEach((r, idx) => {
            if (r.items.length > 0) {
              rawPosts.push(...r.items);
              logs.push(
                pushLog(
                  "success",
                  "Trend Radar",
                  `r/${cleanSubs[idx]}: РїРѕР»СѓС‡РµРЅРѕ ${r.items.length} РїРѕСЃС‚РѕРІ (${r.method})`
                )
              );
            } else {
              logs.push(
                pushLog("warn", "Trend Radar", `r/${cleanSubs[idx]}: РЅРµС‚ РґРѕСЃС‚СѓРїРЅС‹С… РїРѕСЃС‚РѕРІ`)
              );
            }
          });
        })
      );
    }
  }

  if (enabled.has("google_trends")) {
    const geo = language === "ru" ? "RU" : "US";
    tasks.push(
      fetchGoogleTrends(geo).then((items) => {
        if (items.length > 0) {
          rawPosts.push(...items);
          logs.push(
            pushLog("success", "Trend Radar", `Google Trends (${geo}): ${items.length} Р·Р°РїСЂРѕСЃРѕРІ`)
          );
        } else {
          logs.push(pushLog("warn", "Trend Radar", `Google Trends (${geo}): РЅРµ СѓРґР°Р»РѕСЃСЊ Р·Р°РіСЂСѓР·РёС‚СЊ`));
        }
      })
    );
  }

  if (enabled.has("hackernews")) {
    tasks.push(
      fetchHackerNews().then((items) => {
        if (items.length > 0) {
          rawPosts.push(...items);
          logs.push(pushLog("success", "Trend Radar", `Hacker News: ${items.length} РёСЃС‚РѕСЂРёР№`));
        }
      })
    );
  }

  if (enabled.has("github_trending")) {
    tasks.push(
      fetchGitHubTrending().then((items) => {
        if (items.length > 0) {
          rawPosts.push(...items);
          logs.push(
            pushLog("success", "Trend Radar", `GitHub Trending: ${items.length} СЂРµРїРѕР·РёС‚РѕСЂРёРµРІ`)
          );
        }
      })
    );
  }

  if (enabled.has("producthunt")) {
    tasks.push(
      fetchProductHunt().then((items) => {
        if (items.length > 0) {
          rawPosts.push(...items);
          logs.push(
            pushLog("success", "Trend Radar", `Product Hunt: ${items.length} Р·Р°РїСѓСЃРєРѕРІ`)
          );
        } else {
          logs.push(pushLog("warn", "Trend Radar", "Product Hunt: Р»РµРЅС‚Р° РЅРµРґРѕСЃС‚СѓРїРЅР°"));
        }
      })
    );
  }

  if (enabled.has("habr_devto")) {
    tasks.push(
      fetchHabrOrDevTo(language).then((res) => {
        if (res.items.length > 0) {
          rawPosts.push(...res.items);
          logs.push(
            pushLog("success", "Trend Radar", `${res.label}: ${res.items.length} СЃС‚Р°С‚РµР№`)
          );
        }
      })
    );
  }

  if (enabled.has("rss")) {
    for (const rss of rssUrls.map((u) => u.trim()).filter(Boolean).slice(0, 5)) {
      const valid = validateExternalUrl(rss, false);
      if (!valid) {
        logs.push(pushLog("warn", "Trend Radar", `РџСЂРѕРїСѓС‰РµРЅ РЅРµРєРѕСЂСЂРµРєС‚РЅС‹Р№ URL: ${rss}`));
        continue;
      }
      tasks.push(
        (async () => {
          try {
            const r = await fetchWithTimeout(
              valid.toString(),
              { headers: { "User-Agent": "ContentForgeStudio/1.0" } },
              9000
            );
            if (r.ok) {
              const xml = await r.text();
              const parsed = parseRssOrAtom(xml, valid.hostname);
              rawPosts.push(...parsed.slice(0, 5));
              logs.push(
                pushLog("success", "Trend Radar", `RSS ${valid.hostname}: ${parsed.length} РїРѕСЃС‚РѕРІ`)
              );
            }
          } catch (err) {
            logs.push(
              pushLog(
                "warn",
                "Trend Radar",
                `RSS ${valid.hostname}: ${err instanceof Error ? err.message : "РѕС€РёР±РєР°"}`
              )
            );
          }
        })()
      );
    }
  }

  await Promise.all(tasks);

  if (rawPosts.length === 0) {
    logs.push(
      pushLog("info", "Trend Radar", "Р РµР·РµСЂРІРЅС‹Р№ Р·Р°РїСЂРѕСЃ Рє Hacker News...")
    );
    const hnFallback = await fetchHackerNews();
    rawPosts.push(...hnFallback);
  }

  if (rawPosts.length === 0) {
    throw new Error("РќРµ СѓРґР°Р»РѕСЃСЊ РїРѕР»СѓС‡РёС‚СЊ РЅРё РѕРґРЅРѕРіРѕ РїРѕСЃС‚Р° РёР· РІС‹Р±СЂР°РЅРЅС‹С… РёСЃС‚РѕС‡РЅРёРєРѕРІ.");
  }

  const langLabel = language === "ru" ? "Russian (Р СѓСЃСЃРєРёР№)" : "English";
  const systemPrompt =
    "You are a viral short-form video strategist. Always respond ONLY with valid JSON array.";
  const prompt = `Analyze these ${rawPosts.length} fresh posts across multiple trend sources for the niche "${niche}".
Pick the 6 most viral, diverse, attention-grabbing topics suitable for 30-45s TikTok/Shorts videos.
Output language for titles, angles, and hooks: ${langLabel}.

Posts:
${rawPosts
  .slice(0, 28)
  .map(
    (p, idx) =>
      `${idx + 1}. [${p.source}] ${p.title} вЂ” ${p.summary.slice(0, 140)} (${p.url})`
  )
  .join("\n")}

Return a JSON array of objects with exact fields:
[
  {
    "id": "topic_1",
    "title": "Catchy short headline in ${langLabel}",
    "original_title": "Original source title",
    "source": "Source name from input",
    "url": "Original URL",
    "virality_score": 9,
    "hook": "1-sentence viral hook for TikTok in ${langLabel}",
    "why_viral": "Brief reason why this performs well in ${langLabel}"
  }
]`;

  const llmRes = await callLLMWithRouter(keys, prompt, systemPrompt);
  logs.push(...llmRes.logs);

  const topics = Array.isArray(llmRes.parsed)
    ? llmRes.parsed
    : (llmRes.parsed as { topics?: unknown[] })?.topics || [];

  return {
    topics,
    providerUsed: llmRes.providerUsed,
    scrapedCount: rawPosts.length,
    logs,
  };
}

// Persistent Queue State & Background Worker
function loadQueueState(): QueueState {
  const defaults: QueueState = {
    running: false,
    paused: false,
    pauseSeconds: 45,
    fallbackToTrends: true,
    niche: "РўРµС…РЅРѕР»РѕРіРёРё Рё AI",
    language: "ru",
    voice: "ru-RU-DmitryNeural",
    nextResumeAt: null,
    items: [],
  };
  try {
    if (!fs.existsSync(QUEUE_FILE)) return defaults;
    const raw = fs.readFileSync(QUEUE_FILE, "utf-8");
    const parsed = JSON.parse(raw) as Partial<QueueState>;
    return {
      ...defaults,
      ...parsed,
      // On server restart, reset transient running flag until started or resume if desired
      items: Array.isArray(parsed.items) ? parsed.items : [],
    };
  } catch {
    return defaults;
  }
}

let queueState: QueueState = loadQueueState();
let queueKeysCache: ApiKeysConfig = {};
let workerActive = false;

function saveQueueState() {
  try {
    fs.writeFileSync(QUEUE_FILE, JSON.stringify(queueState, null, 2), "utf-8");
  } catch {
    // ignore disk error
  }
}

function normalizeServerHashtags(
  raw: unknown,
  fallback: string[],
  maxCount: number
): string[] {
  const parts: string[] = [];
  if (typeof raw === "string") {
    parts.push(...raw.split(/[\s,;]+/));
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") parts.push(...item.split(/[\s,;]+/));
    }
  }
  parts.push(...fallback);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of parts) {
    const cleaned = String(item || "")
      .replace(/^#+/, "")
      .replace(/[^0-9A-Za-zА-Яа-яЁё_]+/g, "");
    if (cleaned.length < 2) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`#${cleaned.slice(0, 32)}`);
    if (out.length >= maxCount) break;
  }
  return out;
}

function stripTrailingServerHashtags(raw: string): string {
  const lines = raw.trim().split(/\r?\n/);
  while (lines.length > 0) {
    const last = lines[lines.length - 1].trim();
    if (!last) {
      lines.pop();
      continue;
    }
    const tokens = last.split(/\s+/);
    if (tokens.length > 0 && tokens.every((t) => t.startsWith("#"))) {
      lines.pop();
      continue;
    }
    break;
  }
  return lines.join("\n").trim();
}

function normalizeServerSocialCopy(
  script: Record<string, unknown>,
  topicTitle: string,
  language: "ru" | "en"
) {
  const title = String(script.video_title || topicTitle || "").trim();
  const scenes = Array.isArray(script.scenes) ? (script.scenes as QueueScene[]) : [];
  const bullets = scenes
    .map((s) => String(s?.voice_text || "").trim())
    .filter(Boolean)
    .slice(0, 3);
  const baseTags = normalizeServerHashtags(script.hashtags, [], 10);
  const isEn = language === "en";

  const defaultTt = isEn
    ? ["#fyp", "#viral", "#tech", "#ai", "#trending"]
    : ["#рек", "#рекомендации", "#нейросети", "#технологии", "#ai"];
  const defaultIg = isEn
    ? ["#reels", "#instagramreels", "#tech", "#ai", "#tips", "#trending", "#contentcreator", "#explore"]
    : ["#reels", "#рилс", "#нейросети", "#технологии", "#тренды", "#полезно", "#контент", "#идеи"];

  const tiktokHashtags = normalizeServerHashtags(
    script.tiktok_hashtags || baseTags,
    [...baseTags, ...defaultTt],
    8
  );
  const instagramHashtags = normalizeServerHashtags(
    script.instagram_hashtags || baseTags,
    [...baseTags, ...defaultIg],
    12
  );
  const mergedHashtags = normalizeServerHashtags(
    [...baseTags, ...tiktokHashtags],
    defaultTt,
    10
  );

  const rawTt = stripTrailingServerHashtags(String(script.tiktok_caption || ""));
  const rawIg = stripTrailingServerHashtags(String(script.instagram_caption || ""));
  const rawPinned = String(script.pinned_comment || "").trim();
  const rawCover = String(script.cover_text || "").trim();

  const fallbackTt = isEn
    ? `🔥 ${title}\n${bullets[1] || bullets[0] || "A quick 30-second breakdown."}\nWould you try this? Drop a comment below 👇`
    : `🔥 ${title}\n${bullets[1] || bullets[0] || "Короткий разбор без воды — сохраняй, чтобы не потерять."}\nА ты бы попробовал? Напиши в комментах 👇`;

  const fallbackIg = isEn
    ? [
        `🔥 ${title}`,
        "",
        ...(bullets.length ? ["What's inside:", ...bullets.map((b) => `— ${b}`)] : ["Key takeaway in 30 seconds."]),
        "",
        "💾 Save this post and share it with a friend.\nWhat's your take? Drop it below 👇",
      ].join("\n")
    : [
        `🔥 ${title}`,
        "",
        ...(bullets.length ? ["Коротко, что внутри:", ...bullets.map((b) => `— ${b}`)] : ["Главное по теме за 30 секунд."]),
        "",
        "💾 Сохрани пост и отправь другу.\nКак думаешь, сработает? Пиши ниже 👇",
      ].join("\n");

  const fallbackPinned = isEn
    ? `Honest question: with "${title.slice(0, 48)}", is this real value or just hype? 👇`
    : `Вопрос для своих: «${title.slice(0, 48)}» — это реальная польза или просто хайп? 👇`;

  const coverWords = title
    .split(/\s+/)
    .map((w) => w.replace(/[«»"'.,!?;:()[\]]/g, ""))
    .filter(Boolean)
    .slice(0, 4)
    .join(" ");

  const tiktok_caption = rawTt.length >= 15 ? rawTt : fallbackTt;
  const instagram_caption = rawIg.length >= 25 ? rawIg : fallbackIg;
  const pinned_comment = rawPinned.length >= 8 ? rawPinned : fallbackPinned;
  const cover_text = (rawCover || coverWords || title).toUpperCase().slice(0, 48);

  return {
    hashtags: mergedHashtags,
    tiktok_caption,
    tiktok_hashtags: tiktokHashtags,
    tiktok_post: `${tiktok_caption}\n\n${tiktokHashtags.join(" ")}`.trim(),
    instagram_caption,
    instagram_hashtags: instagramHashtags,
    instagram_post: `${instagram_caption}\n\n.\n${instagramHashtags.join(" ")}`.trim(),
    pinned_comment,
    cover_text,
  };
}

async function generateScriptInternal(
  topicTitle: string,
  topicContext: string,
  niche: string,
  language: "ru" | "en",
  keys: ApiKeysConfig
) {
  const langLabel = language === "ru" ? "Russian (Русский)" : "English";
  const systemPrompt =
    "You are an expert TikTok & Instagram Reels scriptwriter and social media copywriter. Return ONLY valid JSON.";
  const prompt = `Create a high-retention vertical video script (5 to 6 scenes, total ~30-40 seconds) AND ready-to-publish TikTok & Instagram Reels captions about:
Topic: "${topicTitle}"
Context: "${topicContext}"
Niche: "${niche}"
Spoken voiceover & caption language: ${langLabel}.

Rules:
- Scene 1 MUST be a punchy scroll-stopping hook (1-2 short sentences).
- Each scene has "voice_text" in ${langLabel} (natural spoken words, 10-22 words per scene) and "video_query" STRICTLY IN ENGLISH (2-4 keywords for Pexels stock video search).
- Include "duration_sec" estimate (4 to 8 seconds).
- Include viral "video_title", "cover_text" (2-5 bold words for thumbnail), and 5-7 "hashtags".
- Include "tiktok_caption": 1-2 punchy hook lines + crisp takeaway + comment-bait question/CTA + tasteful emojis. NO hashtags inside the body.
- Include "tiktok_hashtags": 5-7 relevant TikTok hashtags (mix of niche + broad like #рек or #fyp).
- Include "instagram_caption": engaging hook + 2-3 short bullet takeaways + save/share CTA + tasteful emojis. NO hashtags inside the body.
- Include "instagram_hashtags": 8-12 relevant Instagram Reels hashtags.
- Include "pinned_comment": short engaging question to pin as the first comment.

Return exact JSON object:
{
  "video_title": "Catchy post title",
  "cover_text": "SHORT BOLD COVER",
  "hashtags": ["#tech", "#ai", "#shorts"],
  "tiktok_caption": "...",
  "tiktok_hashtags": ["#fyp", "#tech"],
  "instagram_caption": "...",
  "instagram_hashtags": ["#reels", "#tech"],
  "pinned_comment": "...",
  "scenes": [
    {
      "id": "scene_1",
      "voice_text": "...",
      "video_query": "english pexels search query",
      "duration_sec": 5
    }
  ]
}`;

  const llmRes = await callLLMWithRouter(keys, prompt, systemPrompt);
  const rawScript =
    llmRes.parsed && typeof llmRes.parsed === "object"
      ? (llmRes.parsed as Record<string, unknown>)
      : {};
  const social = normalizeServerSocialCopy(rawScript, topicTitle, language);
  return {
    script: {
      ...rawScript,
      ...social,
    } as {
      video_title?: string;
      hashtags?: string[];
      tiktok_caption?: string;
      tiktok_hashtags?: string[];
      tiktok_post?: string;
      instagram_caption?: string;
      instagram_hashtags?: string[];
      instagram_post?: string;
      pinned_comment?: string;
      cover_text?: string;
      scenes?: QueueScene[];
    },
    providerUsed: llmRes.providerUsed,
    logs: llmRes.logs,
  };
}

async function synthesizeTtsInternal(
  text: string,
  voice: string,
  keys: ApiKeysConfig
): Promise<string | undefined> {
  const geminiKeys = getEffectiveGeminiKeys(keys);
  if (geminiKeys.length === 0) return undefined;

  const voiceMap: Record<string, string> = {
    "ru-RU-DmitryNeural": "Charon",
    "ru-RU-SvetlanaNeural": "Kore",
    "en-US-ChristopherNeural": "Puck",
  };
  const prebuiltVoice = voiceMap[voice] || "Charon";

  for (const gk of geminiKeys) {
    try {
      const ttsAi = new GoogleGenAI({
        apiKey: gk,
        apiVersion: "v1beta",
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
      const response = await ttsAi.models.generateContent({
        model: "gemini-2.5-flash-preview-tts",
        contents: [{ role: "user", parts: [{ text }] }],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: prebuiltVoice } },
          },
        },
      });
      const b64 = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (b64) return b64;
    } catch {
      // try next key
    }
  }
  return undefined;
}

async function searchPexelsVideoInternal(
  query: string,
  keys: ApiKeysConfig
): Promise<{ videoUrl?: string; thumbnail?: string }> {
  const pexelsKeys = getEffectivePexelsKeys(keys);
  for (const pk of pexelsKeys) {
    try {
      const r = await fetchWithTimeout(
        `https://api.pexels.com/videos/search?query=${encodeURIComponent(
          query || "technology abstract"
        )}&orientation=portrait&per_page=2`,
        { headers: { Authorization: pk } },
        10000
      );
      if (r.ok) {
        const data = (await r.json()) as {
          videos?: Array<{
            image?: string;
            video_files?: Array<{ link?: string; height?: number }>;
          }>;
        };
        const first = data.videos?.[0];
        if (first) {
          const files = [...(first.video_files || [])].sort(
            (a, b) =>
              Math.abs((a.height || 0) - 1280) - Math.abs((b.height || 0) - 1280)
          );
          return {
            videoUrl: files[0]?.link,
            thumbnail: first.image,
          };
        }
      }
    } catch {
      // rotate Pexels key
    }
  }
  return {};
}

async function runQueueWorkerLoop() {
  if (workerActive) return;
  workerActive = true;
  pushLog("info", "Queue Worker", "Р¤РѕРЅРѕРІС‹Р№ РєРѕРЅРІРµР№РµСЂ Р·Р°РїСѓС‰РµРЅ (queue.json)");

  try {
    while (queueState.running && !queueState.paused) {
      let nextItem = queueState.items.find((it) => it.status === "pending");

      if (!nextItem && queueState.fallbackToTrends) {
        pushLog(
          "info",
          "Queue Worker",
          "РЎРІРѕРё С‚РµРјС‹ Р·Р°РєРѕРЅС‡РёР»РёСЃСЊ вЂ” Р·Р°РїСЂРѕСЃ СЃРІРµР¶РёС… РёРґРµР№ РёР· Р Р°РґР°СЂР° С‚СЂРµРЅРґРѕРІ..."
        );
        try {
          const trendRes = await scrapeTrendsInternal(
            ["technology", "Futurology", "todayilearned"],
            ["https://hnrss.org/frontpage"],
            queueState.niche,
            queueState.language,
            queueKeysCache
          );
          const existingTitles = new Set(
            queueState.items.map((x) => x.topic.toLowerCase())
          );
          const fresh = (trendRes.topics as Array<{ title?: string }>)
            .map((t) => t.title?.trim() || "")
            .filter((t) => t && !existingTitles.has(t.toLowerCase()))
            .slice(0, 3);

          if (fresh.length > 0) {
            const now = new Date().toISOString();
            fresh.forEach((t, i) => {
              queueState.items.push({
                id: `q_${Date.now()}_${i}`,
                topic: t,
                source: "trends",
                status: "pending",
                createdAt: now,
                updatedAt: now,
              });
            });
            saveQueueState();
            nextItem = queueState.items.find((it) => it.status === "pending");
            pushLog(
              "success",
              "Queue Worker",
              `Р”РѕР±Р°РІР»РµРЅРѕ ${fresh.length} С‚РµРј РёР· Р Р°РґР°СЂР° С‚СЂРµРЅРґРѕРІ`
            );
          }
        } catch (err) {
          pushLog(
            "warn",
            "Queue Worker",
            `РќРµ СѓРґР°Р»РѕСЃСЊ РїРѕРґС‚СЏРЅСѓС‚СЊ С‚СЂРµРЅРґС‹: ${
              err instanceof Error ? err.message : "РѕС€РёР±РєР°"
            }`
          );
        }
      }

      if (!nextItem) {
        pushLog(
          "info",
          "Queue Worker",
          "РћС‡РµСЂРµРґСЊ РїСѓСЃС‚Р° вЂ” РєРѕРЅРІРµР№РµСЂ Р·Р°РІРµСЂС€РёР» РѕР±СЂР°Р±РѕС‚РєСѓ."
        );
        queueState.running = false;
        queueState.nextResumeAt = null;
        saveQueueState();
        break;
      }

      try {
        // Step 1: Script
        nextItem.status = "script";
        nextItem.updatedAt = new Date().toISOString();
        saveQueueState();
        pushLog("info", "Queue Worker", `РЎС†РµРЅР°СЂРёР№: "${nextItem.topic}"`);

        const scriptRes = await generateScriptInternal(
          nextItem.topic,
          "",
          queueState.niche,
          queueState.language,
          queueKeysCache
        );
        nextItem.providerUsed = scriptRes.providerUsed;
        nextItem.videoTitle = scriptRes.script.video_title || nextItem.topic;
        nextItem.hashtags = scriptRes.script.hashtags || [];
        nextItem.tiktokCaption = scriptRes.script.tiktok_caption;
        nextItem.tiktokHashtags = scriptRes.script.tiktok_hashtags;
        nextItem.instagramCaption = scriptRes.script.instagram_caption;
        nextItem.instagramHashtags = scriptRes.script.instagram_hashtags;
        nextItem.pinnedComment = scriptRes.script.pinned_comment;
        nextItem.coverText = scriptRes.script.cover_text;
        const rawScenes = (scriptRes.script.scenes || []).map((s, idx) => ({
          id: s.id || `scene_${idx + 1}`,
          voice_text: s.voice_text || "",
          video_query: s.video_query || "technology abstract",
          duration_sec: Number(s.duration_sec) || 5,
        }));

        // Step 2: TTS
        nextItem.status = "tts";
        nextItem.updatedAt = new Date().toISOString();
        saveQueueState();
        for (let i = 0; i < rawScenes.length; i++) {
          const b64 = await synthesizeTtsInternal(
            rawScenes[i].voice_text,
            queueState.voice,
            queueKeysCache
          );
          if (b64) {
            (rawScenes[i] as QueueScene).audio_base64 = b64;
          }
        }

        // Step 3: Pexels
        nextItem.status = "pexels";
        nextItem.updatedAt = new Date().toISOString();
        saveQueueState();
        for (let i = 0; i < rawScenes.length; i++) {
          const media = await searchPexelsVideoInternal(
            rawScenes[i].video_query,
            queueKeysCache
          );
          if (media.videoUrl) {
            (rawScenes[i] as QueueScene).pexels_video_url = media.videoUrl;
            (rawScenes[i] as QueueScene).pexels_thumbnail = media.thumbnail;
          }
        }

        nextItem.scenes = rawScenes;
        nextItem.status = "done";
        nextItem.updatedAt = new Date().toISOString();
        saveQueueState();
        pushLog(
          "success",
          "Queue Worker",
          `Р“РѕС‚РѕРІРѕ: "${nextItem.videoTitle}" (${rawScenes.length} СЃС†РµРЅ)`
        );
      } catch (err) {
        nextItem.status = "error";
        nextItem.error = err instanceof Error ? err.message : "РћС€РёР±РєР° РѕР±СЂР°Р±РѕС‚РєРё";
        nextItem.updatedAt = new Date().toISOString();
        saveQueueState();
        pushLog(
          "error",
          "Queue Worker",
          `РћС€РёР±РєР° РЅР° С‚РµРјРµ "${nextItem.topic}": ${nextItem.error}`
        );
      }

      // Pause between videos
      const hasMore =
        queueState.items.some((it) => it.status === "pending") ||
        queueState.fallbackToTrends;

      if (hasMore && queueState.running && !queueState.paused && queueState.pauseSeconds > 0) {
        const resumeTs = Date.now() + queueState.pauseSeconds * 1000;
        queueState.nextResumeAt = new Date(resumeTs).toISOString();
        saveQueueState();
        pushLog(
          "info",
          "Queue Worker",
          `РџР°СѓР·Р° ${queueState.pauseSeconds} СЃРµРє. РґРѕ СЃР»РµРґСѓСЋС‰РµРіРѕ СЂРѕР»РёРєР°...`
        );

        while (Date.now() < resumeTs && queueState.running && !queueState.paused) {
          await new Promise((r) => setTimeout(r, 1000));
        }
        queueState.nextResumeAt = null;
        saveQueueState();
      }
    }
  } finally {
    workerActive = false;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "4mb" }));

  // 1. Health & Logs
  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      engine: "express-integrated",
      hasEnvGemini: Boolean(
        process.env.GEMINI_API_KEY &&
          process.env.GEMINI_API_KEY !== "MY_GEMINI_API_KEY"
      ),
    });
  });

  app.get("/api/logs", (_req: Request, res: Response) => {
    res.json({ logs: LOG_BUFFER.slice(-120) });
  });

  // 2. Free LLM API Hub from GitHub (github.com/topics/free-llm-api + free-llm-api-resources)
  app.get("/api/free-llm-hub", async (_req: Request, res: Response) => {
    const logs: LogEntry[] = [];
    logs.push(
      pushLog(
        "info",
        "GitHub Hub",
        "Р—Р°РїСЂРѕСЃ РєР°С‚Р°Р»РѕРіР° github.com/topics/free-llm-api Рё free-llm-api-resources..."
      )
    );

    const curatedProviders = [
      {
        name: "Google AI Studio (Gemini)",
        keyField: "geminiKey",
        signupUrl: "https://aistudio.google.com/app/apikey",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
        models: "gemini-2.5-flash, gemini-2.5-pro",
        limits: "Р’С‹СЃРѕРєРёРµ Р±РµСЃРїР»Р°С‚РЅС‹Рµ Р»РёРјРёС‚С‹ RPM/TPM Р±РµР· РїСЂРёРІСЏР·РєРё РєР°СЂС‚С‹",
        description: "РћС„РёС†РёР°Р»СЊРЅС‹Р№ Р±РµСЃРїР»Р°С‚РЅС‹Р№ С€Р»СЋР· Google РґР»СЏ Р±С‹СЃС‚СЂРѕР№ РіРµРЅРµСЂР°С†РёРё JSON Рё С‚РµРєСЃС‚Р°.",
      },
      {
        name: "Groq Cloud",
        keyField: "groqKey",
        signupUrl: "https://console.groq.com/keys",
        baseUrl: "https://api.groq.com/openai/v1",
        models: "llama-3.3-70b-versatile, llama-3.1-8b-instant, qwen-qwq-32b",
        limits: "Р”Рѕ 14 400 req/day В· 30 RPM РЅР° Р±РµСЃРїР»Р°С‚РЅРѕРј С‚Р°СЂРёС„Рµ",
        description: "РЎРІРµСЂС…РЅРёР·РєР°СЏ Р·Р°РґРµСЂР¶РєР° (LPU), РїРѕР»РЅР°СЏ СЃРѕРІРјРµСЃС‚РёРјРѕСЃС‚СЊ СЃ OpenAI SDK.",
      },
      {
        name: "OpenRouter (:free)",
        keyField: "openrouterKey",
        signupUrl: "https://openrouter.ai/keys",
        baseUrl: "https://openrouter.ai/api/v1",
        models: "meta-llama/llama-3.3-70b-instruct:free, google/gemma-3-27b-it:free",
        limits: "Р”Рѕ 50вЂ“1000 req/day РЅР° РјРѕРґРµР»СЏС… СЃ СЃСѓС„С„РёРєСЃРѕРј :free",
        description: "Р•РґРёРЅС‹Р№ СЂРѕСѓС‚РµСЂ Рє РґРµСЃСЏС‚РєР°Рј Р±РµСЃРїР»Р°С‚РЅС‹С… open-weight РјРѕРґРµР»РµР№.",
      },
      {
        name: "Cerebras Inference",
        keyField: "localGatewayKey",
        signupUrl: "https://cloud.cerebras.ai/",
        baseUrl: "https://api.cerebras.ai/v1",
        models: "llama-3.3-70b, llama3.1-8b",
        limits: "Р‘РµСЃРїР»Р°С‚РЅС‹Р№ tier В· 30 RPM / РґРѕ 1M С‚РѕРєРµРЅРѕРІ РІ РґРµРЅСЊ",
        description: "OpenAI-СЃРѕРІРјРµСЃС‚РёРјС‹Р№ API вЂ” РјРѕР¶РЅРѕ РїРѕРґРєР»СЋС‡РёС‚СЊ РІ РїРѕР»Рµ В«Р›РѕРєР°Р»СЊРЅС‹Р№ / OpenAI С€Р»СЋР·В».",
      },
      {
        name: "GitHub Models",
        keyField: "localGatewayKey",
        signupUrl: "https://github.com/marketplace/models",
        baseUrl: "https://models.inference.ai.azure.com",
        models: "gpt-4o-mini, Llama-3.3-70B-Instruct, DeepSeek-R1",
        limits: "Р‘РµСЃРїР»Р°С‚РЅРѕ СЃ GitHub Personal Access Token",
        description: "OpenAI-СЃРѕРІРјРµСЃС‚РёРјС‹Р№ СЌРЅРґРїРѕРёРЅС‚ Azure/GitHub РґР»СЏ С‚РµСЃС‚РёСЂРѕРІР°РЅРёСЏ Рё РїСЂРѕС‚РѕС‚РёРїРѕРІ.",
      },
      {
        name: "Mistral AI (La Plateforme)",
        keyField: "localGatewayKey",
        signupUrl: "https://console.mistral.ai/api-keys/",
        baseUrl: "https://api.mistral.ai/v1",
        models: "mistral-small-latest, open-mistral-nemo",
        limits: "Р‘РµСЃРїР»Р°С‚РЅС‹Р№ Experiment-РїР»Р°РЅ (1 RPS)",
        description: "Р‘С‹СЃС‚СЂР°СЏ РµРІСЂРѕРїРµР№СЃРєР°СЏ LLM СЃ РїРѕРґРґРµСЂР¶РєРѕР№ OpenAI API С„РѕСЂРјР°С‚Р°.",
      },
    ];

    let githubRepos: Array<{
      full_name: string;
      description: string;
      stars: number;
      url: string;
      updated_at: string;
    }> = [];

    try {
      const ghRes = await fetchWithTimeout(
        "https://api.github.com/search/repositories?q=topic:free-llm-api&sort=stars&order=desc&per_page=10",
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "ContentForgeStudio/1.0",
          },
        },
        10000
      );
      if (ghRes.ok) {
        const ghJson = (await ghRes.json()) as {
          items?: Array<{
            full_name: string;
            description?: string;
            stargazers_count?: number;
            html_url: string;
            updated_at: string;
          }>;
        };
        githubRepos = (ghJson.items || []).map((r) => ({
          full_name: r.full_name,
          description: r.description || "Р РµРїРѕР·РёС‚РѕСЂРёР№ СЃ С‚РµРјРѕР№ free-llm-api",
          stars: r.stargazers_count || 0,
          url: r.html_url,
          updated_at: r.updated_at,
        }));
        logs.push(
          pushLog(
            "success",
            "GitHub Hub",
            `Р—Р°РіСЂСѓР¶РµРЅРѕ ${githubRepos.length} СЂРµРїРѕР·РёС‚РѕСЂРёРµРІ РёР· github.com/topics/free-llm-api`
          )
        );
      } else {
        logs.push(
          pushLog("warn", "GitHub Hub", `GitHub API РІРµСЂРЅСѓР» HTTP ${ghRes.status}`)
        );
      }
    } catch (err) {
      logs.push(
        pushLog(
          "warn",
          "GitHub Hub",
          `РќРµ СѓРґР°Р»РѕСЃСЊ РѕРїСЂРѕСЃРёС‚СЊ GitHub API: ${
            err instanceof Error ? err.message : "С‚Р°Р№РјР°СѓС‚"
          }`
        )
      );
    }

    // Try pulling live provider table highlights from cheahjs/free-llm-api-resources README
    let readmeHighlights: string[] = [];
    try {
      const rmRes = await fetchWithTimeout(
        "https://raw.githubusercontent.com/cheahjs/free-llm-api-resources/main/README.md",
        { headers: { "User-Agent": "ContentForgeStudio/1.0" } },
        8000
      );
      if (rmRes.ok) {
        const md = await rmRes.text();
        const headings = md.match(/^###\s+(.+)$/gm) || [];
        readmeHighlights = headings
          .map((h) => h.replace(/^###\s+/, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim())
          .slice(0, 12);
      }
    } catch {
      // optional enrichment
    }

    res.json({
      providers: curatedProviders,
      repositories: githubRepos,
      readmeHighlights,
      topicUrl: "https://github.com/topics/free-llm-api",
      fetchedAt: new Date().toISOString(),
      logs,
    });
  });

  // 3. Save sanitized keys to backend/.env
  app.post("/api/save-env", (req: Request, res: Response) => {
    try {
      const keys = (req.body?.keys || {}) as ApiKeysConfig;
      const clean = (v?: string) => (v || "").replace(/[\r\n"]/g, "").trim();

      const envLines = [
        `GEMINI_API_KEY="${clean(keys.geminiKey)}"`,
        `GROQ_API_KEY="${clean(keys.groqKey)}"`,
        `OPENROUTER_API_KEY="${clean(keys.openrouterKey)}"`,
        `PEXELS_API_KEY="${clean(keys.pexelsKey)}"`,
        `LOCAL_GATEWAY_URL="${clean(keys.localGatewayUrl) || "http://localhost:3001/v1"}"`,
        `LOCAL_GATEWAY_KEY="${clean(keys.localGatewayKey)}"`,
      ].join("\n");

      const backendDir = path.dirname(BACKEND_ENV_FILE);
      if (!fs.existsSync(backendDir)) {
        fs.mkdirSync(backendDir, { recursive: true });
      }
      fs.writeFileSync(BACKEND_ENV_FILE, envLines + "\n", "utf-8");

      // Also update queueKeysCache so background worker picks up latest keys immediately
      queueKeysCache = { ...keys };

      const log = pushLog(
        "success",
        "API Hub",
        "РљР»СЋС‡Рё СЃРѕС…СЂР°РЅРµРЅС‹ РІ backend/.env Рё РїСЂРёРјРµРЅРµРЅС‹ РґР»СЏ СЂРѕСѓС‚РµСЂР°"
      );
      res.json({ ok: true, path: "backend/.env", logs: [log] });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "РќРµ СѓРґР°Р»РѕСЃСЊ СЃРѕС…СЂР°РЅРёС‚СЊ .env",
      });
    }
  });

  // 4. Test connections (supports comma-separated key rotation checks)
  app.post("/api/test-connections", async (req: Request, res: Response) => {
    const keys = (req.body?.keys || {}) as ApiKeysConfig;
    const results: Record<
      string,
      { status: "ok" | "error" | "unconfigured"; message: string; latencyMs?: number }
    > = {};

    // Gemini (check all keys or env)
    const geminiList = getEffectiveGeminiKeys(keys);
    if (geminiList.length === 0) {
      results.gemini = { status: "unconfigured", message: "РљР»СЋС‡ РЅРµ СѓРєР°Р·Р°РЅ" };
    } else {
      const t0 = Date.now();
      let okCount = 0;
      let lastErr = "";
      for (const gk of geminiList.slice(0, 5)) {
        try {
          const ai = new GoogleGenAI({
            apiKey: gk,
            httpOptions: { headers: { "User-Agent": "aistudio-build" } },
          });
          await ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents: "OK",
          });
          okCount++;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : "РћС€РёР±РєР° Gemini";
        }
      }
      const ms = Date.now() - t0;
      if (okCount > 0) {
        const suffix =
          geminiList.length > 1
            ? ` (${okCount}/${geminiList.length} РєР»СЋС‡РµР№ Р°РєС‚РёРІРЅС‹)`
            : keys.geminiKey?.trim()
            ? ""
            : " (РєР»СЋС‡ РѕРєСЂСѓР¶РµРЅРёСЏ)";
        results.gemini = {
          status: "ok",
          message: `РџРѕРґРєР»СЋС‡РµРЅРѕ${suffix}`,
          latencyMs: ms,
        };
      } else {
        results.gemini = { status: "error", message: lastErr, latencyMs: ms };
      }
    }

    // Groq
    const groqList = splitKeys(keys.groqKey);
    if (groqList.length === 0) {
      results.groq = { status: "unconfigured", message: "РљР»СЋС‡ РЅРµ СѓРєР°Р·Р°РЅ" };
    } else {
      const t0 = Date.now();
      let okCount = 0;
      let lastErr = "";
      for (const k of groqList.slice(0, 5)) {
        try {
          const r = await fetchWithTimeout("https://api.groq.com/openai/v1/models", {
            headers: { Authorization: `Bearer ${k}` },
          });
          if (r.ok) okCount++;
          else lastErr = `HTTP ${r.status}`;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : "РћС€РёР±РєР° СЃРµС‚Рё";
        }
      }
      results.groq =
        okCount > 0
          ? {
              status: "ok",
              message:
                groqList.length > 1
                  ? `РџРѕРґРєР»СЋС‡РµРЅРѕ (${okCount}/${groqList.length} РєР»СЋС‡РµР№)`
                  : "РџРѕРґРєР»СЋС‡РµРЅРѕ (Groq Cloud)",
              latencyMs: Date.now() - t0,
            }
          : { status: "error", message: lastErr, latencyMs: Date.now() - t0 };
    }

    // OpenRouter
    const orList = splitKeys(keys.openrouterKey);
    if (orList.length === 0) {
      results.openrouter = { status: "unconfigured", message: "РљР»СЋС‡ РЅРµ СѓРєР°Р·Р°РЅ" };
    } else {
      const t0 = Date.now();
      let okCount = 0;
      let lastErr = "";
      for (const k of orList.slice(0, 5)) {
        try {
          const r = await fetchWithTimeout("https://openrouter.ai/api/v1/auth/key", {
            headers: { Authorization: `Bearer ${k}` },
          });
          if (r.ok) okCount++;
          else lastErr = `HTTP ${r.status}`;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : "РћС€РёР±РєР° СЃРµС‚Рё";
        }
      }
      results.openrouter =
        okCount > 0
          ? {
              status: "ok",
              message:
                orList.length > 1
                  ? `РџРѕРґРєР»СЋС‡РµРЅРѕ (${okCount}/${orList.length} РєР»СЋС‡РµР№)`
                  : "РџРѕРґРєР»СЋС‡РµРЅРѕ (OpenRouter)",
              latencyMs: Date.now() - t0,
            }
          : { status: "error", message: lastErr, latencyMs: Date.now() - t0 };
    }

    // Pexels
    const pexelsList = getEffectivePexelsKeys(keys);
    if (pexelsList.length === 0) {
      results.pexels = { status: "unconfigured", message: "РљР»СЋС‡ РЅРµ СѓРєР°Р·Р°РЅ" };
    } else {
      const t0 = Date.now();
      let okCount = 0;
      let lastErr = "";
      for (const pk of pexelsList.slice(0, 5)) {
        try {
          const r = await fetchWithTimeout(
            "https://api.pexels.com/v1/search?query=technology&per_page=1",
            { headers: { Authorization: pk } }
          );
          if (r.ok) okCount++;
          else lastErr = `HTTP ${r.status}`;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : "РћС€РёР±РєР° СЃРµС‚Рё";
        }
      }
      results.pexels =
        okCount > 0
          ? {
              status: "ok",
              message:
                pexelsList.length > 1
                  ? `РџРѕРґРєР»СЋС‡РµРЅРѕ (${okCount}/${pexelsList.length} РєР»СЋС‡РµР№)`
                  : "РџРѕРґРєР»СЋС‡РµРЅРѕ (Pexels Media)",
              latencyMs: Date.now() - t0,
            }
          : { status: "error", message: lastErr, latencyMs: Date.now() - t0 };
    }

    // Local Gateway
    const localUrl = keys.localGatewayUrl?.trim();
    if (!localUrl) {
      results.localGateway = { status: "unconfigured", message: "URL РЅРµ Р·Р°РґР°РЅ" };
    } else {
      const valid = validateExternalUrl(localUrl, true);
      if (!valid) {
        results.localGateway = { status: "error", message: "РќРµРєРѕСЂСЂРµРєС‚РЅС‹Р№ URL" };
      } else {
        const t0 = Date.now();
        try {
          const modelsUrl = valid.toString().replace(/\/+$/, "") + "/models";
          const headers: Record<string, string> = {};
          if (keys.localGatewayKey?.trim()) {
            headers["Authorization"] = `Bearer ${keys.localGatewayKey.trim()}`;
          }
          const r = await fetchWithTimeout(modelsUrl, { headers }, 5000);
          results.localGateway = r.ok
            ? {
                status: "ok",
                message: "РЁР»СЋР· РґРѕСЃС‚СѓРїРµРЅ",
                latencyMs: Date.now() - t0,
              }
            : {
                status: "error",
                message: `HTTP ${r.status}`,
                latencyMs: Date.now() - t0,
              };
        } catch (err) {
          results.localGateway = {
            status: "error",
            message: err instanceof Error ? err.message : "РЁР»СЋР· РЅРµРґРѕСЃС‚СѓРїРµРЅ",
            latencyMs: Date.now() - t0,
          };
        }
      }
    }

    res.json({ results });
  });

  // 5. Trend Radar
  app.post("/api/trends", async (req: Request, res: Response) => {
    try {
      const {
        subreddits = ["technology", "Futurology", "todayilearned"],
        rssUrls = [],
        sources = ["reddit", "google_trends", "hackernews", "github_trending", "habr_devto"],
        niche = "РўРµС…РЅРѕР»РѕРіРёРё Рё AI",
        language = "ru",
        keys = {},
      } = req.body as {
        subreddits?: string[];
        rssUrls?: string[];
        sources?: string[];
        niche?: string;
        language?: "ru" | "en";
        keys?: ApiKeysConfig;
      };

      const data = await scrapeTrendsInternal(
        Array.isArray(subreddits) ? subreddits : [],
        Array.isArray(rssUrls) ? rssUrls : [],
        niche,
        language,
        keys,
        Array.isArray(sources) ? sources : []
      );
      res.json(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "РћС€РёР±РєР° СЂР°РґР°СЂР° С‚СЂРµРЅРґРѕРІ";
      const log = pushLog("error", "Trend Radar", msg);
      res.status(500).json({ error: msg, logs: [log] });
    }
  });

  // 6. Generate TikTok Script
  app.post("/api/generate-script", async (req: Request, res: Response) => {
    try {
      const {
        topicTitle,
        topicContext = "",
        niche = "РўРµС…РЅРѕР»РѕРіРёРё",
        language = "ru",
        keys = {},
      } = req.body as {
        topicTitle: string;
        topicContext?: string;
        niche?: string;
        language?: "ru" | "en";
        keys?: ApiKeysConfig;
      };

      if (!topicTitle?.trim()) {
        res.status(400).json({ error: "РЈРєР°Р¶РёС‚Рµ С‚РµРјСѓ РґР»СЏ РіРµРЅРµСЂР°С†РёРё СЃС†РµРЅР°СЂРёСЏ" });
        return;
      }

      const data = await generateScriptInternal(
        topicTitle,
        topicContext,
        niche,
        language,
        keys
      );
      res.json(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "РћС€РёР±РєР° РіРµРЅРµСЂР°С†РёРё СЃС†РµРЅР°СЂРёСЏ";
      const log = pushLog("error", "Script Generator", msg);
      res.status(500).json({ error: msg, logs: [log] });
    }
  });

  // 7. Pexels Search & Media Proxy
  app.post("/api/pexels/search", async (req: Request, res: Response) => {
    const logs: LogEntry[] = [];
    try {
      const {
        query,
        type = "video",
        orientation = "portrait",
        perPage = 3,
        keys = {},
      } = req.body as {
        query: string;
        type?: "video" | "photo";
        orientation?: "portrait" | "square" | "landscape";
        perPage?: number;
        keys?: ApiKeysConfig;
      };

      const pexelsKeys = getEffectivePexelsKeys(keys);
      if (pexelsKeys.length === 0) {
        res.status(400).json({
          error: "Pexels API Key РЅРµ СѓРєР°Р·Р°РЅ.",
          logs: [pushLog("warn", "Pexels", "РћС‚СЃСѓС‚СЃС‚РІСѓРµС‚ Pexels API Key")],
        });
        return;
      }

      const encodedQ = encodeURIComponent(query || "technology abstract");
      const endpoint =
        type === "video"
          ? `https://api.pexels.com/videos/search?query=${encodedQ}&orientation=${orientation}&per_page=${perPage}`
          : `https://api.pexels.com/v1/search?query=${encodedQ}&orientation=${orientation}&per_page=${perPage}`;

      let lastErr: Error | null = null;
      for (let i = 0; i < pexelsKeys.length; i++) {
        try {
          logs.push(
            pushLog(
              "info",
              "Pexels",
              `РџРѕРёСЃРє ${type}: "${query}" (РєР»СЋС‡ ${i + 1}/${pexelsKeys.length})`
            )
          );
          const r = await fetchWithTimeout(endpoint, {
            headers: { Authorization: pexelsKeys[i] },
          });
          if (!r.ok) {
            throw new Error(`HTTP ${r.status}`);
          }
          const data = await r.json();
          logs.push(pushLog("success", "Pexels", `РњРµРґРёР° РЅР°Р№РґРµРЅС‹ РїРѕ "${query}"`));
          res.json({ data, logs });
          return;
        } catch (err) {
          lastErr = err instanceof Error ? err : new Error(String(err));
          logs.push(pushLog("warn", "Pexels", `РЎР±РѕР№ РєР»СЋС‡Р° Pexels: ${lastErr.message}`));
        }
      }
      throw lastErr || new Error("РћС€РёР±РєР° Pexels");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "РћС€РёР±РєР° РїРѕРёСЃРєР° Pexels";
      logs.push(pushLog("error", "Pexels", msg));
      res.status(500).json({ error: msg, logs });
    }
  });

  app.get("/api/pexels/proxy", async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || "");
    const parsed = validateExternalUrl(rawUrl, false);
    if (
      !parsed ||
      (!parsed.hostname.endsWith(".pexels.com") && parsed.hostname !== "pexels.com")
    ) {
      res.status(400).json({ error: "РќРµРґРѕРїСѓСЃС‚РёРјС‹Р№ URL РјРµРґРёР°-СЂРµСЃСѓСЂСЃР°" });
      return;
    }

    try {
      const upstream = await fetchWithTimeout(parsed.toString(), {}, 20000);
      if (!upstream.ok) {
        res.status(upstream.status).send("Upstream error");
        return;
      }
      const contentType =
        upstream.headers.get("content-type") || "application/octet-stream";
      res.setHeader("Content-Type", contentType);
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "public, max-age=3600");
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.send(buf);
    } catch {
      res.status(502).send("Proxy fetch failed");
    }
  });

  // 8. TTS
  app.post("/api/tts", async (req: Request, res: Response) => {
    try {
      const {
        text,
        voice = "ru-RU-DmitryNeural",
        keys = {},
      } = req.body as {
        text: string;
        voice?: string;
        keys?: ApiKeysConfig;
      };

      const b64 = await synthesizeTtsInternal(text, voice, keys);
      if (!b64) {
        res.status(400).json({
          error:
            "Р”Р»СЏ РѕР·РІСѓС‡РєРё РІ РІРµР±-СЃС‚СѓРґРёРё С‚СЂРµР±СѓРµС‚СЃСЏ Gemini API Key (РёР»Рё Р»РѕРєР°Р»СЊРЅС‹Р№ Python FastAPI СЃ edge-tts).",
          logs: [pushLog("warn", "TTS", "РљР»СЋС‡ Gemini РґР»СЏ TTS РЅРµРґРѕСЃС‚СѓРїРµРЅ")],
        });
        return;
      }

      const log = pushLog("success", "TTS", "РђСѓРґРёРѕРґРѕСЂРѕР¶РєР° СЃРёРЅС‚РµР·РёСЂРѕРІР°РЅР° (WAV 24kHz)");
      res.json({ audioBase64: b64, mimeType: "audio/wav", logs: [log] });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "РћС€РёР±РєР° TTS";
      res.status(500).json({ error: msg, logs: [pushLog("warn", "TTS", msg)] });
    }
  });

  // 9. Generate Banners
  app.post("/api/generate-banners", async (req: Request, res: Response) => {
    const logs: LogEntry[] = [];
    try {
      const {
        offerDescription,
        targetAudience,
        format = "1080x1080",
        keys = {},
      } = req.body as {
        offerDescription: string;
        targetAudience: string;
        format?: "1080x1080" | "1080x1920";
        keys?: ApiKeysConfig;
      };

      if (!offerDescription?.trim()) {
        res.status(400).json({ error: "РћРїРёС€РёС‚Рµ РїСЂРѕРґСѓРєС‚ РёР»Рё РѕС„С„РµСЂ" });
        return;
      }

      const systemPrompt =
        "You are a senior performance-marketing designer and copywriter. Return ONLY valid JSON array.";
      const prompt = `Generate 3 distinct high-converting ad banner concepts in the language of the offer description.
Product/Offer: "${offerDescription}"
Target Audience: "${targetAudience || "РЁРёСЂРѕРєР°СЏ С†РµР»РµРІР°СЏ Р°СѓРґРёС‚РѕСЂРёСЏ"}"
Format: ${format}

Return JSON array of exactly 3 objects:
[
  {
    "id": "banner_1",
    "angle": "Р’С‹РіРѕРґР° Рё СЃРєРѕСЂРѕСЃС‚СЊ",
    "badge": "РљРѕСЂРѕС‚РєРёР№ Р±РµР№РґР¶",
    "headline": "РњРѕС‰РЅС‹Р№ Р·Р°РіРѕР»РѕРІРѕРє РґРѕ 6-7 СЃР»РѕРІ",
    "subheadline": "РџРѕРґР·Р°РіРѕР»РѕРІРѕРє РґРѕ 14 СЃР»РѕРІ",
    "cta_text": "РўРµРєСЃС‚ РєРЅРѕРїРєРё",
    "bg_keyword": "minimalist dark workspace laptop",
    "color_scheme": {
      "bg_tint": "#0F172A",
      "accent": "#6366F1",
      "cta_bg": "#4F46E5",
      "cta_text": "#FFFFFF",
      "text_primary": "#F8FAFC"
    }
  }
]`;

      const llmRes = await callLLMWithRouter(keys, prompt, systemPrompt);
      logs.push(...llmRes.logs);

      const rawBanners = Array.isArray(llmRes.parsed)
        ? llmRes.parsed
        : (llmRes.parsed as { banners?: unknown[] })?.banners || [];

      const pexelsKeys = getEffectivePexelsKeys(keys);
      const orientation = format === "1080x1920" ? "portrait" : "square";

      const enrichedBanners = await Promise.all(
        (rawBanners as Array<Record<string, unknown>>).slice(0, 3).map(async (b, idx) => {
          let bgUrl = "";
          const kw = String(b.bg_keyword || "abstract dark technology");
          if (pexelsKeys.length > 0) {
            for (const pk of pexelsKeys) {
              try {
                const pr = await fetchWithTimeout(
                  `https://api.pexels.com/v1/search?query=${encodeURIComponent(
                    kw
                  )}&orientation=${orientation}&per_page=2`,
                  { headers: { Authorization: pk } },
                  8000
                );
                if (pr.ok) {
                  const pjson = (await pr.json()) as {
                    photos?: Array<{
                      src?: { large2x?: string; portrait?: string; large?: string };
                    }>;
                  };
                  const photo = pjson.photos?.[0];
                  if (photo?.src) {
                    bgUrl =
                      format === "1080x1920"
                        ? photo.src.portrait || photo.src.large2x || ""
                        : photo.src.large2x || photo.src.large || "";
                    break;
                  }
                }
              } catch {
                // try next pexels key
              }
            }
          }
          return {
            ...b,
            id: b.id || `banner_${idx + 1}`,
            bg_image_url: bgUrl,
          };
        })
      );

      res.json({
        banners: enrichedBanners,
        providerUsed: llmRes.providerUsed,
        logs,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "РћС€РёР±РєР° РіРµРЅРµСЂР°С†РёРё Р±Р°РЅРЅРµСЂРѕРІ";
      logs.push(pushLog("error", "Banner Studio", msg));
      res.status(500).json({ error: msg, logs });
    }
  });

  // 10. Queue & Background Pipeline Endpoints (persisted in queue.json)
  app.get("/api/queue", (_req: Request, res: Response) => {
    res.json({ queue: queueState, logs: LOG_BUFFER.slice(-60) });
  });

  app.post("/api/queue/add", (req: Request, res: Response) => {
    const topics = (req.body?.topics || []) as string[];
    const clean = topics.map((t) => String(t).trim()).filter(Boolean);
    const now = new Date().toISOString();
    clean.forEach((t, idx) => {
      queueState.items.push({
        id: `q_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        topic: t,
        source: "manual",
        status: "pending",
        createdAt: now,
        updatedAt: now,
      });
    });
    saveQueueState();
    const log = pushLog("info", "Queue", `Р”РѕР±Р°РІР»РµРЅРѕ С‚РµРј РІ РѕС‡РµСЂРµРґСЊ: ${clean.length}`);
    res.json({ queue: queueState, logs: [log] });
  });

  app.post("/api/queue/settings", (req: Request, res: Response) => {
    const body = req.body || {};
    if (typeof body.pauseSeconds === "number") {
      queueState.pauseSeconds = Math.max(0, Math.min(3600, body.pauseSeconds));
    }
    if (typeof body.fallbackToTrends === "boolean") {
      queueState.fallbackToTrends = body.fallbackToTrends;
    }
    if (typeof body.niche === "string" && body.niche.trim()) {
      queueState.niche = body.niche.trim();
    }
    if (body.language === "ru" || body.language === "en") {
      queueState.language = body.language;
    }
    if (
      body.voice === "ru-RU-DmitryNeural" ||
      body.voice === "ru-RU-SvetlanaNeural" ||
      body.voice === "en-US-ChristopherNeural"
    ) {
      queueState.voice = body.voice;
    }
    if (body.keys) {
      queueKeysCache = body.keys as ApiKeysConfig;
    }
    saveQueueState();
    res.json({ queue: queueState });
  });

  app.post("/api/queue/start", (req: Request, res: Response) => {
    if (req.body?.keys) {
      queueKeysCache = req.body.keys as ApiKeysConfig;
    }
    if (typeof req.body?.pauseSeconds === "number") {
      queueState.pauseSeconds = Math.max(0, req.body.pauseSeconds);
    }
    if (typeof req.body?.fallbackToTrends === "boolean") {
      queueState.fallbackToTrends = req.body.fallbackToTrends;
    }
    if (typeof req.body?.niche === "string" && req.body.niche.trim()) {
      queueState.niche = req.body.niche.trim();
    }
    if (req.body?.language === "ru" || req.body?.language === "en") {
      queueState.language = req.body.language;
    }
    if (req.body?.voice) {
      queueState.voice = req.body.voice;
    }
    queueState.running = true;
    queueState.paused = false;
    saveQueueState();
    runQueueWorkerLoop();
    res.json({ queue: queueState });
  });

  app.post("/api/queue/pause", (_req: Request, res: Response) => {
    queueState.paused = true;
    queueState.running = false;
    queueState.nextResumeAt = null;
    saveQueueState();
    const log = pushLog("warn", "Queue Worker", "РћС‡РµСЂРµРґСЊ РїРѕСЃС‚Р°РІР»РµРЅР° РЅР° РїР°СѓР·Сѓ");
    res.json({ queue: queueState, logs: [log] });
  });

  app.post("/api/queue/clear-completed", (_req: Request, res: Response) => {
    const before = queueState.items.length;
    queueState.items = queueState.items.filter(
      (it) => it.status !== "done" && it.status !== "error"
    );
    saveQueueState();
    const removed = before - queueState.items.length;
    const log = pushLog("info", "Queue", `РћС‡РёС‰РµРЅРѕ Р·Р°РІРµСЂС€РµРЅРЅС‹С… СЌР»РµРјРµРЅС‚РѕРІ: ${removed}`);
    res.json({ queue: queueState, logs: [log] });
  });

  // Vite dev middleware or static dist
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`ContentForge Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
