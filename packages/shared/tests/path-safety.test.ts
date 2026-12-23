import { describe, expect, it } from 'vitest';
import {
  assertWithinRoot,
  isSafeGroupId,
  isWithinRoot,
  normalizeAbsolutePath,
  PathSafetyError,
  sanitizeGroupId,
} from '../src/index';

describe('isSafeGroupId / sanitizeGroupId', () => {
  it('接受合法 ID（含中文账号组名场景的字母数字组合）', () => {
    for (const id of ['group-a', 'DefaultGroup', '默认组', 'a_b-c_1', '123']) {
      expect(isSafeGroupId(id)).toBe(true);
      expect(sanitizeGroupId(id)).toBe(id);
    }
  });

  it('拒绝目录穿越与路径注入', () => {
    for (const id of [
      '../evil',
      '..',
      '.',
      'a/b',
      'a\\b',
      '/abs',
      'C:\\evil',
      '',
      'a..b',
      'a b',
      'a.b',
      'con',
      'NUL',
      'x'.repeat(65),
    ]) {
      expect(isSafeGroupId(id)).toBe(false);
      expect(() => sanitizeGroupId(id)).toThrow(PathSafetyError);
    }
  });
});

describe('normalizeAbsolutePath', () => {
  it('规范化 POSIX 绝对路径', () => {
    expect(normalizeAbsolutePath('/data/profiles//group-a/./xiaohongshu')).toBe(
      '/data/profiles/group-a/xiaohongshu',
    );
    expect(normalizeAbsolutePath('/data/profiles/group-a/../group-b')).toBe(
      '/data/profiles/group-b',
    );
    expect(normalizeAbsolutePath('/')).toBe('/');
  });

  it('规范化 Windows 风格路径', () => {
    expect(normalizeAbsolutePath('C:\\data\\profiles\\group-a')).toBe('C:/data/profiles/group-a');
    expect(normalizeAbsolutePath('C:/data/../other')).toBe('C:/other');
  });

  it('相对路径与逃逸根目录的 .. 返回 null', () => {
    expect(normalizeAbsolutePath('relative/path')).toBeNull();
    expect(normalizeAbsolutePath('/..')).toBeNull();
    expect(normalizeAbsolutePath('/data/../../etc')).toBeNull();
    expect(normalizeAbsolutePath('')).toBeNull();
  });
});

describe('isWithinRoot / assertWithinRoot', () => {
  const root = '/data/profiles';

  it('根目录之下的路径通过', () => {
    expect(isWithinRoot(root, '/data/profiles/group-a/xiaohongshu')).toBe(true);
    expect(isWithinRoot(root, '/data/profiles')).toBe(true);
    expect(assertWithinRoot(root, '/data/profiles/group-a/../group-b/douyin')).toBe(
      '/data/profiles/group-b/douyin',
    );
  });

  it('目录穿越 / 前缀伪装 / 绝对路径注入一律拒绝', () => {
    for (const target of [
      '/data/profiles/../secrets',
      '/data/profiles-evil/group-a',
      '/etc/passwd',
      '/data/profiles/../../etc',
      'relative/path',
      '/data/profiles/../../../',
    ]) {
      expect(isWithinRoot(root, target)).toBe(false);
      expect(() => assertWithinRoot(root, target)).toThrow(PathSafetyError);
    }
  });

  it('Windows 根目录同样生效', () => {
    expect(isWithinRoot('C:/profiles', 'C:/profiles/group-a/douyin')).toBe(true);
    expect(isWithinRoot('C:/profiles', 'C:/profiles/../Windows')).toBe(false);
  });
});