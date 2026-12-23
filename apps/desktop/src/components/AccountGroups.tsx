import { useRef, useState } from 'react';
import { Check, Loader2, LogIn, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import type { PlatformId } from '@melot/shared';
import { loginKey, useAppStore, type LoginBadge } from '../stores/appStore';

export interface GroupNameKeyEvent {
  key: string;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  };
}

export type GroupNameKeyAction = 'submit' | 'cancel' | 'ignore';

/** 输入法组字态（含 Safari/WebKit 的 keyCode 229）下不拦截按键，避免 Enter 提前提交。 */
export function isImeComposing(event: GroupNameKeyEvent): boolean {
  return (
    event.nativeEvent?.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  );
}

export function resolveGroupNameKeyAction(event: GroupNameKeyEvent): GroupNameKeyAction {
  if (isImeComposing(event)) return 'ignore';
  if (event.key === 'Enter') return 'submit';
  if (event.key === 'Escape') return 'cancel';
  return 'ignore';
}

export const MAX_GROUP_NAME_LENGTH = 128;

export function validateGroupName(raw: string): { name: string; error: string | null } {
  const name = raw.trim();
  if (!name) return { name, error: '账号组名称不能为空' };
  if (name.length > MAX_GROUP_NAME_LENGTH) {
    return { name, error: `账号组名称不能超过 ${MAX_GROUP_NAME_LENGTH} 个字符` };
  }
  return { name, error: null };
}

export const PLATFORM_LABELS: Record<PlatformId, string> = {
  xiaohongshu: '小红书',
  douyin: '抖音',
};

const ALL_PLATFORMS: PlatformId[] = ['xiaohongshu', 'douyin'];
const QUICK_NAMES = ['默认组'];

const BADGE_STYLES: Record<
  LoginBadge | 'unknown',
  { label: string; dotClass: string; textClass: string }
> = {
  logged_in: { label: '已登录', dotClass: 'bg-[#2F6B48]', textClass: 'text-neutral-600' },
  needs_login: { label: '未登录', dotClass: 'bg-[#A16207]', textClass: 'text-neutral-600' },
  needs_captcha: { label: '待过验证码', dotClass: 'bg-[#A16207]', textClass: 'text-neutral-600' },
  checking: {
    label: '检测中…',
    dotClass: 'bg-neutral-300 animate-pulse',
    textClass: 'text-neutral-400',
  },
  error: { label: '检测失败', dotClass: 'bg-[#B42318]', textClass: 'text-[#9F2F2D]' },
  unknown: { label: '未检测', dotClass: 'bg-neutral-300', textClass: 'text-neutral-400' },
};

function LoginBadgeView({
  status,
  checking,
}: {
  status: LoginBadge | undefined;
  checking?: boolean;
}) {
  const style = checking ? BADGE_STYLES.checking : BADGE_STYLES[status ?? 'unknown'];
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] ${style.textClass}`}>
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dotClass}`} />
      {style.label}
    </span>
  );
}

export default function AccountGroups() {
  const groups = useAppStore((state) => state.groups);
  const selectedGroupId = useAppStore((state) => state.selectedGroupId);
  const loginStates = useAppStore((state) => state.loginStates);
  const checkingLogins = useAppStore((state) => state.checkingLogins);
  const selectGroup = useAppStore((state) => state.selectGroup);
  const createGroup = useAppStore((state) => state.createGroup);
  const renameGroup = useAppStore((state) => state.renameGroup);
  const setGroupPlatforms = useAppStore((state) => state.setGroupPlatforms);
  const deleteGroup = useAppStore((state) => state.deleteGroup);
  const openLogin = useAppStore((state) => state.openLogin);
  const checkStatus = useAppStore((state) => state.checkStatus);

  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPlatforms, setNewPlatforms] = useState<PlatformId[]>([...ALL_PLATFORMS]);
  const [createError, setCreateError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const createInFlightRef = useRef(false);
  const editSessionRef = useRef(0);
  const renameInFlightSessionRef = useRef<number | null>(null);
  const skipBlurSubmitRef = useRef(false);

  const closeCreate = () => {
    setCreating(false);
    setCreateError(null);
  };

  const submitCreate = async () => {
    if (createInFlightRef.current) return;
    const validation = validateGroupName(newName);
    if (validation.error) {
      setCreateError(validation.error);
      return;
    }
    if (newPlatforms.length === 0) {
      setCreateError('请至少选择一个平台');
      return;
    }
    createInFlightRef.current = true;
    setCreateError(null);
    try {
      const ok = await createGroup(validation.name, newPlatforms);
      if (ok) {
        setNewName('');
        setCreateError(null);
        setCreating(false);
      } else {
        const message = useAppStore.getState().error;
        setCreateError(message ? `创建失败：${message}` : '创建失败，请重试');
      }
    } finally {
      createInFlightRef.current = false;
    }
  };

  const beginRename = (group: { id: string; name: string }) => {
    editSessionRef.current += 1;
    renameInFlightSessionRef.current = null;
    skipBlurSubmitRef.current = false;
    setEditError(null);
    setEditingId(group.id);
    setEditName(group.name);
  };

  const cancelRename = () => {
    editSessionRef.current += 1;
    renameInFlightSessionRef.current = null;
    skipBlurSubmitRef.current = true;
    setEditError(null);
    setEditName('');
    setEditingId(null);
  };

  const submitRename = async (
    groupId: string,
    options: { fromBlur?: boolean } = {},
  ): Promise<void> => {
    if (options.fromBlur && skipBlurSubmitRef.current) return;
    const session = editSessionRef.current;
    if (renameInFlightSessionRef.current === session) return;
    const validation = validateGroupName(editName);
    if (validation.error) {
      setEditError(validation.error);
      return;
    }
    renameInFlightSessionRef.current = session;
    setEditError(null);
    try {
      const ok = await renameGroup(groupId, validation.name);
      // 请求期间已取消或切入其它编辑会话时，不再回写 UI 状态
      if (editSessionRef.current !== session) return;
      if (ok) {
        skipBlurSubmitRef.current = true;
        setEditError(null);
        setEditName('');
        setEditingId(null);
      } else {
        const message = useAppStore.getState().error;
        setEditError(message ? `重命名失败：${message}` : '重命名失败，请重试');
      }
    } finally {
      if (renameInFlightSessionRef.current === session) {
        renameInFlightSessionRef.current = null;
      }
    }
  };

  const toggleNewPlatform = (platform: PlatformId) => {
    setCreateError(null);
    setNewPlatforms((current) =>
      current.includes(platform)
        ? current.filter((item) => item !== platform)
        : [...current, platform],
    );
  };

  const toggleGroupPlatform = (groupId: string, enabled: PlatformId[], platform: PlatformId) => {
    const next = enabled.includes(platform)
      ? enabled.filter((item) => item !== platform)
      : [...enabled, platform];
    if (next.length === 0) return; // 至少保留一个平台
    void setGroupPlatforms(groupId, next);
  };

  return (
    <aside className="flex w-[252px] shrink-0 flex-col border-r border-neutral-200/80 bg-[#FAFAF9]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-neutral-200/60 px-4 py-3">
        <h2 className="text-[12px] font-medium text-neutral-500">账号组</h2>
        <button
          onClick={() => {
            if (creating) {
              closeCreate();
            } else {
              setCreateError(null);
              setCreating(true);
            }
          }}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-neutral-500 transition hover:bg-neutral-200/60 hover:text-neutral-900"
        >
          <Plus size={13} /> 新建
        </button>
      </div>

      <div className="flex-1 space-y-1.5 overflow-y-auto px-3 py-3">
        {creating && (
          <div className="rounded-xl border border-neutral-200/90 bg-white p-3">
            <input
              value={newName}
              onChange={(event) => {
                setNewName(event.target.value);
                setCreateError(null);
              }}
              onKeyDown={(event) => {
                const action = resolveGroupNameKeyAction(event);
                if (action === 'ignore') return;
                event.preventDefault();
                if (action === 'submit') {
                  void submitCreate();
                } else {
                  closeCreate();
                }
              }}
              placeholder="账号组名称"
              className="w-full rounded-lg border border-neutral-200/70 bg-neutral-50/70 px-2.5 py-1.5 text-xs text-neutral-900 outline-none transition focus:border-neutral-900/50 focus:bg-white"
              autoFocus
            />
            {createError && (
              <p role="alert" className="mt-1.5 text-[11px] text-[#9F2F2D]">
                {createError}
              </p>
            )}
            <div className="mt-2 flex items-center gap-3">
              {ALL_PLATFORMS.map((platform) => (
                <label key={platform} className="flex items-center gap-1 text-[11px] text-neutral-600">
                  <input
                    type="checkbox"
                    checked={newPlatforms.includes(platform)}
                    onChange={() => toggleNewPlatform(platform)}
                    className="accent-neutral-900"
                  />
                  {PLATFORM_LABELS[platform]}
                </label>
              ))}
            </div>
            <div className="mt-2 flex gap-1.5">
              <button
                onClick={() => void submitCreate()}
                disabled={!newName.trim() || newPlatforms.length === 0}
                className="rounded-lg border border-neutral-300 bg-white px-2.5 py-1 text-[11px] font-medium text-neutral-700 transition hover:border-neutral-400 hover:bg-neutral-50 hover:text-neutral-900 disabled:opacity-40"
              >
                创建
              </button>
              <button
                onClick={closeCreate}
                className="rounded-lg border border-neutral-200 bg-white px-2.5 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-50 hover:text-neutral-900"
              >
                取消
              </button>
            </div>
          </div>
        )}

        {groups.length === 0 && !creating && (
          <div className="rounded-xl border border-dashed border-neutral-300 p-3.5 text-center">
            <p className="text-xs font-medium text-neutral-500">暂无账号组</p>
            <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
              {QUICK_NAMES.map((name) => (
                <button
                  key={name}
                  onClick={() => void createGroup(name, [...ALL_PLATFORMS])}
                  className="rounded-md bg-neutral-100/70 px-2.5 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-200/70 hover:text-neutral-900"
                >
                  + {name}
                </button>
              ))}
            </div>
          </div>
        )}

        {groups.map((group) => {
          const selected = group.id === selectedGroupId;
          const actionsVisible = editingId === group.id || confirmDeleteId === group.id;
          return (
            <div
              key={group.id}
              onClick={() => void selectGroup(group.id)}
              className={`group cursor-pointer transition ${
                selected
                  ? 'rounded-xl border border-neutral-200/90 bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)]'
                  : 'rounded-lg px-3 py-2 hover:bg-neutral-200/40'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                {editingId === group.id ? (
                  <div className="flex flex-1 flex-col gap-1" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center gap-1">
                      <input
                        value={editName}
                        onChange={(event) => {
                          setEditName(event.target.value);
                          setEditError(null);
                        }}
                        onKeyDown={(event) => {
                          const action = resolveGroupNameKeyAction(event);
                          if (action === 'ignore') return;
                          event.preventDefault();
                          event.stopPropagation();
                          if (action === 'submit') {
                            void submitRename(group.id);
                          } else {
                            cancelRename();
                          }
                        }}
                        onBlur={() => void submitRename(group.id, { fromBlur: true })}
                        className="w-full rounded border border-neutral-200/70 bg-white px-2 py-1 text-xs text-neutral-900 outline-none transition focus:border-neutral-900/50"
                        autoFocus
                      />
                      <button
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void submitRename(group.id)}
                        className="rounded p-1 text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900"
                        title="保存名称"
                      >
                        <Check size={13} />
                      </button>
                      <button
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={cancelRename}
                        className="rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700"
                        title="取消"
                      >
                        <X size={13} />
                      </button>
                    </div>
                    {editError && (
                      <p role="alert" className="text-[11px] text-[#9F2F2D]">
                        {editError}
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                    <span className="truncate text-[13px] font-semibold text-neutral-900">{group.name}</span>
                    <div
                      className={`flex shrink-0 items-center gap-0.5 transition focus-within:opacity-100 ${
                        actionsVisible ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        onClick={() => beginRename(group)}
                        className="rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-900"
                        title="重命名"
                      >
                        <Pencil size={12} />
                      </button>
                      {confirmDeleteId === group.id ? (
                        <>
                          <button
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void deleteGroup(group.id);
                            }}
                            className="rounded-md bg-[#B42318]/[0.06] px-1.5 py-0.5 text-[10px] font-medium text-[#9F2F2D] hover:bg-[#B42318]/10"
                          >
                            确认删除
                          </button>
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded px-1 py-0.5 text-[10px] text-neutral-500 hover:bg-neutral-100"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => setConfirmDeleteId(group.id)}
                          className="rounded p-1 text-neutral-400 hover:bg-[#B42318]/[0.06] hover:text-[#9F2F2D]"
                          title="删除账号组"
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1" onClick={(e) => e.stopPropagation()}>
                {ALL_PLATFORMS.map((platform) => (
                  <label key={platform} className="flex items-center gap-1 text-[11px] text-neutral-600">
                    <input
                      type="checkbox"
                      checked={group.enabledPlatforms.includes(platform)}
                      onChange={() => toggleGroupPlatform(group.id, group.enabledPlatforms, platform)}
                      className="accent-neutral-900"
                    />
                    {PLATFORM_LABELS[platform]}
                  </label>
                ))}
              </div>

              {selected && (
                <div
                  className="mt-2 divide-y divide-neutral-100 border-t border-neutral-100"
                  onClick={(e) => e.stopPropagation()}
                >
                  {group.enabledPlatforms.map((platform) => {
                    const state = loginStates[loginKey(group.id, platform)];
                    const checking = checkingLogins[loginKey(group.id, platform)] === true;
                    return (
                      <div key={platform} className="py-2">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[12px] font-medium text-neutral-800">
                            {PLATFORM_LABELS[platform]}
                          </span>
                          <LoginBadgeView status={state?.status} checking={checking} />
                        </div>
                        {!checking && state?.message && (
                          <p className="mt-1 line-clamp-2 text-[10px] leading-relaxed text-neutral-400">
                            {state.message}
                          </p>
                        )}
                        <div className="mt-1.5 flex gap-1.5">
                          <button
                            onClick={() => void openLogin(platform)}
                            className="flex flex-1 items-center justify-center gap-1 rounded-md bg-neutral-100/70 px-2 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-200/70 hover:text-neutral-900 disabled:opacity-50"
                          >
                            <LogIn size={11} /> 唤起登录
                          </button>
                          <button
                            onClick={() => void checkStatus(platform)}
                            disabled={checking}
                            className="flex flex-1 items-center justify-center gap-1 rounded-md bg-neutral-100/70 px-2 py-1 text-[11px] text-neutral-600 transition hover:bg-neutral-200/70 hover:text-neutral-900 disabled:opacity-50"
                          >
                            {checking ? (
                              <>
                                <Loader2 size={11} className="animate-spin" /> 检测中…
                              </>
                            ) : (
                              <>
                                <RefreshCw size={11} /> 检测状态
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
}