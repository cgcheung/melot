import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BrowserContext, Page } from 'playwright-core';
import {
  PathSafetyError,
  type PlatformId,
  type ResolvedPlatformContent,
} from '@melot/shared';
import {
  createSidecarServer,
  type SidecarPool,
  type SidecarServerHandle,
} from '../src/server';
import { BrowserPool } from '../src/browser-pool';
import {
  appendInlineTags,
  assertNotPublishSelector,
  assertScheduleToggleSelector,
  DEFAULT_TAG_TIMINGS,
  extractTopicNameFromSuggestion,
  ForbiddenActionError,
  safeClick,
  type LoginCheckResult,
  type PlatformAdapter,
  type PrepareResult,
} from '../src/adapters/base';

const TOKEN = 'test-token-0123456789abcdef';

const CONTENT: ResolvedPlatformContent = {
  contentType: 'image_text',
  mediaFiles: ['/media/1.png', '/media/2.png'],
  coverPath: null,
  title: '标题',
  body: '正文',
  tags: ['话题'],
  publishMode: 'immediate',
  scheduledAt: null,
  musicMode: 'auto_instrumental',
  musicQuery: null,
  originalDeclaration: false,
};

interface PoolCall {
  groupId: string;
  platform: PlatformId;
}

function makeFakePool(calls: PoolCall[], gotoUrls?: string[]): SidecarPool {
  const fakePage = {
    bringToFront: async () => undefined,
    goto: async (url: string) => {
      gotoUrls?.push(url);
      return null;
    },
  } as unknown as Page;
  const fakeContext = {
    pages: () => [fakePage],
    newPage: async () => fakePage,
    close: async () => undefined,
  } as unknown as BrowserContext;
  return {
    async getContext(groupId, platform) {
      calls.push({ groupId, platform });
      return fakeContext;
    },
    async withProfileLock(_groupId, _platform, fn) {
      return fn();
    },
    async withSilentPage(groupId, platform, fn) {
      calls.push({ groupId, platform });
      return fn(fakePage);
    },
    async close() {
      // fake pool 无真实资源
    },
  };
}

function makeFakeAdapters(prepareResults: PrepareResult[]): Record<PlatformId, PlatformAdapter> {
  const loginResult: LoginCheckResult = { status: 'logged_in', message: '已登录（fake）' };
  const build = (platform: PlatformId): PlatformAdapter => ({
    platform,
    creatorLoginUrl: `https://example.test/${platform}/login`,
    publishUrl: () => `https://example.test/${platform}/publish`,
    checkLoginStatus: async () => loginResult,
    setOriginalDeclaration: async () => ({
      status: 'skipped',
      detail: '测试占位：未开启原创声明，已跳过。',
    }),
    preparePublish: async (_page, content) => {
      prepareResults.push({ status: 'ready_for_manual_publish', message: JSON.stringify(content) });
      return { status: 'ready_for_manual_publish', message: '填充完成（fake）' };
    },
  });
  return { xiaohongshu: build('xiaohongshu'), douyin: build('douyin') };
}

describe('Sidecar HTTP 鉴权与协议校验', () => {
  let handle: SidecarServerHandle;
  let poolCalls: PoolCall[];
  let prepareResults: PrepareResult[];

  beforeAll(async () => {
    poolCalls = [];
    prepareResults = [];
    handle = await createSidecarServer({
      authToken: TOKEN,
      pool: makeFakePool(poolCalls),
      adapters: makeFakeAdapters(prepareResults),
    });
  });

  afterAll(async () => {
    await handle.close();
  });

  const post = (path: string, body: unknown, token?: string): Promise<Response> =>
    fetch(`${handle.url}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

  it('无 Token 时所有接口（含 /health）一律 401', async () => {
    const health = await fetch(`${handle.url}/health`);
    expect(health.status).toBe(401);
    const login = await post('/accounts/login', { groupId: 'group-a', platform: 'douyin' });
    expect(login.status).toBe(401);
    const prepare = await post('/dispatch/prepare', {
      groupId: 'group-a',
      platform: 'douyin',
      content: CONTENT,
    });
    expect(prepare.status).toBe(401);
    expect(poolCalls).toHaveLength(0);
  });

  it('错误 Token 一律 401', async () => {
    const health = await fetch(`${handle.url}/health`, {
      headers: { authorization: 'Bearer wrong-token' },
    });
    expect(health.status).toBe(401);
    const login = await post('/accounts/login', { groupId: 'group-a', platform: 'douyin' }, 'wrong');
    expect(login.status).toBe(401);
  });

  it('正确 Token 时 /health 返回 200', async () => {
    const res = await fetch(`${handle.url}/health`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', version: '0.1.0' });
  });

  it('非法 JSON 与非法 payload 返回 400', async () => {
    const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
    const badJson = await fetch(`${handle.url}/accounts/login`, {
      method: 'POST',
      headers,
      body: '{not-json',
    });
    expect(badJson.status).toBe(400);

    const missingPlatform = await post('/accounts/login', { groupId: 'group-a' }, TOKEN);
    expect(missingPlatform.status).toBe(400);

    const badPlatform = await post(
      '/accounts/check-status',
      { groupId: 'group-a', platform: 'weibo' },
      TOKEN,
    );
    expect(badPlatform.status).toBe(400);

    const emptyMedia = await post(
      '/dispatch/prepare',
      { groupId: 'group-a', platform: 'douyin', content: { ...CONTENT, mediaFiles: [] } },
      TOKEN,
    );
    expect(emptyMedia.status).toBe(400);
  });

  it('拒绝 ../ 目录穿越型 groupId（400）', async () => {
    for (const groupId of ['../evil', '../../etc', 'a/b', '..']) {
      const res = await post('/accounts/check-status', { groupId, platform: 'douyin' }, TOKEN);
      expect(res.status).toBe(400);
    }
    expect(poolCalls).toHaveLength(0);
  });

  it('合法登录/状态检测请求正常转发到适配器', async () => {
    const res = await post('/accounts/login', { groupId: 'group-a', platform: 'xiaohongshu' }, TOKEN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      groupId: 'group-a',
      platform: 'xiaohongshu',
      status: 'logged_in',
      message: '已登录（fake）',
    });
    expect(poolCalls).toContainEqual({ groupId: 'group-a', platform: 'xiaohongshu' });

    const check = await post(
      '/accounts/check-status',
      { groupId: 'group-b', platform: 'douyin' },
      TOKEN,
    );
    expect(check.status).toBe(200);
    expect(poolCalls).toContainEqual({ groupId: 'group-b', platform: 'douyin' });
  });

  it('合法 prepare 请求返回 ready_for_manual_publish 且透传 resolved content', async () => {
    const res = await post(
      '/dispatch/prepare',
      { groupId: 'group-a', platform: 'douyin', content: CONTENT },
      TOKEN,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status: string };
    expect(json.status).toBe('ready_for_manual_publish');
    expect(prepareResults).toHaveLength(1);
    expect(JSON.parse(prepareResults[0]?.message ?? '{}')).toEqual(CONTENT);
  });

  it('prepare 请求校验并透传 originalDeclaration（缺省默认 false）', async () => {
    const { originalDeclaration: _omitted, ...withoutDeclaration } = CONTENT;
    const missingRes = await post(
      '/dispatch/prepare',
      { groupId: 'group-a', platform: 'xiaohongshu', content: withoutDeclaration },
      TOKEN,
    );
    expect(missingRes.status).toBe(200);
    expect(JSON.parse(prepareResults[1]?.message ?? '{}').originalDeclaration).toBe(false);

    const trueRes = await post(
      '/dispatch/prepare',
      {
        groupId: 'group-a',
        platform: 'xiaohongshu',
        content: { ...CONTENT, originalDeclaration: true },
      },
      TOKEN,
    );
    expect(trueRes.status).toBe(200);
    expect(JSON.parse(prepareResults[2]?.message ?? '{}').originalDeclaration).toBe(true);

    const invalidRes = await post(
      '/dispatch/prepare',
      {
        groupId: 'group-a',
        platform: 'xiaohongshu',
        content: { ...CONTENT, originalDeclaration: 'yes' },
      },
      TOKEN,
    );
    expect(invalidRes.status).toBe(400);
  });

  it('未知接口返回 404', async () => {
    const res = await fetch(`${handle.url}/nope`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(res.status).toBe(404);
  });
});

describe('POST /accounts/open-creator 手动发布安全模式：仅打开页面、绝不自动填充', () => {
  it('只导航到对应内容类型的发布页，不调用 preparePublish 也不写任何内容', async () => {
    const poolCalls: PoolCall[] = [];
    const gotoUrls: string[] = [];
    const prepareResults: PrepareResult[] = [];
    const handle = await createSidecarServer({
      authToken: TOKEN,
      pool: makeFakePool(poolCalls, gotoUrls),
      adapters: makeFakeAdapters(prepareResults),
    });
    try {
      const res = await fetch(`${handle.url}/accounts/open-creator`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          groupId: 'group-a',
          platform: 'xiaohongshu',
          contentType: 'video',
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        groupId: 'group-a',
        platform: 'xiaohongshu',
        url: 'https://example.test/xiaohongshu/publish',
        message:
          '已打开创作者发布页（未自动上传或填充任何内容）。请在页面中手动粘贴文案、上传素材并自行发布。',
      });
      expect(gotoUrls).toEqual(['https://example.test/xiaohongshu/publish']);
      expect(prepareResults).toHaveLength(0);
      expect(poolCalls).toEqual([{ groupId: 'group-a', platform: 'xiaohongshu' }]);

      const invalid = await fetch(`${handle.url}/accounts/open-creator`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ groupId: 'group-a', platform: 'douyin' }),
      });
      expect(invalid.status).toBe(400);
      expect(gotoUrls).toHaveLength(1);
      expect(prepareResults).toHaveLength(0);
    } finally {
      await handle.close();
    }
  });
});

describe('POST /accounts/close 释放账号组浏览器上下文', () => {
  it('校验 Token 与 groupId，并转发到 pool.closeGroup 返回关闭数量', async () => {
    const closedGroups: string[] = [];
    const pool: SidecarPool = {
      ...makeFakePool([]),
      async closeGroup(groupId) {
        closedGroups.push(groupId);
        return groupId === 'group-a' ? 2 : 0;
      },
    };
    const handle = await createSidecarServer({
      authToken: TOKEN,
      pool,
      adapters: makeFakeAdapters([]),
    });
    try {
      const post = (body: unknown, token?: string) =>
        fetch(`${handle.url}/accounts/close`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(body),
        });

      const unauthorized = await post({ groupId: 'group-a' });
      expect(unauthorized.status).toBe(401);
      expect(closedGroups).toHaveLength(0);

      const bad = await post({ groupId: '../evil' }, TOKEN);
      expect(bad.status).toBe(400);
      const traversal = await post({ groupId: 'a/b' }, TOKEN);
      expect(traversal.status).toBe(400);
      expect(closedGroups).toHaveLength(0);

      const ok = await post({ groupId: 'group-a' }, TOKEN);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ groupId: 'group-a', closed: 2 });
      expect(closedGroups).toEqual(['group-a']);

      const releaseAlias = await post({ groupId: 'group-b' }, TOKEN);
      expect(releaseAlias.status).toBe(200);
      expect(await releaseAlias.json()).toEqual({ groupId: 'group-b', closed: 0 });
      expect(closedGroups).toEqual(['group-a', 'group-b']);
    } finally {
      await handle.close();
    }
  });

  it('pool 未实现 closeGroup 时兼容返回 closed:0', async () => {
    const handle = await createSidecarServer({
      authToken: TOKEN,
      pool: makeFakePool([]),
      adapters: makeFakeAdapters([]),
    });
    try {
      const res = await fetch(`${handle.url}/accounts/close`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ groupId: 'group-a' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ groupId: 'group-a', closed: 0 });
    } finally {
      await handle.close();
    }
  });
});

describe('POST /check-login 静默检测与 SingletonLock 容错', () => {
  interface FakePoolTrace {
    silentCalls: PoolCall[];
    contextCalls: PoolCall[];
    bringToFrontCalls: number;
    closeCalls: number;
  }

  function makeTracingPool(options: { failWith?: Error } = {}): {
    pool: SidecarPool;
    trace: FakePoolTrace;
  } {
    const trace: FakePoolTrace = {
      silentCalls: [],
      contextCalls: [],
      bringToFrontCalls: 0,
      closeCalls: 0,
    };
    const fakePage = {
      bringToFront: async () => {
        trace.bringToFrontCalls += 1;
      },
    } as unknown as Page;
    const fakeContext = {
      pages: () => [fakePage],
      newPage: async () => fakePage,
      close: async () => undefined,
    } as unknown as BrowserContext;
    const pool: SidecarPool = {
      async getContext(groupId, platform) {
        trace.contextCalls.push({ groupId, platform });
        return fakeContext;
      },
      async withProfileLock(_groupId, _platform, fn) {
        return fn();
      },
      async withSilentPage(groupId, platform, fn) {
        trace.silentCalls.push({ groupId, platform });
        if (options.failWith) throw options.failWith;
        return fn(fakePage);
      },
      async close() {
        trace.closeCalls += 1;
      },
    };
    return { pool, trace };
  }

  async function startServer(pool: SidecarPool): Promise<SidecarServerHandle> {
    const adapters = makeFakeAdapters([]);
    return createSidecarServer({ authToken: TOKEN, pool, adapters });
  }

  it('默认 silent:true 走 withSilentPage，不调用 getContext 也不 bringToFront', async () => {
    const { pool, trace } = makeTracingPool();
    const handle = await startServer(pool);
    try {
      const res = await fetch(`${handle.url}/check-login`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ groupId: 'group-a', platform: 'xiaohongshu' }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        groupId: 'group-a',
        platform: 'xiaohongshu',
        status: 'logged_in',
        message: '已登录（fake）',
      });
      expect(trace.silentCalls).toEqual([{ groupId: 'group-a', platform: 'xiaohongshu' }]);
      expect(trace.contextCalls).toHaveLength(0);
      expect(trace.bringToFrontCalls).toBe(0);

      const legacy = await fetch(`${handle.url}/accounts/check-status`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ groupId: 'group-a', platform: 'douyin' }),
      });
      expect(legacy.status).toBe(200);
      expect(trace.silentCalls).toHaveLength(2);
      expect(trace.bringToFrontCalls).toBe(0);
    } finally {
      await handle.close();
    }
  });

  it('显式 silent:false 保留有头检测并 bringToFront', async () => {
    const { pool, trace } = makeTracingPool();
    const handle = await startServer(pool);
    try {
      const res = await fetch(`${handle.url}/check-login`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ groupId: 'group-a', platform: 'douyin', silent: false }),
      });
      expect(res.status).toBe(200);
      expect(trace.silentCalls).toHaveLength(0);
      expect(trace.contextCalls).toEqual([{ groupId: 'group-a', platform: 'douyin' }]);
      expect(trace.bringToFrontCalls).toBe(1);
    } finally {
      await handle.close();
    }
  });

  it('外部 Chrome 占用 SingletonLock / ProcessSingleton 时优雅返回 unknown，不 500', async () => {
    for (const message of [
      'Failed to create a ProcessSingleton for your profile directory',
      'SingletonLock exists',
    ]) {
      const { pool } = makeTracingPool({ failWith: new Error(message) });
      const handle = await startServer(pool);
      try {
        const res = await fetch(`${handle.url}/check-login`, {
          method: 'POST',
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({ groupId: 'group-a', platform: 'xiaohongshu' }),
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
          groupId: 'group-a',
          platform: 'xiaohongshu',
          status: 'unknown',
          message: '该平台浏览器窗口正在运行中，暂无法静默检测',
        });
      } finally {
        await handle.close();
      }
    }
  });
});

describe('BrowserPool Profile 路径隔离（不启动浏览器）', () => {
  let root: string;
  let pool: BrowserPool;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'melot-profiles-'));
    pool = new BrowserPool({ profilesRoot: root, headless: true });
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('不同账号组 / 平台映射到互相隔离且位于根目录之下的 userDataDir', () => {
    const a = pool.profileDirFor('group-a', 'xiaohongshu');
    const b = pool.profileDirFor('group-b', 'xiaohongshu');
    const aDouyin = pool.profileDirFor('group-a', 'douyin');
    expect(a).not.toBe(b);
    expect(a).not.toBe(aDouyin);
    expect(a.startsWith(path.resolve(root) + path.sep)).toBe(true);
    expect(b.startsWith(path.resolve(root) + path.sep)).toBe(true);
    expect(aDouyin.startsWith(path.resolve(root) + path.sep)).toBe(true);
    expect(path.basename(a)).toBe('xiaohongshu');
    expect(path.basename(path.dirname(a))).toBe('group-a');
  });

  it('拒绝 ../ 穿越与绝对路径注入型 groupId', () => {
    for (const groupId of ['../evil', '../../etc', 'a/b', 'a\\b', '/abs', '..', '']) {
      expect(() => pool.profileDirFor(groupId, 'douyin')).toThrow(PathSafetyError);
    }
  });
});

describe('发布禁令守卫（FORBIDDEN_ACTION）', () => {
  it('发布类选择器一律抛出 ForbiddenActionError', () => {
    for (const selector of [
      '#publish-btn',
      '.publish-button',
      'button:has-text("发布")',
      'text=发布',
      '#submit',
      'button.submit-btn',
    ]) {
      expect(() => assertNotPublishSelector(selector)).toThrow(ForbiddenActionError);
    }
  });

  it('safeClick 在点击前拦截发布类选择器（不产生任何点击）', async () => {
    let clicks = 0;
    const fakePage = {
      click: async () => {
        clicks += 1;
      },
    } as unknown as Page;
    await expect(safeClick(fakePage, '#publish-btn')).rejects.toThrow(ForbiddenActionError);
    expect(clicks).toBe(0);
  });

  it('普通填充类选择器不受守卫误伤', () => {
    for (const selector of ['#title-input', '#body-editor', '#topic-input', '#upload-input']) {
      expect(() => assertNotPublishSelector(selector)).not.toThrow();
    }
  });

  it('「定时发布」最终提交按钮同样被发布禁令守卫拦截', () => {
    for (const selector of [
      'button:has-text("定时发布")',
      'text=定时发布',
      '#scheduled-submit-btn',
      '.publish-button',
    ]) {
      expect(() => assertNotPublishSelector(selector)).toThrow(ForbiddenActionError);
    }
  });
});

describe('定时模式单选框选择器守卫（assertScheduleToggleSelector）', () => {
  it('允许安全的定时单选框/开关选择器', () => {
    for (const selector of [
      'input[type="radio"][name="publish-mode"][value="scheduled"]',
      'input[type="radio"][value="scheduled"]',
      '#schedule-publish-radio',
      '[data-testid="schedule-publish-radio"]',
      'label:has-text("定时发布") input[type="radio"]',
      '.schedule-mode-switch input[type="radio"]',
      // 真实线上校准（2026-12-22）：小红书 .post-time-wrapper checkbox、抖音 label 开关
      '.post-time-wrapper input[type="checkbox"]',
      'label:has-text("定时发布")',
    ]) {
      expect(() => assertScheduleToggleSelector(selector)).not.toThrow();
    }
  });

  it('拒绝任何按钮/提交型选择器（含「定时发布」最终提交按钮）', () => {
    for (const selector of [
      'button:has-text("定时发布")',
      'button:has-text("发布")',
      '#publish-btn',
      'button.submit-btn',
      '[role="button"]',
      'input[type="submit"]',
    ]) {
      expect(() => assertScheduleToggleSelector(selector)).toThrow(ForbiddenActionError);
    }
  });
});

describe('平台默认话题节奏与下拉选择器安全守卫', () => {
  it('小红书与抖音默认节奏符合稳妥配置', () => {
    expect(DEFAULT_TAG_TIMINGS.xiaohongshu).toEqual({
      typeDelayMs: 65,
      dropdownWaitMs: 2200,
      beforeConfirmMs: 300,
      afterConfirmMs: 650,
      betweenTagsMs: 300,
    });
    expect(DEFAULT_TAG_TIMINGS.douyin).toEqual({
      typeDelayMs: 55,
      dropdownWaitMs: 1500,
      beforeConfirmMs: 250,
      afterConfirmMs: 500,
      betweenTagsMs: 250,
    });
  });

  it('extractTopicNameFromSuggestion 从各类联想文本提取核心话题名并统一小写', () => {
    expect(extractTopicNameFromSuggestion('#长期主义\n128.4万浏览')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#长期主义 56万人讨论')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#长期主义')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('  #长期主义  ')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#长期主义 128万浏览\n相关话题')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#长期主义 12.3k次播放')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#长期主义 3M篇笔记')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#长期主义 88热度')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#长期主义 5人参与')).toBe('长期主义');
    expect(extractTopicNameFromSuggestion('#OOTD')).toBe('ootd');
    expect(extractTopicNameFromSuggestion('#OOTD 12.3万浏览')).toBe('ootd');
    expect(extractTopicNameFromSuggestion('#DesignerBrand')).toBe('designerbrand');
    expect(extractTopicNameFromSuggestion('\n  #质感穿搭\n')).toBe('质感穿搭');
    expect(extractTopicNameFromSuggestion('')).toBe('');
  });

  it('appendInlineTags 拒绝指向发布按钮的 topicSuggestionItem 选择器', async () => {
    const fakePage = {} as unknown as Page;
    const fakeBody = {} as unknown as Parameters<typeof appendInlineTags>[1];
    await expect(
      appendInlineTags(fakePage, fakeBody, ['育儿'], {
        topicSuggestionItem: ['#publish-btn'],
        timing: DEFAULT_TAG_TIMINGS.xiaohongshu,
      }),
    ).rejects.toThrow(ForbiddenActionError);
  });
});