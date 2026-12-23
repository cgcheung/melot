import { useEffect } from 'react';
import { PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import AccountGroups from './components/AccountGroups';
import ContentManager from './components/ContentManager';
import CopyPanel from './components/CopyPanel';
import DispatchBar from './components/DispatchBar';
import DraftBar from './components/DraftBar';
import MediaPanel from './components/MediaPanel';
import PlatformTabs from './components/PlatformTabs';
import { isTauriRuntime } from './lib/tauri';
import { useAppStore } from './stores/appStore';

export default function App() {
  const init = useAppStore((state) => state.init);
  const error = useAppStore((state) => state.error);
  const dismissError = useAppStore((state) => state.dismissError);
  const selectedGroupId = useAppStore((state) => state.selectedGroupId);
  const rightPanelOpen = useAppStore((state) => state.rightPanelOpen);
  const setRightPanelOpen = useAppStore((state) => state.setRightPanelOpen);

  useEffect(() => {
    void init();
  }, [init]);

  return (
    <div className="flex h-screen flex-col bg-[#F7F7F5] text-[#171717]">
      <header className="relative z-10 flex h-12 shrink-0 items-center justify-between border-b border-neutral-200/80 bg-white px-5">
        <div className="flex items-center gap-2.5">
          <img src="/logo.svg" alt="Melot Logo" className="h-6 w-6 rounded-md" />
          <h1 className="text-[14px] font-semibold tracking-tight text-[#171717]">Melot</h1>
        </div>
        <button
          onClick={() => setRightPanelOpen(!rightPanelOpen)}
          className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs transition hover:bg-neutral-100 hover:text-neutral-900 ${
            rightPanelOpen ? 'text-neutral-900' : 'text-neutral-500'
          }`}
          title={rightPanelOpen ? '收起内容管理面板' : '展开内容管理面板'}
        >
          {rightPanelOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
          内容管理
        </button>
      </header>

      {!isTauriRuntime() && (
        <div className="border-b border-neutral-200/80 bg-[#FAFAF9] px-5 py-1.5 text-xs text-neutral-500">
          当前为浏览器预览模式，请在桌面客户端中使用完整功能。
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between border-b border-[#B42318]/15 bg-[#B42318]/[0.04] px-5 py-2 text-xs text-[#9F2F2D]">
          <span className="min-w-0 truncate">{error}</span>
          <button
            onClick={dismissError}
            className="ml-3 rounded p-0.5 hover:bg-[#B42318]/10"
            title="关闭"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="relative isolate z-0 flex min-h-0 flex-1 overflow-hidden">
        <AccountGroups />
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-[780px]">
            {selectedGroupId ? (
              <div className="divide-y divide-neutral-100 rounded-xl border border-neutral-200/80 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
                <DraftBar />
                <MediaPanel />
                <CopyPanel />
                <PlatformTabs />
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-neutral-300 bg-white/60 p-10 text-center">
                <p className="text-sm text-neutral-500">请先在左侧创建或选择一个账号组</p>
                <p className="mt-1 text-xs text-neutral-400">不同账号组的登录状态相互独立</p>
              </div>
            )}
          </div>
        </main>
        <ContentManager />
      </div>

      <DispatchBar />
    </div>
  );
}