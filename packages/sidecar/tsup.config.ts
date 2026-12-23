import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  sourcemap: true,
  clean: true,
  // 将 workspace 内共享包与 zod 一并打包，保证 dist/index.js 可直接被 node 运行；
  // playwright-core 保持 external（含原生依赖与浏览器驱动）。
  noExternal: ['@melot/shared', 'zod'],
});