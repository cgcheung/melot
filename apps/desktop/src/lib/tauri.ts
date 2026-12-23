import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  AccountGroup,
  AccountLoginResponse,
  CreateAccountGroupInput,
  DispatchPrepareResponse,
  DispatchRun,
  Draft,
  PlatformId,
  SaveDraftInput,
  UpdateAccountGroupInput,
} from '@melot/shared';

/**
 * 类型安全的 Tauri IPC 封装：所有跨进程边界的数据结构
 * 统一来自 @melot/shared 的 Zod Schema 推导类型。
 */

export const listAccountGroups = (): Promise<AccountGroup[]> =>
  invoke<AccountGroup[]>('list_account_groups');

export const createAccountGroup = (input: CreateAccountGroupInput): Promise<AccountGroup> =>
  invoke<AccountGroup>('create_account_group', { input });

export const updateAccountGroup = (
  id: string,
  input: UpdateAccountGroupInput,
): Promise<AccountGroup> => invoke<AccountGroup>('update_account_group', { id, input });

export const deleteAccountGroup = (id: string): Promise<void> =>
  invoke<void>('delete_account_group', { id });

export const listDrafts = (groupId?: string): Promise<Draft[]> =>
  invoke<Draft[]>('list_drafts', { groupId });

export const saveDraft = (input: SaveDraftInput): Promise<Draft> =>
  invoke<Draft>('save_draft', { input });

export const deleteDraft = (id: string): Promise<void> => invoke<void>('delete_draft', { id });

export const openPlatformLogin = (
  groupId: string,
  platform: PlatformId,
): Promise<AccountLoginResponse> =>
  invoke<AccountLoginResponse>('open_platform_login', { groupId, platform });

export const checkLogin = (
  groupId: string,
  platform: PlatformId,
  silent = true,
): Promise<AccountLoginResponse> =>
  invoke<AccountLoginResponse>('check_platform_status', { groupId, platform, silent });

export const checkPlatformStatus = (
  groupId: string,
  platform: PlatformId,
  silent = true,
): Promise<AccountLoginResponse> => checkLogin(groupId, platform, silent);

export const prepareDispatch = (
  draftId: string,
  platform: PlatformId,
): Promise<DispatchRun> => invoke<DispatchRun>('prepare_dispatch', { draftId, platform });

export const listDispatchRuns = (groupId?: string): Promise<DispatchRun[]> =>
  invoke<DispatchRun[]>('list_dispatch_runs', { groupId });

export type { DispatchPrepareResponse };

/* ------------------------------ 运行时与原生能力 ------------------------------ */

/** 是否运行在 Tauri 桌面壳内（纯浏览器 Vite 预览时为 false，避免 IPC 崩溃）。 */
export function isTauriRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>)
  );
}

const IMAGE_FILTERS = [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }];
const VIDEO_FILTERS = [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm'] }];

/** 原生多图选择对话框（png/jpg/jpeg/webp），返回本地绝对路径数组。 */
export async function pickImages(): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  const selected = await open({ multiple: true, filters: IMAGE_FILTERS });
  if (selected === null) return [];
  return Array.isArray(selected) ? selected : [selected];
}

/** 原生单视频选择对话框（mp4/mov/mkv/webm）。 */
export async function pickVideo(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({ multiple: false, filters: VIDEO_FILTERS });
  return typeof selected === 'string' ? selected : null;
}

/** 原生封面图片选择对话框。 */
export async function pickCoverImage(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({ multiple: false, filters: IMAGE_FILTERS });
  return typeof selected === 'string' ? selected : null;
}

/** 将本机绝对路径转为 asset 协议 URL，用于缩略图预览（仅 Tauri 运行时有效）。 */
export function localAssetUrl(filePath: string): string | null {
  if (!isTauriRuntime()) return null;
  try {
    return convertFileSrc(filePath);
  } catch {
    return null;
  }
}