import { useState, type KeyboardEvent } from 'react';
import { Hash, Plus, X } from 'lucide-react';
import {
  limitPlatformTags,
  PLATFORM_TAG_LIMITS,
  recommendInstrumentalQuery,
  toDatetimeLocalValue,
  validateScheduleTime,
} from '@melot/shared';
import { useAppStore } from '../stores/appStore';

export default function CopyPanel() {
  const editor = useAppStore((state) => state.editor);
  const patchEditor = useAppStore((state) => state.patchEditor);
  const addTag = useAppStore((state) => state.addTag);
  const removeTag = useAppStore((state) => state.removeTag);
  const [tagInput, setTagInput] = useState('');

  if (!editor) return null;

  const submitTag = () => {
    if (tagInput.trim()) {
      addTag(tagInput);
      setTagInput('');
    }
  };

  const onTagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      submitTag();
    }
  };

  const applyPreset = (date: Date) => patchEditor({ scheduledAt: toDatetimeLocalValue(date) });
  const presetInTwoHours = () => applyPreset(new Date(Date.now() + 2 * 60 * 60 * 1000));
  const presetTomorrowMorning = () => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    date.setHours(9, 0, 0, 0);
    applyPreset(date);
  };
  const presetTomorrowEvening = () => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    date.setHours(19, 30, 0, 0);
    applyPreset(date);
  };

  const scheduleValidation =
    editor.publishMode === 'scheduled' && editor.scheduledAt
      ? validateScheduleTime(editor.scheduledAt)
      : null;
  const commonTagCount = limitPlatformTags('xiaohongshu', editor.commonTags).totalCount;
  const musicRecommendation = recommendInstrumentalQuery({
    title: editor.commonTitle,
    body: editor.commonBody,
    tags: editor.commonTags,
  });

  return (
    <section className="px-6 py-5">
      <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500">通用文案</h3>

      <div className="mt-3">
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-neutral-500">标题</label>
          <span className="text-[11px] tabular-nums text-neutral-400">{editor.commonTitle.length} 字</span>
        </div>
        <input
          value={editor.commonTitle}
          onChange={(event) => patchEditor({ commonTitle: event.target.value })}
          placeholder="输入标题"
          maxLength={64}
          className="mt-1 w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3.5 py-2.5 text-[14px] font-medium text-neutral-900 outline-none transition placeholder:font-normal placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
        />
      </div>

      <div className="mt-3">
        <div className="flex items-center justify-between">
          <label className="text-xs font-medium text-neutral-500">正文</label>
          <span className="text-[11px] tabular-nums text-neutral-400">{editor.commonBody.length} 字</span>
        </div>
        <textarea
          value={editor.commonBody}
          onChange={(event) => patchEditor({ commonBody: event.target.value })}
          placeholder="输入正文"
          rows={5}
          className="mt-1 w-full resize-y rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-neutral-900 outline-none transition placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
        />
      </div>

      <div className="mt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs font-medium text-neutral-500">
            话题标签（<span className="tabular-nums">{commonTagCount}</span> 个）
          </label>
          <span className="text-[11px] tabular-nums text-neutral-400">
            小红书 ≤ {PLATFORM_TAG_LIMITS.xiaohongshu} · 抖音 ≤ {PLATFORM_TAG_LIMITS.douyin}
          </span>
        </div>
        <div className="mt-1 flex gap-2">
          <div className="relative flex-1">
            <Hash size={14} className="absolute left-2.5 top-2.5 text-neutral-400" />
            <input
              value={tagInput}
              onChange={(event) => setTagInput(event.target.value)}
              onKeyDown={onTagKeyDown}
              placeholder="输入话题，回车添加"
              className="w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 py-2 pl-8 pr-3 text-sm text-neutral-900 outline-none transition placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            onClick={submitTag}
            className="flex items-center gap-1 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs font-medium text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
          >
            <Plus size={14} /> 添加
          </button>
        </div>
        {commonTagCount > PLATFORM_TAG_LIMITS.douyin && (
          <p className="mt-2 text-[11px] text-neutral-500">
            当前 {commonTagCount} 个话题：抖音将自动取前 {PLATFORM_TAG_LIMITS.douyin}{' '}
            个，可在下方按平台微调
          </p>
        )}
        {editor.commonTags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {editor.commonTags.map((tag, index) => (
              <span
                key={`${tag}-${index}`}
                className="flex items-center gap-1 rounded-md bg-neutral-100 px-2.5 py-1 text-[12px] text-neutral-700"
              >
                #{tag}
                <button
                  onClick={() => removeTag(index)}
                  className="rounded p-0.5 text-neutral-400 hover:bg-neutral-200 hover:text-neutral-700"
                  title="移除话题"
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-5 divide-y divide-neutral-100 border-t border-neutral-100">
        {editor.contentType === 'image_text' && (
          <div className="flex gap-4 py-3.5">
            <span className="w-20 shrink-0 pt-0.5 text-[12px] text-neutral-500">配乐</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-1.5 text-[13px] text-neutral-700">
                  <input
                    type="radio"
                    name="common-music-mode"
                    checked={editor.musicMode === 'auto_instrumental'}
                    onChange={() => patchEditor({ musicMode: 'auto_instrumental' })}
                    className="accent-neutral-900"
                  />
                  智能纯音乐
                </label>
                <label className="flex items-center gap-1.5 text-[13px] text-neutral-700">
                  <input
                    type="radio"
                    name="common-music-mode"
                    checked={editor.musicMode === 'custom'}
                    onChange={() => patchEditor({ musicMode: 'custom' })}
                    className="accent-neutral-900"
                  />
                  指定关键词
                </label>
                <label className="flex items-center gap-1.5 text-[13px] text-neutral-700">
                  <input
                    type="radio"
                    name="common-music-mode"
                    checked={editor.musicMode === 'none'}
                    onChange={() => patchEditor({ musicMode: 'none' })}
                    className="accent-neutral-900"
                  />
                  不配乐
                </label>
              </div>
              {editor.musicMode === 'auto_instrumental' && (
                <p className="mt-1.5 text-[11px] text-neutral-500">
                  {musicRecommendation.style} · 抖音将搜索「{musicRecommendation.query}」
                </p>
              )}
              {editor.musicMode === 'custom' && (
                <input
                  value={editor.musicQuery ?? ''}
                  onChange={(event) => patchEditor({ musicQuery: event.target.value || null })}
                  placeholder="如：极简 钢琴 纯音乐 / 治愈 吉他 纯音乐"
                  className="mt-2 w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3 py-2 text-[13px] text-neutral-900 outline-none transition placeholder:text-neutral-400 focus:border-neutral-900/50 focus:bg-white focus:outline-none"
                />
              )}
            </div>
          </div>
        )}

        <div className="flex gap-4 py-3.5">
          <span className="w-20 shrink-0 pt-0.5 text-[12px] text-neutral-500">原创声明</span>
          <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
            <input
              type="checkbox"
              checked={editor.originalDeclaration}
              onChange={(event) => patchEditor({ originalDeclaration: event.target.checked })}
              className="mt-0.5 accent-neutral-900"
            />
            <span className="text-[12px] leading-relaxed text-neutral-600">
              开启后将自动在支持的平台勾选原创声明
            </span>
          </label>
        </div>

        <div className="flex gap-4 py-3.5">
          <span className="w-20 shrink-0 pt-0.5 text-[12px] text-neutral-500">发布时间</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-1.5 text-[13px] text-neutral-700">
                <input
                  type="radio"
                  name="common-publish-mode"
                  checked={editor.publishMode === 'immediate'}
                  onChange={() => patchEditor({ publishMode: 'immediate' })}
                  className="accent-neutral-900"
                />
                立即发布
              </label>
              <label className="flex items-center gap-1.5 text-[13px] text-neutral-700">
                <input
                  type="radio"
                  name="common-publish-mode"
                  checked={editor.publishMode === 'scheduled'}
                  onChange={() => patchEditor({ publishMode: 'scheduled' })}
                  className="accent-neutral-900"
                />
                定时发布
              </label>
            </div>
            {editor.publishMode === 'scheduled' && (
              <div className="mt-2.5">
                <input
                  type="datetime-local"
                  value={editor.scheduledAt ?? ''}
                  onChange={(event) => patchEditor({ scheduledAt: event.target.value || null })}
                  className="w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-3 py-1.5 text-[13px] tabular-nums text-neutral-900 outline-none transition focus:border-neutral-900/50 focus:bg-white focus:outline-none"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button
                    onClick={presetInTwoHours}
                    className="rounded-md bg-neutral-100/70 px-2.5 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-200/70 hover:text-neutral-900"
                  >
                    2小时后
                  </button>
                  <button
                    onClick={presetTomorrowMorning}
                    className="rounded-md bg-neutral-100/70 px-2.5 py-1 text-[11px] tabular-nums text-neutral-600 transition hover:bg-neutral-200/70 hover:text-neutral-900"
                  >
                    明早 09:00
                  </button>
                  <button
                    onClick={presetTomorrowEvening}
                    className="rounded-md bg-neutral-100/70 px-2.5 py-1 text-[11px] tabular-nums text-neutral-600 transition hover:bg-neutral-200/70 hover:text-neutral-900"
                  >
                    明晚 19:30
                  </button>
                </div>
                {scheduleValidation ? (
                  scheduleValidation.ok ? (
                    <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] tabular-nums text-neutral-600">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#2F6B48]" />
                      定时：{scheduleValidation.datetime}
                    </p>
                  ) : (
                    <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-[#9F2F2D]">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#B42318]" />
                      {scheduleValidation.error}
                    </p>
                  )
                ) : (
                  <p className="mt-2 text-[11px] text-neutral-400">请选择发布时间</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}