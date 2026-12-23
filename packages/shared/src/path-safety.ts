/**
 * 路径安全工具（纯函数，不依赖 node:path，可在前端与 Node 两侧共用）。
 *
 * 安全红线：
 * - 账号组 ID 只允许 Unicode 字母/数字/下划线/连字符，禁止 `.`、路径分隔符，
 *   从源头杜绝 `..` 目录穿越与绝对路径注入。
 * - 所有 Profile 目录必须规范化后严格位于 profilesRoot 之下。
 */

export class PathSafetyError extends Error {
  override readonly name = 'PathSafetyError';
}

const GROUP_ID_PATTERN = /^[\p{L}\p{N}_-]{1,64}$/u;
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** 判断账号组 ID 是否可安全用作目录名（防目录穿越 / 绝对路径注入）。 */
export function isSafeGroupId(id: string): boolean {
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) return false;
  if (id.includes('..')) return false;
  if (WINDOWS_RESERVED_NAMES.test(id)) return false;
  return GROUP_ID_PATTERN.test(id);
}

/** 校验并返回安全的账号组 ID；非法输入抛出 PathSafetyError。 */
export function sanitizeGroupId(id: string): string {
  if (!isSafeGroupId(id)) {
    throw new PathSafetyError(
      `非法账号组 ID「${id}」：仅允许字母、数字、下划线与连字符（最长 64 字符），禁止路径分隔符与「..」。`,
    );
  }
  return id;
}

/**
 * 规范化绝对路径（统一分隔符、消除 `.` 与 `..`）。
 * 相对路径或 `..` 逃逸到根之外时返回 null。
 */
export function normalizeAbsolutePath(input: string): string | null {
  if (typeof input !== 'string' || input.length === 0) return null;
  const unified = input.replace(/\\/g, '/');
  const driveMatch = /^([A-Za-z]:)\//.exec(unified);
  const drive = driveMatch?.[1] ?? '';
  if (!drive && !unified.startsWith('/')) return null;
  const rest = drive ? unified.slice(drive.length) : unified;
  const segments: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return `${drive}/${segments.join('/')}`;
}

/** 判断 target 规范化后是否严格位于 root 目录之下（或等于 root）。 */
export function isWithinRoot(root: string, target: string): boolean {
  const normalizedRoot = normalizeAbsolutePath(root);
  const normalizedTarget = normalizeAbsolutePath(target);
  if (normalizedRoot === null || normalizedTarget === null) return false;
  if (normalizedTarget === normalizedRoot) return true;
  const prefix = normalizedRoot.endsWith('/') ? normalizedRoot : `${normalizedRoot}/`;
  return normalizedTarget.startsWith(prefix);
}

/** 断言 target 位于 root 之下，返回规范化路径；否则抛出 PathSafetyError。 */
export function assertWithinRoot(root: string, target: string): string {
  const normalized = normalizeAbsolutePath(target);
  if (normalized === null || !isWithinRoot(root, target)) {
    throw new PathSafetyError(
      `路径「${target}」不在允许的根目录「${root}」之下，已拒绝（防目录穿越）。`,
    );
  }
  return normalized;
}