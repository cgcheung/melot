#!/usr/bin/env node
/**
 * 装配自包含的 Sidecar 独立运行目录：
 *   apps/desktop/src-tauri/resources/sidecar/
 *     ├── index.js + chunks (*.js，不含 .map)
 *     ├── package.json（type: module）
 *     └── node_modules/（playwright-core 等 external 运行时依赖，无任何悬空符号链接）
 *
 * 末尾会在脱离仓库的 cwd=/tmp 环境下实跑一次握手校验，确保 .app 拷到
 * /Applications 后依然 100% 独立可运行。
 */
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const sidecarPkgDir = path.join(repoRoot, 'packages/sidecar');
const sidecarDistDir = path.join(sidecarPkgDir, 'dist');
const stageDir = path.join(desktopDir, 'src-tauri/resources/sidecar');
const stageNodeModules = path.join(stageDir, 'node_modules');

function log(message) {
  console.log(`[prepare:sidecar] ${message}`);
}

function runPnpm(args, options = {}) {
  execFileSync('pnpm', args, {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
    ...options,
  });
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function directorySize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      // 符号链接本身不计内容（校验阶段会确保不存在符号链接）
      continue;
    }
    if (entry.isDirectory()) total += directorySize(full);
    else if (entry.isFile()) total += fs.statSync(full).size;
  }
  return total;
}

function assertNoSymlinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(full);
      const resolved = path.resolve(path.dirname(full), target);
      const state = fs.existsSync(resolved) ? 'valid' : 'DANGLING';
      throw new Error(`装配目录中不允许存在符号链接（${state}）：${full} -> ${target}`);
    }
    if (entry.isDirectory()) assertNoSymlinks(full);
  }
}

/* 1. 构建最新 Sidecar 产物 */
log('构建 Sidecar（pnpm --filter @melot/sidecar build）…');
runPnpm(['--filter', '@melot/sidecar', 'build']);

if (!fs.existsSync(path.join(sidecarDistDir, 'index.js'))) {
  throw new Error(`Sidecar 构建产物缺失：${path.join(sidecarDistDir, 'index.js')}`);
}

/* 2. 清空并重建装配目录 */
log(`重建装配目录：${path.relative(repoRoot, stageDir)}`);
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

/* 3. 复制 dist/*.js（保留所有 chunk，排除 sourcemap 控制体积） */
let copiedJs = 0;
for (const entry of fs.readdirSync(sidecarDistDir, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
  fs.copyFileSync(path.join(sidecarDistDir, entry.name), path.join(stageDir, entry.name));
  copiedJs += 1;
}
if (copiedJs === 0 || !fs.existsSync(path.join(stageDir, 'index.js'))) {
  throw new Error('未从 Sidecar dist 目录复制到任何 JS 产物');
}
log(`已复制 ${copiedJs} 个 JS 文件（不含 .map）`);

/* 4. 精简 package.json，声明 ESM */
fs.writeFileSync(
  path.join(stageDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'melot-sidecar-runtime',
      private: true,
      type: 'module',
    },
    null,
    2,
  )}\n`,
);

/* 5. 提取 external 运行时依赖（playwright-core 等），落地为无符号链接的真实文件 */
const deployTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'melot-sidecar-deploy-'));
try {
  log('提取生产依赖（pnpm deploy --prod --legacy）…');
  runPnpm(
    ['--filter', '@melot/sidecar', 'deploy', '--prod', '--legacy', deployTemp],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );

  const deployedNodeModules = path.join(deployTemp, 'node_modules');
  if (!fs.existsSync(deployedNodeModules)) {
    throw new Error('pnpm deploy 未生成 node_modules');
  }

  fs.mkdirSync(stageNodeModules, { recursive: true });

  // 仅保留真实运行时依赖：跳过 pnpm 内部虚拟存储与 workspace 内已由 tsup 打包的包。
  const skipEntries = new Set(['.pnpm', '.bin', '.modules.yaml', '@melot']);
  for (const entry of fs.readdirSync(deployedNodeModules, { withFileTypes: true })) {
    if (skipEntries.has(entry.name)) continue;
    const src = path.join(deployedNodeModules, entry.name);
    const dest = path.join(stageNodeModules, entry.name);
    // dereference: true 将 pnpm 的相对符号链接展开为真实文件/目录，
    // 避免 .app 移入 /Applications 后出现悬空链接。
    fs.cpSync(src, dest, { recursive: true, dereference: true });
  }

  // playwright-core 当前无额外生产依赖；若未来出现依赖，从 pnpm 的
  // `.pnpm/node_modules` 中补齐其缺失的传递依赖（仍展开为真实文件）。
  const hoisted = path.join(deployedNodeModules, '.pnpm/node_modules');
  if (fs.existsSync(hoisted)) {
    const copyMissingDeps = (pkgDir) => {
      const pkgJsonPath = path.join(pkgDir, 'package.json');
      if (!fs.existsSync(pkgJsonPath)) return;
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const deps = Object.keys(pkgJson.dependencies ?? {});
      for (const dep of deps) {
        const depDest = path.join(stageNodeModules, dep);
        if (fs.existsSync(depDest)) continue;
        const depSrc = path.join(hoisted, dep);
        if (!fs.existsSync(depSrc)) continue;
        fs.mkdirSync(path.dirname(depDest), { recursive: true });
        fs.cpSync(depSrc, depDest, { recursive: true, dereference: true });
        copyMissingDeps(depDest);
      }
    };
    for (const entry of fs.readdirSync(stageNodeModules, { withFileTypes: true })) {
      if (entry.name.startsWith('@')) {
        for (const scoped of fs.readdirSync(path.join(stageNodeModules, entry.name))) {
          copyMissingDeps(path.join(stageNodeModules, entry.name, scoped));
        }
      } else {
        copyMissingDeps(path.join(stageNodeModules, entry.name));
      }
    }
  }

  // 清理可能残留的空目录/无内容文件
  assertNoSymlinks(stageDir);

  if (!fs.existsSync(path.join(stageNodeModules, 'playwright-core'))) {
    throw new Error('装配结果缺少 playwright-core 运行时依赖');
  }
} finally {
  fs.rmSync(deployTemp, { recursive: true, force: true });
}

/* 6. 输出体积并在隔离环境（cwd=/tmp）校验握手与优雅退出 */
const totalBytes = directorySize(stageDir);
log(`装配目录总大小：${formatBytes(totalBytes)}（${totalBytes} bytes）`);

async function verifyIsolated() {
  const verificationProfiles = fs.mkdtempSync(path.join(os.tmpdir(), 'melot-sidecar-verify-'));
  const token = crypto.randomBytes(32).toString('hex');
  const entry = path.join(stageDir, 'index.js');

  log('隔离校验（cwd=/tmp）：加载 index.js 并验证 ready 握手与优雅退出…');
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], {
      cwd: '/tmp',
      env: {
        ...process.env,
        SIDECAR_AUTH_TOKEN: token,
        SIDECAR_PROFILES_ROOT: verificationProfiles,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutBuffer = '';
    let stderrBuffer = '';
    let settled = false;
    let readyPort = null;

    const timer = setTimeout(() => {
      finish(new Error(`隔离校验超时（30s）。stderr: ${stderrBuffer.slice(-1000)}`));
    }, 30_000);

    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      fs.rmSync(verificationProfiles, { recursive: true, force: true });
      if (error) reject(error);
      else resolve();
    };

    child.stderr.on('data', (chunk) => {
      stderrBuffer += chunk.toString();
    });

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split('\n');
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) {
        if (readyPort !== null) continue;
        try {
          const message = JSON.parse(line.trim());
          if (message?.type === 'ready' && Number.isInteger(message.port) && message.port > 0) {
            readyPort = message.port;
            log(`隔离校验握手成功：监听端口 ${readyPort}，发送 SIGTERM 优雅退出…`);
            child.kill('SIGTERM');
          }
        } catch {
          // 非 JSON 行忽略
        }
      }
    });

    child.on('error', (error) => finish(error));
    child.on('exit', (code, signal) => {
      if (readyPort === null) {
        finish(
          new Error(
            `隔离校验失败：进程在握手前退出（code=${code}, signal=${signal}）。stderr: ${stderrBuffer.slice(-2000)}`,
          ),
        );
        return;
      }
      if (code !== 0 && signal !== 'SIGTERM') {
        finish(new Error(`隔离校验失败：进程未优雅退出（code=${code}, signal=${signal}）`));
        return;
      }
      finish(null);
    });
  });
}

await verifyIsolated();
log('Sidecar 装配与隔离校验全部通过。');
