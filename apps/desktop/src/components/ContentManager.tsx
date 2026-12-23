import { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Copy,
  Film,
  FilePlus2,
  FolderOpen,
  History,
  Images,
  Layers,
  PanelRightClose,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { DispatchRun, Draft, PlatformId } from '@melot/shared';
import {
  DISPATCH_STATUS_META,
  formatRunTimestamp,
  formatScheduleShort,
  formatShortDateTime,
  hasAnyPlatformOverride,
} from '../lib/dispatchMeta';
import { localAssetUrl } from '../lib/tauri';
import { useAppStore } from '../stores/appStore';
import { PLATFORM_LABELS } from './AccountGroups';

type DraftFilter = 'all' | 'image_text' | 'video' | 'scheduled' | 'overridden';

const FILTER_OPTIONS: Array<{ id: DraftFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'image_text', label: '图文' },
  { id: 'video', label: '视频' },
  { id: 'scheduled', label: '定时排期' },
  { id: 'overridden', label: '已微调' },
];

const PLATFORM_ORDER: PlatformId[] = ['xiaohongshu', 'douyin'];

function DraftThumb({ path, isVideo }: { path: string | null; isVideo: boolean }) {
  const [failed, setFailed] = useState(false);
  const url = path ? localAssetUrl(path) : null;

  if (!url || failed) {
    return (
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-neutral-400 ring-1 ring-inset ring-black/5">
        {isVideo ? <Film size={18} /> : <Images size={18} />}
      </div>
    );
  }

  return (
    <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-lg bg-neutral-100 ring-1 ring-inset ring-black/5">
      <img
        src={url}
        alt="草稿缩略图"
        onError={() => setFailed(true)}
        className="h-full w-full object-cover"
        draggable={false}
      />
      {isVideo && (
        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/45 p-0.5 text-white backdrop-blur-[2px]">
          <Film size={10} />
        </span>
      )}
    </div>
  );
}

export default function ContentManager() {
  const selectedGroupId = useAppStore((state) => state.selectedGroupId);
  const drafts = useAppStore((state) => state.drafts);
  const editor = useAppStore((state) => state.editor);
  const saving = useAppStore((state) => state.saving);
  const recentRuns = useAppStore((state) => state.recentRuns);
  const rightPanelOpen = useAppStore((state) => state.rightPanelOpen);
  const rightPanelTab = useAppStore((state) => state.rightPanelTab);
  const setRightPanelOpen = useAppStore((state) => state.setRightPanelOpen);
  const setRightPanelTab = useAppStore((state) => state.setRightPanelTab);
  const newDraft = useAppStore((state) => state.newDraft);
  const selectDraft = useAppStore((state) => state.selectDraft);
  const duplicateDraft = useAppStore((state) => state.duplicateDraft);
  const deleteDraft = useAppStore((state) => state.deleteDraft);

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<DraftFilter>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const draftMap = useMemo(() => {
    const map = new Map<string, Draft>();
    for (const draft of drafts) {
      map.set(draft.id, draft);
    }
    return map;
  }, [drafts]);

  /** 按 draftId 聚合各平台最近一条分发状态。 */
  const latestRunsByDraft = useMemo(() => {
    const map = new Map<string, Partial<Record<PlatformId, DispatchRun>>>();
    for (const run of recentRuns) {
      let byPlatform = map.get(run.draftId);
      if (!byPlatform) {
        byPlatform = {};
        map.set(run.draftId, byPlatform);
      }
      const existing = byPlatform[run.platform];
      if (!existing || run.updatedAt > existing.updatedAt) {
        byPlatform[run.platform] = run;
      }
    }
    return map;
  }, [recentRuns]);

  const filteredDrafts = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return drafts.filter((draft) => {
      if (filter === 'image_text' && draft.contentType !== 'image_text') return false;
      if (filter === 'video' && draft.contentType !== 'video') return false;
      if (filter === 'scheduled' && draft.publishMode !== 'scheduled') return false;
      if (filter === 'overridden' && !hasAnyPlatformOverride(draft)) return false;

      if (!needle) return true;
      const inTitle = draft.commonTitle.toLowerCase().includes(needle);
      const inBody = draft.commonBody.toLowerCase().includes(needle);
      const inTags = draft.commonTags.some((tag) => tag.toLowerCase().includes(needle));
      return inTitle || inBody || inTags;
    });
  }, [drafts, filter, query]);

  if (!rightPanelOpen) return null;

  const handleCreateDraft = () => {
    newDraft();
    setRightPanelTab('drafts');
  };

  return (
    <aside className="relative isolate z-0 flex min-h-0 w-[316px] shrink-0 flex-col overflow-hidden border-l border-neutral-200/80 bg-[#FAFAF9]">
      <div className="flex shrink-0 items-center justify-between border-b border-neutral-200/60 px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-[12px] font-medium text-neutral-500">内容管理</h2>
          {selectedGroupId && (
            <span className="text-[11px] tabular-nums text-neutral-400">{drafts.length}</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {selectedGroupId && (
            <button
              onClick={handleCreateDraft}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-neutral-500 transition hover:bg-neutral-200/60 hover:text-neutral-900"
              title="新建草稿"
            >
              <Plus size={13} /> 新建
            </button>
          )}
          <button
            onClick={() => setRightPanelOpen(false)}
            className="rounded-md p-1.5 text-neutral-400 transition hover:bg-neutral-200/60 hover:text-neutral-700"
            title="收起内容管理面板"
          >
            <PanelRightClose size={15} />
          </button>
        </div>
      </div>

      {!selectedGroupId ? (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-neutral-200/50 text-neutral-400">
            <Layers size={20} />
          </div>
          <p className="mt-3 text-sm font-medium text-neutral-600">请先在左侧选择账号组</p>
        </div>
      ) : (
        <>
          <div className="grid shrink-0 grid-cols-2 border-b border-neutral-200/60 px-3 pt-2">
            <button
              onClick={() => setRightPanelTab('drafts')}
              className={`border-b-[1.5px] pb-2 text-xs font-medium tabular-nums transition ${
                rightPanelTab === 'drafts'
                  ? 'border-neutral-900 text-neutral-900'
                  : 'border-transparent text-neutral-500 hover:text-neutral-800'
              }`}
            >
              内容库（{drafts.length}）
            </button>
            <button
              onClick={() => setRightPanelTab('runs')}
              className={`border-b-[1.5px] pb-2 text-xs font-medium tabular-nums transition ${
                rightPanelTab === 'runs'
                  ? 'border-neutral-900 text-neutral-900'
                  : 'border-transparent text-neutral-500 hover:text-neutral-800'
              }`}
            >
              分发记录（{recentRuns.length}）
            </button>
          </div>

          {rightPanelTab === 'drafts' ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="shrink-0 space-y-2 border-b border-neutral-200/60 px-3 py-2.5">
                <div className="relative">
                  <Search
                    size={13}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400"
                  />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索标题、正文或话题…"
                    className="w-full rounded-lg border border-transparent bg-neutral-200/50 py-1.5 pl-8 pr-7 text-xs text-neutral-800 outline-none transition placeholder:text-neutral-400 focus:border-neutral-300 focus:bg-white focus:ring-1 focus:ring-neutral-300"
                  />
                  {query && (
                    <button
                      onClick={() => setQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-400 hover:bg-neutral-200/70 hover:text-neutral-600"
                      title="清空搜索"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {FILTER_OPTIONS.map((option) => {
                    const active = filter === option.id;
                    return (
                      <button
                        key={option.id}
                        onClick={() => setFilter(option.id)}
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                          active
                            ? 'bg-neutral-900 text-white'
                            : 'text-neutral-500 hover:text-neutral-900'
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
                {drafts.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center">
                    <FolderOpen size={22} className="mx-auto text-neutral-300" />
                    <p className="mt-2 text-xs font-medium text-neutral-500">暂无草稿</p>
                    <button
                      onClick={handleCreateDraft}
                      className="mt-3 inline-flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
                    >
                      <FilePlus2 size={13} /> 新建草稿
                    </button>
                  </div>
                ) : filteredDrafts.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center">
                    <p className="text-xs text-neutral-500">没有符合条件的草稿</p>
                    <button
                      onClick={() => {
                        setQuery('');
                        setFilter('all');
                      }}
                      className="mt-2 rounded-lg border border-neutral-200 bg-white px-2.5 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-50 hover:text-neutral-900"
                    >
                      重置搜索与筛选
                    </button>
                  </div>
                ) : (
                  filteredDrafts.map((draft) => {
                    const selected = editor?.id === draft.id;
                    const isVideo = draft.contentType === 'video';
                    const thumbPath = draft.coverPath ?? (isVideo ? null : (draft.mediaFiles[0] ?? null));
                    const scheduleShort =
                      draft.publishMode === 'scheduled' ? formatScheduleShort(draft.scheduledAt) : null;
                    const musicEnabled = draft.contentType === 'image_text' && draft.musicMode !== 'none';
                    const overridden = hasAnyPlatformOverride(draft);
                    const platformRuns = latestRunsByDraft.get(draft.id);
                    const runEntries = platformRuns
                      ? PLATFORM_ORDER.flatMap((platform) => {
                          const run = platformRuns[platform];
                          return run ? [{ platform, run }] : [];
                        })
                      : [];

                    const metaParts: string[] = [isVideo ? '视频' : `图文 ${draft.mediaFiles.length}张`];
                    if (draft.publishMode === 'scheduled') metaParts.push(scheduleShort ?? '定时');
                    if (draft.originalDeclaration) metaParts.push('原创');
                    if (musicEnabled) metaParts.push('配乐');
                    if (overridden) metaParts.push('已微调');
                    const metaTitle = musicEnabled
                      ? draft.musicMode === 'custom' && draft.musicQuery
                        ? `配乐关键词：${draft.musicQuery}`
                        : '已启用智能匹配纯音乐'
                      : metaParts.join(' · ');

                    return (
                      <div
                        key={draft.id}
                        onClick={() => selectDraft(draft.id)}
                        className={`cursor-pointer rounded-xl border p-3 transition ${
                          selected
                            ? 'border-neutral-900/20 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                            : 'border-neutral-200/70 bg-white/70 hover:bg-white'
                        }`}
                      >
                        <div className="flex gap-2.5">
                          <DraftThumb key={thumbPath ?? 'empty'} path={thumbPath} isVideo={isVideo} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-medium text-neutral-900">
                              {draft.commonTitle.trim() || '未命名草稿'}
                            </p>
                            <p
                              className="mt-0.5 truncate text-[11px] tabular-nums text-neutral-500"
                              title={metaTitle}
                            >
                              {metaParts.join(' · ')}
                            </p>
                            <p className="mt-0.5 truncate text-[11px] tabular-nums text-neutral-400">
                              {draft.commonTags.length} 个话题 · {formatShortDateTime(draft.updatedAt)}
                            </p>
                          </div>
                        </div>

                        <div
                          className="mt-2 flex items-center justify-between gap-2 border-t border-neutral-100 pt-2"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                            {runEntries.map(({ platform, run }) => {
                              const meta = DISPATCH_STATUS_META[run.status];
                              return (
                                <span
                                  key={platform}
                                  className="inline-flex items-center gap-1 text-[11px] text-neutral-500"
                                  title={`${PLATFORM_LABELS[platform]}：${meta.label}（${formatRunTimestamp(run.updatedAt)}）`}
                                >
                                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`} />
                                  {PLATFORM_LABELS[platform]} {meta.shortLabel}
                                </span>
                              );
                            })}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {confirmDeleteId === draft.id ? (
                              <>
                                <button
                                  onClick={() => {
                                    setConfirmDeleteId(null);
                                    void deleteDraft(draft.id);
                                  }}
                                  className="rounded-md bg-[#B42318]/[0.06] px-2 py-0.5 text-[11px] font-medium text-[#9F2F2D] hover:bg-[#B42318]/10"
                                >
                                  确认删除
                                </button>
                                <button
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="rounded-md px-2 py-0.5 text-[11px] text-neutral-500 hover:bg-neutral-100"
                                >
                                  取消
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  onClick={() => void duplicateDraft(draft.id)}
                                  disabled={saving}
                                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-400 transition hover:text-neutral-900 disabled:opacity-40"
                                  title="复制为新草稿"
                                >
                                  <Copy size={11} /> 复制
                                </button>
                                <button
                                  onClick={() => setConfirmDeleteId(draft.id)}
                                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-400 transition hover:text-[#9F2F2D]"
                                  title="删除草稿"
                                >
                                  <Trash2 size={11} /> 删除
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-3">
              {recentRuns.length === 0 ? (
                <div className="rounded-xl border border-dashed border-neutral-300 px-4 py-8 text-center">
                  <History size={22} className="mx-auto text-neutral-300" />
                  <p className="mt-2 text-xs font-medium text-neutral-500">暂无分发记录</p>
                </div>
              ) : (
                recentRuns.map((run) => {
                  const linkedDraft = draftMap.get(run.draftId);
                  const draftTitle = linkedDraft
                    ? linkedDraft.commonTitle.trim() || '未命名草稿'
                    : '已删除草稿';
                  const meta = DISPATCH_STATUS_META[run.status];

                  return (
                    <div
                      key={run.id}
                      className="rounded-xl border border-neutral-200/70 bg-white p-3 transition hover:border-neutral-300"
                    >
                      <p
                        className={`truncate text-xs font-semibold ${
                          linkedDraft ? 'text-neutral-800' : 'italic text-neutral-400'
                        }`}
                      >
                        {draftTitle}
                      </p>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className="text-[11px] font-medium text-neutral-600">
                          {PLATFORM_LABELS[run.platform]}
                        </span>
                        <span className={`inline-flex items-center gap-1 text-[11px] ${meta.textClass}`}>
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotClass}`} />
                          {meta.label}
                        </span>
                        <span className="ml-auto text-[10px] tabular-nums text-neutral-400">
                          {formatRunTimestamp(run.updatedAt)}
                        </span>
                      </div>

                      <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-neutral-500">
                        {run.message}
                      </p>

                      {linkedDraft && (
                        <div className="mt-2 flex justify-end border-t border-neutral-100 pt-1.5">
                          <button
                            onClick={() => selectDraft(run.draftId)}
                            className="inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 text-[11px] font-medium text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900"
                          >
                            编辑该草稿 <ArrowUpRight size={11} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </>
      )}
    </aside>
  );
}