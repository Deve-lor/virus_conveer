export type TabId = "router" | "trends" | "tiktok" | "packs" | "banners" | "queue";
export type MusicMood = "ambient" | "lofi" | "pulse" | "off";

export type BackendMode = "integrated" | "python";

export interface ApiKeysConfig {
  geminiKey: string;
  groqKey: string;
  openrouterKey: string;
  pexelsKey: string;
  localGatewayUrl: string;
  localGatewayKey: string;
  autoFallback: boolean;
  backendMode: BackendMode;
  pythonBackendUrl: string;
}

export interface ProviderStatus {
  status: "ok" | "error" | "unconfigured" | "checking";
  message: string;
  latencyMs?: number;
}

export interface HubProvider {
  name: string;
  keyField: string;
  signupUrl: string;
  baseUrl: string;
  models: string;
  limits: string;
  description: string;
}

export interface HubRepository {
  full_name: string;
  description: string;
  stars: number;
  url: string;
  updated_at: string;
}

export interface FreeLlmHubData {
  providers: HubProvider[];
  repositories: HubRepository[];
  readmeHighlights: string[];
  topicUrl: string;
  fetchedAt: string;
}

export interface LogEntry {
  id: string;
  timestamp: string;
  level: "info" | "success" | "warn" | "error";
  source: string;
  message: string;
}

export interface TrendTopic {
  id: string;
  title: string;
  original_title?: string;
  source: string;
  url?: string;
  virality_score: number;
  hook: string;
  why_viral: string;
}

export interface TikTokScene {
  id: string;
  voice_text: string;
  video_query: string;
  duration_sec: number;
  pexels_video_url?: string;
  pexels_thumbnail?: string;
  audio_base64?: string;
}

export interface SubtitleConfig {
  fontSize: number;
  textColor: string;
  outlineColor: string;
  centerPosition: boolean;
}

export interface SocialCaptions {
  tiktokCaption: string;
  tiktokHashtags: string[];
  instagramCaption: string;
  instagramHashtags: string[];
  pinnedComment: string;
  coverText: string;
}

export interface TikTokProject {
  topicTitle: string;
  topicContext: string;
  videoTitle: string;
  hashtags: string[];
  social?: SocialCaptions;
  voice: "ru-RU-DmitryNeural" | "ru-RU-SvetlanaNeural" | "en-US-ChristopherNeural";
  scenes: TikTokScene[];
  subtitles: SubtitleConfig;
  musicVolume: number;
  musicMood?: MusicMood;
}

export interface BannerColorScheme {
  bg_tint: string;
  accent: string;
  cta_bg: string;
  cta_text: string;
  text_primary: string;
}

export interface BannerConcept {
  id: string;
  angle: string;
  badge: string;
  headline: string;
  subheadline: string;
  cta_text: string;
  bg_keyword: string;
  bg_image_url?: string;
  color_scheme: BannerColorScheme;
}

export interface QueueItem {
  id: string;
  topic: string;
  source: "manual" | "trends";
  status: "pending" | "script" | "tts" | "pexels" | "rendering" | "done" | "error";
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
  scenes?: TikTokScene[];
  outputUrl?: string;
  error?: string;
}

export interface QueueState {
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
