import { describe, expect, it } from 'vitest';
import {
  AccountCloseRequestSchema,
  AccountCloseResponseSchema,
  AccountGroupSchema,
  AccountLoginRequestSchema,
  CreateAccountGroupInputSchema,
  DispatchPrepareRequestSchema,
  DispatchPrepareResponseSchema,
  DispatchRunSchema,
  DispatchStatusSchema,
  DraftSchema,
  MusicModeSchema,
  OpenCreatorRequestSchema,
  OpenCreatorResponseSchema,
  PlatformIdSchema,
  ContentTypeSchema,
  SaveDraftInputSchema,
  UpdateAccountGroupInputSchema,
} from '../src/index';

const NOW = '2026-12-22T08:00:00Z';

describe('PlatformIdSchema / ContentTypeSchema', () => {
  it('接受合法平台与内容类型', () => {
    expect(PlatformIdSchema.parse('xiaohongshu')).toBe('xiaohongshu');
    expect(PlatformIdSchema.parse('douyin')).toBe('douyin');
    expect(ContentTypeSchema.parse('image_text')).toBe('image_text');
    expect(ContentTypeSchema.parse('video')).toBe('video');
  });

  it('拒绝非法枚举值', () => {
    expect(PlatformIdSchema.safeParse('weibo').success).toBe(false);
    expect(ContentTypeSchema.safeParse('audio').success).toBe(false);
  });
});

describe('AccountGroupSchema', () => {
  const valid = {
    id: 'group-a',
    name: '默认组',
    enabledPlatforms: ['xiaohongshu', 'douyin'],
    profileDir: '/data/profiles/group-a',
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('接受合法账号组', () => {
    expect(AccountGroupSchema.parse(valid)).toEqual(valid);
  });

  it('拒绝穿越型 ID', () => {
    for (const id of ['../evil', 'a/b', 'a\\b', '..', '.', '']) {
      expect(AccountGroupSchema.safeParse({ ...valid, id }).success).toBe(false);
    }
  });

  it('拒绝空平台列表与非法平台', () => {
    expect(AccountGroupSchema.safeParse({ ...valid, enabledPlatforms: [] }).success).toBe(false);
    expect(
      AccountGroupSchema.safeParse({ ...valid, enabledPlatforms: ['weibo'] }).success,
    ).toBe(false);
  });
});

describe('CreateAccountGroupInputSchema / UpdateAccountGroupInputSchema', () => {
  it('创建输入必须包含名称与至少一个平台', () => {
    expect(
      CreateAccountGroupInputSchema.parse({ name: '默认组', enabledPlatforms: ['douyin'] }),
    ).toEqual({ name: '默认组', enabledPlatforms: ['douyin'] });
    expect(CreateAccountGroupInputSchema.safeParse({ name: '', enabledPlatforms: [] }).success).toBe(
      false,
    );
  });

  it('更新输入至少提供一个字段', () => {
    expect(UpdateAccountGroupInputSchema.safeParse({}).success).toBe(false);
    expect(UpdateAccountGroupInputSchema.parse({ name: '新名字' })).toEqual({ name: '新名字' });
    expect(
      UpdateAccountGroupInputSchema.parse({ enabledPlatforms: ['xiaohongshu'] }),
    ).toEqual({ enabledPlatforms: ['xiaohongshu'] });
  });
});

describe('DraftSchema / SaveDraftInputSchema', () => {
  const validDraft = {
    id: 'draft-1',
    groupId: 'group-a',
    contentType: 'image_text',
    mediaFiles: ['/media/b.png', '/media/a.png'],
    coverPath: null,
    commonTitle: '通用标题',
    commonBody: '通用正文',
    commonTags: ['育儿', '日常'],
    platformOverrides: { xiaohongshu: { title: '小红书标题' } },
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('接受合法草稿（保持素材顺序）', () => {
    const parsed = DraftSchema.parse(validDraft);
    expect(parsed.mediaFiles).toEqual(['/media/b.png', '/media/a.png']);
  });

  it('拒绝空素材列表', () => {
    expect(DraftSchema.safeParse({ ...validDraft, mediaFiles: [] }).success).toBe(false);
  });

  it('SaveDraftInput 提供默认值且 id 可选', () => {
    const parsed = SaveDraftInputSchema.parse({
      groupId: 'group-a',
      contentType: 'video',
      mediaFiles: ['/media/v.mp4'],
    });
    expect(parsed.commonTitle).toBe('');
    expect(parsed.commonTags).toEqual([]);
    expect(parsed.platformOverrides).toEqual({});
    expect(parsed.id).toBeUndefined();
  });
});

describe('DispatchStatusSchema / DispatchRunSchema', () => {
  it('覆盖全部八种分发状态（含手动发布 manual_ready）', () => {
    const statuses = [
      'pending',
      'launching',
      'needs_login',
      'needs_captcha',
      'filling',
      'ready_for_manual_publish',
      'manual_ready',
      'failed',
    ];
    for (const status of statuses) {
      expect(DispatchStatusSchema.parse(status)).toBe(status);
    }
    expect(DispatchStatusSchema.safeParse('published').success).toBe(false);
  });

  it('接受合法分发记录', () => {
    const run = {
      id: 'run-1',
      draftId: 'draft-1',
      groupId: 'group-a',
      platform: 'douyin',
      status: 'ready_for_manual_publish',
      message: '填充完成，请人工核对后手动发布',
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(DispatchRunSchema.parse(run)).toEqual(run);
  });
});

describe('Sidecar RPC Schemas', () => {
  it('/accounts/login 请求校验', () => {
    expect(
      AccountLoginRequestSchema.parse({ groupId: 'group-a', platform: 'xiaohongshu' }),
    ).toEqual({ groupId: 'group-a', platform: 'xiaohongshu' });
    expect(AccountLoginRequestSchema.safeParse({ groupId: '../evil', platform: 'douyin' }).success).toBe(
      false,
    );
    expect(AccountLoginRequestSchema.safeParse({ groupId: 'group-a' }).success).toBe(false);
  });

  it('/dispatch/prepare 请求必须携带完整 resolved content', () => {
    const request = {
      groupId: 'group-a',
      platform: 'douyin',
      content: {
        contentType: 'image_text',
        mediaFiles: ['/media/1.png', '/media/2.png'],
        coverPath: null,
        title: '标题',
        body: '正文',
        tags: ['话题'],
      },
    };
    // parse 会补齐 publishMode/scheduledAt/musicMode/musicQuery/originalDeclaration 默认值
    expect(DispatchPrepareRequestSchema.parse(request)).toEqual({
      ...request,
      content: {
        ...request.content,
        publishMode: 'immediate',
        scheduledAt: null,
        musicMode: 'auto_instrumental',
        musicQuery: null,
        originalDeclaration: false,
      },
    });
    expect(
      DispatchPrepareRequestSchema.safeParse({ ...request, content: { title: '缺字段' } }).success,
    ).toBe(false);
  });

  it('/dispatch/prepare 支持定时 content', () => {
    const parsed = DispatchPrepareRequestSchema.parse({
      groupId: 'group-a',
      platform: 'xiaohongshu',
      content: {
        contentType: 'image_text',
        mediaFiles: ['/media/1.png'],
        coverPath: null,
        title: '标题',
        body: '正文',
        tags: [],
        publishMode: 'scheduled',
        scheduledAt: '2026-12-23T19:30:00+08:00',
      },
    });
    expect(parsed.content.publishMode).toBe('scheduled');
    expect(parsed.content.scheduledAt).toBe('2026-12-23T19:30:00+08:00');
  });
});

describe('PublishMode / 定时字段默认值', () => {
  it('DraftSchema 默认 publishMode=immediate、scheduledAt=null', () => {
    const parsed = DraftSchema.parse({
      id: 'draft-1',
      groupId: 'group-a',
      contentType: 'image_text',
      mediaFiles: ['/media/1.png'],
      coverPath: null,
      commonTitle: '',
      commonBody: '',
      commonTags: [],
      platformOverrides: {},
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(parsed.publishMode).toBe('immediate');
    expect(parsed.scheduledAt).toBeNull();
    expect(parsed.musicMode).toBe('auto_instrumental');
    expect(parsed.musicQuery).toBeNull();
    expect(parsed.originalDeclaration).toBe(false);
  });

  it('SaveDraftInputSchema 默认 publishMode=immediate、scheduledAt=null、musicMode=auto_instrumental', () => {
    const parsed = SaveDraftInputSchema.parse({
      groupId: 'group-a',
      contentType: 'image_text',
      mediaFiles: ['/media/1.png'],
    });
    expect(parsed.publishMode).toBe('immediate');
    expect(parsed.scheduledAt).toBeNull();
    expect(parsed.musicMode).toBe('auto_instrumental');
    expect(parsed.musicQuery).toBeNull();
    expect(parsed.originalDeclaration).toBe(false);
  });

  it('MusicModeSchema 支持配乐枚举与原创声明平台覆写', () => {
    expect(MusicModeSchema.parse('none')).toBe('none');
    expect(MusicModeSchema.parse('auto_instrumental')).toBe('auto_instrumental');
    expect(MusicModeSchema.parse('custom')).toBe('custom');
    expect(MusicModeSchema.safeParse('dj').success).toBe(false);
    const parsed = SaveDraftInputSchema.parse({
      groupId: 'group-a',
      contentType: 'image_text',
      mediaFiles: ['/media/1.png'],
      originalDeclaration: true,
      platformOverrides: { xiaohongshu: { originalDeclaration: false } },
    });
    expect(parsed.originalDeclaration).toBe(true);
    expect(parsed.platformOverrides.xiaohongshu?.originalDeclaration).toBe(false);
  });

  it('拒绝非法 publishMode', () => {
    expect(
      SaveDraftInputSchema.safeParse({
        groupId: 'group-a',
        contentType: 'image_text',
        mediaFiles: ['/media/1.png'],
        publishMode: 'later',
      }).success,
    ).toBe(false);
  });
});

describe('DispatchPrepareResponseSchema 与账号关闭协议', () => {
  it('DispatchPrepareResponse 的 publishClicked 硬性恒为 false', () => {
    const ok = DispatchPrepareResponseSchema.parse({
      status: 'ready_for_manual_publish',
      message: '填充完成',
      publishClicked: false,
    });
    expect(ok.publishClicked).toBe(false);
    expect(
      DispatchPrepareResponseSchema.safeParse({
        status: 'ready_for_manual_publish',
        message: 'x',
        publishClicked: true,
      }).success,
    ).toBe(false);
  });

  it('AccountCloseRequest/Response 校验 groupId 安全性与 closed 计数', () => {
    expect(AccountCloseRequestSchema.parse({ groupId: 'group-a' })).toEqual({ groupId: 'group-a' });
    for (const groupId of ['../evil', 'a/b', '', '..']) {
      expect(AccountCloseRequestSchema.safeParse({ groupId }).success).toBe(false);
    }
    expect(AccountCloseResponseSchema.parse({ groupId: 'group-a', closed: 2 })).toEqual({
      groupId: 'group-a',
      closed: 2,
    });
    expect(AccountCloseResponseSchema.safeParse({ groupId: 'group-a', closed: -1 }).success).toBe(
      false,
    );
  });

  it('OpenCreatorRequest/Response 仅打开创作者页且校验参数', () => {
    expect(
      OpenCreatorRequestSchema.parse({
        groupId: 'group-a',
        platform: 'xiaohongshu',
        contentType: 'video',
      }),
    ).toEqual({ groupId: 'group-a', platform: 'xiaohongshu', contentType: 'video' });
    expect(
      OpenCreatorRequestSchema.safeParse({
        groupId: '../evil',
        platform: 'xiaohongshu',
        contentType: 'video',
      }).success,
    ).toBe(false);
    expect(
      OpenCreatorRequestSchema.safeParse({ groupId: 'group-a', platform: 'douyin' }).success,
    ).toBe(false);
    expect(
      OpenCreatorResponseSchema.parse({
        groupId: 'group-a',
        platform: 'douyin',
        url: 'https://example.test/douyin/publish',
        message: '已打开创作者发布页（未填充任何内容）',
      }),
    ).toEqual({
      groupId: 'group-a',
      platform: 'douyin',
      url: 'https://example.test/douyin/publish',
      message: '已打开创作者发布页（未填充任何内容）',
    });
  });
});