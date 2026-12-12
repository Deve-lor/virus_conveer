import 'dotenv/config';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response } from 'express';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import type {
  ClipperSettings,
  EnvIntegrationStatus,
  GitHubOverviewResponse,
  LocalClipFile,
  LocalStatusResponse,
} from './src/types/dashboard.ts';
import { isValidRepoSlug, parseProcessedStateJson } from './src/utils/formatters.ts';
import { DEFAULT_CLIPPER_SETTINGS, sanitizeClipperSettings } from './src/utils/settings.ts';

const PORT = 3000;
const DEFAULT_REPO = 'Deve-lor/virus_conveer';
const PYTHON_APP_DIR = path.resolve(process.cwd(), 'viral_clipper_app');
const PYDEPS_DIR = path.join(PYTHON_APP_DIR, '.pydeps');
const SETTINGS_FILE_PATH = path.join(PYTHON_APP_DIR, 'clipper_settings.json');

const INTEGRATION_KEYS: Array<{ key: string; label: string }> = [
  { key: 'YT_SOURCE_URL', label: 'YouTube источник (канал/плейлист)' },
  { key: 'YT_SEARCH_QUERY', label: 'Автопоиск по темам' },
  { key: 'YT_COOKIES', label: 'YouTube Cookies (Netscape)' },
  { key: 'YT_API_KEY', label: 'YouTube Data API v3 (умный поиск)' },
  { key: 'GEMINI_API_KEY', label: 'Gemini API (до 1M токенов)' },
  { key: 'GROQ_API_KEY', label: 'Groq API (Llama 3.3 + Whisper)' },
  { key: 'TG_TOKEN', label: 'Telegram Bot Token' },
  { key: 'TG_CHAT_ID', label: 'Telegram Chat ID' },
  { key: 'VK_ACCESS_TOKEN', label: 'VK Access Token' },
  { key: 'VK_GROUP_ID', label: 'VK Group ID' },
  { key: 'YT_REFRESH_TOKEN', label: 'YouTube Shorts OAuth Token' },
];

interface RunnerState {
  process: ChildProcessWithoutNullStreams | null;
  running: boolean;
  stopRequested: boolean;
  activeMode: 'pipeline' | 'tests' | null;
  lastExitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  logs: string[];
}

const runner: RunnerState = {
  process: null,
  running: false,
  stopRequested: false,
  activeMode: null,
  lastExitCode: null,
  startedAt: null,
  finishedAt: null,
  logs: [],
};

function appendLog(line: string): void {
  const clean = line.replace(/\r$/, '');
  if (!clean) {
    return;
  }
  runner.logs.push(clean);
  if (runner.logs.length > 500) {
    runner.logs.splice(0, runner.logs.length - 500);
  }
}

function checkBinaryAvailable(bin: string, args: string[]): boolean {
  try {
    execFileSync(bin, args, { stdio: 'ignore', timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

const pythonAvailable = checkBinaryAvailable('python3', ['--version']);
const ffmpegAvailable = checkBinaryAvailable('ffmpeg', ['-version']);

function buildPythonEnv(): NodeJS.ProcessEnv {
  const pythonPaths = [path.join(PYTHON_APP_DIR, 'src'), PYDEPS_DIR];
  const existingPythonPath = process.env.PYTHONPATH?.trim();
  if (existingPythonPath) {
    pythonPaths.push(existingPythonPath);
  }
  return {
    ...process.env,
    PYTHONPATH: pythonPaths.join(path.delimiter),
    PYTHONUNBUFFERED: '1',
  };
}

function hasPythonRuntimeDeps(): boolean {
  try {
    execFileSync('python3', ['-c', 'import yt_dlp, faster_whisper, groq, requests, cv2'], {
      cwd: PYTHON_APP_DIR,
      env: buildPythonEnv(),
      stdio: 'ignore',
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

function runTrackedProcess(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: PYTHON_APP_DIR,
      env,
    });
    runner.process = child;

    const handleChunk = (chunk: Buffer) => {
      for (const line of chunk.toString('utf-8').split('\n')) {
        if (line.trim()) {
          appendLog(line);
        }
      }
    };

    child.stdout.on('data', handleChunk);
    child.stderr.on('data', handleChunk);
    child.on('error', (err) => {
      appendLog(`[ERROR] Не удалось запустить процесс: ${err.message}`);
      runner.process = null;
      resolve(1);
    });
    child.on('close', (code) => {
      runner.process = null;
      resolve(code ?? 1);
    });
  });
}

async function ensurePythonRuntimeDeps(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (hasPythonRuntimeDeps()) {
    return true;
  }

  appendLog('[SETUP] Локальные Python-зависимости не найдены в .pydeps — начинаю установку...');

  if (!checkBinaryAvailable('python3', ['-m', 'pip', '--version'])) {
    appendLog('[SETUP] pip не найден — загружаю get-pip.py...');
    const resp = await fetch('https://bootstrap.pypa.io/get-pip.py');
    if (!resp.ok) {
      appendLog(`[ERROR] Не удалось скачать get-pip.py (HTTP ${resp.status}).`);
      return false;
    }
    const scriptText = await resp.text();
    const getPipPath = '/tmp/get-pip.py';
    fs.writeFileSync(getPipPath, scriptText, 'utf-8');
    if (runner.stopRequested) {
      return false;
    }
    const pipBootstrapCode = await runTrackedProcess(
      'python3',
      [getPipPath, '--user', '--break-system-packages'],
      env,
    );
    if (pipBootstrapCode !== 0 || runner.stopRequested) {
      appendLog('[ERROR] Не удалось установить pip для локального запуска.');
      return false;
    }
  }

  fs.rmSync(PYDEPS_DIR, { recursive: true, force: true });
  fs.mkdirSync(PYDEPS_DIR, { recursive: true });
  appendLog('[SETUP] Устанавливаю пакеты из viral_clipper_app/requirements.txt в .pydeps...');
  const installCode = await runTrackedProcess(
    'python3',
    ['-m', 'pip', 'install', '--no-cache-dir', '--target', PYDEPS_DIR, '-r', 'requirements.txt'],
    env,
  );
  if (installCode !== 0 || runner.stopRequested) {
    appendLog('[ERROR] Установка Python-зависимостей завершилась с ошибкой.');
    return false;
  }

  appendLog('[SETUP] Python-зависимости готовы.');
  return hasPythonRuntimeDeps();
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Viral-Clipper-Studio',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchRepoProcessedJson(repo: string): Promise<{
  videos: ReturnType<typeof parseProcessedStateJson>['videos'];
  youtubeDailyUploads: Record<string, number>;
}> {
  const candidatePaths = ['viral_clipper_app/processed.json', 'processed.json'];
  for (const filePath of candidatePaths) {
    const resp = await fetch(`https://api.github.com/repos/${repo}/contents/${filePath}`, {
      headers: githubHeaders(),
    });
    if (!resp.ok) {
      continue;
    }
    const payload = (await resp.json()) as { content?: string; encoding?: string };
    if (payload.content && payload.encoding === 'base64') {
      const decoded = Buffer.from(payload.content, 'base64').toString('utf-8');
      return parseProcessedStateJson(JSON.parse(decoded));
    }
  }
  return { videos: [], youtubeDailyUploads: {} };
}

function readLocalProcessed(): {
  videos: ReturnType<typeof parseProcessedStateJson>['videos'];
  youtubeDailyUploads: Record<string, number>;
} {
  const statePath = path.join(PYTHON_APP_DIR, 'processed.json');
  if (!fs.existsSync(statePath)) {
    return { videos: [], youtubeDailyUploads: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    return parseProcessedStateJson(raw);
  } catch {
    return { videos: [], youtubeDailyUploads: {} };
  }
}

function readLocalIntegrations(): { envFileExists: boolean; integrations: EnvIntegrationStatus[] } {
  const envPath = path.join(PYTHON_APP_DIR, '.env');
  const envFileExists = fs.existsSync(envPath);
  let parsedEnv: Record<string, string> = {};
  if (envFileExists) {
    try {
      parsedEnv = dotenv.parse(fs.readFileSync(envPath, 'utf-8'));
    } catch {
      parsedEnv = {};
    }
  }

  const integrations: EnvIntegrationStatus[] = INTEGRATION_KEYS.map(({ key, label }) => {
    const val = (parsedEnv[key] ?? process.env[key] ?? '').trim();
    return {
      key,
      label,
      configured: val.length > 0 && !val.includes('xxxx'),
    };
  });

  return { envFileExists, integrations };
}

function readLocalClips(): LocalClipFile[] {
  const clips: LocalClipFile[] = [];
  for (const platform of ['tiktok', 'instagram'] as const) {
    const dir = path.join(PYTHON_APP_DIR, 'output', platform);
    if (!fs.existsSync(dir)) {
      continue;
    }
    for (const filename of fs.readdirSync(dir)) {
      if (!filename.toLowerCase().endsWith('.mp4')) {
        continue;
      }
      const fullPath = path.join(dir, filename);
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) {
        continue;
      }
      clips.push({
        platform,
        filename,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        url: `/api/local/media/${platform}/${encodeURIComponent(filename)}`,
      });
    }
  }
  return clips.sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
}

function readFailedPostings(): string[] {
  const logPath = path.join(PYTHON_APP_DIR, 'failed_postings.log');
  if (!fs.existsSync(logPath)) {
    return [];
  }
  try {
    return fs
      .readFileSync(logPath, 'utf-8')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .reverse();
  } catch {
    return [];
  }
}

function readLocalSettings(): ClipperSettings {
  if (!fs.existsSync(SETTINGS_FILE_PATH)) {
    return { ...DEFAULT_CLIPPER_SETTINGS };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE_PATH, 'utf-8'));
    return sanitizeClipperSettings(raw);
  } catch {
    return { ...DEFAULT_CLIPPER_SETTINGS };
  }
}

function writeLocalSettings(settings: ClipperSettings): ClipperSettings {
  const sanitized = sanitizeClipperSettings(settings);
  fs.mkdirSync(PYTHON_APP_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS_FILE_PATH, JSON.stringify(sanitized, null, 2) + '\n', 'utf-8');
  return sanitized;
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  app.get('/api/github/overview', async (req: Request, res: Response) => {
    const repo = typeof req.query.repo === 'string' && req.query.repo.trim() ? req.query.repo.trim() : DEFAULT_REPO;
    if (!isValidRepoSlug(repo)) {
      res.status(400).json({ error: 'Укажите репозиторий в формате owner/repo.' });
      return;
    }

    try {
      const runsResp = await fetch(`https://api.github.com/repos/${repo}/actions/runs?per_page=15`, {
        headers: githubHeaders(),
      });
      const rateRemainingHeader = runsResp.headers.get('x-ratelimit-remaining');
      const rateLimitRemaining = rateRemainingHeader ? Number(rateRemainingHeader) : null;

      if (!runsResp.ok) {
        const text = await runsResp.text();
        const result: GitHubOverviewResponse = {
          repo,
          runs: [],
          processedVideos: [],
          youtubeDailyUploads: {},
          canDispatch: Boolean(process.env.GITHUB_TOKEN?.trim()),
          rateLimitRemaining,
          error:
            runsResp.status === 404
              ? `Репозиторий ${repo} не найден или является приватным.`
              : `GitHub API вернул ${runsResp.status}: ${text.slice(0, 180)}`,
        };
        res.json(result);
        return;
      }

      const runsData = (await runsResp.json()) as { workflow_runs?: GitHubOverviewResponse['runs'] };
      const processedState = await fetchRepoProcessedJson(repo).catch(() => ({
        videos: [],
        youtubeDailyUploads: {},
      }));

      const result: GitHubOverviewResponse = {
        repo,
        runs: runsData.workflow_runs ?? [],
        processedVideos: processedState.videos,
        youtubeDailyUploads: processedState.youtubeDailyUploads,
        canDispatch: Boolean(process.env.GITHUB_TOKEN?.trim()),
        rateLimitRemaining,
      };
      res.json(result);
    } catch (err) {
      res.status(502).json({
        repo,
        runs: [],
        processedVideos: [],
        youtubeDailyUploads: {},
        canDispatch: Boolean(process.env.GITHUB_TOKEN?.trim()),
        rateLimitRemaining: null,
        error: `Ошибка запроса к GitHub API: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.get('/api/github/runs/:runId/details', async (req: Request, res: Response) => {
    const repo = typeof req.query.repo === 'string' && req.query.repo.trim() ? req.query.repo.trim() : DEFAULT_REPO;
    const { runId } = req.params;
    if (!isValidRepoSlug(repo) || !/^\d+$/.test(runId)) {
      res.status(400).json({ error: 'Некорректные параметры runId или repo.' });
      return;
    }

    try {
      const [jobsResp, artifactsResp] = await Promise.all([
        fetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}/jobs`, { headers: githubHeaders() }),
        fetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}/artifacts`, { headers: githubHeaders() }),
      ]);

      const jobsJson = jobsResp.ok ? ((await jobsResp.json()) as { jobs?: unknown[] }) : { jobs: [] };
      const artifactsJson = artifactsResp.ok
        ? ((await artifactsResp.json()) as { artifacts?: unknown[] })
        : { artifacts: [] };

      res.json({
        jobs: jobsJson.jobs ?? [],
        artifacts: artifactsJson.artifacts ?? [],
      });
    } catch (err) {
      res.status(502).json({ error: `Не удалось получить детали запуска: ${String(err)}` });
    }
  });

  app.get('/api/settings', (_req: Request, res: Response) => {
    res.json({
      settings: readLocalSettings(),
      hasGitHubToken: Boolean(process.env.GITHUB_TOKEN?.trim()),
    });
  });

  app.put('/api/settings', (req: Request, res: Response) => {
    const saved = writeLocalSettings(req.body);
    res.json({ ok: true, settings: saved });
  });

  app.post('/api/github/sync-settings', async (req: Request, res: Response) => {
    const repo = typeof req.body?.repo === 'string' && req.body.repo.trim() ? req.body.repo.trim() : DEFAULT_REPO;
    if (!isValidRepoSlug(repo)) {
      res.status(400).json({ error: 'Укажите репозиторий в формате owner/repo.' });
      return;
    }

    const token = process.env.GITHUB_TOKEN?.trim();
    if (!token) {
      res.status(400).json({
        error: 'Задайте GITHUB_TOKEN в секретах среды (Secrets / .env), чтобы панель могла сохранять настройки прямо в репозиторий.',
      });
      return;
    }

    const sanitized = writeLocalSettings(req.body?.settings ?? readLocalSettings());
    const contentText = JSON.stringify(sanitized, null, 2) + '\n';
    const contentBase64 = Buffer.from(contentText, 'utf-8').toString('base64');
    const targetUrl = `https://api.github.com/repos/${repo}/contents/viral_clipper_app/clipper_settings.json`;

    try {
      let existingSha: string | undefined;
      const getResp = await fetch(targetUrl, { headers: githubHeaders() });
      if (getResp.ok) {
        const existing = (await getResp.json()) as { sha?: string };
        existingSha = existing.sha;
      }

      const putResp = await fetch(targetUrl, {
        method: 'PUT',
        headers: githubHeaders(),
        body: JSON.stringify({
          message: 'chore: update clipper_settings.json from dashboard',
          content: contentBase64,
          branch: 'main',
          ...(existingSha ? { sha: existingSha } : {}),
        }),
      });

      if (!putResp.ok) {
        const errText = await putResp.text();
        res.status(putResp.status).json({
          error: `GitHub отклонил запись файла (${putResp.status}). Проверьте право Contents: Read and write у токена. ${errText.slice(0, 140)}`,
        });
        return;
      }

      res.json({ ok: true, settings: sanitized });
    } catch (err) {
      res.status(502).json({ error: `Ошибка синхронизации с GitHub: ${String(err)}` });
    }
  });

  app.post('/api/github/dispatch', async (req: Request, res: Response) => {
    const repo = typeof req.body?.repo === 'string' && req.body.repo.trim() ? req.body.repo.trim() : DEFAULT_REPO;
    if (!isValidRepoSlug(repo)) {
      res.status(400).json({ error: 'Укажите репозиторий в формате owner/repo.' });
      return;
    }

    const token = process.env.GITHUB_TOKEN?.trim();
    if (!token) {
      res.status(400).json({
        error:
          'Серверный GITHUB_TOKEN не задан. Запустите сборку вручную на вкладке Actions в GitHub или задайте GITHUB_TOKEN в секретах среды.',
        actionsUrl: `https://github.com/${repo}/actions/workflows/workflow.yml`,
      });
      return;
    }

    const effectiveSettings = req.body?.settings
      ? sanitizeClipperSettings(req.body.settings)
      : readLocalSettings();
    const dispatchUrl = `https://api.github.com/repos/${repo}/actions/workflows/workflow.yml/dispatches`;

    try {
      let dispatchResp = await fetch(dispatchUrl, {
        method: 'POST',
        headers: githubHeaders(),
        body: JSON.stringify({
          ref: 'main',
          inputs: { settings_json: JSON.stringify(effectiveSettings) },
        }),
      });

      let usedInputs = true;
      if (dispatchResp.status === 422) {
        const errText = await dispatchResp.text();
        if (errText.includes('Unexpected inputs')) {
          usedInputs = false;
          dispatchResp = await fetch(dispatchUrl, {
            method: 'POST',
            headers: githubHeaders(),
            body: JSON.stringify({ ref: 'main' }),
          });
        } else {
          res.status(422).json({ error: `Не удалось запустить workflow: ${errText}` });
          return;
        }
      }

      if (!dispatchResp.ok) {
        const text = await dispatchResp.text();
        res.status(dispatchResp.status).json({ error: `Не удалось запустить workflow: ${text}` });
        return;
      }
      res.json({
        ok: true,
        usedInputs,
        note: usedInputs
          ? undefined
          : 'Запуск отправлен, но .github/workflows/workflow.yml на GitHub ещё без поддержки inputs.settings_json — применены параметры из репозитория.',
      });
    } catch (err) {
      res.status(502).json({ error: `Ошибка запуска workflow: ${String(err)}` });
    }
  });

  app.get('/api/local/status', (_req: Request, res: Response) => {
    const { envFileExists, integrations } = readLocalIntegrations();
    const localState = readLocalProcessed();
    const payload: LocalStatusResponse = {
      running: runner.running,
      activeMode: runner.activeMode,
      lastExitCode: runner.lastExitCode,
      startedAt: runner.startedAt,
      finishedAt: runner.finishedAt,
      logs: runner.logs,
      pythonAvailable,
      ffmpegAvailable,
      envFileExists,
      integrations,
      processedVideos: localState.videos,
      youtubeDailyUploads: localState.youtubeDailyUploads,
      failedPostings: readFailedPostings(),
      clips: readLocalClips(),
    };
    res.json(payload);
  });

  app.post('/api/local/run', (req: Request, res: Response) => {
    if (runner.running) {
      res.status(409).json({ error: 'Локальный процесс уже выполняется.' });
      return;
    }

    const mode = req.body?.mode === 'tests' ? 'tests' : 'pipeline';
    const args =
      mode === 'tests'
        ? ['-m', 'unittest', 'discover', '-s', 'tests', '-v']
        : ['-m', 'viral_clipper'];

    runner.logs = [];
    runner.running = true;
    runner.stopRequested = false;
    runner.activeMode = mode;
    runner.lastExitCode = null;
    runner.startedAt = new Date().toISOString();
    runner.finishedAt = null;

    const env = buildPythonEnv();

    void (async () => {
      let exitCode = 1;
      try {
        if (mode === 'pipeline') {
          const depsReady = await ensurePythonRuntimeDeps(env);
          if (!depsReady || runner.stopRequested) {
            appendLog('[EXIT] Процесс завершён с кодом 1');
            runner.lastExitCode = 1;
            return;
          }
        }
        appendLog(`> python3 ${args.join(' ')}`);
        exitCode = await runTrackedProcess('python3', args, env);
        appendLog(`[EXIT] Процесс завершён с кодом ${exitCode}`);
        runner.lastExitCode = exitCode;
      } catch (err) {
        appendLog(`[ERROR] Ошибка локального запуска: ${err instanceof Error ? err.message : String(err)}`);
        appendLog('[EXIT] Процесс завершён с кодом 1');
        runner.lastExitCode = 1;
      } finally {
        runner.running = false;
        runner.process = null;
        runner.finishedAt = new Date().toISOString();
      }
    })();

    res.json({ ok: true, mode });
  });

  app.post('/api/local/stop', (_req: Request, res: Response) => {
    if (!runner.running) {
      res.status(400).json({ error: 'Нет активного процесса.' });
      return;
    }
    runner.stopRequested = true;
    if (runner.process) {
      runner.process.kill('SIGTERM');
    }
    appendLog('[STOP] Отправлен сигнал завершения SIGTERM');
    res.json({ ok: true });
  });

  app.get('/api/local/media/:platform/:filename', (req: Request, res: Response) => {
    const { platform, filename } = req.params;
    if (platform !== 'tiktok' && platform !== 'instagram') {
      res.status(400).json({ error: 'Неизвестная платформа.' });
      return;
    }
    const safeName = path.basename(filename);
    if (!safeName.toLowerCase().endsWith('.mp4')) {
      res.status(400).json({ error: 'Допустимы только файлы MP4.' });
      return;
    }
    const filePath = path.join(PYTHON_APP_DIR, 'output', platform, safeName);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Файл не найден.' });
      return;
    }
    res.sendFile(filePath);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Viral Clipper Studio server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
