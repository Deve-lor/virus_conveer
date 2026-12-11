import { useEffect, useState } from 'react';
import { CheckCircle2, Clock, ExternalLink, Loader2, Play, RefreshCw, XCircle } from 'lucide-react';
import type { GitHubOverviewResponse, GitHubRunDetailsResponse, WorkflowRunItem } from '../types/dashboard.ts';
import {
  describeRunStatus,
  estimateGitHubRunProgress,
  formatBytes,
  formatDateTimeRu,
  formatDurationSec,
  formatSecondsCompact,
  pluralizeRuns,
} from '../utils/formatters.ts';

interface ActionsMonitorViewProps {
  overview: GitHubOverviewResponse | null;
  loading: boolean;
  selectedRunId: number | null;
  onSelectRun: (runId: number) => void;
  runDetails: GitHubRunDetailsResponse | null;
  detailsLoading: boolean;
  autoPoll: boolean;
  onToggleAutoPoll: () => void;
  onRefresh: () => void;
  onDispatch: () => void;
  dispatchNotice: string | null;
}

function StatusGlyph({ status, conclusion }: { status: string; conclusion: string | null }) {
  const meta = describeRunStatus(status, conclusion);
  if (meta.tone === 'active') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap">
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
        {meta.label}
      </span>
    );
  }
  if (meta.tone === 'success') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {meta.label}
      </span>
    );
  }
  if (meta.tone === 'danger') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {meta.label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
      <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {meta.label}
    </span>
  );
}

export function ActionsMonitorView({
  overview,
  loading,
  selectedRunId,
  onSelectRun,
  runDetails,
  detailsLoading,
  autoPoll,
  onToggleAutoPoll,
  onRefresh,
  onDispatch,
  dispatchNotice,
}: ActionsMonitorViewProps) {
  const runs = overview?.runs ?? [];
  const selectedRun: WorkflowRunItem | undefined = runs.find((r) => r.id === selectedRunId) ?? runs[0];
  const hasActiveRun = runs.some(
    (r) => r.status === 'in_progress' || r.status === 'queued' || r.status === 'waiting' || r.status === 'pending',
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!hasActiveRun) {
      return undefined;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasActiveRun]);

  const selectedEstimate = selectedRun
    ? estimateGitHubRunProgress(selectedRun, runDetails?.jobs ?? [], runs, nowMs)
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Мониторинг GitHub Actions
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Живые запуски, пошаговый прогресс джоб и артефакты для{' '}
            <span className="font-mono text-slate-800">{overview?.repo ?? 'Deve-lor/virus_conveer'}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleAutoPoll}
            className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
              autoPoll
                ? 'bg-blue-50 border-blue-200 text-blue-700'
                : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {autoPoll ? 'Автообновление: 15 с' : 'Автообновление: выкл'}
          </button>

          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Обновить
          </button>

          <button
            type="button"
            onClick={onDispatch}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            Запустить на GitHub
          </button>
        </div>
      </div>

      {dispatchNotice && (
        <div className="p-4 bg-blue-50 border border-blue-200 rounded-lg text-sm text-slate-800 flex flex-wrap items-center justify-between gap-3">
          <span>{dispatchNotice}</span>
          <a
            href={`https://github.com/${overview?.repo ?? 'Deve-lor/virus_conveer'}/actions`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
          >
            Открыть вкладку Actions
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        </div>
      )}

      {overview?.error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
          {overview.error}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Таблица запусков */}
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-900">Последние запуски</h2>
            <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
              {pluralizeRuns(runs.length)}
              {overview?.rateLimitRemaining != null ? ` · лимит API ${overview.rateLimitRemaining}` : ''}
            </span>
          </div>

          {loading && runs.length === 0 ? (
            <div className="p-5 space-y-3">
              {[1, 2, 3, 4].map((row) => (
                <div key={row} className="h-11 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : runs.length === 0 ? (
            <div className="p-8 text-center space-y-3">
              <p className="text-sm font-medium text-slate-900">Запусков Actions пока нет</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Убедитесь, что файл .github/workflows/workflow.yml добавлен в ветку main и запущен хотя бы один workflow.
              </p>
              <a
                href={`https://github.com/${overview?.repo ?? 'Deve-lor/virus_conveer'}/actions`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
              >
                Перейти в GitHub Actions
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-3">Запуск</th>
                    <th className="py-2.5 px-3">Статус</th>
                    <th className="py-2.5 px-3">Триггер</th>
                    <th className="py-2.5 px-3 text-right">Длительность</th>
                    <th className="py-2.5 px-3 text-right">Время</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {runs.map((run) => {
                    const isSelected = selectedRun?.id === run.id;
                    const isLive = run.status === 'in_progress';
                    const liveStartMs = Date.parse(run.run_started_at ?? run.created_at);
                    const durationDisplay = isLive && !Number.isNaN(liveStartMs)
                      ? formatSecondsCompact(Math.max(0, (nowMs - liveStartMs) / 1000))
                      : formatDurationSec(run.run_started_at ?? run.created_at, run.updated_at);
                    return (
                      <tr
                        key={run.id}
                        onClick={() => onSelectRun(run.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-3 px-3">
                          <div className="font-medium text-slate-900 truncate max-w-[175px]">
                            {run.name}
                          </div>
                          <div className="text-xs text-slate-500 font-mono tabular-nums">
                            #{run.run_number} · {run.head_branch} · {run.head_sha.slice(0, 7)}
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <StatusGlyph status={run.status} conclusion={run.conclusion} />
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 font-mono">{run.event}</td>
                        <td className="py-3 px-3 text-xs text-slate-700 font-mono tabular-nums text-right whitespace-nowrap">
                          {durationDisplay}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-500 font-mono tabular-nums text-right whitespace-nowrap">
                          {formatDateTimeRu(run.created_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Инспектор шагов и артефактов выбранного запуска */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-900">
              {selectedRun ? `Ход выполнения #${selectedRun.run_number}` : 'Детали запуска'}
            </h2>
            {selectedRun && (
              <a
                href={selectedRun.html_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                Логи на GitHub
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
          </div>

          <div className="p-5 space-y-5">
            {!selectedRun ? (
              <p className="text-sm text-slate-500">Выберите запуск из таблицы слева для просмотра шагов.</p>
            ) : detailsLoading && !runDetails ? (
              <div className="space-y-2.5">
                {[1, 2, 3, 4, 5].map((n) => (
                  <div key={n} className="h-9 bg-slate-100 rounded-lg animate-pulse" />
                ))}
              </div>
            ) : (
              <>
                {selectedEstimate?.active && (
                  <div
                    data-testid="github-eta-card"
                    className="p-4 bg-blue-50/60 border border-blue-200 rounded-lg space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-900 truncate">
                        {selectedEstimate.stageLabel}
                      </span>
                      <span className="font-mono tabular-nums text-blue-700 shrink-0">
                        {selectedEstimate.progressPct}%
                      </span>
                    </div>

                    <div className="h-1.5 bg-blue-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-600 transition-all duration-500"
                        style={{ width: `${selectedEstimate.progressPct}%` }}
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <div>
                        <div className="text-[11px] text-slate-500">Прошло</div>
                        <div className="text-sm font-mono font-semibold tabular-nums text-slate-900">
                          {selectedEstimate.elapsedText}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-500">Осталось (оценка)</div>
                        <div className="text-sm font-mono font-semibold tabular-nums text-blue-700">
                          {selectedEstimate.remainingText}
                        </div>
                      </div>
                    </div>

                    {selectedEstimate.detailText && (
                      <p className="text-xs text-slate-600">{selectedEstimate.detailText}</p>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <h3 className="text-xs font-medium text-slate-500">Шаги пайплайна</h3>
                  {(runDetails?.jobs ?? []).length === 0 ? (
                    <p className="text-xs text-slate-500">Нет данных по шагам для этого запуска.</p>
                  ) : (
                    (runDetails?.jobs ?? []).map((job) => (
                      <div key={job.id} className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                        {job.steps.map((step) => {
                          const stepStartMs = step.started_at ? Date.parse(step.started_at) : NaN;
                          const stepDuration =
                            step.status === 'in_progress' && !Number.isNaN(stepStartMs)
                              ? formatSecondsCompact(Math.max(0, (nowMs - stepStartMs) / 1000))
                              : formatDurationSec(step.started_at, step.completed_at);
                          return (
                            <div
                              key={step.number}
                              className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="font-mono tabular-nums text-slate-400 w-5 shrink-0">
                                  {step.number}.
                                </span>
                                <span className="text-slate-800 truncate">{step.name}</span>
                              </div>
                              <div className="flex items-center gap-3 shrink-0">
                                <span className="font-mono tabular-nums text-slate-400">
                                  {stepDuration}
                                </span>
                                <StatusGlyph status={step.status} conclusion={step.conclusion} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>

                <div className="pt-4 border-t border-slate-200 space-y-2">
                  <h3 className="text-xs font-medium text-slate-500">Артефакты сборки (TikTok / Instagram)</h3>
                  {(runDetails?.artifacts ?? []).length === 0 ? (
                    <p className="text-xs text-slate-500">
                      {selectedRun.conclusion === 'success'
                        ? 'Артефакты не созданы: подходящих видео не нашлось (ролики длиннее 3 часов, короче 90 сек, уже обработаны или недоступны для скачивания). Проверьте лог шага 8 на GitHub.'
                        : 'Артефактов для этого запуска нет (появятся после успешной нарезки клипов).'}
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                      {(runDetails?.artifacts ?? []).map((art) => (
                        <div key={art.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0">
                            <div className="font-mono text-slate-800 truncate">{art.name}</div>
                            <div className="text-slate-500 tabular-nums">
                              {formatBytes(art.size_in_bytes)} · {formatDateTimeRu(art.created_at)}
                            </div>
                          </div>
                          <a
                            href={selectedRun.html_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-blue-700 bg-blue-50 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0"
                          >
                            Скачать
                            <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          </a>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
