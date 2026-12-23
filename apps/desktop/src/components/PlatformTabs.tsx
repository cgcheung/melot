import { useState, type KeyboardEvent } from 'react';
import { RotateCcw, X } from 'lucide-react';
import {
  limitPlatformTags,
  recommendInstrumentalQuery,
  resolvePlatformContent,
  validateScheduleTime,
  type Draft,
  type MusicMode,
  type PlatformId,
  type PlatformTagLimitResult,
  type PublishMode,
  type ResolvedPlatformContent,
} from '@melot/shared';
import { editorToDraftView, useAppStore } from '../stores/appStore';
import { PLATFORM_LABELS } from './AccountGroups';
import { pickCoverImage } from '../lib/tauri';

type Tab = 'preview' | PlatformId;

/** 格式化最终填充预览中的发布模式/定时时间。 */
function scheduleLabel(mode: PublishMode, scheduledAt: string | null): string {
  if (mode !== 'scheduled') return '立即发布';
  if (!scheduledAt) return '定时（未设置时间）';
  const validation = validateScheduleTime(scheduledAt);
  return validation.ok ? `定时 ${validation.datetime}` : `定时 ${scheduledAt}（时间非法）`;
}

/** 计算指定平台当前实际生效的话题源与上限截断信息（与 resolvePlatformContent 保持一致）。 */
function getPlatformTagStats(
  draft: Draft,
  platform: PlatformId,
): PlatformTagLimitResult & { usingOverride: boolean } {
  const overrideTags = draft.platformOverrides[platform]?.tags;
  if (overrideTags && overrideTags.length > 0) {
    const overrideStats = limitPlatformTags(platform, overrideTags);
    if (overrideStats.totalCount > 0) {
      return { ...overrideStats, usingOverride: true };
    }
  }
  return { ...limitPlatformTags(platform, draft.commonTags), usingOverride: false };
}

/** 格式化最终填充预览中的图文配乐说明。 */
function musicPreviewLabel(platform: PlatformId, resolved: ResolvedPlatformContent): string | null {
  if (resolved.contentType !== 'image_text') return null;
  if (platform === 'xiaohongshu') {
    return '网页端暂不支持完整音乐库（可暂存离开后在手机 App 草稿箱补配乐）';
  }
  if (resolved.musicMode === 'none') return '不配乐';
  const custom = resolved.musicMode === 'custom' ? (resolved.musicQuery ?? '').trim() : '';
  if (custom.length > 0) return `指定搜索「${custom}」`;
  const rec = recommendInstrumentalQuery({
    title: resolved.title,
    body: resolved.body,
    tags: resolved.tags,
  });
  return `智能匹配（${rec.style}）· 自动搜索「${rec.query}」`;
}

function hasOverride(override: {
  title?: string;
  body?: string;
  tags?: string[];
  coverPath?: string;
  publishMode?: PublishMode;
  scheduledAt?: string | null;
  musicMode?: MusicMode;
  musicQuery?: string | null;
  originalDeclaration?: boolean;
} | undefined): boolean {
  if (!override) return false;
  return Boolean(
    override.title?.trim() ||
      override.body?.trim() ||
      (override.tags && override.tags.length > 0) ||
      override.coverPath ||
      override.publishMode ||
      override.scheduledAt ||
      override.musicMode ||
      override.musicQuery?.trim() ||
      override.originalDeclaration !== undefined,
  );
}

export default function PlatformTabs() {
  const groups = useAppStore((state) => state.groups);
  const selectedGroupId = useAppStore((state) => state.selectedGroupId);
  const editor = useAppStore((state) => state.editor);
  const setOverride = useAppStore((state) => state.setOverride);
  const clearOverride = useAppStore((state) => state.clearOverride);
  const [tab, setTab] = useState<Tab>('preview');
  const [overrideTagInput, setOverrideTagInput] = useState('');

  const group = groups.find((item) => item.id === selectedGroupId);
  if (!editor || !group) return null;

  const enabled = group.enabledPlatforms;
  const activeTab: Tab = tab !== 'preview' && !enabled.includes(tab) ? 'preview' : tab;
  const draftView = editorToDraftView(editor);

  const resolvedSummary = (platform: PlatformId) => {
    const resolved = resolvePlatformContent(draftView, platform);
    const tagStats = getPlatformTagStats(draftView, platform);
    const musicLabel = musicPreviewLabel(platform, resolved);
    return (
      <div className="rounded-lg border border-neutral-200/60 bg-[#FAFAF9] p-4 text-xs">
        <div className="flex items-center justify-between gap-2">
          <p className="font-semibold text-neutral-800">{PLATFORM_LABELS[platform]}预览</p>
          <span className="text-[11px] tabular-nums text-neutral-500">
            {PLATFORM_LABELS[platform]}：{resolved.tags.length} / {tagStats.limit}
          </span>
        </div>
        <div className="mt-1.5 space-y-1 text-neutral-600">
          <p>标题：{resolved.title || '（空）'}</p>
          <p className="line-clamp-2">正文：{resolved.body || '（空）'}</p>
          <p>话题：{resolved.tags.length > 0 ? resolved.tags.map((tag) => `#${tag}`).join(' ') : '（无）'}</p>
          {tagStats.truncatedCount > 0 && (
            <p className="text-[11px] text-neutral-500">
              超出上限，发送时自动取前 {tagStats.limit} 个
            </p>
          )}
          <p className="tabular-nums">
            素材：{resolved.mediaFiles.length} 个（{resolved.contentType === 'video' ? '视频' : '图文'}）
            {resolved.coverPath ? ' · 含自定义封面' : ''}
          </p>
          <p>发布：{scheduleLabel(resolved.publishMode, resolved.scheduledAt)}</p>
          <p>原创声明：{resolved.originalDeclaration ? '已开启' : '未开启'}</p>
          {musicLabel && <p>配乐：{musicLabel}</p>}
        </div>
      </div>
    );
  };

  const submitOverrideTag = (platform: PlatformId) => {
    const normalized = overrideTagInput.trim().replace(/^#+/, '').trim();
    if (!normalized) return;
    const current = editor.platformOverrides[platform]?.tags ?? [];
    if (!current.includes(normalized)) {
      setOverride(platform, { tags: [...current, normalized] });
    }
    setOverrideTagInput('');
  };

  const onOverrideTagKeyDown = (event: KeyboardEvent<HTMLInputElement>, platform: PlatformId) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitOverrideTag(platform);
    }
  };

  return (
    <section className="px-6 py-5">
      <div className="flex flex-wrap items-center gap-4 border-b border-neutral-100">
        <button
          onClick={() => setTab('preview')}
          className={`-mb-px border-b-[1.5px] px-1 pb-2.5 text-xs transition ${
            activeTab === 'preview'
              ? 'border-neutral-900 font-medium text-neutral-900'
              : 'border-transparent text-neutral-500 hover:text-neutral-800'
          }`}
        >
          通用预览
        </button>
        {enabled.map((platform) => {
          const stats = getPlatformTagStats(draftView, platform);
          const overridden = hasOverride(editor.platformOverrides[platform]);
          return (
            <button
              key={platform}
              onClick={() => setTab(platform)}
              className={`-mb-px border-b-[1.5px] px-1 pb-2.5 text-xs transition ${
                activeTab === platform
                  ? 'border-neutral-900 font-medium text-neutral-900'
                  : 'border-transparent text-neutral-500 hover:text-neutral-800'
              }`}
            >
              {PLATFORM_LABELS[platform]}
              <span className="ml-1.5 text-[10px] tabular-nums text-neutral-400">
                {stats.tags.length}/{stats.limit}
              </span>
              {overridden && <span className="ml-1 text-[10px] text-neutral-400">· 已微调</span>}
            </button>
          );
        })}
      </div>

      {activeTab === 'preview' ? (
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {enabled.map((platform) => (
            <div key={platform}>{resolvedSummary(platform)}</div>
          ))}
        </div>
      ) : (
        <div className="mt-4">
          <div className="flex items-center justify-end">
            <button
              onClick={() => clearOverride(activeTab)}
              className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900"
            >
              <RotateCcw size={12} /> 恢复通用
            </button>
          </div>

          <div className="mt-3 space-y-3">
            <div>
              <label className="text-xs font-medium text-neutral-500">标题</label>
              <input
                value={editor.platformOverrides[activeTab]?.title ?? ''}
                onChange={(event) => setOverride(activeTab, { title: event.target.value })}
                placeholder="留空沿用通用文案"
                maxLength={64}
                className="mt-1 w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3.5 py-2.5 text-[14px] font-medium text-neutral-900 outline-none transition placeholder:font-normal placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-neutral-500">正文</label>
              <textarea
                value={editor.platformOverrides[activeTab]?.body ?? ''}
                onChange={(event) => setOverride(activeTab, { body: event.target.value })}
                placeholder="留空沿用通用文案"
                rows={3}
                className="mt-1 w-full resize-y rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-neutral-900 outline-none transition placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
              />
            </div>
            {(() => {
              const activeTagStats = getPlatformTagStats(draftView, activeTab);
              const overrideTags = editor.platformOverrides[activeTab]?.tags ?? [];
              return (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-xs font-medium text-neutral-500">话题</label>
                    <span className="text-[11px] tabular-nums text-neutral-500">
                      {PLATFORM_LABELS[activeTab]}：{activeTagStats.tags.length} / {activeTagStats.limit}
                      {activeTagStats.truncatedCount > 0
                        ? `（源 ${activeTagStats.totalCount} 个）`
                        : ''}
                    </span>
                  </div>
                  <div className="mt-1 flex gap-2">
                    <input
                      value={overrideTagInput}
                      onChange={(event) => setOverrideTagInput(event.target.value)}
                      onKeyDown={(event) => onOverrideTagKeyDown(event, activeTab)}
                      placeholder="输入话题回车添加，留空沿用通用话题"
                      className="flex-1 rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3 py-2 text-sm text-neutral-900 outline-none transition placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
                    />
                    <button
                      onClick={() => submitOverrideTag(activeTab)}
                      className="rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-medium text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
                    >
                      添加
                    </button>
                  </div>
                  {activeTagStats.truncatedCount > 0 && (
                    <p className="mt-2 text-[11px] text-neutral-500">
                      超出上限，发送时自动取前 {activeTagStats.limit} 个
                    </p>
                  )}
                  {overrideTags.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {overrideTags.map((tag, index) => {
                        const truncated = index >= activeTagStats.limit;
                        return (
                          <span
                            key={`${tag}-${index}`}
                            className={`flex items-center gap-1 rounded-md bg-neutral-100 px-2.5 py-1 text-[12px] ${
                              truncated ? 'text-neutral-400 line-through' : 'text-neutral-700'
                            }`}
                            title={truncated ? '超出平台上限，发送时将自动忽略' : undefined}
                          >
                            #{tag}
                            <button
                              onClick={() => {
                                const tags = overrideTags.filter((_, i) => i !== index);
                                setOverride(activeTab, { tags });
                              }}
                              className="rounded p-0.5 text-neutral-400 hover:bg-neutral-200 hover:text-neutral-700"
                              title="移除话题"
                            >
                              <X size={11} />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium text-neutral-500">封面</label>
              <button
                onClick={async () => {
                  const path = await pickCoverImage();
                  if (path) setOverride(activeTab, { coverPath: path });
                }}
                className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
              >
                选择封面
              </button>
              {editor.platformOverrides[activeTab]?.coverPath && (
                <button
                  onClick={() => setOverride(activeTab, { coverPath: '' })}
                  className="text-xs text-neutral-400 transition hover:text-neutral-900"
                >
                  恢复通用
                </button>
              )}
            </div>

            <div className="mt-4 divide-y divide-neutral-100 border-t border-neutral-100">
              <div className="flex gap-4 py-3.5">
                <label className="w-20 shrink-0 pt-1.5 text-[12px] text-neutral-500">发布时间</label>
                <div className="min-w-0 flex-1">
                  <select
                    value={editor.platformOverrides[activeTab]?.publishMode ?? ''}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value === '') {
                        setOverride(activeTab, { publishMode: undefined, scheduledAt: undefined });
                      } else {
                        setOverride(activeTab, { publishMode: value as PublishMode });
                      }
                    }}
                    className="w-full rounded-lg border border-neutral-200/70 bg-white px-3 py-2 text-[13px] text-neutral-800 outline-none transition focus:border-neutral-900/50"
                  >
                    <option value="">跟随通用设置</option>
                    <option value="immediate">立即发布</option>
                    <option value="scheduled">定时发布</option>
                  </select>
                  {editor.platformOverrides[activeTab]?.publishMode === 'scheduled' && (
                    <input
                      type="datetime-local"
                      value={editor.platformOverrides[activeTab]?.scheduledAt ?? ''}
                      onChange={(event) =>
                        setOverride(activeTab, { scheduledAt: event.target.value || null })
                      }
                      className="mt-2 w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3 py-1.5 text-[13px] tabular-nums text-neutral-900 outline-none transition focus:border-neutral-900/50 focus:bg-white focus:outline-none"
                    />
                  )}
                </div>
              </div>

              <div className="flex gap-4 py-3.5">
                <label className="w-20 shrink-0 pt-1.5 text-[12px] text-neutral-500">原创声明</label>
                <div className="min-w-0 flex-1">
                  <select
                    value={
                      editor.platformOverrides[activeTab]?.originalDeclaration === undefined
                        ? ''
                        : editor.platformOverrides[activeTab]?.originalDeclaration
                          ? 'on'
                          : 'off'
                    }
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value === '') {
                        setOverride(activeTab, { originalDeclaration: undefined });
                      } else {
                        setOverride(activeTab, { originalDeclaration: value === 'on' });
                      }
                    }}
                    className="w-full rounded-lg border border-neutral-200/70 bg-white px-3 py-2 text-[13px] text-neutral-800 outline-none transition focus:border-neutral-900/50"
                  >
                    <option value="">跟随通用（{editor.originalDeclaration ? '开启' : '关闭'}）</option>
                    <option value="on">开启</option>
                    <option value="off">关闭</option>
                  </select>
                  {editor.platformOverrides[activeTab]?.originalDeclaration !== undefined && (
                    <button
                      onClick={() => setOverride(activeTab, { originalDeclaration: undefined })}
                      className="mt-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-neutral-400 transition hover:bg-neutral-100 hover:text-neutral-900"
                      title="恢复为跟随通用设置"
                    >
                      <RotateCcw size={11} /> 跟随通用
                    </button>
                  )}
                </div>
              </div>

              {editor.contentType === 'image_text' && activeTab === 'douyin' && (
                <div className="flex gap-4 py-3.5">
                  <label className="w-20 shrink-0 pt-1.5 text-[12px] text-neutral-500">抖音配乐</label>
                  <div className="min-w-0 flex-1">
                    <select
                      value={editor.platformOverrides.douyin?.musicMode ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (value === '') {
                          setOverride('douyin', { musicMode: undefined, musicQuery: undefined });
                        } else {
                          setOverride('douyin', { musicMode: value as MusicMode });
                        }
                      }}
                      className="w-full rounded-lg border border-neutral-200/70 bg-white px-3 py-2 text-[13px] text-neutral-800 outline-none transition focus:border-neutral-900/50"
                    >
                      <option value="">跟随通用设置</option>
                      <option value="auto_instrumental">智能纯音乐</option>
                      <option value="custom">指定关键词</option>
                      <option value="none">不配乐</option>
                    </select>
                    {editor.platformOverrides.douyin?.musicMode === 'custom' && (
                      <input
                        value={editor.platformOverrides.douyin?.musicQuery ?? ''}
                        onChange={(event) =>
                          setOverride('douyin', { musicQuery: event.target.value || null })
                        }
                        placeholder="如：极简 钢琴 纯音乐 / 治愈 吉他 纯音乐"
                        className="mt-2 w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3 py-2 text-[13px] text-neutral-900 outline-none transition placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
            {editor.contentType === 'image_text' && activeTab === 'xiaohongshu' && (
              <p className="text-[11px] text-neutral-400">
                小红书配乐请在 App 草稿箱补充
              </p>
            )}
          </div>

          <div className="mt-4">{resolvedSummary(activeTab)}</div>
        </div>
      )}
    </section>
  );
}