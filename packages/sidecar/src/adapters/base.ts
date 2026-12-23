import type { Locator, Page } from 'playwright-core';
import {
  limitPlatformTags,
  recommendInstrumentalQuery,
  scoreInstrumentalCandidate,
  validateScheduleTime,
  type ContentType,
  type DispatchStatus,
  type LoginStatus,
  type PlatformId,
  type ResolvedPlatformContent,
} from '@melot/shared';

/* ================================ 发布禁令守卫 ================================
 * FORBIDDEN_ACTION —— 硬性安全红线：
 * 严禁在任何代码中点击或触发任何平台的最终「发布 / 定时发布 / Publish / Submit」按钮，
 * 也严禁以回车等方式间接触发发布。所有点击必须经过 safeClick，
 * 命中发布类选择器立即抛出 ForbiddenActionError。
 * 遇到验证码/滑块/风控必须暂停并返回 needs_captcha，由用户在可见浏览器
 * 窗口手动完成，严禁绕过。
 * ============================================================================ */

export const FORBIDDEN_ACTION = 'FORBIDDEN_ACTION';

export class ForbiddenActionError extends Error {
  override readonly name = 'ForbiddenActionError';
  readonly code = FORBIDDEN_ACTION;
}

const FORBIDDEN_SELECTOR_PATTERNS: readonly RegExp[] = [
  /publish/i,
  /发布/,
  /submit/i,
  /\bpost\b/i,
];

/** 断言选择器不指向任何「发布」类按钮（含「定时发布」最终提交按钮）；命中即抛 FORBIDDEN_ACTION。 */
export function assertNotPublishSelector(selector: string): void {
  for (const pattern of FORBIDDEN_SELECTOR_PATTERNS) {
    if (pattern.test(selector)) {
      throw new ForbiddenActionError(
        `FORBIDDEN_ACTION：选择器「${selector}」疑似指向最终发布按钮。本工具严禁自动点击发布，必须由用户本人手动完成。`,
      );
    }
  }
}

/** 唯一允许的点击入口：先过发布禁令守卫，再执行点击。 */
export async function safeClick(page: Page, selector: string): Promise<void> {
  assertNotPublishSelector(selector);
  await page.click(selector);
}

/* ============================ 定时模式单选框安全勾选 ============================
 * 「定时发布」模式单选框/开关允许勾选，但绝不能命中底部最终「发布 / 定时发布」提交按钮。
 * 双重防线：
 * 1) 选择器级 assertScheduleToggleSelector：拒绝任何按钮/提交型选择器；
 * 2) 元素级 findScheduleToggle：仅允许 input[radio/checkbox] / label / role=radio|switch，
 *    命中带最终提交特征的按钮立即抛 FORBIDDEN_ACTION。
 * 最终发布按钮的 assertNotPublishSelector / safeClick 守卫绝不放松。
 * ============================================================================ */

const SCHEDULE_MARKER_PATTERN = /radio|switch|checkbox|schedule|post-time|date-picker|定时/i;
const BUTTON_TARGET_PATTERN = /\bbutton\b|\bsubmit\b|role=["']?button/i;
const FINAL_SUBMIT_TEXT_PATTERN = /publish|发布|submit|\bpost\b/i;

/** 定时模式选择器守卫：拒绝按钮/提交型选择器；无定时标记时复用最终发布守卫。 */
export function assertScheduleToggleSelector(selector: string): void {
  if (BUTTON_TARGET_PATTERN.test(selector)) {
    throw new ForbiddenActionError(
      `FORBIDDEN_ACTION：定时模式选择器「${selector}」指向按钮/提交型控件（可能是最终「发布/定时发布」提交按钮）。只允许勾选定时模式单选框/开关，严禁点击任何最终提交按钮。`,
    );
  }
  if (!SCHEDULE_MARKER_PATTERN.test(selector)) {
    assertNotPublishSelector(selector);
  }
}

export interface ScheduleToggleMatch {
  locator: Locator;
  selector: string;
}

/**
 * 判断 input 开关的最近可见祖先容器是否在页面可见
 * （兼容被小红书 .d-switch-simulator 遮挡或隐藏的原生 input，
 *  同时排除祖先链中存在 hidden / display:none / visibility:hidden 的隐藏区域）。
 */
async function hasVisibleAncestor(locator: Locator): Promise<boolean> {
  return locator.evaluate((el) => {
    type Style = { display?: string; visibility?: string };
    type Node = {
      tagName?: string;
      hidden?: boolean;
      parentElement?: Node | null;
      getBoundingClientRect?: () => { width: number; height: number };
      ownerDocument?: { defaultView?: { getComputedStyle?: (n: unknown) => Style } };
    };
    const root = el as unknown as Node;
    const getStyle = root.ownerDocument?.defaultView?.getComputedStyle;
    let node = root.parentElement ?? null;
    let foundVisible = false;
    while (node) {
      const tag = (node.tagName ?? '').toUpperCase();
      if (tag === 'BODY' || tag === 'HTML') break;
      const style = getStyle?.(node);
      if (node.hidden || style?.display === 'none' || style?.visibility === 'hidden') {
        return false;
      }
      if (!foundVisible) {
        const rect = node.getBoundingClientRect?.();
        if (rect && rect.width > 0 && rect.height > 0) {
          foundVisible = true;
        }
      }
      node = node.parentElement ?? null;
    }
    return foundVisible;
  });
}

/**
 * 按候选顺序并联轮询查找可安全勾选的「定时发布」模式控件。
 * 仅返回 input[radio/checkbox] / label / role=radio|switch 等非按钮元素；
 * 命中带最终提交特征的按钮立即抛 FORBIDDEN_ACTION，其余按钮/未知元素跳过降级。
 * 对 input[checkbox/radio] 候选用 attached 判定（真实开关常被自定义样式遮挡而不可见），
 * 只要其最近可见祖先容器（.post-time-wrapper / .d-switch / label 等）可见即可安全命中。
 */
export async function findScheduleToggle(
  page: Page,
  candidates: SelectorCandidates,
  options: { timeoutMs?: number } = {},
): Promise<ScheduleToggleMatch | null> {
  for (const selector of candidates) {
    assertScheduleToggleSelector(selector);
  }
  if (candidates.length === 0) return null;
  const timeout = options.timeoutMs ?? 1500;
  const deadline = Date.now() + timeout;
  const entries = candidates.map((selector) => ({
    selector,
    locator: page.locator(selector).first(),
    isInputToggle: /input\[type=["']?(checkbox|radio)/i.test(selector),
  }));

  for (;;) {
    for (const { selector, locator, isInputToggle } of entries) {
      try {
        if (isInputToggle) {
          if ((await locator.count()) === 0) continue;
          if (!(await locator.isVisible()) && !(await hasVisibleAncestor(locator))) continue;
        } else if (!(await locator.isVisible())) {
          continue;
        }
      } catch {
        continue;
      }
      try {
        const kind = await locator.evaluate((el) => {
          const tag = el.tagName.toLowerCase();
          const type = el.getAttribute('type');
          if (tag === 'input' && (type === 'radio' || type === 'checkbox')) return 'input';
          if (tag === 'button' || type === 'submit' || el.getAttribute('role') === 'button') {
            return 'button';
          }
          if (tag === 'label' || el.getAttribute('role') === 'radio' || el.getAttribute('role') === 'switch') {
            return 'label';
          }
          return 'other';
        });
        if (kind === 'button') {
          const text = (await locator.textContent()) ?? '';
          if (FINAL_SUBMIT_TEXT_PATTERN.test(text)) {
            throw new ForbiddenActionError(
              `FORBIDDEN_ACTION：定时模式候选「${selector}」命中了带最终提交特征的按钮（文本「${text.trim()}」）。严禁点击任何最终「发布/定时发布」提交按钮。`,
            );
          }
          continue;
        }
        if (kind === 'input' || kind === 'label') {
          return { locator, selector };
        }
      } catch (error) {
        if (error instanceof ForbiddenActionError) throw error;
        continue;
      }
      // other：无法确认安全的元素类型，跳过降级
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await page.waitForTimeout(Math.min(150, remaining));
  }
}

/**
 * 勾选已校验安全的 input[checkbox/radio]（防反选 + 兼容 display:none / 0x0 自定义开关）。
 * 能走到此处的控件均已通过 FORBIDDEN_ACTION 守卫，仅限 checkbox / radio。
 */
async function checkInputToggle(input: Locator): Promise<void> {
  await input.scrollIntoViewIfNeeded().catch(() => {});
  if (await input.isChecked()) return;
  try {
    await input.check({ force: true, timeout: 1500 });
  } catch {
    // 部分自定义开关（如小红书 .d-switch-simulator）的原生 input 为 display:none 或 0x0，
    // check({ force: true }) 无法定位点击点，降级直接触发原生 checkbox/radio 的 click()。
  }
  if (!(await input.isChecked())) {
    await input.evaluate((el) => {
      (el as unknown as { click?: () => void }).click?.();
    });
  }
}

/**
 * 勾选已校验安全的定时模式控件（防误反选）：
 * - input[checkbox/radio]：先 scrollIntoViewIfNeeded + isChecked()，已勾选则跳过点击；
 *   未勾选时用 check({ force: true })（兼容被自定义样式遮挡的开关，如小红书 .d-switch-simulator）。
 * - label/switch：优先解析内部或 for 关联的 checkbox/radio 并按上述规则勾选，
 *   防止点击 label 把已勾选的 checkbox 反选；无关联 input 时才 click()。
 */
export async function checkScheduleToggle(match: ScheduleToggleMatch): Promise<void> {
  const { locator } = match;
  const tag = await locator.evaluate((el) => el.tagName.toLowerCase());
  if (tag === 'input') {
    await checkInputToggle(locator);
    return;
  }
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  const inner = locator.locator('input[type="checkbox"], input[type="radio"]').first();
  if ((await inner.count()) > 0) {
    await checkInputToggle(inner);
    return;
  }
  const checkedViaFor = await locator.evaluate((el) => {
    const forId = el.getAttribute('for');
    if (!forId) return false;
    const doc = (el as unknown as { ownerDocument?: { getElementById?: (id: string) => unknown } })
      .ownerDocument;
    const target = doc?.getElementById?.(forId) as { checked?: boolean } | null | undefined;
    return target?.checked === true;
  });
  if (checkedViaFor) return;
  await locator.click();
}

/* ================================ 适配器接口 ================================ */

export interface LoginCheckResult {
  status: LoginStatus;
  message: string;
}

export interface PrepareResult {
  status: DispatchStatus;
  message: string;
  /** 硬性安全断言：恒为 false。 */
  publishClicked?: false;
}

/** 话题输入与联想下拉确认节奏配置（可注入；默认值为线上稳妥节奏，测试可传短超时）。 */
export interface AdapterTagTiming {
  /** 逐字输入 `#tag` 的按键间隔（ms）。 */
  typeDelayMs: number;
  /** 并联轮询等待话题联想下拉项出现的总超时（ms）。 */
  dropdownWaitMs: number;
  /** 下拉出现后（或超时落词前）稍稳再确认的等待时长（ms）。 */
  beforeConfirmMs: number;
  /** 确认后等待编辑器将话题提交为胶囊并收起下拉的时长（ms）。 */
  afterConfirmMs: number;
  /** 相邻两个标签之间的自然停顿（ms）。 */
  betweenTagsMs: number;
}

/** 平台默认话题确认节奏：小红书 TipTap 联想下拉较慢，稳妥优先，宁慢半秒不漏确认。 */
export const DEFAULT_TAG_TIMINGS: Record<PlatformId, AdapterTagTiming> = {
  xiaohongshu: {
    typeDelayMs: 65,
    dropdownWaitMs: 2200,
    beforeConfirmMs: 300,
    afterConfirmMs: 650,
    betweenTagsMs: 300,
  },
  douyin: {
    typeDelayMs: 55,
    dropdownWaitMs: 1500,
    beforeConfirmMs: 250,
    afterConfirmMs: 500,
    betweenTagsMs: 250,
  },
};

/** 准备发布选项：url/platform/tagTiming 由适配器传入。 */
export interface PrepareOptions {
  url?: string;
  platform?: PlatformId;
  tagTiming?: Partial<AdapterTagTiming>;
}

/** 平台「原创声明」自动设置结果。 */
export interface OriginalDeclarationResult {
  status: 'ok' | 'skipped' | 'failed';
  detail: string;
}

export interface PlatformAdapter {
  readonly platform: PlatformId;
  /** 创作者登录页（用于唤起登录与登录态检测）。 */
  readonly creatorLoginUrl: string;
  /** 按内容类型返回发布页 URL。 */
  publishUrl(contentType: ContentType): string;
  /** 导航到登录页并检测登录态 / 验证码。 */
  checkLoginStatus(page: Page): Promise<LoginCheckResult>;
  /** 设置平台「原创声明」开关（绝不点击任何发布按钮）。 */
  setOriginalDeclaration(page: Page): Promise<OriginalDeclarationResult>;
  /** 上传素材 + 填充文案（+ 定时），停留在发布前确认页；绝不点击发布。 */
  preparePublish(
    page: Page,
    content: ResolvedPlatformContent,
    options?: PrepareOptions,
  ): Promise<PrepareResult>;
}

/** 可选 URL 与节奏覆盖配置（本地 Mock Fixture E2E 测试无需连真实外网且可缩短等待节奏）。 */
export interface AdapterUrlOptions {
  loginUrl?: string;
  imageTextPublishUrl?: string;
  videoPublishUrl?: string;
  tagTiming?: Partial<AdapterTagTiming>;
}

/* ============================== 选择器降级匹配 ============================== */

export type SelectorCandidates = readonly string[];

export interface SelectorMatch {
  locator: Locator;
  selector: string;
}

/**
 * 按候选数组顺序降级匹配：返回第一个满足状态要求的 Locator 及其命中的具体 selector。
 * 选择器必须集中在各适配器顶部 SELECTORS 常量中，严禁散落在业务逻辑里。
 *
 * 并联轮询（修复多候选串行超时叠加）：在共享总超时 timeoutMs 内，每 150ms 按候选
 * 顺序做一次即时检查（visible 用 isVisible()，attached 用 count()），命中即刻返回；
 * 绝不逐个候选等满 timeoutMs，彻底消除「先白等 Mock 专属候选再查真实控件」的卡顿。
 */
export async function findFirstMatch(
  page: Page,
  candidates: SelectorCandidates,
  options: { state?: 'attached' | 'visible'; timeoutMs?: number } = {},
): Promise<SelectorMatch | null> {
  if (candidates.length === 0) return null;
  const state = options.state ?? 'visible';
  const timeout = options.timeoutMs ?? 500;
  const deadline = Date.now() + timeout;
  const entries = candidates.map((selector) => ({
    selector,
    locator: page.locator(selector).first(),
  }));
  for (;;) {
    for (const { selector, locator } of entries) {
      try {
        const hit =
          state === 'visible' ? await locator.isVisible() : (await locator.count()) > 0;
        if (hit) return { locator, selector };
      } catch {
        // 页面导航中/选择器暂不可解析：跳过该候选，继续轮询
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await page.waitForTimeout(Math.min(150, remaining));
  }
}

/** 兼容旧签名：仅返回 Locator。 */
export async function findFirst(
  page: Page,
  candidates: SelectorCandidates,
  options: { state?: 'attached' | 'visible'; timeoutMs?: number } = {},
): Promise<Locator | null> {
  const match = await findFirstMatch(page, candidates, options);
  return match ? match.locator : null;
}

/** 选择器全部匹配失败：返回清晰中文错误，提示人工接管，不关闭窗口。 */
export function missingSelectorResult(label: string): PrepareResult {
  return {
    status: 'failed',
    message: `未找到「${label}」，平台页面可能已改版。请在已打开的浏览器窗口中人工接管完成后续操作（窗口保持打开，不会自动关闭）。`,
  };
}

export interface AdapterSelectorMap {
  loggedInIndicator: SelectorCandidates;
  loginForm: SelectorCandidates;
  captcha: SelectorCandidates;
  imageFileInput: SelectorCandidates;
  videoFileInput: SelectorCandidates;
  titleInput: SelectorCandidates;
  bodyInput: SelectorCandidates;
  topicInput: SelectorCandidates;
  /** 话题联想下拉菜单的可点击首项候选选择器（严禁命中任何发布按钮）。 */
  topicSuggestionItem?: SelectorCandidates;
  coverInput: SelectorCandidates;
  uploadComplete: SelectorCandidates;
  /** 图文配乐入口按钮候选（严禁命中发布按钮）。 */
  musicOpenTrigger?: SelectorCandidates;
  /** 配乐弹窗内搜索输入框候选。 */
  musicSearchInput?: SelectorCandidates;
  /** 配乐搜索结果列表项候选。 */
  musicResultItem?: SelectorCandidates;
  /** 单个配乐结果项内部的「使用」按钮候选（相对于结果项，严禁命中发布按钮）。 */
  musicUseButton?: SelectorCandidates;
  /** 「定时发布」模式单选框/开关（绝不能命中最终发布提交按钮）。 */
  scheduleToggle: SelectorCandidates;
  /** 合并日期时间输入框（优先）。 */
  scheduleDateTimeInput: SelectorCandidates;
  /** 拆分日期输入框（降级）。 */
  scheduleDateInput: SelectorCandidates;
  /** 拆分时间输入框（降级）。 */
  scheduleTimeInput: SelectorCandidates;
}

/* ================================ 通用流程 ================================ */

const NEEDS_CAPTCHA_MESSAGE =
  '检测到验证码/滑块/风控校验，已暂停自动填充。请在可见浏览器窗口中手动完成验证后重试（严禁自动绕过验证码）。';
const NEEDS_LOGIN_MESSAGE =
  '登录态失效或未登录。请在可见浏览器窗口中扫码/手动登录后重试。';

export interface InterruptionResult {
  status: 'needs_login' | 'needs_captcha';
  message: string;
}

/** 检测验证码（优先）与登录失效；无异常返回 null。 */
export async function detectInterruption(
  page: Page,
  selectors: AdapterSelectorMap,
): Promise<InterruptionResult | null> {
  if (await findFirst(page, selectors.captcha, { timeoutMs: 300 })) {
    return { status: 'needs_captcha', message: NEEDS_CAPTCHA_MESSAGE };
  }
  if (await findFirst(page, selectors.loginForm, { timeoutMs: 300 })) {
    return { status: 'needs_login', message: NEEDS_LOGIN_MESSAGE };
  }
  return null;
}

/** 登录态检测：验证码 → 已登录标识 → 登录表单 → 保守判定未登录。 */
export async function runCheckLoginStatus(
  page: Page,
  selectors: AdapterSelectorMap,
): Promise<LoginCheckResult> {
  if (await findFirst(page, selectors.captcha, { timeoutMs: 400 })) {
    return { status: 'needs_captcha', message: NEEDS_CAPTCHA_MESSAGE };
  }
  if (await findFirst(page, selectors.loggedInIndicator, { timeoutMs: 1200 })) {
    return { status: 'logged_in', message: '已检测到登录态。' };
  }
  if (await findFirst(page, selectors.loginForm, { timeoutMs: 400 })) {
    return { status: 'needs_login', message: NEEDS_LOGIN_MESSAGE };
  }
  return {
    status: 'needs_login',
    message: '无法确认登录态（页面结构可能已变化），请在浏览器窗口中人工检查并登录。',
  };
}

/* ------------------------------ 准备发布步骤执行 ------------------------------ */

interface StepOutcome {
  status: 'ok' | 'skipped' | 'failed';
  detail: string;
  /** 需要提前返回的分发状态（如 needs_login / needs_captcha）。 */
  dispatchStatus?: DispatchStatus;
}

/** 执行单步并捕获异常为中文详情；ForbiddenActionError 直接上抛（硬拦截）。 */
async function runStep(fn: () => Promise<StepOutcome>): Promise<StepOutcome> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ForbiddenActionError) throw error;
    return {
      status: 'failed',
      detail: `步骤执行异常：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

const SCHEDULE_CONTROLS_MISSING_MESSAGE =
  '未找到「定时发布」模式选项或日期时间输入框，平台页面可能已改版。请在已打开的浏览器窗口中人工接管：手动勾选定时发布并设置时间（窗口保持打开，已填好的标题/正文/素材不会丢失，本工具绝不会自动点击发布）。';

/** 将焦点与光标精准折叠到正文编辑器绝对末尾（兼容 contenteditable 与 textarea/input）。 */
async function focusBodyEnd(body: Locator): Promise<void> {
  await body.evaluate((el) => {
    const node = el as unknown as {
      focus?: () => void;
      value?: string;
      setSelectionRange?: (start: number, end: number) => void;
      ownerDocument?: {
        createRange?: () => {
          selectNodeContents: (n: unknown) => void;
          collapse: (toStart: boolean) => void;
        };
        defaultView?: {
          getSelection?: () => { removeAllRanges: () => void; addRange: (r: unknown) => void } | null;
        };
      };
    };
    node.focus?.();
    // 非 contenteditable 的 textarea/input 兼容：光标置于值末尾
    if (typeof node.value === 'string' && typeof node.setSelectionRange === 'function') {
      node.setSelectionRange(node.value.length, node.value.length);
      return;
    }
    // contenteditable：Selection API 折叠到绝对末尾
    const doc = node.ownerDocument;
    const range = doc?.createRange?.();
    const sel = doc?.defaultView?.getSelection?.();
    if (range && sel) {
      range.selectNodeContents(el);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  });
}

/**
 * 确认点击话题联想项后编辑器仍持有焦点（失焦则重新折叠光标到绝对末尾），
 * 并检测光标前是否已为空白字符（避免重复补空格，同时确保与下一个 `#` 分隔）。
 */
async function ensureBodyFocusedAndCheckTrailingSpace(body: Locator): Promise<boolean> {
  return body.evaluate((el) => {
    type DomNode = {
      nodeType?: number;
      nodeValue?: string | null;
      textContent?: string | null;
      previousSibling?: DomNode | null;
      childNodes?: ArrayLike<DomNode>;
    };
    type SelectionLike = {
      rangeCount?: number;
      anchorNode?: DomNode | null;
      anchorOffset?: number;
      removeAllRanges: () => void;
      addRange: (r: unknown) => void;
    };
    const node = el as unknown as {
      focus?: () => void;
      contains?: (other: unknown) => boolean;
      value?: string;
      selectionStart?: number | null;
      textContent?: string | null;
      setSelectionRange?: (start: number, end: number) => void;
      ownerDocument?: {
        activeElement?: unknown;
        createRange?: () => {
          selectNodeContents: (n: unknown) => void;
          collapse: (toStart: boolean) => void;
        };
        defaultView?: {
          getSelection?: () => SelectionLike | null;
        };
      };
    };
    const doc = node.ownerDocument;
    const active = doc?.activeElement;
    const isFocused = active === node || Boolean(active && node.contains?.(active));
    if (typeof node.value === 'string') {
      if (!isFocused) {
        node.focus?.();
        node.setSelectionRange?.(node.value.length, node.value.length);
      }
      const pos = node.selectionStart ?? node.value.length;
      return pos > 0 && /[ \t\u00a0]/.test(node.value.charAt(pos - 1));
    }
    const sel = doc?.defaultView?.getSelection?.();
    const hasSelectionInBody = Boolean(
      sel &&
        (sel.rangeCount ?? 0) > 0 &&
        sel.anchorNode &&
        (sel.anchorNode === (el as unknown) || node.contains?.(sel.anchorNode)),
    );
    if (!isFocused || !hasSelectionInBody) {
      node.focus?.();
      const range = doc?.createRange?.();
      if (range && sel) {
        range.selectNodeContents(el);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    }
    if (sel && (sel.rangeCount ?? 0) > 0 && sel.anchorNode) {
      const anchor = sel.anchorNode;
      const offset = sel.anchorOffset ?? 0;
      if (anchor.nodeType === 3) {
        const before = (anchor.nodeValue ?? '').slice(0, offset);
        if (before.length > 0) return /[ \t\u00a0]$/.test(before);
        const prevText = anchor.previousSibling?.textContent ?? '';
        return /[ \t\u00a0]$/.test(prevText);
      }
      if (anchor.nodeType === 1 && offset > 0) {
        const prevChild = anchor.childNodes?.[offset - 1];
        const prevText = prevChild?.textContent ?? '';
        return /[ \t\u00a0]$/.test(prevText);
      }
    }
    const text = (node.textContent ?? '').replace(/\n+$/, '');
    return /[ \t\u00a0]$/.test(text);
  });
}

/** 校验命中的话题联想下拉项安全可点击：绝不含发布/提交违禁词，绝非发布按钮或其子元素。 */
async function isSafeTopicSuggestion(locator: Locator): Promise<boolean> {
  try {
    return await locator.evaluate((el) => {
      type DomEl = {
        tagName: string;
        id?: string;
        textContent?: string | null;
        parentElement?: DomEl | null;
        getAttribute: (name: string) => string | null;
      };
      const node = el as unknown as DomEl;
      const forbiddenText = /publish|发布|submit|\bpost\b/i;
      const tag = node.tagName.toLowerCase();
      const type = (node.getAttribute('type') ?? '').toLowerCase();
      const role = (node.getAttribute('role') ?? '').toLowerCase();
      const text = (node.textContent ?? '').trim();
      if (forbiddenText.test(text)) return false;
      if (tag === 'button' || type === 'submit') return false;
      if (role === 'button' && /publish|submit/i.test(node.id ?? '')) return false;
      if (/publish-btn|submit-btn/i.test(node.id ?? '')) return false;
      let parent = node.parentElement ?? null;
      while (parent) {
        const pTag = parent.tagName.toLowerCase();
        const pRole = (parent.getAttribute('role') ?? '').toLowerCase();
        const pId = parent.id ?? '';
        const isButtonLike = pTag === 'button' || pRole === 'button';
        if (isButtonLike && (forbiddenText.test(parent.textContent ?? '') || /publish|submit/i.test(pId))) {
          return false;
        }
        parent = parent.parentElement ?? null;
      }
      return true;
    });
  } catch {
    return false;
  }
}

/** 校验配乐交互元素安全可点击：绝不含发布/提交违禁词，绝非发布按钮或其子元素；命中即抛 FORBIDDEN_ACTION。 */
async function assertSafeMusicElement(locator: Locator, selector: string): Promise<void> {
  assertNotPublishSelector(selector);
  const unsafeReason = await locator.evaluate((el) => {
    type DomEl = {
      tagName: string;
      id?: string;
      textContent?: string | null;
      parentElement?: DomEl | null;
      getAttribute: (name: string) => string | null;
    };
    const node = el as unknown as DomEl;
    const forbiddenText = /publish|发布|submit|\bpost\b/i;
    const type = (node.getAttribute('type') ?? '').toLowerCase();
    const id = node.id ?? '';
    const text = (node.textContent ?? '').trim();
    if (type === 'submit') return '元素为 submit 提交按钮';
    if (/publish|submit/i.test(id)) return `元素 id「${id}」含发布/提交标识`;
    if (forbiddenText.test(text)) return `元素文本「${text}」含发布/提交关键词`;
    let parent = node.parentElement ?? null;
    while (parent) {
      const pTag = parent.tagName.toLowerCase();
      const pRole = (parent.getAttribute('role') ?? '').toLowerCase();
      const pId = parent.id ?? '';
      const isButtonLike = pTag === 'button' || pRole === 'button';
      if (isButtonLike && (forbiddenText.test(parent.textContent ?? '') || /publish|submit/i.test(pId))) {
        return `祖先按钮含发布/提交特征（${(parent.textContent ?? '').trim()}）`;
      }
      parent = parent.parentElement ?? null;
    }
    return null;
  });
  if (unsafeReason) {
    throw new ForbiddenActionError(
      `FORBIDDEN_ACTION：配乐交互选择器「${selector}」命中疑似发布按钮（${unsafeReason}）。严禁点击任何最终发布按钮。`,
    );
  }
}

/** 校验原创声明交互元素安全可点击：命中发布/提交特征立即抛 FORBIDDEN_ACTION（绝不放松发布守卫）。 */
export async function assertSafeOriginalDeclarationElement(
  locator: Locator,
  selector: string,
): Promise<void> {
  assertNotPublishSelector(selector);
  const unsafeReason = await locator.evaluate((el) => {
    type DomEl = {
      tagName: string;
      id?: string;
      textContent?: string | null;
      parentElement?: DomEl | null;
      getAttribute: (name: string) => string | null;
    };
    const node = el as unknown as DomEl;
    const forbiddenText = /publish|发布|submit|\bpost\b/i;
    const type = (node.getAttribute('type') ?? '').toLowerCase();
    const id = node.id ?? '';
    const text = (node.textContent ?? '').trim();
    if (type === 'submit') return '元素为 submit 提交按钮';
    if (/publish|submit/i.test(id)) return `元素 id「${id}」含发布/提交标识`;
    if (forbiddenText.test(text)) return `元素文本「${text}」含发布/提交关键词`;
    let parent = node.parentElement ?? null;
    while (parent) {
      const pTag = parent.tagName.toLowerCase();
      const pRole = (parent.getAttribute('role') ?? '').toLowerCase();
      const pId = parent.id ?? '';
      const isButtonLike = pTag === 'button' || pRole === 'button';
      if (isButtonLike && (forbiddenText.test(parent.textContent ?? '') || /publish|submit/i.test(pId))) {
        return `祖先按钮含发布/提交特征（${(parent.textContent ?? '').trim()}）`;
      }
      parent = parent.parentElement ?? null;
    }
    return null;
  });
  if (unsafeReason) {
    throw new ForbiddenActionError(
      `FORBIDDEN_ACTION：原创声明交互选择器「${selector}」命中疑似发布按钮（${unsafeReason}）。严禁点击任何最终发布按钮。`,
    );
  }
}

/** 在指定容器内按候选顺序并联轮询查找子元素（所有候选先过 FORBIDDEN_ACTION 守卫）。 */
async function findFirstChildMatch(
  page: Page,
  parent: Locator,
  candidates: SelectorCandidates,
  options: { state?: 'attached' | 'visible'; timeoutMs?: number } | number = 1500,
): Promise<SelectorMatch | null> {
  for (const selector of candidates) {
    assertNotPublishSelector(selector);
  }
  if (candidates.length === 0) return null;
  const resolved = typeof options === 'number' ? { timeoutMs: options } : options;
  const state = resolved.state ?? 'visible';
  const timeoutMs = resolved.timeoutMs ?? 1500;
  const deadline = Date.now() + timeoutMs;
  const entries = candidates.map((selector) => ({
    selector,
    locator: parent.locator(selector).first(),
  }));
  for (;;) {
    for (const { selector, locator } of entries) {
      try {
        const hit =
          state === 'visible' ? await locator.isVisible() : (await locator.count()) > 0;
        if (hit) {
          return { locator, selector };
        }
      } catch {
        // 忽略临时 DOM 变动，继续轮询
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await page.waitForTimeout(Math.min(100, remaining));
  }
}

export interface AppendInlineTagsResult {
  filledCount: number;
  confirmedFromDropdown: number;
}

/**
 * 从话题联想下拉项原始文本中提取核心话题名用于精确比较。
 * 例如 `"#长期主义\n128.4万浏览"`、`"#长期主义 56万人讨论"` 均返回 `"长期主义"`。
 */
export function extractTopicNameFromSuggestion(rawText: string): string {
  const firstNonEmptyLine =
    rawText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  return firstNonEmptyLine
    .replace(
      /\s*[\d.]+\s*[万亿kKmM]?\s*(?:次?浏览|人?讨论|人?参与|篇?笔记|次?播放|热度).*$/,
      '',
    )
    .replace(/^#+/, '')
    .trim()
    .toLowerCase();
}

/** 读取联想下拉项的主名子元素文本与整项文本（供精确话题名匹配）。 */
async function readSuggestionTexts(locator: Locator): Promise<string[]> {
  try {
    return await locator.evaluate((el) => {
      type DomNode = {
        textContent?: string | null;
        querySelector?: (selector: string) => DomNode | null;
      };
      const node = el as unknown as DomNode;
      const sub = node.querySelector?.('.name, [class*="name"], [class*="title"]');
      const texts: string[] = [];
      const subText = (sub?.textContent ?? '').trim();
      const fullText = (node.textContent ?? '').trim();
      if (subText) texts.push(subText);
      if (fullText) texts.push(fullText);
      return texts;
    });
  } catch {
    return [];
  }
}

/** 在总超时内轮询话题联想下拉项（前 10 条可见项），仅返回与目标话题名完全精确匹配的那一项。 */
async function findExactTopicSuggestion(
  page: Page,
  candidates: SelectorCandidates,
  targetName: string,
  timeoutMs: number,
): Promise<SelectorMatch | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    for (const selector of candidates) {
      const locator = page.locator(selector);
      let count = 0;
      try {
        count = await locator.count();
      } catch {
        continue;
      }
      const limit = Math.min(count, 10);
      for (let i = 0; i < limit; i += 1) {
        const item = locator.nth(i);
        try {
          if (!(await item.isVisible())) continue;
          const texts = await readSuggestionTexts(item);
          if (texts.some((text) => extractTopicNameFromSuggestion(text) === targetName)) {
            return { locator: item, selector };
          }
        } catch {
          // 忽略临时 DOM 变动，继续轮询
        }
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await page.waitForTimeout(Math.min(100, remaining));
  }
}

/**
 * 话题内联降级：真实小红书/抖音无独立 #topic-input 框时，把话题精准追加到多行正文绝对末尾。
 * - 先通过 DOM Selection API 把光标折叠到内容绝对末尾再按 Enter 另起一行，绝不插进正文中间；
 * - 逐字输入 `#tag` 后，如配置了 `topicSuggestionItem`，在 `dropdownWaitMs` 总超时内轮询可见联想项；
 * - 仅当某项经 `extractTopicNameFromSuggestion` 标准化后与输入话题名完全精确匹配且通过安全校验时：
 *   等待 `beforeConfirmMs` → 优先 click 确认（失败回退 Enter）→ 等待 `afterConfirmMs` 让编辑器提交话题胶囊 →
 *   确保编辑器持有焦点但不再额外按 Space（官方胶囊自身已结束话题）→ 等待 `betweenTagsMs`；
 * - 超时仍只有不匹配的长尾联想词或无浮层时：按 Escape 收起联想下拉 → 确保焦点在正文末尾后 Space 保留用户原词 → 等待 `afterConfirmMs`，绝不误点错词；
 * - 全部结束后按一次 Escape 收起可能残留的联想弹窗，绝不触发任何发布/表单提交。
 */
export async function appendInlineTags(
  page: Page,
  body: Locator,
  tags: readonly string[],
  options: {
    topicSuggestionItem?: SelectorCandidates;
    timing: AdapterTagTiming;
  },
): Promise<AppendInlineTagsResult> {
  const { topicSuggestionItem, timing } = options;
  if (topicSuggestionItem) {
    for (const selector of topicSuggestionItem) {
      assertNotPublishSelector(selector);
    }
  }
  await focusBodyEnd(body);
  await page.keyboard.press('Enter');

  let confirmedFromDropdown = 0;
  for (const tag of tags) {
    await page.keyboard.type(`#${tag}`, { delay: timing.typeDelayMs });
    const targetName = tag.trim().replace(/^#+/, '').toLowerCase();

    const exactSuggestion =
      topicSuggestionItem && topicSuggestionItem.length > 0
        ? await findExactTopicSuggestion(
            page,
            topicSuggestionItem,
            targetName,
            timing.dropdownWaitMs,
          )
        : null;

    let confirmedExact = false;
    if (exactSuggestion) {
      await page.waitForTimeout(timing.beforeConfirmMs);
      if (await isSafeTopicSuggestion(exactSuggestion.locator)) {
        try {
          await exactSuggestion.locator.click({ timeout: 1000 });
        } catch {
          // 点击失败（例如浮层重渲染或遮挡）时回退 Enter 确认联想项
          await page.keyboard.press('Enter');
        }
        confirmedFromDropdown += 1;
        confirmedExact = true;
        await page.waitForTimeout(timing.afterConfirmMs);
        // 精准命中官方话题胶囊后不再追加空格；仅确保正文编辑器仍持有焦点（光标位于胶囊之后）
        await ensureBodyFocusedAndCheckTrailingSpace(body);
        await page.waitForTimeout(timing.betweenTagsMs);
      }
    }
    if (!confirmedExact) {
      // 超时仍只有不匹配的长尾联想词（或命中项不安全）：绝不误点错词，收起下拉后 Space 保留用户原词
      await page.keyboard.press('Escape');
      await ensureBodyFocusedAndCheckTrailingSpace(body);
      await page.keyboard.press('Space');
      await page.waitForTimeout(timing.afterConfirmMs);
    }
  }
  await page.keyboard.press('Escape');
  return { filledCount: tags.length, confirmedFromDropdown };
}

/** 平台专属行为的可选注入钩子（由各适配器传入）。 */
export interface PreparePlatformHooks {
  setOriginalDeclaration?: (page: Page) => Promise<OriginalDeclarationResult>;
}

/**
 * 通用「准备发布」流程：
 * 打开创作者发布页 → 登录态与验证码检测 → 上传素材 → 填标题 → 填正文 → 填话题 →
 * 可选封面 → 图文配乐 → 原创声明 → 定时发布 → 发布前安全收尾。
 * 全程不点击任何发布按钮；异常时保持窗口打开。
 */
export async function runPreparePublish(
  page: Page,
  selectors: AdapterSelectorMap,
  content: ResolvedPlatformContent,
  options: PrepareOptions = {},
  hooks: PreparePlatformHooks = {},
): Promise<PrepareResult> {
  const platform: PlatformId = options.platform ?? 'xiaohongshu';
  const tagTiming: AdapterTagTiming = {
    ...DEFAULT_TAG_TIMINGS[platform],
    ...options.tagTiming,
  };

  const finish = async (status: DispatchStatus, message: string): Promise<PrepareResult> => ({
    status,
    message,
    publishClicked: false,
  });

  // 1. 打开创作者发布页
  const open = await runStep(async () => {
    if (options.url) {
      await page.goto(options.url, { waitUntil: 'domcontentloaded' });
      return { status: 'ok', detail: `已打开发布页：${options.url}` };
    }
    return { status: 'ok', detail: '发布页已就绪（由调用方完成导航）。' };
  });
  if (open.status === 'failed') return finish('failed', open.detail);

  // 2. 登录态与验证码检测
  const auth = await runStep(async () => {
    const interruption = await detectInterruption(page, selectors);
    if (interruption) {
      return { status: 'failed', detail: interruption.message, dispatchStatus: interruption.status };
    }
    return { status: 'ok', detail: '登录态正常，未检测到验证码/滑块/风控。' };
  });
  if (auth.dispatchStatus) return finish(auth.dispatchStatus, auth.detail);

  // 3. 上传素材（保持草稿顺序）
  const isVideo = content.contentType === 'video';
  const files = isVideo ? content.mediaFiles.slice(0, 1) : content.mediaFiles;
  const inputCandidates = isVideo ? selectors.videoFileInput : selectors.imageFileInput;
  const upload = await runStep(async () => {
    // 放宽至 12s：避免小红书创作者平台 SPA 首次渲染水合耗时 1~3 秒时因默认 500ms 误报找不到上传入口
    const match = await findFirstMatch(page, inputCandidates, {
      state: 'attached',
      timeoutMs: 12_000,
    });
    if (!match) {
      return { status: 'failed', detail: missingSelectorResult(isVideo ? '视频上传入口' : '图片上传入口').message };
    }
    // setInputFiles 按数组顺序写入，多图顺序与草稿拖拽排序完全一致
    await match.locator.setInputFiles(files);
    // 放宽至 30s：支持 10 张高清大图上传及 SPA 自动跳转编辑页（如抖音 upload → /post/image）
    const complete = await findFirstMatch(page, selectors.uploadComplete, { timeoutMs: 30_000 });
    return {
      status: 'ok',
      detail: `已按草稿顺序上传 ${files.length} 个${isVideo ? '视频' : '图片'}素材${complete ? '，检测到上传完成指示' : '（未检测到上传完成指示，继续填充）'}。`,
    };
  });
  if (upload.status === 'failed') return finish('failed', upload.detail);

  // 4. 填标题（3s 超时：确保上传刚结束时表单渲染完成）
  const title = await runStep(async () => {
    const match = await findFirstMatch(page, selectors.titleInput, { timeoutMs: 3000 });
    if (!match) return { status: 'failed', detail: missingSelectorResult('标题输入框').message };
    await match.locator.fill(content.title);
    return { status: 'ok', detail: `已填入标题（${content.title.length} 字）。` };
  });
  if (title.status === 'failed') return finish('failed', title.detail);

  // 5. 填正文（3s 超时：确保上传刚结束时表单渲染完成）
  const body = await runStep(async () => {
    const match = await findFirstMatch(page, selectors.bodyInput, { timeoutMs: 3000 });
    if (!match) return { status: 'failed', detail: missingSelectorResult('正文编辑器').message };
    await match.locator.fill(content.body);
    return { status: 'ok', detail: `已填入正文（${content.body.length} 字）。` };
  });
  if (body.status === 'failed') return finish('failed', body.detail);

  // 6. 填话题（先按平台上限兜底截断；无独立话题框时自动降级为内联写入正文编辑器末尾）
  const tags = await runStep(async () => {
    const limited = limitPlatformTags(platform, content.tags);
    if (limited.tags.length === 0) return { status: 'skipped', detail: '无话题标签，跳过。' };
    const truncateNote =
      limited.truncatedCount > 0
        ? `（源标签 ${limited.totalCount} 个，超出平台上限 ${limited.limit} 个，已自动截取前 ${limited.limit} 个）`
        : '';
    const match = await findFirstMatch(page, selectors.topicInput);
    if (match) {
      for (const tag of limited.tags) {
        await match.locator.fill(`#${tag}`);
        await match.locator.press('Enter');
      }
      return {
        status: 'ok',
        detail: `已添加 ${limited.tags.length} 个话题${truncateNote}。`,
      };
    }
    const bodyMatch = await findFirstMatch(page, selectors.bodyInput, { timeoutMs: 3000 });
    if (!bodyMatch) return { status: 'failed', detail: missingSelectorResult('话题输入框').message };
    const inlineResult = await appendInlineTags(page, bodyMatch.locator, limited.tags, {
      topicSuggestionItem: selectors.topicSuggestionItem,
      timing: tagTiming,
    });
    return {
      status: 'ok',
      detail: `已将 ${inlineResult.filledCount} 个话题内联写入正文编辑器（精准匹配联想下拉 ${inlineResult.confirmedFromDropdown} 个）${truncateNote}。`,
    };
  });
  if (tags.status === 'failed') return finish('failed', tags.detail);

  // 7. 可选封面（缺失时跳过，留待人工核对，不视为失败）
  await runStep(async () => {
    if (!content.coverPath) return { status: 'skipped', detail: '未设置自定义封面，跳过（留待人工核对）。' };
    const match = await findFirstMatch(page, selectors.coverInput, { state: 'attached' });
    if (!match) return { status: 'skipped', detail: '未找到封面上传入口，跳过并留待人工核对。' };
    await match.locator.setInputFiles([content.coverPath]);
    return { status: 'ok', detail: '已上传自定义封面。' };
  });

  // 8. 图文配乐（抖音网页端自动选纯音乐；小红书提示暂存去 App 补配乐；异常降级跳过，不中断后续流程）
  await runStep(async () => {
    if (content.contentType !== 'image_text') {
      return { status: 'skipped', detail: '视频模式自带音轨，无需图文配乐，跳过。' };
    }
    if (content.musicMode === 'none') {
      return { status: 'skipped', detail: '已关闭图文配乐，跳过。' };
    }
    if (platform === 'xiaohongshu') {
      return {
        status: 'skipped',
        detail:
          '小红书网页端暂不支持完整音乐库，已跳过配乐；如需配乐可在核对后点击「暂存离开」，在手机小红书 App 草稿箱 10 秒补配乐。',
      };
    }

    const openCandidates = selectors.musicOpenTrigger ?? [];
    const searchCandidates = selectors.musicSearchInput ?? [];
    const itemCandidates = selectors.musicResultItem ?? [];
    const useCandidates = selectors.musicUseButton ?? [];

    for (const selector of openCandidates) {
      assertNotPublishSelector(selector);
    }
    for (const selector of useCandidates) {
      assertNotPublishSelector(selector);
    }

    if (
      openCandidates.length === 0 ||
      searchCandidates.length === 0 ||
      itemCandidates.length === 0 ||
      useCandidates.length === 0
    ) {
      return {
        status: 'skipped',
        detail: '当前平台未配置配乐选择器，已跳过自动配乐，请在发布前核对页人工选择纯音乐。',
      };
    }

    try {
      const customQuery = content.musicMode === 'custom' ? (content.musicQuery ?? '').trim() : '';
      const recommendation = recommendInstrumentalQuery({
        title: content.title,
        body: content.body,
        tags: content.tags,
      });
      const primaryQuery = customQuery.length > 0 ? customQuery : recommendation.query;
      const querySource =
        customQuery.length > 0 ? '自定义关键词' : `自动匹配·${recommendation.style}`;

      // 1) 查找并安全点击音乐入口
      const triggerMatch = await findFirstMatch(page, openCandidates, {
        state: 'visible',
        timeoutMs: 2500,
      });
      if (!triggerMatch) {
        return {
          status: 'skipped',
          detail:
            '未找到抖音「选择音乐」入口（页面可能已改版），已跳过自动配乐，请在发布前核对页手动添加纯音乐。',
        };
      }
      await assertSafeMusicElement(triggerMatch.locator, triggerMatch.selector);
      await triggerMatch.locator.scrollIntoViewIfNeeded().catch(() => {});
      await triggerMatch.locator.click();

      // 2) 在弹窗内查找搜索输入框（并联轮询 3000ms），填入搜索词并按 Enter
      const searchMatch = await findFirstMatch(page, searchCandidates, {
        state: 'visible',
        timeoutMs: 3000,
      });
      if (!searchMatch) {
        await page.keyboard.press('Escape').catch(() => {});
        return {
          status: 'skipped',
          detail:
            '已点击音乐入口但未找到弹窗内搜索框（页面可能已改版），已跳过自动配乐，请在发布前核对页手动添加纯音乐。',
        };
      }
      await searchMatch.locator.fill(primaryQuery);
      await searchMatch.locator.press('Enter');
      // 等待搜索结果刷新，避免立即读取到搜索前的默认推荐列表
      await page.waitForTimeout(1200);

      // 3) 等待候选结果出现（4000ms）；无结果时按备用纯音乐词兜底重试
      let activeQuery = primaryQuery;
      let resultMatch = await findFirstMatch(page, itemCandidates, {
        state: 'visible',
        timeoutMs: 4000,
      });
      if (!resultMatch && customQuery.length === 0 && recommendation.fallbackQueries.length > 0) {
        for (const fallback of recommendation.fallbackQueries) {
          await searchMatch.locator.fill(fallback);
          await searchMatch.locator.press('Enter');
          await page.waitForTimeout(800);
          resultMatch = await findFirstMatch(page, itemCandidates, {
            state: 'visible',
            timeoutMs: 2000,
          });
          if (resultMatch) {
            activeQuery = fallback;
            break;
          }
        }
      }
      if (!resultMatch) {
        await page.keyboard.press('Escape').catch(() => {});
        return {
          status: 'skipped',
          detail: `已搜索配乐「${primaryQuery}」但未加载到候选列表（页面可能已改版），已跳过自动配乐，请在发布前核对页手动选择纯音乐。`,
        };
      }

      // 4) 遍历前 8 条候选文本用 scoreInstrumentalCandidate 评分，择优选择纯音乐
      const items = page.locator(resultMatch.selector);
      const count = Math.min(await items.count(), 8);
      if (count === 0) {
        await page.keyboard.press('Escape').catch(() => {});
        return {
          status: 'skipped',
          detail: `搜索配乐「${activeQuery}」未返回可用候选，已跳过自动配乐，请手动选择纯音乐。`,
        };
      }

      let bestIndex = 0;
      let bestScore = Number.NEGATIVE_INFINITY;
      let bestText = '';
      for (let i = 0; i < count; i += 1) {
        const item = items.nth(i);
        const rawText =
          (await item.innerText().catch(() => '')) ||
          (await item.textContent().catch(() => '')) ||
          '';
        const cleaned = rawText.replace(/\s+/g, ' ').trim();
        const score = scoreInstrumentalCandidate(cleaned);
        if (score > bestScore) {
          bestScore = score;
          bestIndex = i;
          bestText = cleaned;
        }
      }

      // 5) 在最佳项内先滚动并 hover 显现「使用」按钮，再安全定位并点击（严禁匹配含发布/submit/publish 的按钮）
      const bestItem = items.nth(bestIndex);
      await bestItem.scrollIntoViewIfNeeded().catch(() => {});
      await bestItem.hover().catch(() => {});
      await page.waitForTimeout(200);

      let useMatch = await findFirstChildMatch(page, bestItem, useCandidates, {
        state: 'visible',
        timeoutMs: 1500,
      });
      let useMatchedViaAttached = false;
      if (!useMatch) {
        await bestItem.hover().catch(() => {});
        await page.waitForTimeout(200);
        useMatch = await findFirstChildMatch(page, bestItem, useCandidates, {
          state: 'attached',
          timeoutMs: 500,
        });
        useMatchedViaAttached = useMatch !== null;
      }
      if (!useMatch) {
        await page.keyboard.press('Escape').catch(() => {});
        return {
          status: 'skipped',
          detail: `已找到最佳纯音乐候选「${bestText}」但未定位到「使用」按钮，已跳过自动配乐，请手动确认使用。`,
        };
      }
      await assertSafeMusicElement(useMatch.locator, useMatch.selector);
      if (useMatchedViaAttached) {
        await useMatch.locator.click({ force: true, timeout: 2000 });
      } else {
        try {
          await useMatch.locator.click({ timeout: 2000 });
        } catch {
          // 命中 span.semi-button-content 或 hover 态短暂遮挡时回退 force: true（已过安全校验，绝不触碰发布按钮）
          await bestItem.hover().catch(() => {});
          await useMatch.locator.click({ force: true, timeout: 2000 });
        }
      }

      // 6) 选中「使用」后等待 500ms；若抽屉未自动关闭，按 Escape 或安全点击右上角关闭图标
      await page.waitForTimeout(500);
      const drawerLocator = page.locator('[class*="music-selector-container"]').first();
      const isDrawerOpen = async (): Promise<boolean> =>
        (await searchMatch.locator.isVisible().catch(() => false)) ||
        (await drawerLocator.isVisible().catch(() => false));
      if (await isDrawerOpen()) {
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(200);
        if (await isDrawerOpen()) {
          const closeSelector = '[class*="music-selector-container"] [class*="close"]';
          const closeIcon = page.locator(closeSelector).first();
          if (await closeIcon.isVisible().catch(() => false)) {
            await assertSafeMusicElement(closeIcon, closeSelector);
            await closeIcon.click().catch(() => {});
          }
        }
      }

      const displayName = bestText.replace(/\s*使用\s*$/, '').trim() || bestText;
      return {
        status: 'ok',
        detail: `已为抖音图文自动匹配纯音乐（${querySource}，搜索词「${activeQuery}」）：选中「${displayName}」（纯音乐评分 ${bestScore}）。`,
      };
    } catch (error) {
      if (error instanceof ForbiddenActionError) throw error;
      await page.keyboard.press('Escape').catch(() => {});
      return {
        status: 'skipped',
        detail: `自动配乐遇到页面异常（${error instanceof Error ? error.message : String(error)}），已降级跳过且不影响后续填充与发布前核对，请手动选择纯音乐。`,
      };
    }
  });

  // 9. 原创声明（未开启直接跳过；开启时调用平台适配器安全设置，绝不触碰发布按钮）
  const originalDeclaration = await runStep(async () => {
    if (!content.originalDeclaration) {
      return { status: 'skipped', detail: '未开启原创声明，已跳过。' };
    }
    if (!hooks.setOriginalDeclaration) {
      return {
        status: 'skipped',
        detail: '当前平台未提供原创声明自动设置，已跳过，请在发布前人工核对。',
      };
    }
    const result = await hooks.setOriginalDeclaration(page);
    return {
      status: result.status,
      detail: result.detail,
    };
  });
  if (originalDeclaration.status === 'failed') return finish('failed', originalDeclaration.detail);

  // 10. 定时发布（勾选模式单选框 + 填入日期时间；绝不点击最终提交按钮）
  const schedule = await runStep(async () => {
    if (content.publishMode !== 'scheduled') {
      return { status: 'skipped', detail: '立即发布模式，无需填写定时时间。' };
    }
    if (!content.scheduledAt) {
      return { status: 'skipped', detail: '定时模式但未设置定时时间，跳过（请人工补充）。' };
    }
    const validation = validateScheduleTime(content.scheduledAt);
    if (!validation.ok) return { status: 'failed', detail: validation.error };

    const toggle = await findScheduleToggle(page, selectors.scheduleToggle);
    if (!toggle) return { status: 'failed', detail: SCHEDULE_CONTROLS_MISSING_MESSAGE };
    await checkScheduleToggle(toggle);
    // 勾选后等待日期选择器挂载（小红书 .date-picker-container 为动态挂载），再并联轮询查找
    await page.waitForTimeout(400);

    // 优先合并单框；原生 datetime-local 用 T 分隔，其余用 YYYY-MM-DD HH:mm
    const combined = await findFirstMatch(page, selectors.scheduleDateTimeInput, { timeoutMs: 2000 });
    if (combined) {
      await combined.locator.scrollIntoViewIfNeeded().catch(() => {});
      const inputType = await combined.locator.evaluate((el) => el.getAttribute('type') ?? '');
      if (inputType === 'datetime-local') {
        await combined.locator.fill(`${validation.date}T${validation.time}`);
      } else {
        // 普通文本日期框（小红书 d-datepicker / 抖音 semi-datepicker）：
        // 点击选中全量旧值 → fill → Enter 确认，确保框架受控状态更新（绝不点击发布/定时发布提交按钮）
        await combined.locator.click();
        await combined.locator.press('ControlOrMeta+A');
        await combined.locator.fill(validation.datetime);
        await combined.locator.press('Enter');
      }
      return {
        status: 'ok',
        detail: `已勾选定时发布并填入时间 ${validation.datetime}。`,
      };
    }
    // 降级：拆分日期 / 时间双框
    const dateMatch = await findFirstMatch(page, selectors.scheduleDateInput, { timeoutMs: 2000 });
    const timeMatch = dateMatch
      ? await findFirstMatch(page, selectors.scheduleTimeInput, { timeoutMs: 2000 })
      : null;
    if (dateMatch && timeMatch) {
      await dateMatch.locator.fill(validation.date);
      await timeMatch.locator.fill(validation.time);
      return {
        status: 'ok',
        detail: `已勾选定时发布并分别填入日期 ${validation.date} 与时间 ${validation.time}。`,
      };
    }
    return { status: 'failed', detail: SCHEDULE_CONTROLS_MISSING_MESSAGE };
  });
  if (schedule.status === 'failed') return finish('failed', schedule.detail);

  // 11. 发布前安全收尾：断言未点击发布
  const verify = await runStep(async () => {
    const after = await detectInterruption(page, selectors);
    if (after) return { status: 'failed', detail: after.message, dispatchStatus: after.status };
    return {
      status: 'ok',
      detail: '已确认未点击任何发布按钮（publishClicked = false），已停留在发布前确认页。',
    };
  });
  if (verify.dispatchStatus) return finish(verify.dispatchStatus, verify.detail);

  const baseMessage =
    '素材上传与文案填充已完成，已停留在发布前确认页。请本人核对账号、封面、话题与必要声明后，在浏览器窗口中手动点击发布（本工具绝不会自动发布）。';
  const scheduleNote = schedule.status === 'ok' ? ` ${schedule.detail}` : '';
  const verifyNote = verify.status === 'failed' ? ` 注意：${verify.detail}` : '';
  return finish('ready_for_manual_publish', `${baseMessage}${scheduleNote}${verifyNote}`);
}