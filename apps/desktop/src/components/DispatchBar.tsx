import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
} from 'lucide-react';
import type { PlatformId } from '@melot/shared';
import { DISPATCH_STATUS_META } from '../lib/dispatchMeta';
import { useAppStore } from '../stores/appStore';
import { PLATFORM_LABELS } from './AccountGroups';

export default function DispatchBar() {
  const groups = useAppStore((state) => state.groups);
  const selectedGroupId = useAppStore((state) => state.selectedGroupId);
  const editor = useAppStore((state) => state.editor);
  const dispatchTargets = useAppStore((state) => state.dispatchTargets);
  const dispatching = useAppStore((state) => state.dispatching);
  const lastRuns = useAppStore((state) => state.lastRuns);
  const recentRuns = useAppStore((state) => state.recentRuns);
  const toggleTarget = useAppStore((state) => state.toggleTarget);
  const prepareAll = useAppStore((state) => state.prepareAll);
  const setRightPanelOpen = useAppStore((state) => state.setRightPanelOpen);
  const setRightPanelTab = useAppStore((state) => state.setRightPanelTab);
  const [resultsExpanded, setResultsExpanded] = useState(true);

  const dispatchResults = lastRuns;
  const group = groups.find((item) => item.id === selectedGroupId);
  const enabled: PlatformId[] = group?.enabledPlatforms ?? [];
  const busy = dispatching;
  const noTarget = !editor || dispatchTargets.length === 0;
  const resultsKey = dispatchResults
    .map((run) => `${run.id}:${run.updatedAt}`)
    .join('|');

  // 新一轮准备发布产生新结果时，自动展开结果。
  useEffect(() => {
    if (resultsKey) setResultsExpanded(true);
  }, [resultsKey]);

  const openRunsHistory = () => {
    setRightPanelOpen(true);
    setRightPanelTab('runs');
  };

  return (
    <footer className="relative z-30 flex shrink-0 flex-col border-t border-neutral-200/80 bg-white px-5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          {enabled.length > 0 && (
            <div className="flex items-center gap-2.5">
              {enabled.map((platform) => (
                <label key={platform} className="flex items-center gap-1 text-xs text-neutral-600">
                  <input
                    type="checkbox"
                    checked={dispatchTargets.includes(platform)}
                    onChange={() => toggleTarget(platform)}
                    className="accent-neutral-900"
                  />
                  {PLATFORM_LABELS[platform]}
                </label>
              ))}
            </div>
          )}
          {selectedGroupId && (
            <button
              onClick={openRunsHistory}
              className="flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900"
            >
              <History size={12} />
              <span className="tabular-nums">分发记录（{recentRuns.length}）</span>
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {dispatchResults.length > 0 && (
            <button
              onClick={() => setResultsExpanded((value) => !value)}
              className="flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-medium text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
            >
              {resultsExpanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              <span className="tabular-nums">
                {resultsExpanded ? '收起结果' : `查看结果 (${dispatchResults.length})`}
              </span>
            </button>
          )}
          <button
            onClick={() => void prepareAll()}
            disabled={busy || noTarget}
            className="flex items-center gap-1.5 rounded-lg bg-[#171717] px-5 py-2 text-[13px] font-medium text-white transition hover:bg-[#2E2E2E] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {dispatching && <Loader2 size={14} className="animate-spin" />}
            {dispatching ? '填充中…' : '准备发布'}
          </button>
        </div>
      </div>

      {resultsExpanded && dispatchResults.length > 0 && (
        <div className="mt-3 max-h-[38vh] overflow-y-auto overscroll-contain pr-1">
          <div className="grid gap-2 pb-1 md:grid-cols-2">
            {dispatchResults.map((run) => {
              const meta = DISPATCH_STATUS_META[run.status];
              const ready = run.status === 'ready_for_manual_publish';
              return (
                <div key={run.id} className="rounded-lg border border-neutral-200 bg-white p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-800">
                      {PLATFORM_LABELS[run.platform]}
                    </span>
                    <span className={`inline-flex items-center gap-1.5 text-[11px] ${meta.textClass}`}>
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`} />
                      {meta.label}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-neutral-500">{run.message}</p>
                  {ready && (
                    <p className="mt-1.5 flex items-center gap-1.5 rounded-md bg-[#FAFAF9] px-2 py-1.5 text-[11px] text-neutral-600">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#2F6B48]" />
                      请核对内容后在各平台手动点击发布
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </footer>
  );
}
