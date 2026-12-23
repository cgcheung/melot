import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import {
  assertWithinRoot,
  sanitizeGroupId,
  type PlatformId,
} from '@melot/shared';

export interface BrowserPoolOptions {
  /** 所有账号组 Profile 的根目录；任何 userDataDir 必须严格位于其下。 */
  profilesRoot: string;
  /** 默认 false（可见窗口，供用户扫码登录与人工核对发布）。 */
  headless?: boolean;
  /** 优先本机 Chrome（channel: 'chrome'）；测试可传自定义 executablePath。 */
  channel?: string;
  executablePath?: string;
}

/** 检测本机是否安装 Google Chrome，用于默认 channel 选择。 */
export function detectChromeChannel(): string | undefined {
  if (process.platform === 'darwin' && existsSync('/Applications/Google Chrome.app')) {
    return 'chrome';
  }
  if (
    process.platform === 'win32' &&
    (existsSync('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe') ||
      existsSync('C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'))
  ) {
    return 'chrome';
  }
  if (
    process.platform === 'linux' &&
    (existsSync('/usr/bin/google-chrome') || existsSync('/usr/bin/google-chrome-stable'))
  ) {
    return 'chrome';
  }
  return undefined;
}

/**
 * 按 (groupId, platform) 映射到严格隔离的本地 userDataDir。
 * - groupId 先经 sanitizeGroupId 校验（禁止 `..` / 路径分隔符 / 绝对路径注入）；
 * - 最终路径再经 assertWithinRoot 规范化校验，双重防线杜绝目录穿越。
 */
export class BrowserPool {
  private readonly contexts = new Map<string, BrowserContext>();
  /**
   * 按 (groupId, platform) 维度的异步串行互斥锁：
   * 同一 Profile 的 openLogin / prepare / checkLogin 严格排队执行，
   * 避免静默检测尚未关闭时用户唤起登录或准备发布触发 Chrome SingletonLock 冲突。
   */
  private readonly lockTails = new Map<string, Promise<void>>();

  constructor(private readonly options: BrowserPoolOptions) {}

  /** 计算（不创建）某账号组某平台的隔离 Profile 目录。 */
  profileDirFor(groupId: string, platform: PlatformId): string {
    const safeId = sanitizeGroupId(groupId);
    const dir = path.resolve(this.options.profilesRoot, safeId, platform);
    return assertWithinRoot(this.options.profilesRoot, dir);
  }

  async getContext(groupId: string, platform: PlatformId): Promise<BrowserContext> {
    const safeId = sanitizeGroupId(groupId);
    const key = `${safeId}:${platform}`;
    const existing = this.contexts.get(key);
    if (existing) return existing;

    const userDataDir = this.profileDirFor(safeId, platform);
    await mkdir(userDataDir, { recursive: true });

    const channel =
      this.options.channel ??
      (this.options.executablePath ? undefined : detectChromeChannel());

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: this.options.headless ?? false,
      channel,
      executablePath: this.options.executablePath,
      viewport: null,
      args: ['--disable-blink-features=AutomationControlled'],
      ignoreDefaultArgs: ['--enable-automation'],
    });
    this.contexts.set(key, context);
    // 用户手动关闭 Chrome 窗口后使缓存失效，下次 getContext 重新拉起新实例
    context.once('close', () => {
      if (this.contexts.get(key) === context) {
        this.contexts.delete(key);
      }
    });
    return context;
  }

  /** 在 (groupId, platform) 维度的串行互斥锁内执行 fn，保证同一 Profile 上操作严格串行。 */
  async withProfileLock<T>(
    groupId: string,
    platform: PlatformId,
    fn: () => Promise<T>,
  ): Promise<T> {
    const safeId = sanitizeGroupId(groupId);
    const key = `${safeId}:${platform}`;
    const previous = this.lockTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.lockTails.set(key, tail);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.lockTails.get(key) === tail) {
        this.lockTails.delete(key);
      }
    }
  }

  /**
   * 静默执行页面操作（始终位于 withProfileLock 内）：
   * - 已有活跃有头 Context：复用既有 Context 新开临时 Tab，仅关闭该临时 Tab，不抢焦点、不关闭用户页面；
   * - 无活跃 Context：以同一 userDataDir 启动临时无头持久化上下文，结束后立即 close 释放 SingletonLock，
   *   且绝不缓存进 contexts（避免后续有头操作误复用无头窗口）。
   */
  async withSilentPage<T>(
    groupId: string,
    platform: PlatformId,
    fn: (page: Page) => Promise<T>,
  ): Promise<T> {
    return this.withProfileLock(groupId, platform, async () => {
      const safeId = sanitizeGroupId(groupId);
      const key = `${safeId}:${platform}`;
      const existing = this.contexts.get(key);
      if (existing) {
        const page = await existing.newPage();
        try {
          return await fn(page);
        } finally {
          await page.close().catch(() => {});
        }
      }

      const userDataDir = this.profileDirFor(safeId, platform);
      await mkdir(userDataDir, { recursive: true });
      const channel =
        this.options.channel ??
        (this.options.executablePath ? undefined : detectChromeChannel());
      const context = await chromium.launchPersistentContext(userDataDir, {
        channel,
        executablePath: this.options.executablePath,
        headless: true,
        args: ['--disable-blink-features=AutomationControlled'],
        viewport: { width: 1280, height: 800 },
      });
      try {
        const page = context.pages()[0] ?? (await context.newPage());
        return await fn(page);
      } finally {
        // 立即释放临时无头 Context 与 Chrome SingletonLock；不写入 this.contexts
        await context.close().catch(() => {});
      }
    });
  }

  /**
   * 关闭并释放某账号组在全部平台上的持久化浏览器上下文（删除账号组前调用）。
   * 逐个平台获取与常规操作一致的 Profile 串行锁，等待进行中的静默检测/填充结束，
   * 确保 Chrome 进程退出并释放 SingletonLock，避免后续写回已删除目录。
   * 无活跃上下文时幂等返回 0。
   */
  async closeGroup(groupId: string): Promise<number> {
    const safeId = sanitizeGroupId(groupId);
    let closed = 0;
    for (const platform of ['xiaohongshu', 'douyin'] as const) {
      await this.withProfileLock(safeId, platform, async () => {
        const key = `${safeId}:${platform}`;
        const context = this.contexts.get(key);
        if (!context) return;
        this.contexts.delete(key);
        try {
          await context.close();
        } catch {
          // 单个上下文关闭失败不影响其余平台释放
        }
        closed += 1;
      });
    }
    return closed;
  }

  /** 优雅关闭全部持久化上下文（SIGTERM/SIGINT 时调用）。 */
  async close(): Promise<void> {
    for (const context of this.contexts.values()) {
      try {
        await context.close();
      } catch {
        // 单个上下文关闭失败不影响其余资源回收
      }
    }
    this.contexts.clear();
  }
}