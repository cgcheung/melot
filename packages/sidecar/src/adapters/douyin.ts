import type { Page } from 'playwright-core';
import type { ContentType, ResolvedPlatformContent } from '@melot/shared';
import {
  assertNotPublishSelector,
  assertSafeOriginalDeclarationElement,
  DEFAULT_TAG_TIMINGS,
  findFirstMatch,
  runCheckLoginStatus,
  runPreparePublish,
  type AdapterSelectorMap,
  type AdapterTagTiming,
  type AdapterUrlOptions,
  type LoginCheckResult,
  type OriginalDeclarationResult,
  type PlatformAdapter,
  type PrepareOptions,
  type PrepareResult,
} from './base';

/**
 * 抖音创作者中心选择器（集中管理，按序降级匹配）。
 * 平台改版时只需在此处热修候选数组。
 * 注意：这里刻意不包含任何「发布」按钮选择器 —— 本适配器绝不点击发布。
 */
const SELECTORS: AdapterSelectorMap = {
  loggedInIndicator: ['#user-avatar', '.avatar', '[class*="avatar"]', '.user-info'],
  loginForm: ['#login-panel', '.login-form', 'text=扫码登录'],
  captcha: [
    '.captcha-verify',
    '#captcha-box',
    '[class*="captcha"]',
    '[id*="captcha"]',
    '.secsdk-captcha-drag-wrapper',
  ],
  imageFileInput: [
    // 真实线上 upload?default-tab=3 图文 Tab 含 multiple 多图上传框
    'input[type="file"][multiple][accept*="image"]',
    'input[type="file"][multiple]',
    '#upload-input',
    'input[type="file"][accept*="image"]',
  ],
  videoFileInput: ['#video-upload-input', 'input[type="file"][accept*="video"]'],
  titleInput: ['#title-input', 'input.semi-input[placeholder="添加作品标题"]', 'input[placeholder*="标题"]'],
  bodyInput: [
    '#body-editor',
    'div.zone-container.editor-kit-container[contenteditable="true"]',
    '.zone-container[contenteditable="true"]',
    'div[contenteditable="true"]',
  ],
  topicInput: ['#topic-input', 'input[placeholder*="话题"]'],
  topicSuggestionItem: [
    '.mention-list-item',
    '[class*="hashtag"] [class*="item"]',
    '[class*="topic"] [class*="item"]',
  ],
  coverInput: ['#cover-input'],
  // 真实线上上传完成后自动跳转 /content/post/image 编辑页（semi 标题框 / editor-kit 正文）
  uploadComplete: [
    '[data-upload-complete]',
    '.upload-complete',
    'input.semi-input[placeholder="添加作品标题"]',
    'div.zone-container.editor-kit-container[contenteditable="true"]',
    '.preview-card',
    '[class*="uploaded"]',
  ],
  // 图文配乐选择入口与弹窗（仅选曲使用，绝不命中最终发布按钮）
  // 2026-12-23 真实线上 DOM：左侧表单静态标题为 span.title-content-*，右侧可点击入口为 container-right-* > span.action-*；
  // 弹窗为右侧抽屉 music-selector-container，每条歌曲卡片为 card-container-*（排除 left/right 子容器），hover 卡片后显现「使用」按钮
  musicOpenTrigger: [
    '#music-open-btn',
    '[class*="container-right"] span:text-is("选择音乐")',
    'span[class*="action-"]:text-is("选择音乐")',
    'div:has-text("点击添加合适作品风格音乐")',
  ],
  musicSearchInput: [
    '#music-search-input',
    'input[placeholder="搜索音乐"]',
    'input[placeholder*="搜索音乐"]',
    '[class*="music-selector-container"] input[placeholder*="搜索"]',
    '.semi-modal input[placeholder*="搜索"]',
  ],
  musicResultItem: [
    '.music-result-item',
    '[class*="music-selector-container"] [class*="card-container-"]:not([class*="card-container-left"]):not([class*="card-container-right"])',
    '[class*="music-item"]',
    '[class*="song-item"]',
  ],
  musicUseButton: [
    '[data-action="use-music"]',
    'button:has-text("使用")',
    'span.semi-button-content:text-is("使用")',
    'span:text-is("使用")',
    '[class*="use-btn"]',
  ],
  // 「定时发布」模式开关（仅勾选模式，绝不命中底部最终「发布/定时发布」提交按钮）
  // 真实 DOM：<label class="radio-...">定时发布</label> 内含 input[type="checkbox"].radio-native-...
  scheduleToggle: [
    'label:has-text("定时发布")',
    'input[type="radio"][name="publish-mode"][value="scheduled"]',
    'input[type="radio"][value="scheduled"]',
    '#schedule-publish-radio',
    '[data-testid="schedule-radio"]',
    '.schedule-mode-switch input[type="radio"]',
    'label:has-text("定时发布") input[type="radio"]',
  ],
  // 合并日期时间输入框（优先；真实值格式 YYYY-MM-DD HH:mm）
  scheduleDateTimeInput: [
    '#schedule-datetime-input',
    'input.semi-input[placeholder="日期和时间"]',
    'input[placeholder*="日期和时间"]',
    'input[type="datetime-local"][name*="schedule"]',
    '.schedule-time-picker input',
    'input[placeholder*="选择时间"]',
  ],
  // 拆分日期 / 时间双框（降级；抖音 Mock Fixture 使用此形态）
  scheduleDateInput: ['#schedule-date-input', 'input[type="date"][name*="schedule"]', '.schedule-date-picker input'],
  scheduleTimeInput: ['#schedule-time-input', 'input[type="time"][name*="schedule"]', '.schedule-time-picker input'],
};

/**
 * 抖音图文网页端（?default-tab=3）2026-12-23 实测仅有「自主声明」，
 * 无「原创声明」开关；仅在页面未来出现 .original / 含「原创声明」开关时尝试安全勾选，
 * 绝不误点「自主声明」或任何发布按钮。
 */
const ORIGINAL_DECLARATION_CARD_SELECTORS = [
  '.custom-switch-card:has-text("原创声明")',
  '.original:has-text("原创声明")',
  '[class*="original"]:has-text("原创声明")',
] as const;
const DOUYIN_ORIGINAL_DECLARATION_SWITCH = '.d-switch-simulator, [class*="switch"][class*="checked"]';
const DOUYIN_ORIGINAL_DECLARATION_CHECKBOX = 'input[type="checkbox"]';

const DEFAULT_LOGIN_URL = 'https://creator.douyin.com/login';
// 真实线上：upload?default-tab=3 直接落「发布图文」Tab（旧 /content/publish 命中非 multiple 单文件框）
const DEFAULT_IMAGE_TEXT_URL = 'https://creator.douyin.com/creator-micro/content/upload?default-tab=3';
const DEFAULT_VIDEO_URL = 'https://creator.douyin.com/creator-micro/content/upload';

export class DouyinAdapter implements PlatformAdapter {
  readonly platform = 'douyin' as const;
  readonly creatorLoginUrl: string;
  private readonly imageTextUrl: string;
  private readonly videoUrl: string;
  private readonly tagTiming: AdapterTagTiming;

  constructor(options: AdapterUrlOptions = {}) {
    this.creatorLoginUrl = options.loginUrl ?? DEFAULT_LOGIN_URL;
    this.imageTextUrl = options.imageTextPublishUrl ?? DEFAULT_IMAGE_TEXT_URL;
    this.videoUrl = options.videoPublishUrl ?? DEFAULT_VIDEO_URL;
    this.tagTiming = { ...DEFAULT_TAG_TIMINGS.douyin, ...options.tagTiming };
  }

  publishUrl(contentType: ContentType): string {
    return contentType === 'video' ? this.videoUrl : this.imageTextUrl;
  }

  async checkLoginStatus(page: Page): Promise<LoginCheckResult> {
    await page.goto(this.creatorLoginUrl, { waitUntil: 'domcontentloaded' });
    return runCheckLoginStatus(page, SELECTORS);
  }

  async setOriginalDeclaration(page: Page): Promise<OriginalDeclarationResult> {
    const match = await findFirstMatch(page, ORIGINAL_DECLARATION_CARD_SELECTORS, {
      state: 'visible',
      timeoutMs: 500,
    });
    if (!match) {
      return {
        status: 'skipped',
        detail: '抖音图文网页端暂未提供「原创声明」开关，已跳过。',
      };
    }
    const card = match.locator;
    await card.scrollIntoViewIfNeeded().catch(() => {});

    const isOn = async (): Promise<boolean> => {
      try {
        if ((await card.locator('.d-switch-simulator.checked').count()) > 0) return true;
        const checkbox = card.locator(DOUYIN_ORIGINAL_DECLARATION_CHECKBOX).first();
        return (await checkbox.count()) > 0 ? await checkbox.isChecked() : false;
      } catch {
        return false;
      }
    };
    if (await isOn()) {
      return { status: 'ok', detail: '原创声明已处于开启状态。' };
    }

    const switchLocator = card.locator(DOUYIN_ORIGINAL_DECLARATION_SWITCH).first();
    const checkboxLocator = card.locator(DOUYIN_ORIGINAL_DECLARATION_CHECKBOX).first();
    if ((await switchLocator.count()) > 0) {
      const selector = `${match.selector} ${DOUYIN_ORIGINAL_DECLARATION_SWITCH}`;
      assertNotPublishSelector(selector);
      await assertSafeOriginalDeclarationElement(switchLocator, selector);
      await switchLocator.click({ force: true });
    } else if ((await checkboxLocator.count()) > 0) {
      const selector = `${match.selector} ${DOUYIN_ORIGINAL_DECLARATION_CHECKBOX}`;
      assertNotPublishSelector(selector);
      await assertSafeOriginalDeclarationElement(checkboxLocator, selector);
      await checkboxLocator.click({ force: true });
    } else {
      return {
        status: 'skipped',
        detail: '抖音图文网页端暂未提供「原创声明」开关，已跳过。',
      };
    }
    await page.waitForTimeout(300);
    if (await isOn()) {
      return { status: 'ok', detail: '已开启抖音原创声明。' };
    }
    return {
      status: 'skipped',
      detail: '已尝试开启抖音原创声明但未生效，已跳过，请在发布前人工核对。',
    };
  }

  async preparePublish(
    page: Page,
    content: ResolvedPlatformContent,
    options: PrepareOptions = {},
  ): Promise<PrepareResult> {
    return runPreparePublish(
      page,
      SELECTORS,
      content,
      {
        ...options,
        platform: this.platform,
        tagTiming: { ...this.tagTiming, ...options.tagTiming },
        url: this.publishUrl(content.contentType),
      },
      { setOriginalDeclaration: (targetPage) => this.setOriginalDeclaration(targetPage) },
    );
  }
}
