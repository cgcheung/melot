import { create } from 'zustand';
import {
  resolvePlatformContent,
  type AccountGroup,
  type ContentType,
  type DispatchRun,
  type Draft,
  type LoginStatus,
  type MusicMode,
  type PlatformId,
  type PlatformOverride,
  type PlatformOverrides,
  type PublishMode,
  type SaveDraftInput,
} from '@melot/shared';
import * as api from '../lib/tauri';
import { isTauriRuntime } from '../lib/tauri';
import { formatManualClipboardText } from '../lib/manualPublish';

export type LoginBadge = LoginStatus | 'checking' | 'error';

export type RightPanelTab = 'drafts' | 'runs';

/** 发布模式：manual=手动发布安全模式（默认，不 CDP 填充）；auto_fill=现有自动填充（需风险确认）。 */
export type DispatchMode = 'manual' | 'auto_fill';

export const DISPATCH_MODE_STORAGE_KEY = 'melot.dispatchMode';

function resolveLocalStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadDispatchMode(): DispatchMode {
  try {
    return resolveLocalStorage()?.getItem(DISPATCH_MODE_STORAGE_KEY) === 'auto_fill'
      ? 'auto_fill'
      : 'manual';
  } catch {
    return 'manual';
  }
}

function persistDispatchMode(mode: DispatchMode): void {
  try {
    resolveLocalStorage()?.setItem(DISPATCH_MODE_STORAGE_KEY, mode);
  } catch {
    // 本地存储不可用时仅在当前会话生效
  }
}

export interface LoginState {
  status: LoginBadge;
  message: string;
}

/** 草稿编辑态（未保存的工作副本）。 */
export interface EditorState {
  id: string | null;
  groupId: string;
  contentType: ContentType;
  mediaFiles: string[];
  coverPath: string | null;
  commonTitle: string;
  commonBody: string;
  commonTags: string[];
  platformOverrides: PlatformOverrides;
  publishMode: PublishMode;
  scheduledAt: string | null;
  musicMode: MusicMode;
  musicQuery: string | null;
  originalDeclaration: boolean;
}

export const loginKey = (groupId: string, platform: PlatformId): string =>
  `${groupId}:${platform}`;

export function emptyEditor(groupId: string): EditorState {
  return {
    id: null,
    groupId,
    contentType: 'image_text',
    mediaFiles: [],
    coverPath: null,
    commonTitle: '',
    commonBody: '',
    commonTags: [],
    platformOverrides: {},
    publishMode: 'immediate',
    scheduledAt: null,
    musicMode: 'auto_instrumental',
    musicQuery: null,
    originalDeclaration: false,
  };
}

export function draftToEditor(draft: Draft): EditorState {
  return {
    id: draft.id,
    groupId: draft.groupId,
    contentType: draft.contentType,
    mediaFiles: [...draft.mediaFiles],
    coverPath: draft.coverPath,
    commonTitle: draft.commonTitle,
    commonBody: draft.commonBody,
    commonTags: [...draft.commonTags],
    platformOverrides: structuredClone(draft.platformOverrides),
    publishMode: draft.publishMode,
    scheduledAt: draft.scheduledAt,
    musicMode: draft.musicMode ?? 'auto_instrumental',
    musicQuery: draft.musicQuery ?? null,
    originalDeclaration: draft.originalDeclaration ?? false,
  };
}

export function editorToInput(editor: EditorState): SaveDraftInput {
  return {
    id: editor.id ?? undefined,
    groupId: editor.groupId,
    contentType: editor.contentType,
    mediaFiles: [...editor.mediaFiles],
    coverPath: editor.coverPath,
    commonTitle: editor.commonTitle,
    commonBody: editor.commonBody,
    commonTags: [...editor.commonTags],
    platformOverrides: structuredClone(editor.platformOverrides),
    publishMode: editor.publishMode,
    scheduledAt: editor.scheduledAt,
    musicMode: editor.musicMode,
    musicQuery: editor.musicQuery,
    originalDeclaration: editor.originalDeclaration,
  };
}

/** 由编辑态构造 Draft 视图，供 resolvePlatformContent 实时预览。 */
export function editorToDraftView(editor: EditorState): Draft {
  const now = new Date().toISOString();
  return {
    id: editor.id ?? 'preview',
    groupId: editor.groupId,
    contentType: editor.contentType,
    mediaFiles: [...editor.mediaFiles],
    coverPath: editor.coverPath,
    commonTitle: editor.commonTitle,
    commonBody: editor.commonBody,
    commonTags: [...editor.commonTags],
    platformOverrides: structuredClone(editor.platformOverrides),
    publishMode: editor.publishMode,
    scheduledAt: editor.scheduledAt,
    musicMode: editor.musicMode,
    musicQuery: editor.musicQuery,
    originalDeclaration: editor.originalDeclaration,
    createdAt: now,
    updatedAt: now,
  };
}

export interface CheckLoginOptions {
  /** 静默检测（默认 true）：后台无头检测，不弹出 Chrome 窗口。 */
  silent?: boolean;
  /** 手动点击检测：失败时允许温和提示全局错误；自动检测失败仅降级为 unknown。 */
  manual?: boolean;
}

export interface AppStore {
  groups: AccountGroup[];
  selectedGroupId: string | null;
  loginStates: Record<string, LoginState>;
  /** 每个 `${groupId}:${platform}` 当前是否正在检测中（防并发去重）。 */
  checkingLogins: Record<string, boolean>;
  drafts: Draft[];
  editor: EditorState | null;
  dirty: boolean;
  saving: boolean;
  dispatchTargets: PlatformId[];
  dispatchMode: DispatchMode;
  riskConfirmOpen: boolean;
  dispatching: boolean;
  lastRuns: DispatchRun[];
  recentRuns: DispatchRun[];
  rightPanelOpen: boolean;
  rightPanelTab: RightPanelTab;
  error: string | null;

  init: () => Promise<void>;
  bootstrap: () => Promise<void>;
  loadGroups: () => Promise<void>;
  selectGroup: (id: string) => Promise<void>;
  createGroup: (name: string, platforms: PlatformId[]) => Promise<boolean>;
  renameGroup: (id: string, name: string) => Promise<boolean>;
  setGroupPlatforms: (id: string, platforms: PlatformId[]) => Promise<void>;
  toggleGroupPlatform: (id: string, platform: PlatformId) => Promise<void>;
  deleteGroup: (id: string) => Promise<void>;
  openLogin: (platform: PlatformId) => Promise<void>;
  checkLogin: (
    groupId: string,
    platform: PlatformId,
    options?: CheckLoginOptions,
  ) => Promise<void>;
  checkGroupLogins: (groupId: string, options?: { force?: boolean }) => Promise<void>;
  checkStatus: (platform: PlatformId) => Promise<void>;
  loadDrafts: () => Promise<void>;
  newDraft: () => void;
  selectDraft: (id: string) => void;
  patchEditor: (patch: Partial<EditorState>) => void;
  setContentType: (contentType: ContentType) => void;
  addImages: (paths: string[]) => void;
  setVideo: (path: string) => void;
  removeMedia: (index: number) => void;
  moveMedia: (from: number, to: number) => void;
  nudgeMedia: (index: number, delta: -1 | 1) => void;
  setCover: (path: string | null) => void;
  addTag: (tag: string) => void;
  removeTag: (index: number) => void;
  setOverride: (platform: PlatformId, patch: PlatformOverride) => void;
  clearOverride: (platform: PlatformId) => void;
  saveDraft: () => Promise<Draft | null>;
  deleteDraft: (id: string) => Promise<void>;
  duplicateDraft: (id: string) => Promise<Draft | null>;
  toggleTarget: (platform: PlatformId) => void;
  setDispatchMode: (mode: DispatchMode) => void;
  prepareAll: () => Promise<void>;
  confirmAutoFillRisk: () => Promise<void>;
  cancelAutoFillRisk: () => void;
  loadRecentRuns: () => Promise<void>;
  setRightPanelOpen: (open: boolean) => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  dismissError: () => void;
}

export const initialData = {
  groups: [] as AccountGroup[],
  selectedGroupId: null as string | null,
  loginStates: {} as Record<string, LoginState>,
  checkingLogins: {} as Record<string, boolean>,
  drafts: [] as Draft[],
  editor: null as EditorState | null,
  dirty: false,
  saving: false,
  dispatchTargets: [] as PlatformId[],
  dispatchMode: loadDispatchMode(),
  riskConfirmOpen: false,
  dispatching: false,
  lastRuns: [] as DispatchRun[],
  recentRuns: [] as DispatchRun[],
  rightPanelOpen: true,
  rightPanelTab: 'drafts' as RightPanelTab,
  error: null as string | null,
};

const fail = (set: (partial: Partial<AppStore>) => void, cause: unknown): void => {
  set({ error: cause instanceof Error ? cause.message : String(cause) });
};

/**
 * 是否允许发起登录态 IPC：Tauri 运行时，或 Node 单元测试等可测注入环境（无 window）。
 * 纯浏览器 Vite 预览（有 window 但无 __TAURI_INTERNALS__）直接跳过，避免 IPC 崩溃。
 */
const canRunLoginChecks = (): boolean => isTauriRuntime() || typeof window === 'undefined';

export const useAppStore = create<AppStore>()((set, get) => {
  /** 账号组级别 in-flight 去重：并发调用 / React 重复挂载只跑一轮顺序检测。 */
  const groupCheckRuns = new Map<string, Promise<void>>();
  /** 单平台 in-flight 句柄：手动点击检测可等待自动检测结束再重试。 */
  const platformCheckRuns = new Map<string, Promise<void>>();
  const buildFailedRun = (draft: Draft, platform: PlatformId, cause: unknown): DispatchRun => {
    const now = new Date().toISOString();
    return {
      id: `local-${platform}-${now}`,
      draftId: draft.id,
      groupId: draft.groupId,
      platform,
      status: 'failed',
      message: cause instanceof Error ? cause.message : String(cause),
      createdAt: now,
      updatedAt: now,
    };
  };

  /** 准备发布链路（自动填充模式）：自动保存草稿后按勾选平台依次 CDP 填充，止步于发布前确认页。 */
  const runPrepare = async (): Promise<void> => {
    const { editor, dispatchTargets } = get();
    if (!editor || dispatchTargets.length === 0 || get().dispatching) return;
    set({ dispatching: true, lastRuns: [] });
    // 点击前自动先保存当前草稿
    const draft = await get().saveDraft();
    if (!draft) {
      set({ dispatching: false });
      return;
    }
    for (const platform of dispatchTargets) {
      try {
        const run = await api.prepareDispatch(draft.id, platform);
        set({ lastRuns: [...get().lastRuns, run] });
      } catch (cause) {
        set({ lastRuns: [...get().lastRuns, buildFailedRun(draft, platform, cause)] });
      }
    }
    await get().loadRecentRuns();
    set({ dispatching: false });
  };

  /**
   * 手动发布安全模式链路：
   * 自动保存草稿 → 按勾选平台解析生效文案并写入系统剪贴板 → 揭示素材目录 →
   * 仅打开创作者发布页并记录 manual_ready。全程不调用 CDP 填充接口。
   */
  const runManualPrepare = async (): Promise<void> => {
    const { editor, dispatchTargets } = get();
    if (!editor || dispatchTargets.length === 0 || get().dispatching) return;
    set({ dispatching: true, lastRuns: [] });
    const draft = await get().saveDraft();
    if (!draft) {
      set({ dispatching: false });
      return;
    }
    for (const platform of dispatchTargets) {
      try {
        const content = resolvePlatformContent(draft, platform);
        const clipboardText = formatManualClipboardText(content);
        await api.copyTextToClipboard(clipboardText);
        const firstMedia = draft.mediaFiles[0];
        if (firstMedia) {
          await api.revealAssetInDirectory(firstMedia).catch(() => {});
        }
        const run = await api.startManualDispatch(draft.id, platform);
        set({ lastRuns: [...get().lastRuns, run] });
      } catch (cause) {
        set({ lastRuns: [...get().lastRuns, buildFailedRun(draft, platform, cause)] });
      }
    }
    await get().loadRecentRuns();
    set({ dispatching: false });
  };

  return {
    ...initialData,

    async init() {
      await get().bootstrap();
    },

    async bootstrap() {
      await get().loadGroups();
      const first = get().groups[0];
      if (!first) return;
      await get().selectGroup(first.id);
      // 首屏加载完成后后台异步静默检测默认选中组，绝不阻塞渲染
      void get().checkGroupLogins(first.id);
    },

    async loadGroups() {
      try {
        set({ groups: await api.listAccountGroups() });
      } catch (cause) {
        fail(set, cause);
      }
    },

    async selectGroup(id) {
      const group = get().groups.find((item) => item.id === id);
      if (!group) return;
      set({
        selectedGroupId: id,
        dispatchTargets: [...group.enabledPlatforms],
        lastRuns: [],
        dirty: false,
      });
      // 切换账号组后后台异步静默检测尚未有明确结果的平台，不阻塞编辑界面
      void get().checkGroupLogins(id);
      await get().loadDrafts();
      const first = get().drafts[0];
      set({ editor: first ? draftToEditor(first) : emptyEditor(id) });
      await get().loadRecentRuns();
    },

    async createGroup(name, platforms) {
      const trimmed = name.trim();
      if (!trimmed) {
        set({ error: '账号组名称不能为空' });
        return false;
      }
      if (trimmed.length > 128) {
        set({ error: '账号组名称不能超过 128 个字符' });
        return false;
      }
      if (platforms.length === 0) {
        set({ error: '请至少选择一个平台' });
        return false;
      }
      try {
        const group = await api.createAccountGroup({
          name: trimmed,
          enabledPlatforms: platforms,
        });
        await get().loadGroups();
        await get().selectGroup(group.id);
        return true;
      } catch (cause) {
        fail(set, cause);
        return false;
      }
    },

    async renameGroup(id, name) {
      const trimmed = name.trim();
      if (!trimmed) {
        set({ error: '账号组名称不能为空' });
        return false;
      }
      if (trimmed.length > 128) {
        set({ error: '账号组名称不能超过 128 个字符' });
        return false;
      }
      try {
        const updated = await api.updateAccountGroup(id, { name: trimmed });
        set({ groups: get().groups.map((item) => (item.id === id ? updated : item)) });
        return true;
      } catch (cause) {
        fail(set, cause);
        return false;
      }
    },

    async setGroupPlatforms(id, platforms) {
      const previous = get().groups.find((item) => item.id === id);
      try {
        const updated = await api.updateAccountGroup(id, { enabledPlatforms: platforms });
        set({ groups: get().groups.map((item) => (item.id === id ? updated : item)) });
        if (get().selectedGroupId === id) {
          set({
            dispatchTargets: get().dispatchTargets.filter((platform) =>
              platforms.includes(platform),
            ),
          });
        }
        const newlyEnabled = platforms.filter(
          (platform) => !(previous?.enabledPlatforms ?? []).includes(platform),
        );
        for (const platform of newlyEnabled) {
          const state = get().loginStates[loginKey(id, platform)];
          if (!state || state.status === 'unknown') {
            void get().checkLogin(id, platform, { silent: true });
          }
        }
      } catch (cause) {
        fail(set, cause);
      }
    },

    async toggleGroupPlatform(id, platform) {
      const group = get().groups.find((item) => item.id === id);
      if (!group) return;
      const next = group.enabledPlatforms.includes(platform)
        ? group.enabledPlatforms.filter((item) => item !== platform)
        : [...group.enabledPlatforms, platform];
      if (next.length === 0) return; // 至少保留一个平台
      await get().setGroupPlatforms(id, next);
    },

    async deleteGroup(id) {
      try {
        await api.deleteAccountGroup(id);
        // 清理该账号组在内存中的登录态/检测状态，避免已删除组的残留状态与并发回写
        groupCheckRuns.delete(id);
        const prefix = `${id}:`;
        const stripGroupKeys = <T,>(record: Record<string, T>): Record<string, T> => {
          const next: Record<string, T> = {};
          for (const [key, value] of Object.entries(record)) {
            if (!key.startsWith(prefix)) next[key] = value;
          }
          return next;
        };
        set({
          loginStates: stripGroupKeys(get().loginStates),
          checkingLogins: stripGroupKeys(get().checkingLogins),
        });
        await get().loadGroups();
        if (get().selectedGroupId === id) {
          const next = get().groups[0];
          if (next) {
            await get().selectGroup(next.id);
          } else {
            set({
              selectedGroupId: null,
              drafts: [],
              editor: null,
              dispatchTargets: [],
              lastRuns: [],
              recentRuns: [],
            });
          }
        }
      } catch (cause) {
        fail(set, cause);
      }
    },

    async openLogin(platform) {
      const groupId = get().selectedGroupId;
      if (!groupId) return;
      const key = loginKey(groupId, platform);
      set({ loginStates: { ...get().loginStates, [key]: { status: 'checking', message: '正在唤起登录窗口…' } } });
      try {
        const result = await api.openPlatformLogin(groupId, platform);
        set({
          loginStates: {
            ...get().loginStates,
            [key]: { status: result.status, message: result.message },
          },
        });
      } catch (cause) {
        set({
          loginStates: {
            ...get().loginStates,
            [key]: { status: 'error', message: String(cause) },
          },
        });
        fail(set, cause);
      }
    },

    async checkLogin(groupId, platform, options = {}) {
      if (!canRunLoginChecks()) return;
      const silent = options.silent ?? true;
      const manual = options.manual ?? false;
      const key = loginKey(groupId, platform);
      if (get().checkingLogins[key]) return;
      set({ checkingLogins: { ...get().checkingLogins, [key]: true } });
      let settleRun!: () => void;
      const run = new Promise<void>((resolve) => {
        settleRun = resolve;
      });
      platformCheckRuns.set(key, run);
      try {
        const result = await api.checkLogin(groupId, platform, silent);
        // 账号组可能已在检测期间被删除，避免回写已删除组的残留登录态
        if (get().groups.some((group) => group.id === groupId)) {
          set({
            loginStates: {
              ...get().loginStates,
              [key]: { status: result.status, message: result.message },
            },
          });
        }
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        if (manual) {
          if (get().groups.some((group) => group.id === groupId)) {
            set({
              loginStates: {
                ...get().loginStates,
                [key]: { status: 'error', message },
              },
            });
          }
          fail(set, cause);
        } else if (get().groups.some((group) => group.id === groupId)) {
          // 静默自动检测失败降级为 unknown，不触发顶部全局红条打断创作
          set({
            loginStates: {
              ...get().loginStates,
              [key]: { status: 'unknown', message: `检测失败：${message}` },
            },
          });
        }
      } finally {
        const next = { ...get().checkingLogins };
        delete next[key];
        set({ checkingLogins: next });
        if (platformCheckRuns.get(key) === run) platformCheckRuns.delete(key);
        settleRun();
      }
    },

    async checkGroupLogins(groupId, options = {}) {
      if (!canRunLoginChecks()) return;
      const existing = groupCheckRuns.get(groupId);
      if (existing) {
        await existing;
        return;
      }
      const run = (async () => {
        const group = get().groups.find((item) => item.id === groupId);
        if (!group) return;
        for (const platform of group.enabledPlatforms) {
          const key = loginKey(groupId, platform);
          if (options.force !== true) {
            const state = get().loginStates[key];
            if (state && state.status !== 'unknown') continue;
            if (get().checkingLogins[key]) continue;
          }
          // 按平台顺序依次静默检测，避免启动瞬间同时拉起多个 Chrome 占满 CPU
          await get().checkLogin(groupId, platform, { silent: true });
        }
      })();
      groupCheckRuns.set(groupId, run);
      try {
        await run;
      } finally {
        if (groupCheckRuns.get(groupId) === run) groupCheckRuns.delete(groupId);
      }
    },

    async checkStatus(platform) {
      const groupId = get().selectedGroupId;
      if (!groupId) return;
      const pending = platformCheckRuns.get(loginKey(groupId, platform));
      if (pending) await pending;
      if (get().selectedGroupId !== groupId) return;
      await get().checkLogin(groupId, platform, { silent: true, manual: true });
    },

    async loadDrafts() {
      const groupId = get().selectedGroupId;
      if (!groupId) return;
      try {
        set({ drafts: await api.listDrafts(groupId) });
      } catch (cause) {
        fail(set, cause);
      }
    },

    newDraft() {
      const groupId = get().selectedGroupId;
      if (!groupId) return;
      set({ editor: emptyEditor(groupId), dirty: false });
    },

    selectDraft(id) {
      const draft = get().drafts.find((item) => item.id === id);
      if (!draft) return;
      set({ editor: draftToEditor(draft), dirty: false });
    },

    patchEditor(patch) {
      const editor = get().editor;
      if (!editor) return;
      set({ editor: { ...editor, ...patch }, dirty: true });
    },

    setContentType(contentType) {
      const editor = get().editor;
      if (!editor || editor.contentType === contentType) return;
      // 切换内容类型时清空素材，避免图文/视频素材混用
      set({ editor: { ...editor, contentType, mediaFiles: [] }, dirty: true });
    },

    addImages(paths) {
      const editor = get().editor;
      if (!editor || paths.length === 0) return;
      set({
        editor: { ...editor, mediaFiles: [...editor.mediaFiles, ...paths] },
        dirty: true,
      });
    },

    setVideo(path) {
      const editor = get().editor;
      if (!editor) return;
      set({ editor: { ...editor, mediaFiles: [path] }, dirty: true });
    },

    removeMedia(index) {
      const editor = get().editor;
      if (!editor || index < 0 || index >= editor.mediaFiles.length) return;
      const mediaFiles = editor.mediaFiles.filter((_, i) => i !== index);
      set({ editor: { ...editor, mediaFiles }, dirty: true });
    },

    moveMedia(from, to) {
      const editor = get().editor;
      if (!editor) return;
      const files = [...editor.mediaFiles];
      if (from < 0 || from >= files.length || to < 0 || to >= files.length || from === to) return;
      const [moved] = files.splice(from, 1);
      if (moved === undefined) return;
      files.splice(to, 0, moved);
      set({ editor: { ...editor, mediaFiles: files }, dirty: true });
    },

    nudgeMedia(index, delta) {
      get().moveMedia(index, index + delta);
    },

    setCover(path) {
      const editor = get().editor;
      if (!editor) return;
      set({ editor: { ...editor, coverPath: path }, dirty: true });
    },

    addTag(tag) {
      const editor = get().editor;
      if (!editor) return;
      const normalized = tag.trim().replace(/^#+/, '').trim();
      if (!normalized || editor.commonTags.includes(normalized)) return;
      set({
        editor: { ...editor, commonTags: [...editor.commonTags, normalized] },
        dirty: true,
      });
    },

    removeTag(index) {
      const editor = get().editor;
      if (!editor) return;
      set({
        editor: { ...editor, commonTags: editor.commonTags.filter((_, i) => i !== index) },
        dirty: true,
      });
    },

    setOverride(platform, patch) {
      const editor = get().editor;
      if (!editor) return;
      const current = editor.platformOverrides[platform] ?? {};
      set({
        editor: {
          ...editor,
          platformOverrides: {
            ...editor.platformOverrides,
            [platform]: { ...current, ...patch },
          },
        },
        dirty: true,
      });
    },

    clearOverride(platform) {
      const editor = get().editor;
      if (!editor) return;
      const platformOverrides = { ...editor.platformOverrides };
      delete platformOverrides[platform];
      set({ editor: { ...editor, platformOverrides }, dirty: true });
    },

    async saveDraft() {
      const editor = get().editor;
      if (!editor) return null;
      if (editor.mediaFiles.length === 0) {
        set({ error: '请先导入至少一个素材文件再保存。' });
        return null;
      }
      set({ saving: true });
      try {
        const draft = await api.saveDraft(editorToInput(editor));
        const drafts = get().drafts.filter((item) => item.id !== draft.id);
        set({
          drafts: [draft, ...drafts],
          editor: draftToEditor(draft),
          dirty: false,
        });
        return draft;
      } catch (cause) {
        fail(set, cause);
        return null;
      } finally {
        set({ saving: false });
      }
    },

    async deleteDraft(id) {
      try {
        await api.deleteDraft(id);
        const remaining = get().drafts.filter((item) => item.id !== id);
        const editor = get().editor;
        const groupId = get().selectedGroupId;
        if (editor?.id === id) {
          const next = remaining[0];
          set({
            drafts: remaining,
            editor: next ? draftToEditor(next) : groupId ? emptyEditor(groupId) : null,
            dirty: false,
          });
        } else {
          set({ drafts: remaining });
        }
        await get().loadRecentRuns();
      } catch (cause) {
        fail(set, cause);
      }
    },

    async duplicateDraft(id) {
      const source = get().drafts.find((item) => item.id === id);
      if (!source) return null;
      set({ saving: true });
      try {
        const hasTitle = source.commonTitle.trim().length > 0;
        const input: SaveDraftInput = {
          id: undefined,
          groupId: source.groupId,
          contentType: source.contentType,
          mediaFiles: [...source.mediaFiles],
          coverPath: source.coverPath,
          commonTitle: hasTitle ? `${source.commonTitle}（副本）` : '未命名草稿（副本）',
          commonBody: source.commonBody,
          commonTags: [...source.commonTags],
          platformOverrides: structuredClone(source.platformOverrides),
          publishMode: source.publishMode,
          scheduledAt: source.scheduledAt,
          musicMode: source.musicMode ?? 'auto_instrumental',
          musicQuery: source.musicQuery ?? null,
          originalDeclaration: source.originalDeclaration ?? false,
        };
        const duplicated = await api.saveDraft(input);
        const drafts = get().drafts.filter((item) => item.id !== duplicated.id);
        set({
          drafts: [duplicated, ...drafts],
          editor: draftToEditor(duplicated),
          dirty: false,
        });
        return duplicated;
      } catch (cause) {
        fail(set, cause);
        return null;
      } finally {
        set({ saving: false });
      }
    },

    toggleTarget(platform) {
      const targets = get().dispatchTargets;
      set({
        dispatchTargets: targets.includes(platform)
          ? targets.filter((item) => item !== platform)
          : [...targets, platform],
      });
    },

    setDispatchMode(mode) {
      if (get().dispatching) return;
      set({ dispatchMode: mode, riskConfirmOpen: false });
      persistDispatchMode(mode);
    },

    async prepareAll() {
      const { editor, dispatchTargets, dispatchMode } = get();
      if (!editor || dispatchTargets.length === 0 || get().dispatching) return;
      if (dispatchMode === 'manual') {
        await runManualPrepare();
        return;
      }
      // 自动填充有封号风险：必须先经用户明确确认，绝不直接发起 CDP 填充
      set({ riskConfirmOpen: true });
    },

    async confirmAutoFillRisk() {
      if (get().dispatchMode !== 'auto_fill' || !get().riskConfirmOpen) return;
      set({ riskConfirmOpen: false });
      await runPrepare();
    },

    cancelAutoFillRisk() {
      set({ riskConfirmOpen: false });
    },

    async loadRecentRuns() {
      const groupId = get().selectedGroupId;
      if (!groupId) return;
      try {
        const runs = await api.listDispatchRuns(groupId);
        set({ recentRuns: runs.slice(0, 30) });
      } catch (cause) {
        fail(set, cause);
      }
    },

    setRightPanelOpen(open) {
      set({ rightPanelOpen: open });
    },

    setRightPanelTab(tab) {
      set({ rightPanelTab: tab });
    },

    dismissError() {
      set({ error: null });
    },
  };
});