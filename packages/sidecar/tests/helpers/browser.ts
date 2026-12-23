import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface TestBrowserOptions {
  executablePath?: string;
  channel?: string;
}

/**
 * 确定性测试浏览器解析顺序：
 * 1. SIDECAR_TEST_EXECUTABLE_PATH 显式指定；
 * 2. 本机 Playwright 缓存中的 Chromium / Chrome for Testing（headless）；
 * 3. 回退本机安装的 Google Chrome（channel: 'chrome'）。
 */
export function resolveTestBrowser(): TestBrowserOptions {
  const explicit = process.env.SIDECAR_TEST_EXECUTABLE_PATH;
  if (explicit) return { executablePath: explicit };

  const cacheRoots = [
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ];
  for (const root of cacheRoots) {
    if (!existsSync(root)) continue;
    const chromiumDirs = readdirSync(root)
      .filter((dir) => /^chromium-\d+$/.test(dir))
      .sort()
      .reverse();
    for (const dir of chromiumDirs) {
      const base = path.join(root, dir);
      const candidates = [
        path.join(base, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(base, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(base, 'chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join(base, 'chrome-linux', 'chrome'),
      ];
      for (const candidate of candidates) {
        if (existsSync(candidate)) return { executablePath: candidate };
      }
    }
  }
  return { channel: 'chrome' };
}