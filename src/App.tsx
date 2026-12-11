import { useCallback, useEffect, useState } from 'react';
import { ActionsMonitorView } from './components/ActionsMonitorView.tsx';
import { ClipsGalleryView } from './components/ClipsGalleryView.tsx';
import { HistoryAndLogsView } from './components/HistoryAndLogsView.tsx';
import { LocalRunnerView } from './components/LocalRunnerView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import type {
  ClipperSettings,
  DashboardTab,
  GitHubOverviewResponse,
  GitHubRunDetailsResponse,
  LocalStatusResponse,
} from './types/dashboard.ts';
import { isValidRepoSlug } from './utils/formatters.ts';
import { DEFAULT_CLIPPER_SETTINGS, sanitizeClipperSettings } from './utils/settings.ts';

const DEFAULT_REPO = 'Deve-lor/virus_conveer';

export default function App() {
  const [activeTab, setActiveTab] = useState<DashboardTab>('actions');
  const [repoInput, setRepoInput] = useState(DEFAULT_REPO);
  const [activeRepo, setActiveRepo] = useState(DEFAULT_REPO);

  const [overview, setOverview] = useState<GitHubOverviewResponse | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);
  const [runDetails, setRunDetails] = useState<GitHubRunDetailsResponse | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [autoPoll, setAutoPoll] = useState(true);
  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null);

  const [localStatus, setLocalStatus] = useState<LocalStatusResponse | null>(null);
  const [localActionError, setLocalActionError] = useState<string | null>(null);

  const [settings, setSettings] = useState<ClipperSettings>(DEFAULT_CLIPPER_SETTINGS);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsSyncingGitHub, setSettingsSyncingGitHub] = useState(false);
  const [hasGitHubToken, setHasGitHubToken] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const fetchOverview = useCallback(async (repo: string) => {
    setOverviewLoading(true);
    try {
      const resp = await fetch(`/api/github/overview?repo=${encodeURIComponent(repo)}`);
      const data = (await resp.json()) as GitHubOverviewResponse;
      setOverview(data);
      setHasGitHubToken(Boolean(data.canDispatch));
      if (data.runs.length > 0) {
        setSelectedRunId((prev) =>
          prev && data.runs.some((r) => r.id === prev) ? prev : data.runs[0].id,
        );
      } else {
        setSelectedRunId(null);
      }
    } catch {
      setOverview({
        repo,
        runs: [],
        processedVideos: [],
        youtubeDailyUploads: {},
        canDispatch: false,
        rateLimitRemaining: null,
        error: 'Не удалось связаться с сервером панели управления.',
      });
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const fetchRunDetails = useCallback(async (repo: string, runId: number) => {
    setDetailsLoading(true);
    try {
      const resp = await fetch(
        `/api/github/runs/${runId}/details?repo=${encodeURIComponent(repo)}`,
      );
      if (resp.ok) {
        const data = (await resp.json()) as GitHubRunDetailsResponse;
        setRunDetails(data);
      }
    } finally {
      setDetailsLoading(false);
    }
  }, []);

  const fetchLocalStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/local/status');
      if (resp.ok) {
        const data = (await resp.json()) as LocalStatusResponse;
        setLocalStatus(data);
      }
    } catch {
      // Игнорируем кратковременный сбой опроса
    }
  }, []);

  const fetchSettings = useCallback(async () => {
    setSettingsLoading(true);
    try {
      const resp = await fetch('/api/settings');
      if (resp.ok) {
        const data = (await resp.json()) as { settings: ClipperSettings; hasGitHubToken?: boolean };
        setSettings(sanitizeClipperSettings(data.settings));
        setHasGitHubToken(Boolean(data.hasGitHubToken));
      }
    } catch {
      // Используем значения по умолчанию
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchOverview(activeRepo);
  }, [activeRepo, fetchOverview]);

  useEffect(() => {
    if (selectedRunId) {
      void fetchRunDetails(activeRepo, selectedRunId);
    } else {
      setRunDetails(null);
    }
  }, [activeRepo, selectedRunId, fetchRunDetails]);

  useEffect(() => {
    void fetchLocalStatus();
    void fetchSettings();
  }, [fetchLocalStatus, fetchSettings]);

  const hasActiveRun = (overview?.runs ?? []).some(
    (r) => r.status === 'in_progress' || r.status === 'queued',
  );

  useEffect(() => {
    if (!autoPoll) {
      return undefined;
    }
    const intervalMs = hasActiveRun ? 15_000 : 60_000;
    const timer = window.setInterval(() => {
      if (activeTab === 'actions') {
        void fetchOverview(activeRepo);
        if (selectedRunId) {
          void fetchRunDetails(activeRepo, selectedRunId);
        }
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [autoPoll, hasActiveRun, activeTab, activeRepo, selectedRunId, fetchOverview, fetchRunDetails]);

  useEffect(() => {
    const intervalMs = localStatus?.running ? 1500 : 8000;
    const timer = window.setInterval(() => {
      void fetchLocalStatus();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [localStatus?.running, fetchLocalStatus]);

  const handleApplyRepo = () => {
    const trimmed = repoInput.trim();
    if (!isValidRepoSlug(trimmed)) {
      setDispatchNotice('Введите имя репозитория в формате owner/repo, например Deve-lor/virus_conveer.');
      return;
    }
    setDispatchNotice(null);
    setActiveRepo(trimmed);
  };

  const handleDispatchGitHub = async () => {
    setDispatchNotice(null);
    try {
      const resp = await fetch('/api/github/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: activeRepo, settings: sanitizeClipperSettings(settings) }),
      });
      const data = (await resp.json()) as { ok?: boolean; error?: string; note?: string };
      if (!resp.ok) {
        setDispatchNotice(data.error ?? 'Не удалось запустить workflow через API.');
        return;
      }
      setDispatchNotice(
        data.note ?? 'Запрос на запуск с выбранными настройками отправлен в GitHub Actions. Обновляем список...',
      );
      window.setTimeout(() => {
        void fetchOverview(activeRepo);
      }, 2500);
    } catch {
      setDispatchNotice('Ошибка соединения при отправке запроса в GitHub.');
    }
  };

  const handleSaveSettings = async () => {
    setSettingsNotice(null);
    setSettingsError(null);
    setSettingsSaving(true);
    try {
      const clean = sanitizeClipperSettings(settings);
      const resp = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(clean),
      });
      const data = (await resp.json()) as { ok?: boolean; settings?: ClipperSettings; error?: string };
      if (!resp.ok || !data.settings) {
        setSettingsError(data.error ?? 'Не удалось сохранить настройки.');
        return;
      }
      setSettings(data.settings);
      setSettingsNotice('Настройки сохранены. Они сразу действуют для локального запуска и при нажатии «Запустить на GitHub».');
    } catch {
      setSettingsError('Ошибка соединения при сохранении настроек.');
    } finally {
      setSettingsSaving(false);
    }
  };

  const handleSyncGitHubSettings = async () => {
    setSettingsNotice(null);
    setSettingsError(null);
    setSettingsSyncingGitHub(true);
    try {
      const clean = sanitizeClipperSettings(settings);
      const resp = await fetch('/api/github/sync-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: activeRepo, settings: clean }),
      });
      const data = (await resp.json()) as { ok?: boolean; settings?: ClipperSettings; error?: string };
      if (!resp.ok) {
        setSettingsError(data.error ?? 'Не удалось записать настройки в репозиторий GitHub.');
        return;
      }
      if (data.settings) {
        setSettings(data.settings);
      }
      setSettingsNotice(`Настройки сохранены локально и записаны в репозиторий ${activeRepo} (clipper_settings.json).`);
    } catch {
      setSettingsError('Ошибка соединения при синхронизации с GitHub.');
    } finally {
      setSettingsSyncingGitHub(false);
    }
  };

  const handleResetSettings = () => {
    setSettingsNotice(null);
    setSettingsError(null);
    setSettings({ ...DEFAULT_CLIPPER_SETTINGS });
  };

  const handleStartLocal = async (mode: 'pipeline' | 'tests') => {
    setLocalActionError(null);
    try {
      const resp = await fetch('/api/local/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
      const data = (await resp.json()) as { error?: string };
      if (!resp.ok) {
        setLocalActionError(data.error ?? 'Не удалось запустить локальный процесс.');
        return;
      }
      await fetchLocalStatus();
    } catch {
      setLocalActionError('Ошибка соединения с сервером.');
    }
  };

  const handleStopLocal = async () => {
    setLocalActionError(null);
    try {
      await fetch('/api/local/stop', { method: 'POST' });
      await fetchLocalStatus();
    } catch {
      setLocalActionError('Не удалось остановить процесс.');
    }
  };

  const tabTitles: Record<DashboardTab, string> = {
    actions: 'Запуски Actions',
    settings: 'Настройки нарезки',
    local: 'Локальный запуск',
    clips: 'Клипы 9:16',
    history: 'Видео и ошибки',
  };

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50 text-slate-900">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        repoInput={repoInput}
        onRepoInputChange={setRepoInput}
        onApplyRepo={handleApplyRepo}
        localRunning={localStatus?.running ?? false}
        clipsCount={localStatus?.clips.length ?? 0}
        processedCount={
          (overview?.processedVideos.length ?? 0) + (localStatus?.processedVideos.length ?? 0)
        }
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="bg-white border-b border-slate-200 px-4 lg:px-6 py-3.5 flex items-center justify-between gap-4 lg:gap-8">
          <div className="text-xs text-slate-500 flex items-center gap-2 min-w-0">
            <span className="font-mono text-slate-700 truncate">{activeRepo}</span>
            <span aria-hidden="true" className="shrink-0">/</span>
            <span className="font-medium text-slate-900 whitespace-nowrap shrink-0">{tabTitles[activeTab]}</span>
          </div>
          <a
            href={`https://github.com/${activeRepo}/actions`}
            target="_blank"
            rel="noreferrer"
            className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap shrink-0"
          >
            Открыть на GitHub
          </a>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-[1280px] w-full mx-auto">
          {activeTab === 'actions' && (
            <ActionsMonitorView
              overview={overview}
              loading={overviewLoading}
              selectedRunId={selectedRunId}
              onSelectRun={setSelectedRunId}
              runDetails={runDetails}
              detailsLoading={detailsLoading}
              autoPoll={autoPoll}
              onToggleAutoPoll={() => setAutoPoll((v) => !v)}
              onRefresh={() => {
                void fetchOverview(activeRepo);
                if (selectedRunId) {
                  void fetchRunDetails(activeRepo, selectedRunId);
                }
              }}
              onDispatch={() => void handleDispatchGitHub()}
              dispatchNotice={dispatchNotice}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              settings={settings}
              loading={settingsLoading}
              saving={settingsSaving}
              syncingGitHub={settingsSyncingGitHub}
              hasGitHubToken={hasGitHubToken}
              repoSlug={activeRepo}
              notice={settingsNotice}
              error={settingsError}
              onChange={(next) => {
                setSettingsNotice(null);
                setSettingsError(null);
                setSettings(next);
              }}
              onSave={() => void handleSaveSettings()}
              onSyncGitHub={() => void handleSyncGitHubSettings()}
              onReset={handleResetSettings}
            />
          )}

          {activeTab === 'local' && (
            <LocalRunnerView
              localStatus={localStatus}
              onStartLocal={(mode) => void handleStartLocal(mode)}
              onStopLocal={() => void handleStopLocal()}
              actionError={localActionError}
            />
          )}

          {activeTab === 'clips' && (
            <ClipsGalleryView clips={localStatus?.clips ?? []} repoSlug={activeRepo} />
          )}

          {activeTab === 'history' && (
            <HistoryAndLogsView
              githubVideos={overview?.processedVideos ?? []}
              localVideos={localStatus?.processedVideos ?? []}
              youtubeDailyUploads={
                Object.keys(overview?.youtubeDailyUploads ?? {}).length > 0
                  ? (overview?.youtubeDailyUploads ?? {})
                  : (localStatus?.youtubeDailyUploads ?? {})
              }
              failedPostings={localStatus?.failedPostings ?? []}
            />
          )}
        </main>
      </div>
    </div>
  );
}
