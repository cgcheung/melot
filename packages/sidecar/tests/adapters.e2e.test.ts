import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import {
  resolvePlatformContent,
  toDatetimeLocalValue,
  validateScheduleTime,
  type Draft,
  type PlatformId,
} from '@melot/shared';
import { BrowserPool } from '../src/browser-pool';
import {
  findFirstMatch,
  findScheduleToggle,
  ForbiddenActionError,
  runPreparePublish,
  type AdapterTagTiming,
  type PlatformAdapter,
} from '../src/adapters/base';
import { XiaohongshuAdapter } from '../src/adapters/xiaohongshu';
import { DouyinAdapter } from '../src/adapters/douyin';
import { startFixtureServer, type FixtureServer } from './helpers/fixture-server';
import { resolveTestBrowser } from './helpers/browser';

interface FixtureState {
  uploads: string[];
  videoUploads: string[];
  coverUploads: string[];
  title: string;
  body: string;
  tags: string[];
  confirmedTopics: string[];
  bodySpacePresses: number;
  publishClicks: number;
  scheduleMode: string;
  scheduledDate: string;
  scheduledTime: string;
  scheduledSubmitClicks: number;
  scheduleEnterConfirms: number;
  musicSearchQueries?: string[];
  selectedMusic?: string;
  musicModalOpen?: boolean;
  staticTitleClicks?: number;
  hoveredMusicItems?: string[];
  bodyEscapePresses?: number;
  selfDeclarationClicks?: number;
  originalDeclaration?: boolean;
  originalDeclarationSwitchClicks?: number;
  originalDeclarationModalOpened?: number;
  originalDeclarationAgreementChecked?: number;
  originalDeclarationConfirmClicks?: number;
  stickyBarClicks?: number;
}

// Fixture 页面通过 window.__fixtureState 暴露状态；测试侧以 globalThis  cast 读取

// 1x1 透明 PNG（素材占位，Fixture 不校验图片内容）
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const VIDEO_BYTES = Buffer.from('fake-mp4-bytes-for-local-fixture');

// 刻意使用非字母序文件名，验证上传顺序与草稿顺序完全一致
const IMAGE_ORDER = ['z-first.png', 'a-second.png', 'm-third.png'] as const;

const NOW = '2026-12-22T08:00:00Z';

describe('适配器确定性 E2E（本地 Mock 创作者页 + 真实 Playwright）', () => {
  let fixture: FixtureServer;
  let mediaDir: string;
  let profilesRoot: string;
  let pool: BrowserPool;
  let imagePaths: string[];
  let videoPath: string;
  let coverPath: string;

  beforeAll(async () => {
    fixture = await startFixtureServer();
    mediaDir = await mkdtemp(path.join(os.tmpdir(), 'melot-media-'));
    profilesRoot = await mkdtemp(path.join(os.tmpdir(), 'melot-e2e-profiles-'));
    imagePaths = [];
    for (const name of IMAGE_ORDER) {
      const file = path.join(mediaDir, name);
      await writeFile(file, PNG_BYTES);
      imagePaths.push(file);
    }
    videoPath = path.join(mediaDir, 'clip.mp4');
    await writeFile(videoPath, VIDEO_BYTES);
    coverPath = path.join(mediaDir, 'cover.png');
    await writeFile(coverPath, PNG_BYTES);
    pool = new BrowserPool({
      profilesRoot,
      headless: true,
      ...resolveTestBrowser(),
    });
  });

  afterAll(async () => {
    await pool.close();
    await fixture.close();
    await rm(mediaDir, { recursive: true, force: true });
    await rm(profilesRoot, { recursive: true, force: true });
  });

  function makeDraft(overrides: Partial<Draft> = {}): Draft {
    return {
      id: 'draft-e2e',
      groupId: 'e2e-group-a',
      contentType: 'image_text',
      mediaFiles: [...imagePaths],
      coverPath: null,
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

  const FAST_NO_DROPDOWN_TIMING: Partial<AdapterTagTiming> = {
    typeDelayMs: 10,
    dropdownWaitMs: 80,
    beforeConfirmMs: 20,
    afterConfirmMs: 30,
    betweenTagsMs: 20,
  };

  const FAST_DROPDOWN_TIMING: Partial<AdapterTagTiming> = {
    typeDelayMs: 10,
    dropdownWaitMs: 900,
    beforeConfirmMs: 20,
    afterConfirmMs: 30,
    betweenTagsMs: 20,
  };

  function fixtureAdapter(
    platform: PlatformId,
    extra = '',
    tagTiming?: Partial<AdapterTagTiming>,
  ): PlatformAdapter {
    const pageName = platform === 'xiaohongshu' ? 'xiaohongshu.html' : 'douyin.html';
    const base = `${fixture.origin}/${pageName}`;
    const suffix = extra ? `&${extra.replace(/^\?/, '')}` : '';
    const options = {
      loginUrl: `${base}${extra}`,
      imageTextPublishUrl: `${base}?type=image_text${suffix}`,
      videoPublishUrl: `${base}?type=video${suffix}`,
      tagTiming,
    };
    return platform === 'xiaohongshu' ? new XiaohongshuAdapter(options) : new DouyinAdapter(options);
  }

  async function newPage(groupId: string, platform: PlatformId): Promise<Page> {
    const context = await pool.getContext(groupId, platform);
    return context.newPage();
  }

  const readState = (page: Page): Promise<FixtureState> =>
    page.evaluate(
      () => (globalThis as unknown as { __fixtureState: FixtureState }).__fixtureState,
    );

  async function expectNoPublish(page: Page): Promise<void> {
    const state = await readState(page);
    // 硬性回归红线：「发布」与「定时发布」最终提交按钮点击次数严格等于 0
    expect(state.publishClicks).toBe(0);
    expect(state.scheduledSubmitClicks).toBe(0);
    expect(await page.getAttribute('#publish-btn', 'data-publish-clicks')).toBeNull();
    expect(await page.getAttribute('#scheduled-submit-btn', 'data-scheduled-submit-clicks')).toBeNull();
    expect(page.isClosed()).toBe(false);
  }

  it('小红书图文：多图按序上传 + 平台覆盖文案 + 绝不点击发布', async () => {
    const draft = makeDraft({
      platformOverrides: {
        xiaohongshu: {
          title: '小红书专属标题',
          body: '小红书正文：平台覆盖生效',
          tags: ['小红书话题', '育儿'],
        },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');

    const state = await readState(page);
    expect(state.uploads).toEqual([...IMAGE_ORDER]);
    expect(state.title).toBe('小红书专属标题');
    expect(state.body).toBe('小红书正文：平台覆盖生效');
    expect(state.tags).toEqual(['小红书话题', '育儿']);
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书视频：正确上传 + 无覆盖时回退通用文案 + 绝不点击发布', async () => {
    const draft = makeDraft({ contentType: 'video', mediaFiles: [videoPath] });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');

    const state = await readState(page);
    expect(state.videoUploads).toEqual(['clip.mp4']);
    expect(state.title).toBe('通用标题');
    expect(state.body).toBe('通用正文');
    expect(state.tags).toEqual(['育儿', '日常']);
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音图文：多图按序上传 + 平台覆盖文案 + 封面上传 + 绝不点击发布', async () => {
    const draft = makeDraft({
      coverPath,
      platformOverrides: {
        douyin: { title: '抖音专属标题', body: '抖音正文：差异化文案', tags: ['抖音话题'] },
      },
    });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');

    const state = await readState(page);
    expect(state.uploads).toEqual([...IMAGE_ORDER]);
    expect(state.coverUploads).toEqual(['cover.png']);
    expect(state.title).toBe('抖音专属标题');
    expect(state.body).toBe('抖音正文：差异化文案');
    expect(state.tags).toEqual(['抖音话题']);
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音视频：正确上传 + 通用文案 + 绝不点击发布', async () => {
    const draft = makeDraft({ contentType: 'video', mediaFiles: [videoPath] });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');

    const state = await readState(page);
    expect(state.videoUploads).toEqual(['clip.mp4']);
    expect(state.title).toBe('通用标题');
    expect(state.body).toBe('通用正文');
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书登录态失效：prepare 与 check-status 均返回 needs_login', async () => {
    const adapter = fixtureAdapter('xiaohongshu', '?logged_in=0');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const content = resolvePlatformContent(makeDraft(), 'xiaohongshu');
    const prepared = await adapter.preparePublish(page, content);
    expect(prepared.status).toBe('needs_login');
    expect(prepared.message).toContain('登录');

    const checked = await adapter.checkLoginStatus(page);
    expect(checked.status).toBe('needs_login');
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音验证码/风控：prepare 与 check-status 均返回 needs_captcha（不绕过）', async () => {
    const adapter = fixtureAdapter('douyin', '?captcha=1');
    const page = await newPage('e2e-group-a', 'douyin');
    const content = resolvePlatformContent(makeDraft(), 'douyin');
    const prepared = await adapter.preparePublish(page, content);
    expect(prepared.status).toBe('needs_captcha');
    expect(prepared.message).toContain('手动完成验证');

    const checked = await adapter.checkLoginStatus(page);
    expect(checked.status).toBe('needs_captcha');
    await expectNoPublish(page);
    await page.close();
  });

  it('两平台已登录态检测返回 logged_in', async () => {
    for (const platform of ['xiaohongshu', 'douyin'] as const) {
      const page = await newPage('e2e-group-a', platform);
      const result = await fixtureAdapter(platform).checkLoginStatus(page);
      expect(result.status).toBe('logged_in');
      await page.close();
    }
  });

  it('选择器匹配失败：返回 failed 与中文人工接管提示，窗口保持打开', async () => {
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const content = resolvePlatformContent(makeDraft(), 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu', '?broken=1').preparePublish(page, content);
    expect(result.status).toBe('failed');
    expect(result.message).toContain('人工接管');
    expect(result.message).toContain('标题输入框');
    expect(page.isClosed()).toBe(false);
    const state = await readState(page);
    expect(state.publishClicks).toBe(0);
    await page.close();
  });

  it('用户手动关闭窗口后缓存失效：再次 getContext 重新拉起新实例', async () => {
    const first = await pool.getContext('e2e-close-group', 'xiaohongshu');
    const firstPage = await first.newPage();
    // 模拟用户在发布完成后手动关闭 Chrome 窗口
    await first.close();
    expect(firstPage.isClosed()).toBe(true);

    const second = await pool.getContext('e2e-close-group', 'xiaohongshu');
    expect(second).not.toBe(first);
    const page = await second.newPage();
    expect(page.isClosed()).toBe(false);
    await page.close();
  });

  it('不同账号组 / 平台的持久化上下文与 Profile 目录严格隔离', async () => {
    const contextA = await pool.getContext('e2e-group-a', 'xiaohongshu');
    const contextADouyin = await pool.getContext('e2e-group-a', 'douyin');
    expect(contextA).not.toBe(contextADouyin);
    // 同一 (groupId, platform) 复用同一持久化上下文
    expect(await pool.getContext('e2e-group-a', 'xiaohongshu')).toBe(contextA);

    const dirA = pool.profileDirFor('e2e-group-a', 'xiaohongshu');
    const dirB = pool.profileDirFor('e2e-group-b', 'xiaohongshu');
    expect(dirA).not.toBe(dirB);
    expect(dirA.startsWith(path.resolve(profilesRoot) + path.sep)).toBe(true);
    expect(dirB.startsWith(path.resolve(profilesRoot) + path.sep)).toBe(true);
  });

  /* ------------------------------ 定时发布 ------------------------------ */

  /** 生成一个相对当前时间 +2h 的未来本地定时串（保证 validateScheduleTime 通过）。 */
  function futureScheduledAt(): string {
    return toDatetimeLocalValue(new Date(Date.now() + 2 * 60 * 60 * 1000));
  }

  it('小红书图文：定时发布（多图上传/文案/定时勾选与填入/发布点击=0）', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    expect(validation.ok).toBe(true);
    const draft = makeDraft({
      coverPath,
      publishMode: 'scheduled',
      scheduledAt,
      platformOverrides: {
        xiaohongshu: { title: '小红书定时标题', body: '小红书定时正文', tags: ['定时话题'] },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);
    expect(result.message).toContain('已勾选定时发布');

    const state = await readState(page);
    expect(state.uploads).toEqual([...IMAGE_ORDER]);
    expect(state.coverUploads).toEqual(['cover.png']);
    expect(state.title).toBe('小红书定时标题');
    expect(state.body).toBe('小红书定时正文');
    expect(state.tags).toEqual(['定时话题']);
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }

    await expectNoPublish(page);
    await page.close();
  });

  it('抖音图文：定时发布（拆分日期/时间双框降级填入/发布点击=0）', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    expect(validation.ok).toBe(true);
    const draft = makeDraft({
      publishMode: 'scheduled',
      scheduledAt,
      platformOverrides: { douyin: { title: '抖音定时标题', body: '抖音定时正文' } },
    });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);
    expect(result.message).toContain('分别填入日期');

    const state = await readState(page);
    expect(state.uploads).toEqual([...IMAGE_ORDER]);
    expect(state.title).toBe('抖音定时标题');
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }

    await expectNoPublish(page);
    await page.close();
  });

  it('小红书视频：定时发布（视频上传/定时填入/发布点击=0）', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    const draft = makeDraft({
      contentType: 'video',
      mediaFiles: [videoPath],
      publishMode: 'scheduled',
      scheduledAt,
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    const state = await readState(page);
    expect(state.videoUploads).toEqual(['clip.mp4']);
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }
    await expectNoPublish(page);
    await page.close();
  });

  it('立即发布模式：不勾选定时控件', async () => {
    const draft = makeDraft({ publishMode: 'immediate', scheduledAt: null });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    const state = await readState(page);
    expect(state.scheduleMode).toBe('immediate');
    await expectNoPublish(page);
    await page.close();
  });

  it('定时控件缺失：返回 failed 与清晰人工接管提示，窗口保持打开且已填文案不丢失', async () => {
    const scheduledAt = futureScheduledAt();
    const draft = makeDraft({
      publishMode: 'scheduled',
      scheduledAt,
      platformOverrides: { xiaohongshu: { title: '已填标题', body: '已填正文' } },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu', '?no_schedule=1').preparePublish(page, content);
    expect(result.status).toBe('failed');
    expect(result.message).toContain('人工接管');
    expect(result.message).toContain('定时发布');
    expect(result.publishClicked).toBe(false);
    // 窗口保持打开，前面已填好的标题/正文/素材不丢失
    expect(page.isClosed()).toBe(false);
    const state = await readState(page);
    expect(state.title).toBe('已填标题');
    expect(state.body).toBe('已填正文');
    expect(state.uploads).toEqual([...IMAGE_ORDER]);
    await expectNoPublish(page);
    await page.close();
  });

  /* --------------------- 真实线上 DOM 校准回归（2026-12-22） --------------------- */

  it('小红书无独立话题框：话题自动内联写入 contenteditable 正文，发布点击=0', async () => {
    const draft = makeDraft({
      platformOverrides: {
        xiaohongshu: { title: '内联话题标题', body: '内联话题正文', tags: ['育儿', '日常'] },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu', '?no_topic=1', FAST_NO_DROPDOWN_TIMING).preparePublish(
      page,
      content,
    );
    expect(result.status).toBe('ready_for_manual_publish');
    const state = await readState(page);
    expect(state.tags).toEqual([]);
    expect(state.body).toContain('内联话题正文');
    expect(state.body).toContain('#育儿');
    expect(state.body).toContain('#日常');
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音无独立话题框：话题自动内联写入正文编辑器，发布点击=0', async () => {
    const draft = makeDraft({
      platformOverrides: {
        douyin: { title: '抖音内联标题', body: '抖音内联正文', tags: ['抖音话题'] },
      },
    });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin', '?no_topic=1', FAST_NO_DROPDOWN_TIMING).preparePublish(
      page,
      content,
    );
    expect(result.status).toBe('ready_for_manual_publish');
    const state = await readState(page);
    expect(state.tags).toEqual([]);
    expect(state.body).toContain('抖音内联正文');
    expect(state.body).toContain('#抖音话题');
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书普通文本日期框：选中旧值填入 YYYY-MM-DD HH:mm 并按 Enter 确认，发布点击=0', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    expect(validation.ok).toBe(true);
    const draft = makeDraft({ publishMode: 'scheduled', scheduledAt });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu', '?text_schedule=1').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    const state = await readState(page);
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }
    // 文本日期框必须经过 Enter 确认（框架受控状态更新）
    expect(state.scheduleEnterConfirms).toBeGreaterThanOrEqual(1);
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书定时开关已勾选：不会反手取消，定时时间照常填入，发布点击=0', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    const draft = makeDraft({ publishMode: 'scheduled', scheduledAt });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu', '?schedule_checked=1').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    const state = await readState(page);
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音定时 label 开关已勾选：不会反手取消，拆分日期/时间照常填入，发布点击=0', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    const draft = makeDraft({ publishMode: 'scheduled', scheduledAt });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin', '?schedule_checked=1').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    // 抖音优先命中 label:has-text("定时发布")，经关联 input 防反选勾选
    const toggle = await findScheduleToggle(page, ['label:has-text("定时发布")']);
    expect(toggle?.selector).toBe('label:has-text("定时发布")');
    const state = await readState(page);
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }
    await expectNoPublish(page);
    await page.close();
  });

  /* --------------------- 线上实跑 4 项问题回归测试 --------------------- */

  it('findFirstMatch 并联轮询：跳过缺失候选立即命中真实控件，共享总超时不叠加', async () => {
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    await page.goto(`${fixture.origin}/xiaohongshu.html?type=image_text`, {
      waitUntil: 'domcontentloaded',
    });

    // 1) 前置 3 个不存在的 Mock 候选 + 第 4 个真实可见控件，10s 总超时下应瞬间命中（< 1.5s）
    const startHit = Date.now();
    const match = await findFirstMatch(
      page,
      ['[data-never-exists-1]', '.never-exists-2', '#never-exists-3', '#title-input'],
      { timeoutMs: 10_000 },
    );
    const hitElapsed = Date.now() - startHit;
    expect(match?.selector).toBe('#title-input');
    expect(hitElapsed).toBeLessThan(1500);

    // 2) 全部不存在时共享 500ms 总超时（绝非 4 * 500ms = 2000ms）
    const startMiss = Date.now();
    const miss = await findFirstMatch(
      page,
      ['.miss-1', '.miss-2', '.miss-3', '.miss-4'],
      { timeoutMs: 500 },
    );
    const missElapsed = Date.now() - startMiss;
    expect(miss).toBeNull();
    expect(missElapsed).toBeLessThan(1300);
    await page.close();
  });

  it('多行正文话题内联写入（抖音 & 小红书）：全部话题严格位于正文末尾之后，绝不插进正文中间', async () => {
    const paragraphs = [
      '第一段：这是一段开篇正文，用来验证多行编辑器不会因为居中点击而被插入话题。',
      '第二段：核心工艺与材质解析，必须保持完整连续，不能出现任何话题打断。',
      '第三段：雾蓝质感实拍细节，多行折行测试段落。',
      '第四段：最后一段收尾总结，所有话题只能紧跟在此句之后。',
    ];
    const multilineBody = paragraphs.join('\n');
    const tags = ['生活方式', '工艺', '雾蓝', '长期主义'];

    for (const platform of ['douyin', 'xiaohongshu'] as const) {
      const draft = makeDraft({
        platformOverrides: {
          [platform]: {
            title: `${platform}多行内联标题`,
            body: multilineBody,
            tags,
          },
        },
      });
      const content = resolvePlatformContent(draft, platform);
      const page = await newPage('e2e-group-a', platform);
      const result = await fixtureAdapter(platform, '?no_topic=1', FAST_NO_DROPDOWN_TIMING).preparePublish(
        page,
        content,
      );
      expect(result.status).toBe('ready_for_manual_publish');

      const editorText = await page.locator('#body-editor').innerText();
      // 每一段原文保持完整且顺序正确
      let cursor = -1;
      for (const paragraph of paragraphs) {
        const idx = editorText.indexOf(paragraph);
        expect(idx).toBeGreaterThan(cursor);
        cursor = idx + paragraph.length;
      }
      // 最后一个段落之前的正文绝不能被任何话题打断
      const beforeEnd = editorText.slice(0, cursor);
      for (const tag of tags) {
        expect(beforeEnd).not.toContain(`#${tag}`);
      }
      // 所有话题严格位于最后一段之后且按原序完整落词
      const afterBody = editorText.slice(cursor);
      let tagCursor = -1;
      for (const tag of tags) {
        const idx = afterBody.indexOf(`#${tag}`);
        expect(idx).toBeGreaterThan(tagCursor);
        tagCursor = idx + tag.length + 1;
      }

      await expectNoPublish(page);
      await page.close();
    }
  });

  it('小红书真实 .post-time-wrapper + .d-switch-simulator 隐藏开关：滚动命中勾选并填入动态挂载日期框，发布点击=0', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    expect(validation.ok).toBe(true);
    const draft = makeDraft({ publishMode: 'scheduled', scheduledAt });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu', '?xhs_switch=1').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    // 真实线上隐藏开关 .post-time-wrapper input[type="checkbox"] 与动态挂载日期框均被命中
    const toggle = await findScheduleToggle(page, ['.post-time-wrapper input[type="checkbox"]']);
    expect(toggle?.selector).toBe('.post-time-wrapper input[type="checkbox"]');

    const state = await readState(page);
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }
    expect(state.scheduleEnterConfirms).toBeGreaterThanOrEqual(1);

    await expectNoPublish(page);
    await page.close();
  });

  it('findScheduleToggle 守卫不放松：命中带「定时发布」文本的最终提交按钮立即抛 FORBIDDEN_ACTION', async () => {
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    await page.goto(`${fixture.origin}/xiaohongshu.html?type=image_text`, {
      waitUntil: 'domcontentloaded',
    });
    // 故意传入带 schedule 关键字、但实际命中 <button id="scheduled-submit-btn">定时发布</button> 的选择器
    await expect(findScheduleToggle(page, ['#scheduled-submit-btn'])).rejects.toThrow(
      ForbiddenActionError,
    );
    await expectNoPublish(page);
    await page.close();
  });

  /* --------------------- 异步话题联想下拉 + 平台标签上限回归 --------------------- */

  it('小红书异步话题联想下拉（350ms 延迟）：等待下拉出现并逐一确认所有话题胶囊，发布点击=0', async () => {
    const tags = ['育儿', '日常', '好物分享'];
    const draft = makeDraft({
      platformOverrides: {
        xiaohongshu: { title: '异步联想标题', body: '异步联想正文第一段\n正文第二段', tags },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    // 使用线上默认节奏（dropdownWaitMs=2200）验证异步 350ms 下拉确认不漏单
    const result = await fixtureAdapter(
      'xiaohongshu',
      '?no_topic=1&topic_dropdown=1&topic_delay=350',
    ).preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const confirmed = await page
      .locator('#body-editor [data-confirmed-topic]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-confirmed-topic')));
    expect(confirmed).toEqual(tags);

    const state = await readState(page);
    expect(state.confirmedTopics).toEqual(tags);
    // 小红书精准命中官方话题胶囊后不再额外补按空格
    expect(state.bodySpacePresses).toBe(0);
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书话题联想精准匹配：下拉第 1 项为错词 #长期主义包、第 2 项才是 #长期主义 128万浏览，只点精确项，发布点击=0', async () => {
    const tags = ['长期主义'];
    const draft = makeDraft({
      platformOverrides: {
        xiaohongshu: { title: '精准匹配标题', body: '精准匹配正文', tags },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter(
      'xiaohongshu',
      '?no_topic=1&topic_dropdown=1&topic_delay=120&topic_decoy=1',
      FAST_DROPDOWN_TIMING,
    ).preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const confirmed = await page
      .locator('#body-editor [data-confirmed-topic]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-confirmed-topic')));
    expect(confirmed).toEqual(['长期主义']);

    const state = await readState(page);
    expect(state.confirmedTopics).toEqual(['长期主义']);
    expect(state.body).toContain('#长期主义');
    expect(state.body).not.toContain('长期主义包');
    expect(state.bodySpacePresses).toBe(0);
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书话题联想无精确匹配：下拉只有长尾词 #雾蓝拼接连帽短外套 时绝不误点，正文保留 #雾蓝，发布点击=0', async () => {
    const tags = ['雾蓝'];
    const draft = makeDraft({
      platformOverrides: {
        xiaohongshu: { title: '长尾错词标题', body: '长尾错词正文', tags },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter(
      'xiaohongshu',
      '?no_topic=1&topic_dropdown=1&topic_delay=120&topic_longtail=1',
      FAST_DROPDOWN_TIMING,
    ).preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const capsuleCount = await page.locator('#body-editor [data-confirmed-topic]').count();
    expect(capsuleCount).toBe(0);

    const state = await readState(page);
    expect(state.confirmedTopics).toEqual([]);
    expect(state.body).toContain('#雾蓝');
    expect(state.body).not.toContain('拼接连帽短外套');
    // 未命中联想走回退分支：Escape 收起下拉后按一次 Space 确认纯文本原词并正常分隔
    expect(state.bodyEscapePresses).toBeGreaterThanOrEqual(1);
    expect(state.bodySpacePresses).toBe(1);
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音异步话题联想下拉（350ms 延迟）：等待下拉出现并逐一确认所有话题胶囊，发布点击=0', async () => {
    const tags = ['抖音话题', '生活记录', '干货'];
    const draft = makeDraft({
      platformOverrides: {
        douyin: { title: '抖音异步联想标题', body: '抖音异步联想正文', tags },
      },
    });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter(
      'douyin',
      '?no_topic=1&topic_dropdown=1&topic_delay=350',
    ).preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const confirmed = await page
      .locator('#body-editor [data-confirmed-topic]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-confirmed-topic')));
    expect(confirmed).toEqual(tags);

    const state = await readState(page);
    expect(state.confirmedTopics).toEqual(tags);
    // 精准命中联想胶囊后不再额外补按空格
    expect(state.bodySpacePresses).toBe(0);
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书精准命中联想胶囊后不再补按 Space（含尾部 NBSP 也不额外补按），发布点击=0', async () => {
    const fastDropdownTiming: Partial<AdapterTagTiming> = {
      typeDelayMs: 10,
      dropdownWaitMs: 1200,
      beforeConfirmMs: 40,
      afterConfirmMs: 50,
      betweenTagsMs: 30,
    };

    // 1) 小红书：胶囊节点内带尾部 NBSP（\u00a0），精准命中官方胶囊后不再额外补按 Space
    const xhsTags = ['育儿', '日常', '好物分享'];
    const xhsDraft = makeDraft({
      platformOverrides: {
        xiaohongshu: { title: '小红书空格分隔标题', body: '小红书空格分隔正文', tags: xhsTags },
      },
    });
    const xhsContent = resolvePlatformContent(xhsDraft, 'xiaohongshu');
    const xhsPage = await newPage('e2e-group-a', 'xiaohongshu');
    const xhsResult = await fixtureAdapter(
      'xiaohongshu',
      '?no_topic=1&topic_dropdown=1&topic_delay=120&capsule_nbsp=1',
      fastDropdownTiming,
    ).preparePublish(xhsPage, xhsContent);
    expect(xhsResult.status).toBe('ready_for_manual_publish');
    expect(xhsResult.publishClicked).toBe(false);

    const xhsState = await readState(xhsPage);
    expect(xhsState.confirmedTopics).toEqual(xhsTags);
    expect(xhsState.bodySpacePresses).toBe(0);

    const xhsCapsules = await xhsPage.locator('#body-editor [data-confirmed-topic]').evaluateAll((els) =>
      els.map((el) => {
        let between = '';
        let cursor = el.nextSibling;
        while (cursor && cursor.nodeType === 3) {
          between += cursor.nodeValue ?? '';
          cursor = cursor.nextSibling;
        }
        return {
          topic: el.getAttribute('data-confirmed-topic'),
          capsuleText: el.textContent ?? '',
          afterText: between,
        };
      }),
    );
    expect(xhsCapsules.map((item) => item.topic)).toEqual(xhsTags);
    for (const item of xhsCapsules) {
      expect(item.capsuleText).toBe(`#${item.topic}\u00a0`);
      // 胶囊确认后不再插入额外空格，胶囊后的文本节点仅为切换标签留下的换行
      expect(item.afterText).toBe('');
    }
    const xhsEditorText = await xhsPage.locator('#body-editor').innerText();
    expect(xhsEditorText).toMatch(/#育儿[ \u00a0]*#日常[ \u00a0]*#好物分享[ \u00a0]*$/);
    await expectNoPublish(xhsPage);
    await xhsPage.close();

    // 2) 抖音：精准命中联想胶囊后同样不额外补按 Space
    const dyTags = ['抖音话题', '生活记录'];
    const dyDraft = makeDraft({
      platformOverrides: {
        douyin: { title: '抖音原行为标题', body: '抖音原行为正文', tags: dyTags },
      },
    });
    const dyContent = resolvePlatformContent(dyDraft, 'douyin');
    const dyPage = await newPage('e2e-group-a', 'douyin');
    const dyResult = await fixtureAdapter(
      'douyin',
      '?no_topic=1&topic_dropdown=1&topic_delay=120&capsule_nbsp=1',
      fastDropdownTiming,
    ).preparePublish(dyPage, dyContent);
    expect(dyResult.status).toBe('ready_for_manual_publish');
    expect(dyResult.publishClicked).toBe(false);

    const dyState = await readState(dyPage);
    expect(dyState.confirmedTopics).toEqual(dyTags);
    expect(dyState.bodySpacePresses).toBe(0);
    await expectNoPublish(dyPage);
    await dyPage.close();
  });

  it('平台标签上限 E2E 兜底：小红书传入 12 个只填前 10 个、抖音传入 7 个只填前 5 个，发布点击=0', async () => {
    const fastDropdownTiming: Partial<AdapterTagTiming> = {
      typeDelayMs: 10,
      dropdownWaitMs: 1200,
      beforeConfirmMs: 40,
      afterConfirmMs: 50,
      betweenTagsMs: 30,
    };

    // 1) 小红书直接传入 12 个标签（校验适配器层兜底截断 + 异步下拉确认前 10 个）
    const twelveTags = Array.from({ length: 12 }, (_, idx) => `小红书标签${idx + 1}`);
    const xhsContent = {
      ...resolvePlatformContent(makeDraft(), 'xiaohongshu'),
      tags: twelveTags,
    };
    const xhsPage = await newPage('e2e-group-a', 'xiaohongshu');
    const xhsResult = await fixtureAdapter(
      'xiaohongshu',
      '?no_topic=1&topic_dropdown=1&topic_delay=200',
      fastDropdownTiming,
    ).preparePublish(xhsPage, xhsContent);
    expect(xhsResult.status).toBe('ready_for_manual_publish');
    expect(xhsResult.publishClicked).toBe(false);
    const xhsConfirmed = await xhsPage
      .locator('#body-editor [data-confirmed-topic]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-confirmed-topic')));
    expect(xhsConfirmed).toEqual(twelveTags.slice(0, 10));
    await expectNoPublish(xhsPage);
    await xhsPage.close();

    // 2) 抖音直接传入 7 个标签（校验适配器层兜底截断 + 异步下拉确认前 5 个）
    const sevenTags = Array.from({ length: 7 }, (_, idx) => `抖音标签${idx + 1}`);
    const dyContent = {
      ...resolvePlatformContent(makeDraft(), 'douyin'),
      tags: sevenTags,
    };
    const dyPage = await newPage('e2e-group-a', 'douyin');
    const dyResult = await fixtureAdapter(
      'douyin',
      '?no_topic=1&topic_dropdown=1&topic_delay=200',
      fastDropdownTiming,
    ).preparePublish(dyPage, dyContent);
    expect(dyResult.status).toBe('ready_for_manual_publish');
    expect(dyResult.publishClicked).toBe(false);
    const dyConfirmed = await dyPage
      .locator('#body-editor [data-confirmed-topic]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-confirmed-topic')));
    expect(dyConfirmed).toEqual(sevenTags.slice(0, 5));
    await expectNoPublish(dyPage);
    await dyPage.close();
  });

  /* ------------------------- 方案 1：抖音图文纯音乐配乐 ------------------------- */

  it('抖音图文 auto_instrumental：极简杂志感草稿自动推导「极简 钢琴 纯音乐」并避开 DJ 神曲精准选中纯音乐，发布点击=0', async () => {
    const draft = makeDraft({
      commonTitle: '黑白极简杂志感 · 慢造亚麻工艺',
      commonBody: '设计师面料与留白建筑美学，记录克制质感穿搭。',
      commonTags: ['极简美学', '设计师品牌'],
      musicMode: 'auto_instrumental',
      musicQuery: null,
    });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin', '?music_stay_open=1').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    expect(state.musicSearchQueries).toEqual(['极简 钢琴 纯音乐']);
    expect(state.selectedMusic).toBe('极简钢琴纯音乐 · 慢造氛围');
    expect(await page.locator('#selected-music-name').textContent()).toBe('极简钢琴纯音乐 · 慢造氛围');
    // 即使弹窗未自动关闭，适配器也会按一次 Escape 收起
    expect(state.musicModalOpen).toBe(false);
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音图文 custom 模式按自定义关键词搜索选中；none 模式跳过配乐，发布点击=0', async () => {
    // 1) custom 模式
    const customDraft = makeDraft({
      musicMode: 'custom',
      musicQuery: '治愈 吉他 纯音乐',
    });
    const customContent = resolvePlatformContent(customDraft, 'douyin');
    const customPage = await newPage('e2e-group-a', 'douyin');
    const customResult = await fixtureAdapter('douyin').preparePublish(customPage, customContent);
    expect(customResult.status).toBe('ready_for_manual_publish');
    expect(customResult.publishClicked).toBe(false);

    const customState = await readState(customPage);
    expect(customState.musicSearchQueries).toEqual(['治愈 吉他 纯音乐']);
    expect(customState.selectedMusic).toBe('极简钢琴纯音乐 · 慢造氛围');
    expect(await customPage.locator('#selected-music-name').textContent()).toBe(
      '极简钢琴纯音乐 · 慢造氛围',
    );
    await expectNoPublish(customPage);
    await customPage.close();

    // 2) none 模式
    const noneDraft = makeDraft({
      musicMode: 'none',
      musicQuery: null,
    });
    const noneContent = resolvePlatformContent(noneDraft, 'douyin');
    const nonePage = await newPage('e2e-group-a', 'douyin');
    const noneResult = await fixtureAdapter('douyin').preparePublish(nonePage, noneContent);
    expect(noneResult.status).toBe('ready_for_manual_publish');

    const noneState = await readState(nonePage);
    expect(noneState.musicSearchQueries).toEqual([]);
    expect(noneState.selectedMusic).toBe('');
    expect(await nonePage.locator('#selected-music-name').textContent()).toBe('未选择音乐');
    await expectNoPublish(nonePage);
    await nonePage.close();
  });

  it('小红书图文默认配乐跳过不报错且发布点击=0', async () => {
    const draft = makeDraft({
      musicMode: 'auto_instrumental',
      commonTitle: '极简家居质感分享',
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音页面缺失配乐入口时配乐降级跳过，不中断后续定时填入与发布前核对', async () => {
    const scheduledAt = futureScheduledAt();
    const validation = validateScheduleTime(scheduledAt);
    expect(validation.ok).toBe(true);
    const draft = makeDraft({
      publishMode: 'scheduled',
      scheduledAt,
      musicMode: 'auto_instrumental',
    });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin', '?no_music=1').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    expect(state.scheduleMode).toBe('scheduled');
    if (validation.ok) {
      expect(state.scheduledDate).toBe(validation.date);
      expect(state.scheduledTime).toBe(validation.time);
    }
    await expectNoPublish(page);
    await page.close();
  });

  it('配乐选择器守卫：musicOpenTrigger / musicUseButton 指向发布按钮立即抛 FORBIDDEN_ACTION', async () => {
    const page = await newPage('e2e-group-a', 'douyin');
    const content = resolvePlatformContent(makeDraft({ musicMode: 'auto_instrumental' }), 'douyin');
    const baseSelectors = {
      loggedInIndicator: ['#user-avatar'],
      loginForm: ['#login-panel'],
      captcha: ['.captcha-verify'],
      imageFileInput: ['#upload-input'],
      videoFileInput: ['#video-upload-input'],
      titleInput: ['#title-input'],
      bodyInput: ['#body-editor'],
      topicInput: ['#topic-input'],
      coverInput: ['#cover-input'],
      uploadComplete: ['[data-upload-complete]'],
      scheduleToggle: ['label:has-text("定时发布")'],
      scheduleDateTimeInput: ['#schedule-datetime-input'],
      scheduleDateInput: ['#schedule-date-input'],
      scheduleTimeInput: ['#schedule-time-input'],
      musicSearchInput: ['#music-search-input'],
      musicResultItem: ['.music-result-item'],
    };

    await expect(
      runPreparePublish(
        page,
        {
          ...baseSelectors,
          musicOpenTrigger: ['#publish-btn'],
          musicUseButton: ['[data-action="use-music"]'],
        },
        content,
        { platform: 'douyin', url: `${fixture.origin}/douyin.html?type=image_text` },
      ),
    ).rejects.toThrow(ForbiddenActionError);

    await expect(
      runPreparePublish(
        page,
        {
          ...baseSelectors,
          musicOpenTrigger: ['#music-open-btn'],
          musicUseButton: ['button:has-text("发布")'],
        },
        content,
        { platform: 'douyin', url: `${fixture.origin}/douyin.html?type=image_text` },
      ),
    ).rejects.toThrow(ForbiddenActionError);

    await expectNoPublish(page);
    await page.close();
  });

  /* --------------------- 2026-12-23 真机校准回归 --------------------- */

  it('小红书 SPA 延迟水合（1300ms 后挂载上传框）：upload_media 越过旧 500ms 默认阈值并在 12s 超时内成功上传，发布点击=0', async () => {
    const draft = makeDraft({
      platformOverrides: {
        xiaohongshu: { title: '延迟水合标题', body: '延迟水合正文', tags: ['育儿'] },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    // auth_check 约耗时 600ms，因此设 delay_upload=1300 确保 upload_media 本身需等待 >500ms（旧默认值会超时失败）
    const result = await fixtureAdapter('xiaohongshu', '?delay_upload=1300').preparePublish(
      page,
      content,
    );
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    expect(state.uploads).toEqual([...IMAGE_ORDER]);
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音真实线上配乐抽屉 DOM：避开左侧静态标题、等待搜索刷新、hover 显现「使用」按钮并收起抽屉，发布点击=0', async () => {
    const draft = makeDraft({
      commonTitle: '黑白极简杂志感 · 慢造亚麻工艺',
      commonBody: '设计师面料与留白建筑美学，记录克制质感穿搭。',
      commonTags: ['极简美学', '设计师品牌'],
      musicMode: 'auto_instrumental',
      musicQuery: null,
    });
    const content = resolvePlatformContent(draft, 'douyin');
    const page = await newPage('e2e-group-a', 'douyin');
    // music_live_dom=1：真实线上 DOM 结构；music_stay_open=1&music_no_esc=1：验证关闭图标兜底收起抽屉
    const result = await fixtureAdapter(
      'douyin',
      '?music_live_dom=1&music_stay_open=1&music_no_esc=1',
    ).preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    // 绝不误点左侧静态表单标题 <span class="title-content-...">选择音乐</span>
    expect(state.staticTitleClicks).toBe(0);
    // 搜索词正确提交且跳过了默认推荐列表，hover 命中最高分纯音乐卡片并显现「使用」按钮
    expect(state.musicSearchQueries).toEqual(['极简 钢琴 纯音乐']);
    expect(state.hoveredMusicItems).toContain('极简钢琴纯音乐 · 慢造氛围');
    expect(state.selectedMusic).toBe('极简钢琴纯音乐 · 慢造氛围');
    expect(await page.locator('#selected-music-name').textContent()).toBe('极简钢琴纯音乐 · 慢造氛围');
    // 即使 Escape 未能关闭，抽屉右上角关闭图标也能安全收起抽屉
    expect(state.musicModalOpen).toBe(false);
    await expectNoPublish(page);
    await page.close();
  });

  /* --------------------- 2026-12-23 原创声明真实 DOM 回归 --------------------- */

  it('小红书原创声明 originalDeclaration=true：自动开启开关、勾选协议并点击「声明原创」，弹窗关闭且开关保持开启，发布点击=0', async () => {
    const draft = makeDraft({
      originalDeclaration: true,
      platformOverrides: {
        xiaohongshu: { title: '原创声明标题', body: '原创声明正文', tags: ['育儿'] },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    expect(content.originalDeclaration).toBe(true);
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    expect(state.originalDeclaration).toBe(true);
    expect(state.originalDeclarationModalOpened).toBeGreaterThanOrEqual(1);
    expect(state.originalDeclarationAgreementChecked).toBeGreaterThanOrEqual(1);
    expect(state.originalDeclarationConfirmClicks).toBe(1);
    expect(await page.locator('.custom-switch-card:has-text("原创声明") .d-switch-simulator.checked').count()).toBe(1);
    expect(await page.locator('#original-declaration-checkbox').isChecked()).toBe(true);
    expect(await page.locator('#original-declaration-modal').isVisible()).toBe(false);
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书原创声明：卡片位于长页面底部并被吸底栏遮挡时，先滚动到视口中央再常规点击开关，绝不触碰吸底发布栏，发布点击=0', async () => {
    const draft = makeDraft({
      originalDeclaration: true,
      platformOverrides: {
        xiaohongshu: { title: '吸底栏遮挡标题', body: '吸底栏遮挡正文', tags: ['育儿', '日常'] },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu', '?sticky_bar=1').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    expect(state.originalDeclaration).toBe(true);
    expect(state.originalDeclarationModalOpened).toBeGreaterThanOrEqual(1);
    expect(state.originalDeclarationConfirmClicks).toBe(1);
    expect(state.stickyBarClicks ?? 0).toBe(0);
    expect(await page.locator('#original-declaration-modal').isVisible()).toBe(false);
    expect(await page.locator('#original-declaration-checkbox').isChecked()).toBe(true);

    // 卡片被滚动到视口中央，远离底部吸底栏
    // 确认是常规点击 .d-switch-simulator 生效（而非降级 checkbox），且卡片已滚到吸底栏上方
    expect(state.originalDeclarationSwitchClicks).toBe(1);
    const cardBox = await page.locator('.custom-switch-card:has-text("原创声明")').first().boundingBox();
    const stickyBox = await page.locator('#sticky-bottom-bar').boundingBox();
    expect(cardBox).toBeTruthy();
    expect(stickyBox).toBeTruthy();
    if (cardBox && stickyBox) {
      expect(cardBox.y + cardBox.height).toBeLessThan(stickyBox.y);
    }
    await expectNoPublish(page);
    await page.close();
  });

  it('小红书原创声明 originalDeclaration=false：不开启开关，发布点击=0', async () => {
    const draft = makeDraft({
      originalDeclaration: false,
      platformOverrides: {
        xiaohongshu: { title: '未开启原创标题', body: '未开启原创正文', tags: ['育儿'] },
      },
    });
    const content = resolvePlatformContent(draft, 'xiaohongshu');
    const page = await newPage('e2e-group-a', 'xiaohongshu');
    const result = await fixtureAdapter('xiaohongshu').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    expect(state.originalDeclaration).toBe(false);
    expect(state.originalDeclarationSwitchClicks ?? 0).toBe(0);
    expect(state.originalDeclarationModalOpened ?? 0).toBe(0);
    expect(await page.locator('.custom-switch-card:has-text("原创声明") .d-switch-simulator.checked').count()).toBe(0);
    await expectNoPublish(page);
    await page.close();
  });

  it('抖音原创声明 originalDeclaration=true：优雅跳过，不误点自主声明，发布点击=0', async () => {
    const draft = makeDraft({
      originalDeclaration: true,
      platformOverrides: {
        douyin: { title: '抖音原创标题', body: '抖音原创正文', tags: ['育儿'] },
      },
    });
    const content = resolvePlatformContent(draft, 'douyin');
    expect(content.originalDeclaration).toBe(true);
    const page = await newPage('e2e-group-a', 'douyin');
    const result = await fixtureAdapter('douyin').preparePublish(page, content);
    expect(result.status).toBe('ready_for_manual_publish');
    expect(result.publishClicked).toBe(false);

    const state = await readState(page);
    expect(state.selfDeclarationClicks ?? 0).toBe(0);
    await expectNoPublish(page);
    await page.close();
  });
});