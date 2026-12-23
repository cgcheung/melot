import type { Draft, MusicMode, PlatformId, PublishMode, ResolvedPlatformContent } from './schemas';

/** 各平台单条内容允许的最大话题标签数量（小红书 ≤10，抖音 ≤5）。 */
export const PLATFORM_TAG_LIMITS: Record<PlatformId, number> = {
  xiaohongshu: 10,
  douyin: 5,
};

export interface PlatformTagLimitResult {
  tags: string[];
  limit: number;
  totalCount: number;
  truncatedCount: number;
}

/**
 * 清洗并按平台上限截断话题标签：
 * - 去除首尾空白与前导 `#`；
 * - 忽略空标签；
 * - 按首次出现顺序去重；
 * - 截取前 `PLATFORM_TAG_LIMITS[platform]` 个。
 */
export function limitPlatformTags(
  platform: PlatformId,
  tags: readonly string[],
): PlatformTagLimitResult {
  const limit = PLATFORM_TAG_LIMITS[platform];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of tags) {
    const cleaned = raw.trim().replace(/^#+/, '').trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    unique.push(cleaned);
  }
  const limited = unique.slice(0, limit);
  return {
    tags: limited,
    limit,
    totalCount: unique.length,
    truncatedCount: Math.max(0, unique.length - limited.length),
  };
}

/** 平台覆盖字段非空（含去除首尾空白后非空）时优先，否则回退通用文案。 */
function preferOverride(override: string | null | undefined, common: string): string {
  if (override !== undefined && override !== null && override.trim().length > 0) {
    return override;
  }
  return common;
}

/** 非空（去首尾空白后非空）字符串优先，否则回退；均无返回 null。 */
function preferNullable(
  override: string | null | undefined,
  common: string | null | undefined,
): string | null {
  if (override !== undefined && override !== null && override.trim().length > 0) {
    return override;
  }
  if (common !== undefined && common !== null && common.trim().length > 0) {
    return common;
  }
  return null;
}

/**
 * 将草稿的通用标题/正文/话题/封面/发布模式/定时时间与指定平台的 platformOverrides 合并：
 * - 平台非空字段优先覆写；
 * - 未填（undefined / null / 空串 / 纯空白 / 空数组）项回退通用文案；
 * - 最终 tags 经 limitPlatformTags 清洗去重并按平台上限截断（小红书 ≤10，抖音 ≤5）；
 * - 素材文件与内容类型不参与覆盖，保持草稿原始顺序；
 * - publishMode 平台覆盖优先；`immediate` 模式下解析结果 scheduledAt 恒为 null；
 * - musicMode 平台覆盖优先；仅 `custom` 模式保留 musicQuery，其余模式 musicQuery 恒为 null；
 * - originalDeclaration 平台覆盖优先，未设置时回退草稿通用值（默认 false）。
 */
export function resolvePlatformContent(
  draft: Draft,
  platform: PlatformId,
): ResolvedPlatformContent {
  const override = draft.platformOverrides[platform];
  const overrideTags =
    override?.tags && override.tags.length > 0
      ? limitPlatformTags(platform, override.tags)
      : null;
  const tags =
    overrideTags && overrideTags.totalCount > 0
      ? overrideTags.tags
      : limitPlatformTags(platform, draft.commonTags).tags;
  const cover = preferOverride(override?.coverPath, draft.coverPath ?? '');
  const publishMode: PublishMode = override?.publishMode ?? draft.publishMode ?? 'immediate';
  const scheduledAt =
    publishMode === 'scheduled'
      ? preferNullable(override?.scheduledAt, draft.scheduledAt)
      : null;
  const musicMode: MusicMode =
    override?.musicMode ?? draft.musicMode ?? 'auto_instrumental';
  const musicQuery =
    musicMode === 'custom' ? preferNullable(override?.musicQuery, draft.musicQuery) : null;
  const originalDeclaration =
    override?.originalDeclaration ?? draft.originalDeclaration ?? false;
  return {
    contentType: draft.contentType,
    mediaFiles: [...draft.mediaFiles],
    coverPath: cover.length > 0 ? cover : null,
    title: preferOverride(override?.title, draft.commonTitle),
    body: preferOverride(override?.body, draft.commonBody),
    tags,
    publishMode,
    scheduledAt,
    musicMode,
    musicQuery,
    originalDeclaration,
  };
}