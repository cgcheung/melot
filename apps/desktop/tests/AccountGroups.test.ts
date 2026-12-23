// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountGroup, PlatformId } from '@melot/shared';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));

import AccountGroups, {
  isImeComposing,
  resolveGroupNameKeyAction,
  validateGroupName,
} from '../src/components/AccountGroups';
import { initialData, useAppStore, type AppStore } from '../src/stores/appStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = '2026-12-22T08:00:00.000Z';

function makeGroup(id: string, name = '默认组'): AccountGroup {
  return {
    id,
    name,
    enabledPlatforms: ['xiaohongshu', 'douyin'],
    profileDir: `/profiles/${id}`,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const originalActions = {
  createGroup: useAppStore.getState().createGroup,
  renameGroup: useAppStore.getState().renameGroup,
  selectGroup: useAppStore.getState().selectGroup,
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;
let renameGroup: ReturnType<typeof vi.fn>;
let createGroup: ReturnType<typeof vi.fn>;

async function renderGroups(): Promise<HTMLDivElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(createElement(AccountGroups));
  });
  return container;
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function click(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

async function setInputValue(input: HTMLInputElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function pressKey(
  el: Element,
  key: string,
  options: { isComposing?: boolean; keyCode?: number } = {},
): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'isComposing', {
    configurable: true,
    value: options.isComposing ?? false,
  });
  if (options.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', {
      configurable: true,
      get: () => options.keyCode,
    });
  }
  await act(async () => {
    el.dispatchEvent(event);
    await Promise.resolve();
  });
  return event;
}

async function blurInput(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
}

function textInput(containerEl: HTMLElement): HTMLInputElement {
  const input = containerEl.querySelector<HTMLInputElement>('input:not([type="checkbox"])');
  if (!input) throw new Error('未找到文本输入框');
  return input;
}

async function openRename(containerEl: HTMLElement): Promise<HTMLInputElement> {
  const button = containerEl.querySelector<HTMLButtonElement>('button[title="重命名"]');
  if (!button) throw new Error('未找到重命名按钮');
  await click(button);
  return textInput(containerEl);
}

async function openCreate(containerEl: HTMLElement): Promise<HTMLInputElement> {
  const button = Array.from(containerEl.querySelectorAll('button')).find((item) =>
    item.textContent?.includes('新建'),
  );
  if (!button) throw new Error('未找到新建按钮');
  await click(button);
  const input = containerEl.querySelector<HTMLInputElement>('input[placeholder="账号组名称"]');
  if (!input) throw new Error('未找到新建账号组输入框');
  return input;
}

beforeEach(() => {
  renameGroup = vi.fn(async () => true);
  createGroup = vi.fn(async () => true);
  useAppStore.setState({
    ...initialData,
    groups: [makeGroup('g1')],
    selectedGroupId: 'g1',
    error: null,
    renameGroup: renameGroup as unknown as AppStore['renameGroup'],
    createGroup: createGroup as unknown as AppStore['createGroup'],
    selectGroup: vi.fn(async () => {}) as unknown as AppStore['selectGroup'],
  });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  document.body.innerHTML = '';
  useAppStore.setState({ ...initialData, ...originalActions });
});

describe('组名键盘动作与校验辅助函数', () => {
  it('IME 组字态（isComposing / keyCode 229）不触发提交或取消', () => {
    const composing = {
      key: 'Enter',
      keyCode: 13,
      nativeEvent: { isComposing: true, keyCode: 13 },
    };
    expect(isImeComposing(composing)).toBe(true);
    expect(resolveGroupNameKeyAction(composing)).toBe('ignore');

    const legacyKeyCode = {
      key: 'Enter',
      keyCode: 229,
      nativeEvent: { isComposing: false, keyCode: 229 },
    };
    expect(isImeComposing(legacyKeyCode)).toBe(true);
    expect(resolveGroupNameKeyAction(legacyKeyCode)).toBe('ignore');
    expect(resolveGroupNameKeyAction({ key: 'Escape', keyCode: 229 })).toBe('ignore');
  });

  it('普通 Enter 提交、Escape 取消，其它按键忽略', () => {
    expect(resolveGroupNameKeyAction({ key: 'Enter', keyCode: 13 })).toBe('submit');
    expect(resolveGroupNameKeyAction({ key: 'Escape', keyCode: 27 })).toBe('cancel');
    expect(resolveGroupNameKeyAction({ key: 'a', keyCode: 65 })).toBe('ignore');
  });

  it('trim 与空名校验', () => {
    expect(validateGroupName('  新名字  ')).toEqual({ name: '新名字', error: null });
    expect(validateGroupName('   ')).toEqual({ name: '', error: '账号组名称不能为空' });
    expect(validateGroupName('a'.repeat(129)).error).toContain('不能超过 128 个字符');
  });
});

describe('账号组重命名键盘交互', () => {
  it('按 Enter 提交 trim 后的名称并退出编辑态', async () => {
    const el = await renderGroups();
    const input = await openRename(el);
    await setInputValue(input, '  新名字  ');

    await pressKey(input, 'Enter');
    await flush();

    expect(renameGroup).toHaveBeenCalledTimes(1);
    expect(renameGroup).toHaveBeenCalledWith('g1', '新名字');
    expect(el.querySelector('input:not([type="checkbox"])')).toBeNull();
  });

  it('输入法组字中按 Enter 仅确认选词，不提交', async () => {
    const el = await renderGroups();
    const input = await openRename(el);
    await setInputValue(input, 'xinmingzi');

    await pressKey(input, 'Enter', { isComposing: true, keyCode: 13 });
    await flush();
    expect(renameGroup).not.toHaveBeenCalled();
    expect(el.querySelector('input:not([type="checkbox"])')).not.toBeNull();

    await pressKey(input, 'Enter', { isComposing: false, keyCode: 229 });
    await flush();
    expect(renameGroup).not.toHaveBeenCalled();
    expect(el.querySelector('input:not([type="checkbox"])')).not.toBeNull();
  });

  it('按 Escape 取消编辑且不提交', async () => {
    const el = await renderGroups();
    const input = await openRename(el);
    await setInputValue(input, '被放弃的名字');

    await pressKey(input, 'Escape');
    await flush();

    expect(renameGroup).not.toHaveBeenCalled();
    expect(el.querySelector('input:not([type="checkbox"])')).toBeNull();
    expect(el.textContent).toContain('默认组');
  });

  it('空名称按 Enter 不提交，保留编辑态并给出提示', async () => {
    const el = await renderGroups();
    const input = await openRename(el);
    await setInputValue(input, '   ');

    await pressKey(input, 'Enter');
    await flush();

    expect(renameGroup).not.toHaveBeenCalled();
    expect(el.querySelector('input:not([type="checkbox"])')).not.toBeNull();
    expect(el.querySelector('[role="alert"]')?.textContent).toBe('账号组名称不能为空');
  });

  it('Enter 提交挂起期间触发 blur 不会重复提交', async () => {
    let resolveRename!: (value: boolean) => void;
    renameGroup.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveRename = resolve;
        }),
    );
    const el = await renderGroups();
    const input = await openRename(el);
    await setInputValue(input, '新名字');

    await pressKey(input, 'Enter');
    expect(renameGroup).toHaveBeenCalledTimes(1);

    await blurInput(input);
    await flush();
    expect(renameGroup).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRename(true);
      await Promise.resolve();
    });
    await flush();
    expect(el.querySelector('input:not([type="checkbox"])')).toBeNull();
    expect(renameGroup).toHaveBeenCalledTimes(1);
  });

  it('失焦时自动提交一次重命名', async () => {
    const el = await renderGroups();
    const input = await openRename(el);
    await setInputValue(input, '失焦保存');

    await blurInput(input);
    await flush();

    expect(renameGroup).toHaveBeenCalledTimes(1);
    expect(renameGroup).toHaveBeenCalledWith('g1', '失焦保存');
    expect(el.querySelector('input:not([type="checkbox"])')).toBeNull();
  });

  it('重命名失败时保留编辑态并展示清晰错误提示', async () => {
    renameGroup.mockImplementation(async () => {
      useAppStore.setState({ error: '数据库写入失败' });
      return false;
    });
    const el = await renderGroups();
    const input = await openRename(el);
    await setInputValue(input, '新名字');

    await pressKey(input, 'Enter');
    await flush();

    expect(renameGroup).toHaveBeenCalledTimes(1);
    expect(el.querySelector('input:not([type="checkbox"])')).not.toBeNull();
    expect(el.querySelector('[role="alert"]')?.textContent).toContain('数据库写入失败');
  });
});

describe('新建账号组键盘交互', () => {
  it('新建输入框按 Enter 提交 trim 后的名称与所选平台', async () => {
    const el = await renderGroups();
    const input = await openCreate(el);
    await setInputValue(input, '  新账号组  ');

    await pressKey(input, 'Enter');
    await flush();

    expect(createGroup).toHaveBeenCalledTimes(1);
    expect(createGroup).toHaveBeenCalledWith('新账号组', [
      'xiaohongshu',
      'douyin',
    ] as PlatformId[]);
    expect(el.querySelector('input[placeholder="账号组名称"]')).toBeNull();
  });

  it('新建输入框输入法组字中按 Enter 不提交', async () => {
    const el = await renderGroups();
    const input = await openCreate(el);
    await setInputValue(input, 'xinzu');

    await pressKey(input, 'Enter', { isComposing: true });
    await flush();

    expect(createGroup).not.toHaveBeenCalled();
    expect(el.querySelector('input[placeholder="账号组名称"]')).not.toBeNull();
  });

  it('新建空名称按 Enter 不提交并给出提示', async () => {
    const el = await renderGroups();
    const input = await openCreate(el);
    await setInputValue(input, '   ');

    await pressKey(input, 'Enter');
    await flush();

    expect(createGroup).not.toHaveBeenCalled();
    expect(el.querySelector('input[placeholder="账号组名称"]')).not.toBeNull();
    expect(el.querySelector('[role="alert"]')?.textContent).toBe('账号组名称不能为空');
  });

  it('新建输入框按 Escape 关闭创建面板', async () => {
    const el = await renderGroups();
    const input = await openCreate(el);

    await pressKey(input, 'Escape');
    await flush();

    expect(createGroup).not.toHaveBeenCalled();
    expect(el.querySelector('input[placeholder="账号组名称"]')).toBeNull();
  });
});
