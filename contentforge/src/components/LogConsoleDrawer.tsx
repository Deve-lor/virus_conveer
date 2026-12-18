import React, { useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, Terminal, Trash2 } from "lucide-react";
import { LogEntry } from "../types";

interface LogConsoleDrawerProps {
  logs: LogEntry[];
  isOpen: boolean;
  onToggle: () => void;
  onClear: () => void;
}

export const LogConsoleDrawer: React.FC<LogConsoleDrawerProps> = ({
  logs,
  isOpen,
  onToggle,
  onClear,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (isOpen && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [logs, isOpen]);

  const formatTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleTimeString("ru-RU", {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    } catch {
      return "--:--:--";
    }
  };

  const levelStyles: Record<LogEntry["level"], string> = {
    info: "text-slate-300",
    success: "text-emerald-400",
    warn: "text-amber-400",
    error: "text-rose-400",
  };

  return (
    <div className="border-t border-slate-800/90 bg-[#080C13] shrink-0">
      {/* Drawer Header Bar */}
      <div className="h-10 px-4 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onToggle}
          className="flex items-center gap-2 text-xs font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
        >
          <Terminal className="w-3.5 h-3.5 text-indigo-400" />
          <span>Консоль выполнения</span>
          <span className="font-mono text-slate-500 tabular-nums">
            · {logs.length} событий
          </span>
          {logs.length > 0 && (
            <span className="hidden md:inline text-slate-500 truncate max-w-md">
              · {logs[logs.length - 1].source}: {logs[logs.length - 1].message}
            </span>
          )}
        </button>

        <div className="flex items-center gap-2 shrink-0">
          {logs.length > 0 && isOpen && (
            <button
              type="button"
              onClick={onClear}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Очистить
            </button>
          )}
          <button
            type="button"
            onClick={onToggle}
            aria-label={isOpen ? "Свернуть консоль" : "Развернуть консоль"}
            className="p-1 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
          >
            {isOpen ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronUp className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>

      {/* Expandable Log Stream */}
      {isOpen && (
        <div
          ref={scrollRef}
          className="h-48 overflow-y-auto border-t border-slate-800/70 px-4 py-2.5 font-mono text-xs space-y-1.5 bg-[#06090F]"
        >
          {logs.length === 0 ? (
            <div className="text-slate-500 py-4">
              Логи появятся при проверке ключей, поиске трендов, генерации сценариев и сборке медиа.
            </div>
          ) : (
            logs.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start gap-2.5 leading-relaxed"
              >
                <span className="text-slate-600 tabular-nums shrink-0">
                  {formatTime(entry.timestamp)}
                </span>
                <span className="text-indigo-400 shrink-0 min-w-[110px]">
                  [{entry.source}]
                </span>
                <span className={levelStyles[entry.level]}>{entry.message}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
