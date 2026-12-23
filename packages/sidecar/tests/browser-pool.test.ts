import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserContext, Page } from 'playwright-core';

const { launchPersistentContext } = vi.hoisted(() => ({
  launchPersistentContext: vi.fn(),
}));

vi.mock('playwright-core', () => ({
  chromium: { launchPersistentContext },
}));

import { BrowserPool } from '../src/browser-pool';

function makePage(): Page & { close: ReturnType<typeof vi.fn>; bringToFront: ReturnType<typeof vi.fn> } {
  return {
    close: vi.fn(async () => undefined),
    bringToFront: vi.fn(async () => undefined),
  } as unknown as Page & {
    close: ReturnType<typeof vi.fn>;
    bringToFront: ReturnType<typeof vi.fn>;
  };
}

function makeContext(
  initialPages: Page[] = [],
  newPageImpl?: () => Promise<Page>,
): BrowserContext & {
  newPage: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
} {
  return {
    pages: () => initialPages,
    newPage: vi.fn(newPageImpl ?? (async () => makePage())),
    close: vi.fn(async () => undefined),
    once: vi.fn(),
  } as unknown as BrowserContext & {
    newPage: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
  };
}

describe('BrowserPool.withSilentPage 静默检测', () => {
  let root: string;

  beforeEach(async () => {
    launchPersistentContext.mockReset();
    root = await mkdtemp(path.join(os.tmpdir(), 'melot-silent-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('无活跃 Context 时以 headless:true 启动临时上下文，结束后立即 close 且不缓存', async () => {
    const silentPage = makePage();
    const context = makeContext([], async () => silentPage);
    launchPersistentContext.mockResolvedValue(context);
    const pool = new BrowserPool({ profilesRoot: root });

    let receivedPage: Page | undefined;
    await pool.withSilentPage('group-a', 'xiaohongshu', async (page) => {
      receivedPage = page;
      return 'ok';
    });

    expect(receivedPage).toBe(silentPage);
    expect(launchPersistentContext).toHaveBeenCalledTimes(1);
    const [userDataDir, launchOptions] = launchPersistentContext.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(userDataDir).toBe(pool.profileDirFor('group-a', 'xiaohongshu'));
    expect(launchOptions).toMatchObject({
      headless: true,
      args: ['--disable-blink-features=AutomationControlled'],
      viewport: { width: 1280, height: 800 },
    });
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(silentPage.close).not.toHaveBeenCalled();

    // 再次静默检测应重新启动临时无头上下文（未缓存进 contexts）
    const secondContext = makeContext([], async () => makePage());
    launchPersistentContext.mockResolvedValueOnce(secondContext);
    await pool.withSilentPage('group-a', 'xiaohongshu', async () => undefined);
    expect(launchPersistentContext).toHaveBeenCalledTimes(2);
    expect(secondContext.close).toHaveBeenCalledTimes(1);
  });

  it('存在活跃有头 Context 时复用其临时 Tab，仅关闭临时 Tab 不关闭用户页面与 Context', async () => {
    const userPage = makePage();
    const tempPage = makePage();
    const context = makeContext([userPage], async () => tempPage);
    launchPersistentContext.mockResolvedValue(context);
    const pool = new BrowserPool({ profilesRoot: root });

    // 先建立有头活跃上下文并缓存
    const headed = await pool.getContext('group-b', 'douyin');
    expect(headed).toBe(context);
    launchPersistentContext.mockClear();

    let receivedPage: Page | undefined;
    await pool.withSilentPage('group-b', 'douyin', async (page) => {
      receivedPage = page;
      return 42;
    });

    expect(receivedPage).toBe(tempPage);
    expect(launchPersistentContext).not.toHaveBeenCalled();
    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(tempPage.close).toHaveBeenCalledTimes(1);
    expect(userPage.close).not.toHaveBeenCalled();
    expect(context.close).not.toHaveBeenCalled();
    expect(userPage.bringToFront).not.toHaveBeenCalled();
    expect(tempPage.bringToFront).not.toHaveBeenCalled();

    // 缓存仍指向既有有头上下文
    expect(await pool.getContext('group-b', 'douyin')).toBe(context);
  });

  it('closeGroup 关闭指定账号组全部平台上下文，保留其他组且幂等', async () => {
    const aXhs = makeContext();
    const aDouyin = makeContext();
    const bXhs = makeContext();
    launchPersistentContext
      .mockResolvedValueOnce(aXhs)
      .mockResolvedValueOnce(aDouyin)
      .mockResolvedValueOnce(bXhs);
    const pool = new BrowserPool({ profilesRoot: root });

    await pool.getContext('group-a', 'xiaohongshu');
    await pool.getContext('group-a', 'douyin');
    await pool.getContext('group-b', 'xiaohongshu');

    await expect(pool.closeGroup('group-a')).resolves.toBe(2);
    expect(aXhs.close).toHaveBeenCalledTimes(1);
    expect(aDouyin.close).toHaveBeenCalledTimes(1);
    expect(bXhs.close).not.toHaveBeenCalled();

    // 幂等：已释放后再次调用返回 0
    await expect(pool.closeGroup('group-a')).resolves.toBe(0);
    expect(aXhs.close).toHaveBeenCalledTimes(1);

    // 其他账号组缓存仍可复用；被释放的账号组下次会重新拉起上下文
    expect(await pool.getContext('group-b', 'xiaohongshu')).toBe(bXhs);
    const reopened = makeContext();
    launchPersistentContext.mockResolvedValueOnce(reopened);
    expect(await pool.getContext('group-a', 'xiaohongshu')).toBe(reopened);
    expect(launchPersistentContext).toHaveBeenCalledTimes(4);
  });

  it('closeGroup 拒绝非法 groupId', async () => {
    const pool = new BrowserPool({ profilesRoot: root });
    for (const bad of ['../evil', 'a/b', '', '..']) {
      await expect(pool.closeGroup(bad)).rejects.toThrow();
    }
  });

  it('closeGroup 等待持锁中的操作完成后再关闭上下文', async () => {
    const context = makeContext();
    launchPersistentContext.mockResolvedValueOnce(context);
    const pool = new BrowserPool({ profilesRoot: root });
    await pool.getContext('group-a', 'douyin');

    let releaseLock!: () => void;
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let operationFinished = false;
    const running = pool.withProfileLock('group-a', 'douyin', async () => {
      await lockGate;
      operationFinished = true;
    });
    const closing = pool.closeGroup('group-a');
    await Promise.resolve();
    await Promise.resolve();
    expect(context.close).not.toHaveBeenCalled();

    releaseLock();
    await running;
    await expect(closing).resolves.toBe(1);
    expect(operationFinished).toBe(true);
    expect(context.close).toHaveBeenCalledTimes(1);
  });

  it('同一 (groupId, platform) 的 withProfileLock 并发调用严格串行', async () => {
    const pool = new BrowserPool({ profilesRoot: root });
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = pool.withProfileLock('group-a', 'xiaohongshu', async () => {
      events.push('first:start');
      await firstGate;
      events.push('first:end');
      return 'first';
    });
    const second = pool.withProfileLock('group-a', 'xiaohongshu', async () => {
      events.push('second:start');
      events.push('second:end');
      return 'second';
    });

    // 让出微任务，确认第一个持锁期间第二个不会开始
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(['first:start']);

    releaseFirst();
    await expect(first).resolves.toBe('first');
    await expect(second).resolves.toBe('second');
    expect(events).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });
});
