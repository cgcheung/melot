import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  History,
  Loader2,
  ShieldCheck,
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
  const dispatchMode = useAppStore((state) => state.dispatchMode);
  const riskConfirmOpen = useAppStore((state) => state.riskConfirmOpen);
  const dispatching = useAppStore((state) => state.dispatching);
  const lastRuns = useAppStore((state) => state.lastRuns);
  const recentRuns = useAppStore((state) => state.recentRuns);
  const toggleTarget = useAppStore((state) => state.toggleTarget);
  const setDispatchMode = useAppStore((state) => state.setDispatchMode);
  const prepareAll = useAppStore((state) => state.prepareAll);
  const confirmAutoFillRisk = useAppStore((state) => state.confirmAutoFillRisk);
  const cancelAutoFillRisk = useAppStore((state) => state.cancelAutoFillRisk);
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
          <div
            role="group"
            aria-label="发布模式"
            className="flex items-center rounded-lg bg-neutral-100 p-0.5"
          >
            <button
              type="button"
              onClick={() => setDispatchMode('manual')}
              aria-pressed={dispatchMode === 'manual'}
              disabled={busy}
              className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                dispatchMode === 'manual'
                  ? 'bg-white text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              {dispatchMode === 'manual' && <ShieldCheck size={12} className="text-[#2F6B48]" />}
              手动发布（推荐）
            </button>
            <button
              type="button"
              onClick={() => setDispatchMode('auto_fill')}
              aria-pressed={dispatchMode === 'auto_fill'}
              disabled={busy}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                dispatchMode === 'auto_fill'
                  ? 'bg-white text-[#9F2F2D] shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              自动填充（有封号风险）
            </button>
          </div>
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
            {dispatching ? (dispatchMode === 'manual' ? '准备中…' : '填充中…') : '准备发布'}
          </button>
        </div>
      </div>

      <p className="mt-2 flex items-center gap-1.5 text-[11px] text-neutral-500">
        <AlertTriangle size={12} className="shrink-0 text-[#A16207]" />
        <span>风险提示：自动填充会被平台判为 AI 托管，有封号风险；推荐使用手动发布（不自动填充线上发布页）。</span>
      </p>

      {resultsExpanded && dispatchResults.length > 0 && (
        <div className="mt-3 max-h-[38vh] overflow-y-auto overscroll-contain pr-1">
          <div className="grid gap-2 pb-1 md:grid-cols-2">
            {dispatchResults.map((run) => {
              const meta = DISPATCH_STATUS_META[run.status];
              const ready = run.status === 'ready_for_manual_publish';
              const manualReady = run.status === 'manual_ready';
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
                  {manualReady && (
                    <p className="mt-1.5 flex items-center gap-1.5 rounded-md bg-[#FAFAF9] px-2 py-1.5 text-[11px] text-neutral-600">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#2F6B48]" />
                      文案已复制、素材已就绪，请在打开的页面手动粘贴、上传素材并自行发布
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {riskConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 px-4 backdrop-blur-[1px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="auto-fill-risk-title"
            className="w-full max-w-md rounded-2xl border border-neutral-200 bg-white p-5 shadow-xl"
          >
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#B42318]/10 text-[#B42318]">
                <AlertTriangle size={16} />
              </span>
              <div className="min-w-0">
                <h2 id="auto-fill-risk-title" className="text-sm font-semibold text-neutral-900">
                  确认使用自动填充？
                </h2>
                <p className="mt-2 text-xs leading-5 text-neutral-700">
                  自动填充会被平台判为 AI 托管，有限流/封号风险，停在发布前也防不了检测。
                </p>
                <p className="mt-2 text-xs leading-5 text-neutral-500">
                  即使不自动点击发布，通过 CDP 自动填充线上发布页本身也可能被平台检测为非真人操作。推荐改用「手动发布（推荐）」：仅复制文案并打开页面，由你本人手动粘贴、上传素材和发布。
                </p>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={cancelAutoFillRisk}
                className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmAutoFillRisk()}
                className="rounded-lg bg-[#9F2F2D] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#842524]"
              >
                我已知晓风险，继续自动填充
              </button>
            </div>
          </div>
        </div>
      )}
    </footer>
  );
}
