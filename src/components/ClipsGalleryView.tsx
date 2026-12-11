import { useState } from 'react';
import { Download, Film } from 'lucide-react';
import type { LocalClipFile } from '../types/dashboard.ts';
import { formatBytes, formatDateTimeRu } from '../utils/formatters.ts';

interface ClipsGalleryViewProps {
  clips: LocalClipFile[];
  repoSlug: string;
}

export function ClipsGalleryView({ clips, repoSlug }: ClipsGalleryViewProps) {
  const [platformFilter, setPlatformFilter] = useState<'all' | 'tiktok' | 'instagram'>('all');
  const [selectedClipUrl, setSelectedClipUrl] = useState<string | null>(null);

  const filtered = clips.filter((c) => (platformFilter === 'all' ? true : c.platform === platformFilter));
  const activeClip = filtered.find((c) => c.url === selectedClipUrl) ?? filtered[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Нарезанные клипы 9:16
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Предпросмотр локально отрендеренных роликов из <span className="font-mono">output/tiktok/</span> и <span className="font-mono">output/instagram/</span>.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'tiktok', 'instagram'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setPlatformFilter(mode)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                platformFilter === mode
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {mode === 'all' ? 'Все папки' : mode === 'tiktok' ? 'TikTok' : 'Instagram'}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
            <Film className="w-5 h-5" aria-hidden="true" />
          </div>
          <h2 className="text-base font-semibold text-slate-900">Локальных клипов пока нет</h2>
          <p className="text-sm text-slate-500 max-w-lg mx-auto">
            Запустите конвейер во вкладке «Локальный запуск», чтобы ролики появились здесь для просмотра, или скачайте готовый архив из вкладки Actions в GitHub.
          </p>
          <a
            href={`https://github.com/${repoSlug}/actions`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors"
          >
            Открыть артефакты на GitHub
          </a>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Список клипов */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
            {filtered.map((clip) => {
              const isSelected = activeClip?.url === clip.url;
              return (
                <div
                  key={`${clip.platform}-${clip.filename}`}
                  onClick={() => setSelectedClipUrl(clip.url)}
                  className={`px-5 py-3.5 flex items-center justify-between gap-4 cursor-pointer transition-colors ${
                    isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 font-mono truncate">
                      {clip.filename}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {clip.platform === 'tiktok' ? 'TikTok' : 'Instagram'} · {formatBytes(clip.sizeBytes)} ·{' '}
                      {formatDateTimeRu(clip.modifiedAt)}
                    </div>
                  </div>
                  <a
                    href={clip.url}
                    download={clip.filename}
                    onClick={(e) => e.stopPropagation()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Скачать
                  </a>
                </div>
              );
            })}
          </div>

          {/* Встроенный вертикальный плеер 9:16 */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col items-center space-y-4">
            {activeClip && (
              <>
                <div className="w-full max-w-[300px] aspect-[9/16] bg-slate-950 rounded-xl overflow-hidden border border-slate-800">
                  <video
                    key={activeClip.url}
                    src={activeClip.url}
                    controls
                    playsInline
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="w-full text-center space-y-1">
                  <p className="text-sm font-mono font-medium text-slate-900 truncate">{activeClip.filename}</p>
                  <p className="text-xs text-slate-500 tabular-nums">
                    {activeClip.platform === 'tiktok' ? 'Папка TikTok' : 'Папка Instagram'} ·{' '}
                    {formatBytes(activeClip.sizeBytes)}
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
