import type { DispatchStatus, Draft, PlatformOverride } from '@melot/shared';

export interface DispatchStatusMeta {
  label: string;
  shortLabel: string;
  /** 6px 莫兰迪状态小圆点（全站唯一语义色载体）。 */
  dotClass: string;
  /** 极克制素净文字色。 */
  textClass: string;
}

export const DISPATCH_STATUS_META: Record<DispatchStatus, DispatchStatusMeta> = {
  pending: {
    label: '待处理',
    shortLabel: '待处理',
    dotClass: 'bg-neutral-300',
    textClass: 'text-neutral-400',
  },
  launching: {
    label: '拉起中',
    shortLabel: '拉起中',
    dotClass: 'bg-neutral-300 animate-pulse',
    textClass: 'text-neutral-400',
  },
  needs_login: {
    label: '需登录',
    shortLabel: '需登录',
    dotClass: 'bg-[#A16207]',
    textClass: 'text-neutral-600',
  },
  needs_captcha: {
    label: '需过验证码',
    shortLabel: '待验证',
    dotClass: 'bg-[#A16207]',
    textClass: 'text-neutral-600',
  },
  filling: {
    label: '填充中',
    shortLabel: '填充中',
    dotClass: 'bg-neutral-300 animate-pulse',
    textClass: 'text-neutral-400',
  },
  ready_for_manual_publish: {
    label: '待本人手动发布',
    shortLabel: '待发布',
    dotClass: 'bg-[#2F6B48]',
    textClass: 'text-neutral-600',
  },
  manual_ready: {
    label: '待手动粘贴发布',
    shortLabel: '待粘贴',
    dotClass: 'bg-[#2F6B48]',
    textClass: 'text-neutral-600',
  },
  failed: {
    label: '失败',
    shortLabel: '失败',
    dotClass: 'bg-[#B42318]',
    textClass: 'text-[#9F2F2D]',
  },
};

export function hasPlatformOverride(override: PlatformOverride | undefined): boolean {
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

export function hasAnyPlatformOverride(draft: Pick<Draft, 'platformOverrides'>): boolean {
  return Object.values(draft.platformOverrides).some((override) => hasPlatformOverride(override));
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** 将 ISO 时间格式化为本地 `MM-DD HH:mm`。 */
export function formatShortDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.replace('T', ' ').slice(5, 16);
  }
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 将 ISO 时间格式化为本地 `MM-DD HH:mm:ss`（用于分发记录）。 */
export function formatRunTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso.replace('T', ' ').slice(5, 19);
  }
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 保持字面墙上时间，从 ISO / datetime-local 提取 `MM-DD HH:mm`。 */
export function formatScheduleShort(scheduledAt: string | null): string | null {
  if (!scheduledAt) return null;
  const match = /^\d{4}-(\d{2}-\d{2})T(\d{2}:\d{2})/.exec(scheduledAt.trim());
  if (match) return `${match[1]} ${match[2]}`;
  return scheduledAt.replace('T', ' ').slice(5, 16);
}