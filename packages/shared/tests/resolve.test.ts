import { describe, expect, it } from 'vitest';
import {
  limitPlatformTags,
  PLATFORM_TAG_LIMITS,
  resolvePlatformContent,
  type Draft,
} from '../src/index';

const NOW = '2026-12-22T08:00:00Z';

function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return {
    id: 'draft-1',
    groupId: 'group-a',
    contentType: 'image_text',
    mediaFiles: ['/media/b.png', '/media/a.png', '/media/c.png'],
    coverPath: '/media/common-cover.png',
    commonTitle: '通用标题',
    commonBody: '通用正文',
    commonTags: ['育儿', '日常'],
    platformOverrides: {},
    publishMode: 'immediate',
    scheduledAt: null,
    musicMode: 'auto_instrumental',
    musicQuery: null,
    originalDeclaration: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('resolvePlatformContent', () => {
  it('无平台覆盖时完全回退通用文案', () => {
    const draft = makeDraft();
    const resolved = resolvePlatformContent(draft, 'xiaohongshu');
    expect(resolved).toEqual({
      contentType: 'image_text',
      mediaFiles: ['/media/b.png', '/media/a.png', '/media/c.png'],
      coverPath: '/media/common-cover.png',
      title: '通用标题',
      body: '通用正文',
      tags: ['育儿', '日常'],
      publishMode: 'immediate',
      scheduledAt: null,
      musicMode: 'auto_instrumental',
      musicQuery: null,
      originalDeclaration: false,
    });
  });

  it('平台非空字段优先覆写，未填项回退通用文案', () => {
    const draft = makeDraft({
      platformOverrides: {
        xiaohongshu: { title: '小红书专属标题', tags: ['小红书话题'] },
        douyin: { body: '抖音专属正文' },
      },
    });
    const xhs = resolvePlatformContent(draft, 'xiaohongshu');
    expect(xhs.title).toBe('小红书专属标题');
    expect(xhs.body).toBe('通用正文');
    expect(xhs.tags).toEqual(['小红书话题']);
    expect(xhs.coverPath).toBe('/media/common-cover.png');

    const douyin = resolvePlatformContent(draft, 'douyin');
    expect(douyin.title).toBe('通用标题');
    expect(douyin.body).toBe('抖音专属正文');
    expect(douyin.tags).toEqual(['育儿', '日常']);
  });

  it('空串 / 纯空白 / 空数组覆盖视为未填，回退通用文案', () => {
    const draft = makeDraft({
      platformOverrides: {
        douyin: { title: '', body: '   ', tags: [], coverPath: '' },
      },
    });
    const resolved = resolvePlatformContent(draft, 'douyin');
    expect(resolved.title).toBe('通用标题');
    expect(resolved.body).toBe('通用正文');
    expect(resolved.tags).toEqual(['育儿', '日常']);
    expect(resolved.coverPath).toBe('/media/common-cover.png');
  });

  it('平台封面覆盖优先；通用封面为 null 且无覆盖时结果为 null', () => {
    const withCover = makeDraft({
      platformOverrides: { xiaohongshu: { coverPath: '/media/xhs-cover.png' } },
    });
    expect(resolvePlatformContent(withCover, 'xiaohongshu').coverPath).toBe('/media/xhs-cover.png');

    const noCover = makeDraft({ coverPath: null });
    expect(resolvePlatformContent(noCover, 'douyin').coverPath).toBeNull();
  });

  it('素材顺序与内容类型不被覆盖逻辑改变，且不修改原草稿', () => {
    const draft = makeDraft({
      contentType: 'video',
      mediaFiles: ['/media/v.mp4'],
      platformOverrides: { douyin: { title: '抖音标题' } },
    });
    const snapshot = structuredClone(draft);
    const resolved = resolvePlatformContent(draft, 'douyin');
    expect(resolved.contentType).toBe('video');
    expect(resolved.mediaFiles).toEqual(['/media/v.mp4']);
    resolved.mediaFiles.push('/media/injected.mp4');
    resolved.tags.push('注入话题');
    expect(draft).toEqual(snapshot);
  });
});

describe('resolvePlatformContent 定时发布合并', () => {
  it('无覆盖时回退草稿通用 publishMode / scheduledAt', () => {
    const draft = makeDraft({
      publishMode: 'scheduled',
      scheduledAt: '2026-12-23T19:30:00+08:00',
    });
    const resolved = resolvePlatformContent(draft, 'xiaohongshu');
    expect(resolved.publishMode).toBe('scheduled');
    expect(resolved.scheduledAt).toBe('2026-12-23T19:30:00+08:00');
  });

  it('平台覆盖 publishMode / scheduledAt 优先（小红书 19:30、抖音 20:00）', () => {
    const draft = makeDraft({
      publishMode: 'scheduled',
      scheduledAt: '2026-12-23T18:00:00+08:00',
      platformOverrides: {
        xiaohongshu: { scheduledAt: '2026-12-23T19:30:00+08:00' },
        douyin: { scheduledAt: '2026-12-23T20:00:00+08:00' },
      },
    });
    expect(resolvePlatformContent(draft, 'xiaohongshu').scheduledAt).toBe(
      '2026-12-23T19:30:00+08:00',
    );
    expect(resolvePlatformContent(draft, 'douyin').scheduledAt).toBe('2026-12-23T20:00:00+08:00');
  });

  it('平台覆盖 immediate 时 scheduledAt 恒为 null（即使草稿/覆盖设置了时间）', () => {
    const draft = makeDraft({
      publishMode: 'scheduled',
      scheduledAt: '2026-12-23T19:30:00+08:00',
      platformOverrides: {
        douyin: { publishMode: 'immediate', scheduledAt: '2026-12-23T20:00:00+08:00' },
      },
    });
    const douyin = resolvePlatformContent(draft, 'douyin');
    expect(douyin.publishMode).toBe('immediate');
    expect(douyin.scheduledAt).toBeNull();
    // 未覆盖平台仍按通用定时
    expect(resolvePlatformContent(draft, 'xiaohongshu').scheduledAt).toBe(
      '2026-12-23T19:30:00+08:00',
    );
  });

  it('草稿 immediate 时即便覆盖设置了 scheduledAt 也解析为 null', () => {
    const draft = makeDraft({
      publishMode: 'immediate',
      scheduledAt: null,
      platformOverrides: { xiaohongshu: { scheduledAt: '2026-12-23T19:30:00+08:00' } },
    });
    const resolved = resolvePlatformContent(draft, 'xiaohongshu');
    expect(resolved.publishMode).toBe('immediate');
    expect(resolved.scheduledAt).toBeNull();
  });

  it('平台覆盖 scheduled 但时间留空时回退草稿通用定时时间', () => {
    const draft = makeDraft({
      publishMode: 'immediate',
      scheduledAt: '2026-12-23T19:30:00+08:00',
      platformOverrides: { douyin: { publishMode: 'scheduled', scheduledAt: '   ' } },
    });
    const resolved = resolvePlatformContent(draft, 'douyin');
    expect(resolved.publishMode).toBe('scheduled');
    expect(resolved.scheduledAt).toBe('2026-12-23T19:30:00+08:00');
  });
});

describe('PLATFORM_TAG_LIMITS 与 limitPlatformTags', () => {
  it('导出各平台上限常量：小红书 10 / 抖音 5', () => {
    expect(PLATFORM_TAG_LIMITS).toEqual({ xiaohongshu: 10, douyin: 5 });
  });

  it('清洗空白与前导 #、按序去重并统计截断数量', () => {
    const result = limitPlatformTags('douyin', [
      ' #育儿 ',
      '日常',
      '##育儿',
      '   ',
      '#',
      '好物',
      ' 攻略',
      '#生活',
      '额外1',
      '额外2',
    ]);
    expect(result).toEqual({
      tags: ['育儿', '日常', '好物', '攻略', '生活'],
      limit: 5,
      totalCount: 7,
      truncatedCount: 2,
    });
  });

  it('小红书 12 个标签截断为前 10 个，保持原序', () => {
    const raw = Array.from({ length: 12 }, (_, idx) => `话题${idx + 1}`);
    const draft = makeDraft({ commonTags: raw });
    const resolved = resolvePlatformContent(draft, 'xiaohongshu');
    expect(resolved.tags).toHaveLength(10);
    expect(resolved.tags).toEqual(raw.slice(0, 10));
  });

  it('抖音 6/7 个标签截断为前 5 个（含去重保序与平台覆盖）', () => {
    const sixTags = ['标签1', '#标签2', '标签1', '标签3', '标签4', '标签5', '标签6', '标签7'];
    const draft = makeDraft({ commonTags: sixTags });
    const douyin = resolvePlatformContent(draft, 'douyin');
    expect(douyin.tags).toEqual(['标签1', '标签2', '标签3', '标签4', '标签5']);

    const overridden = makeDraft({
      platformOverrides: {
        douyin: { tags: ['a', 'b', 'c', 'd', 'e', 'f'] },
      },
    });
    expect(resolvePlatformContent(overridden, 'douyin').tags).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('resolvePlatformContent 图文配乐合并', () => {
  it('默认回退草稿 musicMode=auto_instrumental、musicQuery=null', () => {
    const draft = makeDraft();
    const resolved = resolvePlatformContent(draft, 'douyin');
    expect(resolved.musicMode).toBe('auto_instrumental');
    expect(resolved.musicQuery).toBeNull();
  });

  it('custom 模式保留非空 musicQuery，平台覆盖优先且空串回退通用词', () => {
    const draft = makeDraft({
      musicMode: 'custom',
      musicQuery: '治愈 吉他 纯音乐',
      platformOverrides: {
        douyin: { musicMode: 'custom', musicQuery: '极简 钢琴 纯音乐' },
        xiaohongshu: { musicMode: 'custom', musicQuery: '   ' },
      },
    });
    const douyin = resolvePlatformContent(draft, 'douyin');
    expect(douyin.musicMode).toBe('custom');
    expect(douyin.musicQuery).toBe('极简 钢琴 纯音乐');

    const xhs = resolvePlatformContent(draft, 'xiaohongshu');
    expect(xhs.musicMode).toBe('custom');
    expect(xhs.musicQuery).toBe('治愈 吉他 纯音乐');
  });

  it('最终 musicMode 为 none 或 auto_instrumental 时 musicQuery 恒为 null', () => {
    const draft = makeDraft({
      musicMode: 'custom',
      musicQuery: '爵士 轻音乐 纯音乐',
      platformOverrides: {
        douyin: { musicMode: 'none', musicQuery: '不应保留' },
        xiaohongshu: { musicMode: 'auto_instrumental', musicQuery: '也不应保留' },
      },
    });
    const douyin = resolvePlatformContent(draft, 'douyin');
    expect(douyin.musicMode).toBe('none');
    expect(douyin.musicQuery).toBeNull();

    const xhs = resolvePlatformContent(draft, 'xiaohongshu');
    expect(xhs.musicMode).toBe('auto_instrumental');
    expect(xhs.musicQuery).toBeNull();
  });
});
describe('resolvePlatformContent 原创声明合并', () => {
  it('默认 originalDeclaration 为 false', () => {
    const resolved = resolvePlatformContent(makeDraft(), 'xiaohongshu');
    expect(resolved.originalDeclaration).toBe(false);
  });

  it('通用开启后双平台继承 true', () => {
    const draft = makeDraft({ originalDeclaration: true });
    expect(resolvePlatformContent(draft, 'xiaohongshu').originalDeclaration).toBe(true);
    expect(resolvePlatformContent(draft, 'douyin').originalDeclaration).toBe(true);
  });

  it('按平台覆写关闭/开启优先于通用设置', () => {
    const draft = makeDraft({
      originalDeclaration: true,
      platformOverrides: {
        xiaohongshu: { originalDeclaration: false },
        douyin: { originalDeclaration: true },
      },
    });
    expect(resolvePlatformContent(draft, 'xiaohongshu').originalDeclaration).toBe(false);
    expect(resolvePlatformContent(draft, 'douyin').originalDeclaration).toBe(true);

    const offDraft = makeDraft({
      originalDeclaration: false,
      platformOverrides: { douyin: { originalDeclaration: true } },
    });
    expect(resolvePlatformContent(offDraft, 'xiaohongshu').originalDeclaration).toBe(false);
    expect(resolvePlatformContent(offDraft, 'douyin').originalDeclaration).toBe(true);
  });
});
