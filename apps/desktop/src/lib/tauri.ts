import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { open } from '@tauri-apps/plugin-dialog';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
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

/** 手动发布安全模式：仅打开创作者发布页并记录 manual_ready，不做任何 CDP 填充。 */
export const startManualDispatch = (
  draftId: string,
  platform: PlatformId,
): Promise<DispatchRun> => invoke<DispatchRun>('start_manual_dispatch', { draftId, platform });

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

/**
 * 写系统剪贴板：
 * - Tauri 运行时走官方 clipboard-manager 插件（原生 arboard，不依赖 WebView 手势授权）；
 * - 浏览器预览降级 navigator.clipboard，便于纯前端调试。
 */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await writeText(text);
      return;
    } catch (pluginError) {
      if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return;
      }
      throw pluginError;
    }
  }
  if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error('当前环境不支持写入系统剪贴板，请在 Melot 桌面客户端中使用手动发布模式。');
}

/** 在系统文件管理器中揭示素材文件（Tauri opener 插件）；浏览器预览环境直接跳过。 */
export async function revealAssetInDirectory(filePath: string): Promise<void> {
  if (!isTauriRuntime()) return;
  await revealItemInDir(filePath);
}