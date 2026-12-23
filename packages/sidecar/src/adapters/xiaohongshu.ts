import type { Locator, Page } from 'playwright-core';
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
 * 小红书创作者服务平台选择器（集中管理，按序降级匹配）。
 * 平台改版时只需在此处热修候选数组。
 * 注意：这里刻意不包含任何「发布」按钮选择器 —— 本适配器绝不点击发布。
 */
const SELECTORS: AdapterSelectorMap = {
  loggedInIndicator: ['#user-avatar', '.user-avatar', '.creator-info .avatar', 'img[class*="avatar"]'],
  loginForm: ['#login-form', '.login-form', 'input[placeholder*="手机号"]', '.qrcode-login'],
  captcha: [
    '#captcha-box',
    '[class*="captcha"]',
    '[id*="captcha"]',
    '.verify-slider',
    '.secsdk-captcha-drag-wrapper',
  ],
  imageFileInput: [
    '#upload-input',
    // 真实页面 accept=".jpg,.jpeg,.png,.webp"（不含 image 字样）
    'input.upload-input[type="file"]',
    'input[type="file"][accept*=".jpg"]',
    'input[type="file"][multiple][accept*="image"]',
    'input[type="file"][accept*="image"]',
  ],
  videoFileInput: ['#video-upload-input', 'input[type="file"][accept*="video"]'],
  titleInput: ['#title-input', 'input.d-text[placeholder*="填写标题"]', 'input[placeholder*="标题"]'],
  bodyInput: [
    '#body-editor',
    'div.tiptap.ProseMirror[contenteditable="true"]',
    '.ql-editor[contenteditable="true"]',
    'div[contenteditable="true"]',
  ],
  topicInput: ['#topic-input', 'input[placeholder*="话题"]'],
  topicSuggestionItem: [
    '#creator-editor-topic-container .item',
    '.ql-mention-list-item',
    '.topic-item',
    '[class*="topic"] [class*="item"]',
    '.tippy-box [class*="item"]',
    '.d-popover [class*="item"]',
  ],
  coverInput: ['#cover-input'],
  // 真实小红书上传完成后才挂载编辑表单（标题框 / tiptap 正文编辑器）
  uploadComplete: [
    '[data-upload-complete]',
    '.upload-complete',
    'input.d-text[placeholder*="填写标题"]',
    'div.tiptap.ProseMirror[contenteditable="true"]',
    '.img-list .img-item',
    '.video-preview',
  ],
  // 「定时发布」模式开关（仅勾选模式，绝不命中底部最终「发布/定时发布」提交按钮）
  // 真实 DOM：.post-time-wrapper 内 <input type="checkbox" value="true">，点击后挂载 .date-picker-container
  scheduleToggle: [
    '.post-time-wrapper input[type="checkbox"]',
    'input[type="radio"][name="publish-mode"][value="scheduled"]',
    'input[type="radio"][value="scheduled"]',
    '#schedule-publish-radio',
    '[data-testid="schedule-publish-radio"]',
    '.schedule-mode-radio input[type="radio"]',
    'label:has-text("定时发布") input[type="radio"]',
    'label:has-text("定时发布") input[type="checkbox"]',
  ],
  // 合并日期时间输入框（优先；真实值格式 YYYY-MM-DD HH:mm）
  scheduleDateTimeInput: [
    '#schedule-datetime-input',
    '.post-time-wrapper .date-picker-container input.d-text',
    '.post-time-wrapper .d-datepicker-input-filter input',
    'input[type="datetime-local"][name*="schedule"]',
    '.schedule-time-picker input',
    'input[placeholder*="选择时间"]',
  ],
  // 拆分日期 / 时间双框（降级）
  scheduleDateInput: ['#schedule-date-input', 'input[type="date"][name*="schedule"]', '.schedule-date-picker input'],
  scheduleTimeInput: ['#schedule-time-input', 'input[type="time"][name*="schedule"]', '.schedule-time-picker input'],
};

/**
 * 小红书「原创声明」真实 DOM（2026-12-23 探针校准）：
 * 卡片 .custom-switch-card:has-text("原创声明") 内含 .d-switch-simulator + input[type=checkbox]；
 * 点击开关后弹出 .d-modal（内含 .originalContainer 协议复选框与「声明原创」确认按钮）。
 * 所有点击前都会经过 FORBIDDEN_ACTION 安全校验，绝不触碰发布按钮。
 */
const ORIGINAL_DECLARATION_SELECTORS = {
  card: '.custom-switch-card:has-text("原创声明")',
  switchSimulator: '.custom-switch-card:has-text("原创声明") .d-switch-simulator',
  switchContainer: '.custom-switch-card:has-text("原创声明") .d-switch',
  checkbox: '.custom-switch-card:has-text("原创声明") input[type="checkbox"]',
  modal: ['.d-modal:has(.originalContainer)', '.originalContainer', '.d-modal:has-text("原创声明")'] as const,
  agreementSimulator: '.originalContainer .d-checkbox-simulator',
  agreementCheckbox: '.originalContainer .d-checkbox input[type="checkbox"]',
  confirmButton: 'button:has-text("声明原创")',
} as const;

async function isOriginalDeclarationOn(card: Locator): Promise<boolean> {
  try {
    if ((await card.locator('.d-switch-simulator.checked').count()) > 0) return true;
    const checkbox = card.locator('input[type="checkbox"]').first();
    if ((await checkbox.count()) > 0) return await checkbox.isChecked();
  } catch {
    // 忽略临时 DOM 变动
  }
  return false;
}

const DEFAULT_LOGIN_URL = 'https://creator.xiaohongshu.com/login?source=official';
// 真实线上：?from=tab_switch&target=image 落图文页（旧 ?source=official 默认落视频页）
const DEFAULT_IMAGE_TEXT_URL =
  'https://creator.xiaohongshu.com/publish/publish?from=tab_switch&target=image';
const DEFAULT_VIDEO_URL =
  'https://creator.xiaohongshu.com/publish/publish?from=tab_switch&target=video';

export class XiaohongshuAdapter implements PlatformAdapter {
  readonly platform = 'xiaohongshu' as const;
  readonly creatorLoginUrl: string;
  private readonly imageTextUrl: string;
  private readonly videoUrl: string;
  private readonly tagTiming: AdapterTagTiming;

  constructor(options: AdapterUrlOptions = {}) {
    this.creatorLoginUrl = options.loginUrl ?? DEFAULT_LOGIN_URL;
    this.imageTextUrl = options.imageTextPublishUrl ?? DEFAULT_IMAGE_TEXT_URL;
    this.videoUrl = options.videoPublishUrl ?? DEFAULT_VIDEO_URL;
    this.tagTiming = { ...DEFAULT_TAG_TIMINGS.xiaohongshu, ...options.tagTiming };
  }

  publishUrl(contentType: ContentType): string {
    return contentType === 'video' ? this.videoUrl : this.imageTextUrl;
  }

  async checkLoginStatus(page: Page): Promise<LoginCheckResult> {
    await page.goto(this.creatorLoginUrl, { waitUntil: 'domcontentloaded' });
    return runCheckLoginStatus(page, SELECTORS);
  }

  async setOriginalDeclaration(page: Page): Promise<OriginalDeclarationResult> {
    const cardSelector = ORIGINAL_DECLARATION_SELECTORS.card;
    assertNotPublishSelector(cardSelector);
    const card = page.locator(cardSelector).first();
    try {
      await card.waitFor({ state: 'visible', timeout: 2000 });
    } catch {
      return {
        status: 'skipped',
        detail: '当前页面未找到原创声明开关，已跳过。',
      };
    }

    if (await isOriginalDeclarationOn(card)) {
      return {
        status: 'ok',
        detail: '原创声明已处于开启状态。',
      };
    }

    // 将卡片滚动到视口正中央（配合短等待），彻底远离底部吸底栏（暂存离开 / 发布）的遮挡
    await card
      .evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
      .catch(() => {});
    await page.waitForTimeout(250);

    const hasVisibleModal = async (): Promise<boolean> => {
      for (const selector of ORIGINAL_DECLARATION_SELECTORS.modal) {
        const visible = await page
          .locator(selector)
          .first()
          .isVisible()
          .catch(() => false);
        if (visible) return true;
      }
      return false;
    };

    /** 点击后 500ms 内检测到弹窗出现或开关已变为开启即视为生效。 */
    const waitForDeclarationEffect = async (timeoutMs: number): Promise<boolean> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        if ((await hasVisibleModal()) || (await isOriginalDeclarationOn(card))) return true;
        const remaining = deadline - Date.now();
        if (remaining <= 0) return false;
        await page.waitForTimeout(Math.min(80, remaining));
      }
    };

    // 优先对 .d-switch-simulator 执行常规可见点击（不走 force 坐标穿透遮挡）；
    // 被遮挡或点击后 500ms 内未生效时，再依次尝试 .d-switch 容器与原生 checkbox，全部经过安全校验。
    const attempts: Array<{
      selector: string;
      click: (locator: Locator, selector: string) => Promise<void>;
    }> = [
      {
        selector: ORIGINAL_DECLARATION_SELECTORS.switchSimulator,
        click: async (locator) => {
          await locator.click({ timeout: 1200 });
        },
      },
      {
        selector: ORIGINAL_DECLARATION_SELECTORS.switchContainer,
        click: async (locator) => {
          await locator.click({ timeout: 1200 });
        },
      },
      {
        selector: ORIGINAL_DECLARATION_SELECTORS.checkbox,
        click: async (locator) => {
          // 原生 checkbox 常被自定义样式隐藏/0x0 遮挡：仅在已通过安全校验后降级触发 click
          try {
            await locator.click({ force: true, timeout: 1200 });
          } catch {
            await locator.evaluate((el) => {
              (el as unknown as { click?: () => void }).click?.();
            });
          }
        },
      },
    ];

    let clickedSelector: string | null = null;
    let effective = false;
    for (const attempt of attempts) {
      assertNotPublishSelector(attempt.selector);
      const locator = page.locator(attempt.selector).first();
      const exists = (await locator.count().catch(() => 0)) > 0;
      if (!exists) continue;
      await assertSafeOriginalDeclarationElement(locator, attempt.selector);
      try {
        if (attempt.selector !== ORIGINAL_DECLARATION_SELECTORS.checkbox) {
          const visible = await locator.isVisible().catch(() => false);
          if (!visible) continue;
        }
        await attempt.click(locator, attempt.selector);
      } catch {
        // 被吸底栏等遮挡或点击失败：继续尝试下一个安全候选
        continue;
      }
      clickedSelector = attempt.selector;
      if (await waitForDeclarationEffect(500)) {
        effective = true;
        break;
      }
      if (await isOriginalDeclarationOn(card)) {
        effective = true;
        break;
      }
    }

    if (!effective || !clickedSelector) {
      return {
        status: 'failed',
        detail: '已尝试点击小红书原创声明开关但未生效（可能被页面遮挡或结构已改版），请在发布前人工核对。',
      };
    }

    // 等待协议确认弹窗出现（若点击生效时弹窗已出现则立即命中），最多再等 3000ms
    const modalMatch = await findFirstMatch(page, ORIGINAL_DECLARATION_SELECTORS.modal, {
      state: 'visible',
      timeoutMs: 3000,
    });
    if (modalMatch) {
      const modal = modalMatch.locator;

      // 1) 勾选协议复选框（已勾选则跳过，避免反选）
      const agreementSimulator = modal.locator(ORIGINAL_DECLARATION_SELECTORS.agreementSimulator).first();
      const agreementCheckbox = modal.locator(ORIGINAL_DECLARATION_SELECTORS.agreementCheckbox).first();
      let agreementChecked = false;
      if ((await agreementSimulator.count()) > 0) {
        const className = (await agreementSimulator.getAttribute('class').catch(() => '')) ?? '';
        agreementChecked = /(^|\s)checked(\s|$)/.test(className);
      }
      if (!agreementChecked && (await agreementCheckbox.count()) > 0) {
        agreementChecked = await agreementCheckbox.isChecked().catch(() => false);
      }
      if (!agreementChecked) {
        if ((await agreementSimulator.count()) > 0) {
          await assertSafeOriginalDeclarationElement(
            agreementSimulator,
            ORIGINAL_DECLARATION_SELECTORS.agreementSimulator,
          );
          await agreementSimulator.click({ force: true });
        } else if ((await agreementCheckbox.count()) > 0) {
          await assertSafeOriginalDeclarationElement(
            agreementCheckbox,
            ORIGINAL_DECLARATION_SELECTORS.agreementCheckbox,
          );
          await agreementCheckbox.click({ force: true });
        }
      }

      // 2) 等待「声明原创」按钮变为可用（非 disabled），二次校验文案后点击
      assertNotPublishSelector(ORIGINAL_DECLARATION_SELECTORS.confirmButton);
      const confirmButton = page.locator(ORIGINAL_DECLARATION_SELECTORS.confirmButton).first();
      const enableDeadline = Date.now() + 2000;
      let confirmEnabled = false;
      while (Date.now() < enableDeadline) {
        if (
          (await confirmButton.count().catch(() => 0)) > 0 &&
          (await confirmButton.isVisible().catch(() => false)) &&
          (await confirmButton.isEnabled().catch(() => false))
        ) {
          confirmEnabled = true;
          break;
        }
        await page.waitForTimeout(100);
      }
      if (!confirmEnabled) {
        return {
          status: 'failed',
          detail: '已勾选原创声明协议，但「声明原创」按钮未变为可用，请在发布前人工核对。',
        };
      }
      await assertSafeOriginalDeclarationElement(
        confirmButton,
        ORIGINAL_DECLARATION_SELECTORS.confirmButton,
      );
      const confirmText = ((await confirmButton.textContent()) ?? '').replace(/\s+/g, '');
      if (confirmText !== '声明原创') {
        return {
          status: 'failed',
          detail: `原创声明确认按钮文案异常「${confirmText}」，为避免误点已停止，请手动核对。`,
        };
      }
      await confirmButton.click();

      // 3) 等待弹窗关闭（最多 1500ms）；未关闭则给出清晰说明，绝不继续误点
      const modalSelector = modalMatch.selector;
      const closeDeadline = Date.now() + 1500;
      let modalClosed = false;
      while (Date.now() < closeDeadline) {
        const stillVisible = await page
          .locator(modalSelector)
          .first()
          .isVisible()
          .catch(() => false);
        if (!stillVisible) {
          modalClosed = true;
          break;
        }
        await page.waitForTimeout(100);
      }
      if (!modalClosed) {
        return {
          status: 'skipped',
          detail: '已尝试确认原创声明协议，但弹窗未自动关闭，请在发布前人工核对（本工具绝不会点击发布）。',
        };
      }
      await page.waitForTimeout(100);
      if (await isOriginalDeclarationOn(card)) {
        return {
          status: 'ok',
          detail: '已开启小红书原创声明并完成协议确认。',
        };
      }
      return {
        status: 'failed',
        detail: '已完成原创声明协议确认，但原创声明开关未生效，请在发布前人工核对。',
      };
    }

    // 未弹出协议弹窗：再短暂等待后校验开关状态
    await page.waitForTimeout(200);
    if (await isOriginalDeclarationOn(card)) {
      return {
        status: 'ok',
        detail: '已开启小红书原创声明。',
      };
    }
    return {
      status: 'failed',
      detail: '已点击小红书原创声明开关但未生效，请在发布前人工核对。',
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
