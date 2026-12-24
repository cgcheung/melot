import { z } from 'zod';
import { isSafeGroupId } from './path-safety';

/* ---------------------------------- 基础枚举 ---------------------------------- */

export const PlatformIdSchema = z.enum(['xiaohongshu', 'douyin']);
export type PlatformId = z.infer<typeof PlatformIdSchema>;

export const ContentTypeSchema = z.enum(['image_text', 'video']);
export type ContentType = z.infer<typeof ContentTypeSchema>;

/** 发布模式：立即发布 / 定时发布（默认立即）。 */
export const PublishModeSchema = z.enum(['immediate', 'scheduled']);
export type PublishMode = z.infer<typeof PublishModeSchema>;

/** 图文配乐模式：不配乐 / 智能匹配纯音乐 / 指定关键词。 */
export const MusicModeSchema = z.enum(['none', 'auto_instrumental', 'custom']);
export type MusicMode = z.infer<typeof MusicModeSchema>;

export const DispatchStatusSchema = z.enum([
  'pending',
  'launching',
  'needs_login',
  'needs_captcha',
  'filling',
  'ready_for_manual_publish',
  'manual_ready',
  'failed',
]);
export type DispatchStatus = z.infer<typeof DispatchStatusSchema>;

export const LoginStatusSchema = z.enum(['logged_in', 'needs_login', 'needs_captcha', 'unknown']);
export type LoginStatus = z.infer<typeof LoginStatusSchema>;

/* ---------------------------------- 账号组 ---------------------------------- */

export const GroupIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isSafeGroupId, {
    message: '账号组 ID 仅允许字母、数字、下划线与连字符，禁止路径分隔符与「..」',
  });

const isoDatetime = z.string().datetime();

export const AccountGroupSchema = z.object({
  id: GroupIdSchema,
  name: z.string().min(1).max(128),
  enabledPlatforms: z.array(PlatformIdSchema).min(1),
  profileDir: z.string().min(1),
  createdAt: isoDatetime,
  updatedAt: isoDatetime,
});
export type AccountGroup = z.infer<typeof AccountGroupSchema>;

export const CreateAccountGroupInputSchema = z.object({
  name: z.string().min(1).max(128),
  enabledPlatforms: z.array(PlatformIdSchema).min(1),
});
export type CreateAccountGroupInput = z.infer<typeof CreateAccountGroupInputSchema>;

export const UpdateAccountGroupInputSchema = z
  .object({
    name: z.string().min(1).max(128).optional(),
    enabledPlatforms: z.array(PlatformIdSchema).min(1).optional(),
  })
  .refine((value) => value.name !== undefined || value.enabledPlatforms !== undefined, {
    message: '至少提供一个待更新字段（name 或 enabledPlatforms）',
  });
export type UpdateAccountGroupInput = z.infer<typeof UpdateAccountGroupInputSchema>;

/* ---------------------------------- 草稿与文案 ---------------------------------- */

export const PlatformOverrideSchema = z.object({
  title: z.string().optional(),
  body: z.string().optional(),
  tags: z.array(z.string()).optional(),
  coverPath: z.string().optional(),
  /** 按平台覆盖发布模式；未设置时回退草稿通用 publishMode。 */
  publishMode: PublishModeSchema.optional(),
  /** 按平台覆盖定时时间（ISO 8601 本地/UTC 串或 YYYY-MM-DDTHH:mm）；null/未设置回退通用。 */
  scheduledAt: z.string().nullable().optional(),
  /** 按平台覆盖图文配乐模式；未设置时回退草稿通用 musicMode。 */
  musicMode: MusicModeSchema.optional(),
  /** 按平台覆盖图文配乐搜索词；仅 custom 模式生效，null/未设置回退通用。 */
  musicQuery: z.string().nullable().optional(),
  /** 按平台覆盖原创声明；未设置时回退草稿通用 originalDeclaration。 */
  originalDeclaration: z.boolean().optional(),
});
export type PlatformOverride = z.infer<typeof PlatformOverrideSchema>;

export const PlatformOverridesSchema = z.object({
  xiaohongshu: PlatformOverrideSchema.optional(),
  douyin: PlatformOverrideSchema.optional(),
});
export type PlatformOverrides = z.infer<typeof PlatformOverridesSchema>;

export const DraftSchema = z.object({
  id: z.string().min(1).max(64),
  groupId: GroupIdSchema,
  contentType: ContentTypeSchema,
  mediaFiles: z.array(z.string().min(1)).min(1),
  coverPath: z.string().nullable(),
  commonTitle: z.string(),
  commonBody: z.string(),
  commonTags: z.array(z.string()),
  platformOverrides: PlatformOverridesSchema,
  publishMode: PublishModeSchema.default('immediate'),
  scheduledAt: z.string().nullable().default(null),
  musicMode: MusicModeSchema.default('auto_instrumental'),
  musicQuery: z.string().nullable().default(null),
  originalDeclaration: z.boolean().default(false),
  createdAt: isoDatetime,
  updatedAt: isoDatetime,
});
export type Draft = z.infer<typeof DraftSchema>;

export const SaveDraftInputSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  groupId: GroupIdSchema,
  contentType: ContentTypeSchema,
  mediaFiles: z.array(z.string().min(1)).min(1),
  coverPath: z.string().nullable().optional(),
  commonTitle: z.string().default(''),
  commonBody: z.string().default(''),
  commonTags: z.array(z.string()).default([]),
  platformOverrides: PlatformOverridesSchema.default({}),
  publishMode: PublishModeSchema.default('immediate'),
  scheduledAt: z.string().nullable().default(null),
  musicMode: MusicModeSchema.default('auto_instrumental'),
  musicQuery: z.string().nullable().default(null),
  originalDeclaration: z.boolean().default(false),
});
export type SaveDraftInput = z.infer<typeof SaveDraftInputSchema>;

export const ResolvedPlatformContentSchema = z.object({
  contentType: ContentTypeSchema,
  mediaFiles: z.array(z.string().min(1)).min(1),
  coverPath: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  tags: z.array(z.string()),
  publishMode: PublishModeSchema.default('immediate'),
  scheduledAt: z.string().nullable().default(null),
  musicMode: MusicModeSchema.default('auto_instrumental'),
  musicQuery: z.string().nullable().default(null),
  originalDeclaration: z.boolean().default(false),
});
export type ResolvedPlatformContent = z.infer<typeof ResolvedPlatformContentSchema>;

/* ---------------------------------- 分发记录 ---------------------------------- */

export const DispatchRunSchema = z.object({
  id: z.string().min(1).max(64),
  draftId: z.string().min(1).max(64),
  groupId: GroupIdSchema,
  platform: PlatformIdSchema,
  status: DispatchStatusSchema,
  message: z.string(),
  createdAt: isoDatetime,
  updatedAt: isoDatetime,
});
export type DispatchRun = z.infer<typeof DispatchRunSchema>;

/* ------------------------------ Sidecar HTTP 协议 ------------------------------ */

export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  version: z.string(),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const AccountLoginRequestSchema = z.object({
  groupId: GroupIdSchema,
  platform: PlatformIdSchema,
});
export type AccountLoginRequest = z.infer<typeof AccountLoginRequestSchema>;

export const AccountLoginResponseSchema = z.object({
  groupId: GroupIdSchema,
  platform: PlatformIdSchema,
  status: LoginStatusSchema,
  message: z.string(),
});
export type AccountLoginResponse = z.infer<typeof AccountLoginResponseSchema>;

export const AccountCheckStatusRequestSchema = AccountLoginRequestSchema.extend({
  /** 静默检测（默认 true）：不弹出浏览器窗口；false 时保留有头检测兼容行为。 */
  silent: z.boolean().optional().default(true),
});
export type AccountCheckStatusRequest = z.infer<typeof AccountCheckStatusRequestSchema>;

export const AccountCheckStatusResponseSchema = AccountLoginResponseSchema;
export type AccountCheckStatusResponse = z.infer<typeof AccountCheckStatusResponseSchema>;

/** 仅打开平台创作者发布页（不自动上传/填充，供手动发布安全模式使用）。 */
export const OpenCreatorRequestSchema = z.object({
  groupId: GroupIdSchema,
  platform: PlatformIdSchema,
  contentType: ContentTypeSchema,
});
export type OpenCreatorRequest = z.infer<typeof OpenCreatorRequestSchema>;

export const OpenCreatorResponseSchema = z.object({
  groupId: GroupIdSchema,
  platform: PlatformIdSchema,
  url: z.string().min(1),
  message: z.string(),
});
export type OpenCreatorResponse = z.infer<typeof OpenCreatorResponseSchema>;

/** 释放某账号组全部平台的持久化浏览器上下文（删除账号组前调用）。 */
export const AccountCloseRequestSchema = z.object({
  groupId: GroupIdSchema,
});
export type AccountCloseRequest = z.infer<typeof AccountCloseRequestSchema>;

export const AccountCloseResponseSchema = z.object({
  groupId: GroupIdSchema,
  /** 实际关闭的上下文数量（无活跃上下文时为 0，幂等）。 */
  closed: z.number().int().nonnegative(),
});
export type AccountCloseResponse = z.infer<typeof AccountCloseResponseSchema>;

export const DispatchPrepareRequestSchema = z.object({
  groupId: GroupIdSchema,
  platform: PlatformIdSchema,
  content: ResolvedPlatformContentSchema,
});
export type DispatchPrepareRequest = z.infer<typeof DispatchPrepareRequestSchema>;

export const DispatchPrepareResponseSchema = z.object({
  status: DispatchStatusSchema,
  message: z.string(),
  /** 硬性安全断言：恒为 false，本工具绝不点击发布。 */
  publishClicked: z.literal(false).optional(),
});
export type DispatchPrepareResponse = z.infer<typeof DispatchPrepareResponseSchema>;