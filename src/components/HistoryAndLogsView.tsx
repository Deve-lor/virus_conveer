import { useState } from 'react';
import { Search } from 'lucide-react';
import type { ProcessedVideoRecord } from '../types/dashboard.ts';
import {
  describeProcessedStatus,
  filterProcessedVideos,
  formatDateTimeRu,
} from '../utils/formatters.ts';

interface HistoryAndLogsViewProps {
  githubVideos: ProcessedVideoRecord[];
  localVideos: ProcessedVideoRecord[];
  youtubeDailyUploads: Record<string, number>;
  failedPostings: string[];
}

export function HistoryAndLogsView({
  githubVideos,
  localVideos,
  youtubeDailyUploads,
  failedPostings,
}: HistoryAndLogsViewProps) {
  const [source, setSource] = useState<'github' | 'local'>(githubVideos.length > 0 ? 'github' : 'local');
  const [statusFilter, setStatusFilter] = useState<'all' | 'done' | 'skipped'>('all');
  const [query, setQuery] = useState('');

  const activeList = source === 'github' ? githubVideos : localVideos;
  const filtered = filterProcessedVideos(activeList, query, statusFilter);
  const quotaEntries = Object.entries(youtubeDailyUploads).sort((a, b) => b[0].localeCompare(a[0]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            История видео и журнал ошибок
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Состояние дедупликации <span className="font-mono">processed.json</span>, суточная квота YouTube и сбои публикаций.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setSource('github')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              source === 'github' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Из GitHub ({githubVideos.length})
          </button>
          <button
            type="button"
            onClick={() => setSource('local')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              source === 'local' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Локально ({localVideos.length})
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Поиск по названию или ID видео..."
                className="w-full pl-9 pr-3 py-2 text-xs text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['all', 'done', 'skipped'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    statusFilter === tab ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab === 'all' ? 'Все' : tab === 'done' ? 'Готово' : 'Пропущено'}
                </button>
              ))}
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Записей о прошлых видео пока нет — после первого успешного прогона здесь появится история обработки.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-4">Видео</th>
                    <th className="py-2.5 px-4">Статус</th>
                    <th className="py-2.5 px-4 text-right">Клипов</th>
                    <th className="py-2.5 px-4 text-right">Дата</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filtered.map((item) => {
                    const meta = describeProcessedStatus(item.status);
                    const colorClass =
                      meta.tone === 'success'
                        ? 'text-emerald-700'
                        : meta.tone === 'danger'
                          ? 'text-red-700'
                          : 'text-slate-600';
                    return (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900 truncate max-w-[320px]">{item.title}</div>
                          <div className="text-xs font-mono text-slate-500">{item.id}</div>
                        </td>
                        <td className={`py-3 px-4 text-xs font-medium whitespace-nowrap ${colorClass}`}>
                          {meta.label}
                        </td>
                        <td className="py-3 px-4 text-xs font-mono tabular-nums text-right text-slate-700">
                          {item.clips_count}
                        </td>
                        <td className="py-3 px-4 text-xs font-mono tabular-nums text-right text-slate-500">
                          {formatDateTimeRu(item.processed_at)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="xl:col-span-4 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Квота YouTube Shorts (UTC)</h2>
            {quotaEntries.length === 0 ? (
              <p className="text-xs text-slate-500">Загрузок в YouTube Shorts пока не зафиксировано (лимит 6/день).</p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                {quotaEntries.slice(0, 7).map(([day, count]) => (
                  <div key={day} className="px-3.5 py-2 flex items-center justify-between font-mono tabular-nums">
                    <span className="text-slate-700">{day}</span>
                    <span className="text-slate-900 font-medium">{count} / 6</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Журнал failed_postings.log</h2>
            {failedPostings.length === 0 ? (
              <p className="text-xs text-slate-500">Ошибок публикации на платформах нет.</p>
            ) : (
              <div className="max-h-72 overflow-y-auto space-y-2 text-xs font-mono text-red-700 bg-red-50/70 border border-red-200 rounded-lg p-3">
                {failedPostings.map((line, i) => (
                  <div key={i} className="break-words">
                    {line}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
