import { useEffect, useState } from 'react';
import { CheckCircle2, Play, Square, TestTube2, XCircle } from 'lucide-react';
import type { LocalStatusResponse } from '../types/dashboard.ts';
import { estimateLocalRunProgress, formatDateTimeRu } from '../utils/formatters.ts';

interface LocalRunnerViewProps {
  localStatus: LocalStatusResponse | null;
  onStartLocal: (mode: 'pipeline' | 'tests') => void;
  onStopLocal: () => void;
  actionError: string | null;
}

export function LocalRunnerView({
  localStatus,
  onStartLocal,
  onStopLocal,
  actionError,
}: LocalRunnerViewProps) {
  const running = localStatus?.running ?? false;
  const logs = localStatus?.logs ?? [];
  const integrations = localStatus?.integrations ?? [];
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!running) {
      return undefined;
    }
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);

  const localEstimate = estimateLocalRunProgress(
    {
      running,
      activeMode: localStatus?.activeMode ?? null,
      startedAt: localStatus?.startedAt ?? null,
      logs,
    },
    nowMs,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Локальная студия запуска
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Проверка окружения <span className="font-mono text-slate-800">viral_clipper_app</span>, запуск модульных тестов и живой лог конвейера.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={running}
            onClick={() => onStartLocal('tests')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <TestTube2 className="w-3.5 h-3.5" aria-hidden="true" />
            Проверить тесты
          </button>

          {running ? (
            <button
              type="button"
              onClick={onStopLocal}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5" aria-hidden="true" />
              Остановить процесс
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onStartLocal('pipeline')}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              Запустить конвейер
            </button>
          )}
        </div>
      </div>

      {actionError && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
          {actionError}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Диагностика окружения */}
        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Готовность среды</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Состояние системных утилит и переменных из <span className="font-mono">.env</span>
            </p>
          </div>

          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-700">Python 3.11</span>
              <span className="inline-flex items-center gap-1 font-medium text-slate-900">
                {localStatus?.pythonAvailable ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                    Установлен
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-red-600" aria-hidden="true" />
                    Не найден
                  </>
                )}
              </span>
            </div>
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-700">FFmpeg</span>
              <span className="inline-flex items-center gap-1 font-medium text-slate-900">
                {localStatus?.ffmpegAvailable ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                    Установлен
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-red-600" aria-hidden="true" />
                    Не найден
                  </>
                )}
              </span>
            </div>
            <div className="px-3.5 py-2.5 flex items-center justify-between">
              <span className="text-slate-700">Файл viral_clipper_app/.env</span>
              <span className="font-mono text-slate-700">
                {localStatus?.envFileExists ? 'Найден' : 'Отсутствует'}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-medium text-slate-500">Интеграции и секреты (локально)</h3>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
              {integrations.map((item) => (
                <div key={item.key} className="px-3.5 py-2 flex items-center justify-between gap-2">
                  <span className="text-slate-700 truncate">{item.label}</span>
                  <span
                    className={`font-mono shrink-0 ${
                      item.configured ? 'text-emerald-700' : 'text-slate-400'
                    }`}
                  >
                    {item.configured ? 'задан' : 'нет'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Живой терминальный вывод */}
        <section className="xl:col-span-8 bg-slate-950 border border-slate-800 rounded-xl overflow-hidden text-slate-100">
          <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs">
              <span className="font-semibold text-white">Журнал выполнения</span>
              <span className="text-slate-400">·</span>
              <span className="font-mono text-slate-300">
                {running
                  ? `Выполняется (${localStatus?.activeMode === 'tests' ? 'тесты' : 'конвейер'})`
                  : localStatus?.lastExitCode !== null && localStatus?.lastExitCode !== undefined
                    ? `Завершён (код ${localStatus.lastExitCode})`
                    : 'Ожидание запуска'}
              </span>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {localStatus?.startedAt ? `Старт: ${formatDateTimeRu(localStatus.startedAt)}` : 'Нет активной сессии'}
            </span>
          </div>

          {localEstimate.active && (
            <div className="px-5 py-3.5 bg-slate-900/90 border-b border-slate-800 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <span className="font-medium text-white">{localEstimate.stageLabel}</span>
                <div className="flex items-center gap-4 font-mono tabular-nums">
                  <span className="text-slate-300">Прошло: {localEstimate.elapsedText}</span>
                  <span className="text-blue-400">Осталось: {localEstimate.remainingText}</span>
                </div>
              </div>
              <div className="h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all duration-500"
                  style={{ width: `${localEstimate.progressPct}%` }}
                />
              </div>
              {localEstimate.detailText && (
                <p className="text-[11px] text-slate-400">{localEstimate.detailText}</p>
              )}
            </div>
          )}

          <div className="p-4 h-[440px] overflow-y-auto font-mono text-xs leading-6 space-y-0.5">
            {logs.length === 0 ? (
              <p className="text-slate-400">
                Нажмите «Проверить тесты» для быстрой проверки логики или «Запустить конвейер» для локального прогона.
              </p>
            ) : (
              logs.map((line, index) => {
                const isError = /error|traceback|exception|failed/i.test(line);
                const isOk = /ok$|успешно|завершена|опубликовано/i.test(line);
                return (
                  <div
                    key={`${index}-${line.slice(0, 16)}`}
                    className={`break-words ${
                      isError ? 'text-red-400' : isOk ? 'text-emerald-400' : 'text-slate-200'
                    }`}
                  >
                    {line}
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
