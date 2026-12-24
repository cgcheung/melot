import { createHash, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import {
  AccountCheckStatusRequestSchema,
  AccountCheckStatusResponseSchema,
  AccountCloseRequestSchema,
  AccountCloseResponseSchema,
  AccountLoginRequestSchema,
  AccountLoginResponseSchema,
  DispatchPrepareRequestSchema,
  DispatchPrepareResponseSchema,
  HealthResponseSchema,
  OpenCreatorRequestSchema,
  OpenCreatorResponseSchema,
  PathSafetyError,
  type PlatformId,
} from '@melot/shared';
import { BrowserPool } from './browser-pool';
import { ForbiddenActionError, type PlatformAdapter } from './adapters/base';
import { XiaohongshuAdapter } from './adapters/xiaohongshu';
import { DouyinAdapter } from './adapters/douyin';

const SIDECAR_VERSION = '0.1.0';
const MAX_BODY_BYTES = 1024 * 1024;

/** 可注入的浏览器池接口（测试可用 Fake 替代真实 Playwright）。 */
export interface SidecarPool {
  getContext(groupId: string, platform: PlatformId): Promise<BrowserContext>;
  withProfileLock<T>(groupId: string, platform: PlatformId, fn: () => Promise<T>): Promise<T>;
  withSilentPage<T>(
    groupId: string,
    platform: PlatformId,
    fn: (page: Page) => Promise<T>,
  ): Promise<T>;
  /** 释放某账号组全部平台的浏览器上下文；返回实际关闭数量（可选以兼容旧 Fake Pool）。 */
  closeGroup?(groupId: string): Promise<number>;
  close(): Promise<void>;
}

export interface SidecarServerOptions {
  authToken: string;
  pool: SidecarPool;
  adapters: Record<PlatformId, PlatformAdapter>;
  version?: string;
}

export interface SidecarServerHandle {
  server: Server;
  port: number;
  url: string;
  close(): Promise<void>;
}

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** 常量时间比较 Bearer Token（先哈希统一长度，避免时序侧信道）。 */
function isAuthorized(req: IncomingMessage, token: string): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const provided = createHash('sha256').update(header.slice(7)).digest();
  const expected = createHash('sha256').update(token).digest();
  return timingSafeEqual(provided, expected);
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, '请求体过大');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

async function getPage(context: BrowserContext): Promise<Page> {
  return context.pages()[0] ?? (await context.newPage());
}

function badRequest(issues: unknown): never {
  throw new HttpError(400, `请求体校验失败：${JSON.stringify(issues)}`);
}

/** 外部残留 Chrome 进程占用 SingletonLock 时属于可预期冲突，不应抛 500。 */
function isProfileLockConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('ProcessSingleton') || message.includes('SingletonLock');
}

/**
 * 创建 Sidecar HTTP 服务（仅监听 127.0.0.1）。
 * 全部接口（含 /health）统一要求 Authorization: Bearer <token>，
 * 缺失或错误一律 401；请求体经共享 Zod Schema 严格校验，非法返回 400。
 */
export async function createSidecarServer(
  options: SidecarServerOptions,
): Promise<SidecarServerHandle> {
  const version = options.version ?? SIDECAR_VERSION;

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!isAuthorized(req, options.authToken)) {
      sendJson(res, 401, { error: '未授权：缺少或错误的 Bearer Token' });
      return;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const route = `${req.method ?? 'GET'} ${url.pathname}`;

    if (route === 'GET /health') {
      sendJson(res, 200, HealthResponseSchema.parse({ status: 'ok', version }));
      return;
    }

    if (route === 'POST /accounts/login' || route === 'POST /open-login') {
      const parsed = AccountLoginRequestSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) badRequest(parsed.error.issues);
      const { groupId, platform } = parsed.data;
      const result = await options.pool.withProfileLock(groupId, platform, async () => {
        const context = await options.pool.getContext(groupId, platform);
        const page = await getPage(context);
        // 可见窗口置前：确保扫码登录时浏览器浮到桌面最前
        await page.bringToFront().catch(() => {});
        return options.adapters[platform].checkLoginStatus(page);
      });
      const response = AccountLoginResponseSchema.parse({ groupId, platform, ...result });
      sendJson(res, 200, response);
      return;
    }

    if (route === 'POST /accounts/check-status' || route === 'POST /check-login') {
      const parsed = AccountCheckStatusRequestSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) badRequest(parsed.error.issues);
      const { groupId, platform, silent } = parsed.data;
      try {
        if (silent) {
          // 静默检测：不弹窗、不 bringToFront，临时无头上下文结束即释放 SingletonLock
          const result = await options.pool.withSilentPage(groupId, platform, (page) =>
            options.adapters[platform].checkLoginStatus(page),
          );
          sendJson(
            res,
            200,
            AccountCheckStatusResponseSchema.parse({ groupId, platform, ...result }),
          );
          return;
        }
        // 兼容保留有头检测行为，同样纳入 Profile 串行锁
        const result = await options.pool.withProfileLock(groupId, platform, async () => {
          const context = await options.pool.getContext(groupId, platform);
          const page = await getPage(context);
          await page.bringToFront().catch(() => {});
          return options.adapters[platform].checkLoginStatus(page);
        });
        sendJson(
          res,
          200,
          AccountCheckStatusResponseSchema.parse({ groupId, platform, ...result }),
        );
      } catch (error) {
        if (isProfileLockConflict(error)) {
          sendJson(
            res,
            200,
            AccountCheckStatusResponseSchema.parse({
              groupId,
              platform,
              status: 'unknown',
              message: '该平台浏览器窗口正在运行中，暂无法静默检测',
            }),
          );
          return;
        }
        throw error;
      }
      return;
    }

    if (route === 'POST /accounts/close' || route === 'POST /accounts/release') {
      const parsed = AccountCloseRequestSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) badRequest(parsed.error.issues);
      const { groupId } = parsed.data;
      const closed = options.pool.closeGroup ? await options.pool.closeGroup(groupId) : 0;
      sendJson(res, 200, AccountCloseResponseSchema.parse({ groupId, closed }));
      return;
    }

    if (route === 'POST /accounts/open-creator' || route === 'POST /open-creator') {
      const parsed = OpenCreatorRequestSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) badRequest(parsed.error.issues);
      const { groupId, platform, contentType } = parsed.data;
      // 手动发布安全模式：仅打开创作者发布页，不做任何上传/填充/点击。
      const url = options.adapters[platform].publishUrl(contentType);
      await options.pool.withProfileLock(groupId, platform, async () => {
        const context = await options.pool.getContext(groupId, platform);
        const page = await getPage(context);
        await page.bringToFront().catch(() => {});
        await page.goto(url, { waitUntil: 'domcontentloaded' });
      });
      sendJson(
        res,
        200,
        OpenCreatorResponseSchema.parse({
          groupId,
          platform,
          url,
          message: '已打开创作者发布页（未自动上传或填充任何内容）。请在页面中手动粘贴文案、上传素材并自行发布。',
        }),
      );
      return;
    }

    if (route === 'POST /dispatch/prepare' || route === 'POST /prepare') {
      const parsed = DispatchPrepareRequestSchema.safeParse(await readJsonBody(req));
      if (!parsed.success) badRequest(parsed.error.issues);
      const { groupId, platform, content } = parsed.data;
      const result = await options.pool.withProfileLock(groupId, platform, async () => {
        const context = await options.pool.getContext(groupId, platform);
        const page = await getPage(context);
        // 可见窗口置前：确保人工发布核对时浏览器浮到桌面最前
        await page.bringToFront().catch(() => {});
        return options.adapters[platform].preparePublish(page, content);
      });
      // publishClicked 硬性恒为 false：本工具绝不点击发布
      sendJson(res, 200, DispatchPrepareResponseSchema.parse({ publishClicked: false, ...result }));
      return;
    }

    sendJson(res, 404, { error: `未知接口：${route}` });
  };

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error: unknown) => {
      if (error instanceof HttpError) {
        sendJson(res, error.statusCode, { error: error.message });
        return;
      }
      if (error instanceof PathSafetyError) {
        sendJson(res, 400, { error: error.message });
        return;
      }
      if (error instanceof ForbiddenActionError) {
        sendJson(res, 500, { error: error.message, code: error.code });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 500, { error: message });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  return {
    server,
    port,
    url: `http://127.0.0.1:${port}`,
    async close() {
      await options.pool.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * 以环境变量启动 Sidecar（供 Tauri 托管或手动运行）：
 * - SIDECAR_AUTH_TOKEN（必需）：一次性随机 Bearer Token；
 * - SIDECAR_PROFILES_ROOT：Profile 根目录（默认 ~/.melot/profiles）；
 * - SIDECAR_HEADLESS=1 / SIDECAR_BROWSER_CHANNEL / SIDECAR_BROWSER_EXECUTABLE：浏览器控制；
 * - SIDECAR_{XHS,DOUYIN}_{LOGIN,IMAGE_TEXT,VIDEO}_URL：目标 URL 覆盖（Mock 测试用）。
 * 启动后向 stdout 打印单行 JSON 握手 {"type":"ready","port":<port>}。
 */
export async function startSidecarFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<SidecarServerHandle> {
  const token = env.SIDECAR_AUTH_TOKEN;
  if (!token) {
    console.error(JSON.stringify({ type: 'error', message: '缺少 SIDECAR_AUTH_TOKEN 环境变量' }));
    process.exit(1);
  }
  const profilesRoot =
    env.SIDECAR_PROFILES_ROOT ?? path.join(os.homedir(), '.melot', 'profiles');
  const pool = new BrowserPool({
    profilesRoot,
    headless: env.SIDECAR_HEADLESS === '1',
    channel: env.SIDECAR_BROWSER_CHANNEL,
    executablePath: env.SIDECAR_BROWSER_EXECUTABLE,
  });
  const adapters: Record<PlatformId, PlatformAdapter> = {
    xiaohongshu: new XiaohongshuAdapter({
      loginUrl: env.SIDECAR_XHS_LOGIN_URL,
      imageTextPublishUrl: env.SIDECAR_XHS_IMAGE_TEXT_URL,
      videoPublishUrl: env.SIDECAR_XHS_VIDEO_URL,
    }),
    douyin: new DouyinAdapter({
      loginUrl: env.SIDECAR_DOUYIN_LOGIN_URL,
      imageTextPublishUrl: env.SIDECAR_DOUYIN_IMAGE_TEXT_URL,
      videoPublishUrl: env.SIDECAR_DOUYIN_VIDEO_URL,
    }),
  };
  const handle = await createSidecarServer({ authToken: token, pool, adapters });
  console.log(JSON.stringify({ type: 'ready', port: handle.port }));

  const shutdown = (): void => {
    void handle.close().finally(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return handle;
}