import { Activity, Film, History, SlidersHorizontal, Terminal } from 'lucide-react';
import type { DashboardTab } from '../types/dashboard.ts';

interface SidebarProps {
  activeTab: DashboardTab;
  onSelectTab: (tab: DashboardTab) => void;
  repoInput: string;
  onRepoInputChange: (val: string) => void;
  onApplyRepo: () => void;
  localRunning: boolean;
  clipsCount: number;
  processedCount: number;
}

const NAV_ITEMS: Array<{ id: DashboardTab; label: string; icon: typeof Activity }> = [
  { id: 'actions', label: 'Запуски Actions', icon: Activity },
  { id: 'settings', label: 'Настройки нарезки', icon: SlidersHorizontal },
  { id: 'local', label: 'Локальный запуск', icon: Terminal },
  { id: 'clips', label: 'Клипы 9:16', icon: Film },
  { id: 'history', label: 'Видео и ошибки', icon: History },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  repoInput,
  onRepoInputChange,
  onApplyRepo,
  localRunning,
  clipsCount,
  processedCount,
}: SidebarProps) {
  return (
    <aside className="w-full lg:w-[260px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col justify-between">
      <div className="p-5 space-y-6">
        <div>
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Viral Clipper Studio
          </span>
        </div>

        <nav aria-label="Разделы консоли" className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'clips' && clipsCount > 0 && (
                  <span className="text-xs font-mono tabular-nums text-slate-500">{clipsCount}</span>
                )}
                {item.id === 'history' && processedCount > 0 && (
                  <span className="text-xs font-mono tabular-nums text-slate-500">{processedCount}</span>
                )}
                {item.id === 'local' && localRunning && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-blue-700">
                    <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" aria-hidden="true" />
                    Идёт
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onApplyRepo();
          }}
          className="pt-4 border-t border-slate-200 space-y-2"
        >
          <label htmlFor="repo-slug-input" className="block text-xs font-medium text-slate-600">
            Репозиторий GitHub
          </label>
          <input
            id="repo-slug-input"
            type="text"
            value={repoInput}
            onChange={(e) => onRepoInputChange(e.target.value)}
            placeholder="owner/repo"
            className="w-full px-3 py-2 text-xs font-mono text-slate-900 bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
          <button
            type="submit"
            className="w-full py-2 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            Подключить репозиторий
          </button>
        </form>
      </div>

      <div className="hidden lg:block p-5 border-t border-slate-200 text-xs text-slate-500 space-y-1">
        <p>Пакет: viral_clipper_app</p>
        <p>Формат: 1080×1920 · 9:16</p>
      </div>
    </aside>
  );
}
