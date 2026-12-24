// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountGroup, DispatchRun, Draft, PlatformId } from '@melot/shared';

const pluginMocks = vi.hoisted(() => ({
  writeText: vi.fn(async (_text: string) => undefined),
  revealItemInDir: vi.fn(async (_path: string | string[]) => undefined),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: pluginMocks.writeText,
}));
vi.mock('@tauri-apps/plugin-opener', () => ({
  revealItemInDir: pluginMocks.revealItemInDir,
}));

import { invoke } from '@tauri-apps/api/core';
import DispatchBar from '../src/components/DispatchBar';
import { draftToEditor, initialData, useAppStore } from '../src/stores/appStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = '2026-12-22T08:00:00.000Z';

const mockedInvoke = vi.mocked(
  invoke as (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
);

function makeGroup(id: string): AccountGroup {
  return {
    id,
    name: '默认组',
    enabledPlatforms: ['xiaohongshu', 'douyin'],
    profileDir: `/profiles/${id}`,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeDraft(): Draft {
  return {
    id: 'd1',
    groupId: 'g1',
    contentType: 'image_text',
    mediaFiles: ['/media/a.png', '/media/b.png'],
    coverPath: null,
    commonTitle: '通用标题',
    commonBody: '通用正文',
    commonTags: ['育儿'],
    platformOverrides: {
      xiaohongshu: {
        title: '小红书专属标题',
        body: '小红书正文',
        tags: ['专属话题'],
      },
    },
    publishMode: 'immediate',
    scheduledAt: null,
    musicMode: 'auto_instrumental',
    musicQuery: null,
    originalDeclaration: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeRun(platform: PlatformId, status: DispatchRun['status']): DispatchRun {
  return {
    id: `run-${platform}-${status}`,
    draftId: 'd1',
    groupId: 'g1',
    platform,
    status,
    message:
      status === 'manual_ready'
        ? '文案已复制、素材已就绪，请在打开的页面手动粘贴、上传素材并自行发布。素材文件：/media/a.png、/media/b.png'
        : '填充完成，请人工核对后手动发布',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let manualCalls: PlatformId[];
let prepareCalls: PlatformId[];
let saveCalls: number;

function buttonByText(el: ParentNode, text: string): HTMLButtonElement {
  const button = Array.from(el.querySelectorAll('button')).find((item) =>
    item.textContent?.includes(text),
  );
  if (!button) throw new Error(`未找到按钮：${text}`);
  return button as HTMLButtonElement;
}

async function click(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function flush(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function renderBar(): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(DispatchBar));
  });
  return container;
}

const storage = new Map<string, string>();
const fakeLocalStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value);
  },
  removeItem: (key: string) => {
    storage.delete(key);
  },
  clear: () => {
    storage.clear();
  },
  key: (index: number) => Array.from(storage.keys())[index] ?? null,
  get length() {
    return storage.size;
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  storage.clear();
  Object.defineProperty(window, 'localStorage', {
    value: fakeLocalStorage,
    configurable: true,
  });
  manualCalls = [];
  prepareCalls = [];
  saveCalls = 0;
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  const saved = makeDraft();
  mockedInvoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === 'save_draft') {
      saveCalls += 1;
      return saved;
    }
    if (command === 'start_manual_dispatch') {
      const platform = args?.['platform'] as PlatformId;
      manualCalls.push(platform);
      return makeRun(platform, 'manual_ready');
    }
    if (command === 'prepare_dispatch') {
      const platform = args?.['platform'] as PlatformId;
      prepareCalls.push(platform);
      return makeRun(platform, 'ready_for_manual_publish');
    }
    if (command === 'list_dispatch_runs') return [];
    throw new Error(`未预期的 IPC 命令：${command}`);
  });
  useAppStore.setState({
    ...initialData,
    groups: [makeGroup('g1')],
    selectedGroupId: 'g1',
    editor: draftToEditor(saved),
    dirty: true,
    dispatchTargets: ['xiaohongshu'],
    dispatchMode: 'manual',
    lastRuns: [],
    recentRuns: [],
  });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

describe('DispatchBar 手动发布安全模式', () => {
  it('默认手动模式：复制生效文案、揭示素材、不调用 prepareDispatch、展示 manual_ready 与常驻风险提示', async () => {
    const el = await renderBar();
    expect(buttonByText(el, '手动发布（推荐）').getAttribute('aria-pressed')).toBe('true');
    expect(el.textContent).toContain('自动填充会被平台判为 AI 托管');
    expect(el.textContent).toContain('推荐使用手动发布');

    await click(buttonByText(el, '准备发布'));
    await flush();

    expect(manualCalls).toEqual(['xiaohongshu']);
    expect(prepareCalls).toEqual([]);
    expect(mockedInvoke.mock.calls.some(([command]) => command === 'prepare_dispatch')).toBe(false);
    expect(pluginMocks.writeText).toHaveBeenCalledWith(
      '小红书专属标题\n\n小红书正文\n\n#专属话题',
    );
    expect(pluginMocks.revealItemInDir).toHaveBeenCalledWith('/media/a.png');
    expect(useAppStore.getState().lastRuns[0]?.status).toBe('manual_ready');
    expect(el.textContent).toContain('待手动粘贴发布');
    expect(el.textContent).toContain('文案已复制、素材已就绪');
  });

  it('自动填充模式：未确认风险不发起 prepareDispatch，取消也不发起，明确确认后才发起', async () => {
    const el = await renderBar();
    await click(buttonByText(el, '自动填充（有封号风险）'));
    expect(useAppStore.getState().dispatchMode).toBe('auto_fill');
    expect(window.localStorage.getItem('melot.dispatchMode')).toBe('auto_fill');

    await click(buttonByText(el, '准备发布'));
    const dialog = el.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('自动填充会被平台判为 AI 托管');
    expect(dialog?.textContent).toContain('有限流/封号风险');
    expect(dialog?.textContent).toContain('停在发布前也防不了检测');
    expect(prepareCalls).toEqual([]);
    expect(saveCalls).toBe(0);

    await click(buttonByText(el, '取消'));
    await flush();
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(prepareCalls).toEqual([]);
    expect(saveCalls).toBe(0);

    await click(buttonByText(el, '准备发布'));
    expect(el.querySelector('[role="dialog"]')).not.toBeNull();
    await click(buttonByText(el, '我已知晓风险，继续自动填充'));
    await flush();
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(saveCalls).toBe(1);
    expect(prepareCalls).toEqual(['xiaohongshu']);
    expect(useAppStore.getState().lastRuns[0]?.status).toBe('ready_for_manual_publish');
  });
});
