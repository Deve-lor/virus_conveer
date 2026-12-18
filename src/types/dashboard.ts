export type DashboardTab = 'actions' | 'local' | 'clips' | 'history' | 'settings';

export type YouTubeSearchSort = 'views_recent' | 'relevance' | 'date';
export type SelectionMode = 'ai' | 'even';
export type AiProvider = 'auto' | 'gemini' | 'groq';
export type SubtitleHighlightColor = 'gold' | 'green' | 'cyan' | 'white';
export type FramingMode = 'blur_bg' | 'face_track' | 'crop';
export type CropPosition = 'center' | 'top' | 'bottom';
export type UniqualizeMode = 'off' | 'light' | 'medium';
export type VideoPreset = 'ultrafast' | 'fast' | 'medium';
export type TranscriptionBackend = 'auto' | 'groq' | 'local';
export type WhisperModelSize = 'tiny' | 'base' | 'small' | 'medium';
export type WhisperLanguage = 'auto' | 'ru' | 'en';
export type YouTubePrivacyStatus = 'public' | 'unlisted' | 'private';

export interface ClipperSettings {
  ytSourceUrl: string;
  ytSearchQuery: string;
  ytSearchSort: YouTubeSearchSort;
  ytSearchDays: number;
  ytMinViews: number;
  minVideoDurationMin: number;
  maxVideoDurationMin: number;
  playlistScanLimit: number;
  maxVideosPerRun: number;
  selectionMode: SelectionMode;
  aiProvider: AiProvider;
  customPromptHint: string;
  maxClips: number;
  minClipSec: number;
  maxClipSec: number;
  fallbackClipSec: number;
  enableSubtitles: boolean;
  wordsPerChunk: number;
  subtitleFontSize: number;
  subtitleHighlightColor: SubtitleHighlightColor;
  framingMode: FramingMode;
  cropPosition: CropPosition;
  uniqualizeMode: UniqualizeMode;
  videoPreset: VideoPreset;
  videoCrf: number;
  skipSponsors: boolean;
  enableHookBanner: boolean;
  dynamicZoom: boolean;
  trimDeadAir: boolean;
  transcriptionBackend: TranscriptionBackend;
  whisperModel: WhisperModelSize;
  whisperLanguage: WhisperLanguage;
  publishTelegram: boolean;
  publishVk: boolean;
  publishYoutube: boolean;
  ytPrivacyStatus: YouTubePrivacyStatus;
  ytDailyUploadLimit: number;
}

export interface WorkflowRunItem {
  id: number;
  name: string;
  run_number: number;
  status: 'queued' | 'in_progress' | 'completed' | string;
  conclusion: 'success' | 'failure' | 'cancelled' | 'skipped' | null;
  event: string;
  head_branch: string;
  head_sha: string;
  html_url: string;
  created_at: string;
  updated_at: string;
  run_started_at?: string;
}

export interface WorkflowStepItem {
  name: string;
  status: string;
  conclusion: string | null;
  number: number;
  started_at?: string | null;
  completed_at?: string | null;
}

export interface WorkflowJobItem {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  html_url: string;
  steps: WorkflowStepItem[];
}

export interface WorkflowArtifactItem {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
  created_at: string;
  archive_download_url: string;
}

export interface ProcessedVideoRecord {
  id: string;
  title: string;
  status: string;
  clips_count: number;
  processed_at: string;
}

export interface GitHubOverviewResponse {
  repo: string;
  runs: WorkflowRunItem[];
  processedVideos: ProcessedVideoRecord[];
  youtubeDailyUploads: Record<string, number>;
  canDispatch: boolean;
  rateLimitRemaining: number | null;
  error?: string;
}

export interface GitHubRunDetailsResponse {
  jobs: WorkflowJobItem[];
  artifacts: WorkflowArtifactItem[];
}

export interface LocalClipFile {
  platform: 'tiktok' | 'instagram';
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
  url: string;
}

export interface EnvIntegrationStatus {
  key: string;
  label: string;
  configured: boolean;
}

export interface LocalStatusResponse {
  running: boolean;
  activeMode: 'pipeline' | 'tests' | null;
  lastExitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  logs: string[];
  pythonAvailable: boolean;
  ffmpegAvailable: boolean;
  envFileExists: boolean;
  integrations: EnvIntegrationStatus[];
  processedVideos: ProcessedVideoRecord[];
  youtubeDailyUploads: Record<string, number>;
  failedPostings: string[];
  clips: LocalClipFile[];
}
