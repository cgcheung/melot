import { FilePlus2, Save } from 'lucide-react';
import { useAppStore } from '../stores/appStore';

export default function DraftBar() {
  const editor = useAppStore((state) => state.editor);
  const dirty = useAppStore((state) => state.dirty);
  const saving = useAppStore((state) => state.saving);
  const newDraft = useAppStore((state) => state.newDraft);
  const saveDraft = useAppStore((state) => state.saveDraft);

  if (!editor) return null;

  const isNew = editor.id === null;
  const titleSummary = editor.commonTitle.trim() || (isNew ? '未命名新草稿' : '未命名草稿');

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span className="min-w-0 truncate text-[14px] font-semibold text-neutral-900" title={titleSummary}>
          {titleSummary}
        </span>
        {dirty || isNew ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-600">
            <span className="h-1.5 w-1.5 rounded-full bg-[#A16207]" /> 未保存
          </span>
        ) : (
          <span className="shrink-0 text-[11px] text-neutral-400">已保存</span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          onClick={newDraft}
          className="flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs text-neutral-500 transition hover:bg-neutral-100 hover:text-neutral-900"
        >
          <FilePlus2 size={14} /> 新建草稿
        </button>
        <button
          onClick={() => void saveDraft()}
          disabled={saving}
          className={`flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.98] disabled:opacity-50 ${
            dirty
              ? 'bg-[#171717] text-white hover:bg-[#2E2E2E]'
              : 'border border-neutral-200 text-neutral-600 hover:bg-neutral-50 hover:text-neutral-900'
          }`}
        >
          <Save size={14} /> {saving ? '保存中…' : '保存草稿'}
        </button>
      </div>
    </div>
  );
}