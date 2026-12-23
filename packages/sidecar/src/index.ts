import { pathToFileURL } from 'node:url';

export * from './server';
export * from './browser-pool';
export * from './adapters/base';
export { XiaohongshuAdapter } from './adapters/xiaohongshu';
export { DouyinAdapter } from './adapters/douyin';

import { startSidecarFromEnv } from './server';

// 直接以 `node dist/index.js` 运行时启动服务；被测试/其他模块 import 时不自动启动。
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  void startSidecarFromEnv();
}