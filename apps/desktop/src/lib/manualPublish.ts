import type { ResolvedPlatformContent } from '@melot/shared';

/**
 * 组装手动发布模式复制到剪贴板的生效文案：
 * 标题、正文、`#话题` 分行排列，用户可直接粘贴到平台发布页。
 */
export function formatManualClipboardText(
  content: Pick<ResolvedPlatformContent, 'title' | 'body' | 'tags'>,
): string {
  const blocks: string[] = [];
  const title = content.title.trim();
  const body = content.body.trim();
  if (title) blocks.push(title);
  if (body) blocks.push(body);
  const tags = content.tags
    .map((tag) => tag.trim().replace(/^#+/, '').trim())
    .filter((tag) => tag.length > 0)
    .map((tag) => `#${tag}`)
    .join(' ');
  if (tags) blocks.push(tags);
  return blocks.join('\n\n');
}
