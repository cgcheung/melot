import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountGroup,
  DispatchRun,
  Draft,
  PlatformId,
} from '@melot/shared';
import {
  limitPlatformTags,
  PLATFORM_TAG_LIMITS,
  resolvePlatformContent,
} from '@melot/shared';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(async () => null),
}));
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: vi.fn(async () => undefined),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({
  revealItemInDir: vi.fn(async () => undefined),
}));

import { invoke } from '@tauri-apps/api/core';
import {
  DISPATCH_MODE_STORAGE_KEY,
  draftToEditor,
  editorToDraftView,
  editorToInput,
  emptyEditor,
  initialData,
  loadDispatchMode,
  loginKey,
  useAppStore,
} from '../src/stores/appStore';

const mockedInvoke = vi.mocked(
  invoke as (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
);
const NOW = '2026-12-22T08:00:00.000Z';

function makeGroup(id: string, platforms: PlatformId[] = ['xiaohongshu', 'douyin']): AccountGroup {
  return {
    id,
    name: `组-${id}`,
    enabledPlatforms: platforms,
    profileDir: `/profiles/${id}`,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeDraft(id: string, groupId: string, overrides: Partial<Draft> = {}): Draft {
  return {
    id,
    groupId,
    contentType: 'image_text',
    mediaFiles: ['/media/b.png', '/media/a.png'],
    coverPath: null,
    commonTitle: '通用标题',
    commonBody: '通用正文',
    commonTags: ['育儿', '日常'],
    platformOverrides: {},
    publishMode: 'immediate',
    scheduledAt: null,
    musicMode: 'auto_instrumental',
    musicQuery: null,
    originalDeclaration: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeRun(platform: PlatformId, status: DispatchRun['status']): DispatchRun {
  return {
    id: `run-${platform}`,
    draftId: 'd1',
    groupId: 'g1',
    platform,
    status,
    message: `状态：${status}`,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

type Handler = (args: Record<string, unknown>) => unknown;

function mockInvoke(handlers: Record<string, Handler>): void {
  mockedInvoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    const handler = handlers[command];
    if (!handler) throw new Error(`未预期的 IPC 命令：${command}`);
    return handler(args ?? {});
  });
}

const store = () => useAppStore.getState();

beforeEach(() => {
  vi.clearAllMocks();
  useAppStore.setState(initialData);
});

describe('账号组加载与切换', () => {
  it('init 加载账号组并选中第一个，草稿与分发目标随之加载', async () => {
    const g1 = makeGroup('g1');
    const g2 = makeGroup('g2', ['douyin']);
    const d1 = makeDraft('d1', 'g1');
    mockInvoke({
      list_account_groups: () => [g1, g2],
      list_drafts: (args) => (args['groupId'] === 'g1' ? [d1] : []),
      list_dispatch_runs: () => [],
    });
    await store().init();
    expect(store().groups).toHaveLength(2);
    expect(store().selectedGroupId).toBe('g1');
    expect(store().editor?.id).toBe('d1');
    expect(store().dispatchTargets).toEqual(['xiaohongshu', 'douyin']);
    expect(store().dirty).toBe(false);
  });

  it('切换账号组：草稿、编辑态与分发目标全部切换', async () => {
    const g1 = makeGroup('g1');
    const g2 = makeGroup('g2', ['douyin']);
    const d2 = makeDraft('d2', 'g2', { commonTitle: '组2草稿' });
    mockInvoke({
      list_account_groups: () => [g1, g2],
      list_drafts: (args) => (args['groupId'] === 'g2' ? [d2] : []),
      list_dispatch_runs: () => [],
    });
    await store().init();
    await store().selectGroup('g2');
    expect(store().selectedGroupId).toBe('g2');
    expect(store().editor?.commonTitle).toBe('组2草稿');
    expect(store().dispatchTargets).toEqual(['douyin']);
  });

  it('新建账号组后自动选中', async () => {
    const created = makeGroup('g-new');
    mockInvoke({
      create_account_group: () => created,
      list_account_groups: () => [created],
      list_drafts: () => [],
      list_dispatch_runs: () => [],
    });
    await store().createGroup('默认组', ['xiaohongshu', 'douyin']);
    expect(mockedInvoke).toHaveBeenCalledWith('create_account_group', {
      input: { name: '默认组', enabledPlatforms: ['xiaohongshu', 'douyin'] },
    });
    expect(store().selectedGroupId).toBe('g-new');
    expect(store().editor?.groupId).toBe('g-new');
  });

  it('删除当前选中组后回退到剩余第一个；删空后清空编辑态', async () => {
    const g1 = makeGroup('g1');
    const g2 = makeGroup('g2');
    let groups = [g1, g2];
    mockInvoke({
      list_account_groups: () => groups,
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      delete_account_group: (args) => {
        groups = groups.filter((group) => group.id !== args['id']);
      },
    });
    await store().init();
    await store().deleteGroup('g1');
    expect(store().selectedGroupId).toBe('g2');
    await store().deleteGroup('g2');
    expect(store().selectedGroupId).toBeNull();
    expect(store().editor).toBeNull();
  });

  it('删除账号组后清理该组登录态与检测状态，保留其他组状态', async () => {
    const g1 = makeGroup('g1');
    const g2 = makeGroup('g2');
    let groups = [g1, g2];
    mockInvoke({
      list_account_groups: () => groups,
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      check_platform_status: () => ({
        groupId: 'g2',
        platform: 'xiaohongshu',
        status: 'unknown',
        message: '',
      }),
      delete_account_group: (args) => {
        groups = groups.filter((group) => group.id !== args['id']);
      },
    });
    useAppStore.setState({
      groups: [g1, g2],
      selectedGroupId: 'g1',
      loginStates: {
        [loginKey('g1', 'xiaohongshu')]: { status: 'logged_in', message: '已登录' },
        [loginKey('g1', 'douyin')]: { status: 'needs_login', message: '需登录' },
        [loginKey('g2', 'xiaohongshu')]: { status: 'logged_in', message: '已登录' },
      },
      checkingLogins: {
        [loginKey('g1', 'douyin')]: true,
        [loginKey('g2', 'douyin')]: true,
      },
    });

    await store().deleteGroup('g1');

    expect(store().selectedGroupId).toBe('g2');
    expect(store().loginStates[loginKey('g1', 'xiaohongshu')]).toBeUndefined();
    expect(store().loginStates[loginKey('g1', 'douyin')]).toBeUndefined();
    expect(store().checkingLogins[loginKey('g1', 'douyin')]).toBeUndefined();
    expect(store().loginStates[loginKey('g2', 'xiaohongshu')]).toEqual({
      status: 'logged_in',
      message: '已登录',
    });
    expect(store().checkingLogins[loginKey('g2', 'douyin')]).toBe(true);
  });

  it('重命名与平台勾选更新本地账号组', async () => {
    const g1 = makeGroup('g1');
    const renamed = { ...g1, name: '新名字' };
    const narrowed = { ...renamed, enabledPlatforms: ['douyin'] as PlatformId[] };
    mockInvoke({
      list_account_groups: () => [g1],
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      update_account_group: (args) => {
        const input = args['input'] as { name?: string; enabledPlatforms?: PlatformId[] };
        return input.name ? renamed : narrowed;
      },
    });
    await store().init();
    await store().renameGroup('g1', '新名字');
    expect(store().groups[0]?.name).toBe('新名字');
    await store().setGroupPlatforms('g1', ['douyin']);
    expect(store().groups[0]?.enabledPlatforms).toEqual(['douyin']);
    expect(store().dispatchTargets).toEqual(['douyin']);
  });
});

describe('登录态唤起与检测', () => {
  it('openLogin / checkStatus 更新登录态徽标', async () => {
    const g1 = makeGroup('g1');
    mockInvoke({
      list_account_groups: () => [g1],
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      open_platform_login: () => ({
        groupId: 'g1',
        platform: 'xiaohongshu',
        status: 'needs_login',
        message: '请扫码登录',
      }),
      check_platform_status: () => ({
        groupId: 'g1',
        platform: 'douyin',
        status: 'logged_in',
        message: '已登录',
      }),
    });
    await store().init();
    await store().openLogin('xiaohongshu');
    expect(store().loginStates[loginKey('g1', 'xiaohongshu')]?.status).toBe('needs_login');
    await store().checkStatus('douyin');
    expect(store().loginStates[loginKey('g1', 'douyin')]?.status).toBe('logged_in');
  });

  it('IPC 失败时登录态标记为 error 并记录全局错误', async () => {
    const g1 = makeGroup('g1');
    mockInvoke({
      list_account_groups: () => [g1],
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      check_platform_status: () => {
        throw new Error('Sidecar 未启动');
      },
    });
    await store().init();
    await store().checkStatus('douyin');
    expect(store().loginStates[loginKey('g1', 'douyin')]?.status).toBe('error');
    expect(store().error).toContain('Sidecar 未启动');
  });
});

describe('素材排序与编辑', () => {
  beforeEach(() => {
    useAppStore.setState({ selectedGroupId: 'g1', editor: emptyEditor('g1') });
  });

  it('多图导入后支持左移/右移/拖拽排序/删除，且标记未保存', () => {
    store().addImages(['/m/c.png', '/m/a.png', '/m/b.png']);
    expect(store().editor?.mediaFiles).toEqual(['/m/c.png', '/m/a.png', '/m/b.png']);
    expect(store().dirty).toBe(true);

    store().nudgeMedia(2, -1); // b 左移
    expect(store().editor?.mediaFiles).toEqual(['/m/c.png', '/m/b.png', '/m/a.png']);
    store().nudgeMedia(0, -1); // 边界不动
    expect(store().editor?.mediaFiles).toEqual(['/m/c.png', '/m/b.png', '/m/a.png']);
    store().nudgeMedia(2, 1); // 边界不动
    expect(store().editor?.mediaFiles).toEqual(['/m/c.png', '/m/b.png', '/m/a.png']);

    store().moveMedia(0, 2); // 拖拽 c 到末尾
    expect(store().editor?.mediaFiles).toEqual(['/m/b.png', '/m/a.png', '/m/c.png']);

    store().removeMedia(1);
    expect(store().editor?.mediaFiles).toEqual(['/m/b.png', '/m/c.png']);
  });

  it('切换内容类型清空素材；视频模式单文件', () => {
    store().addImages(['/m/1.png']);
    store().setContentType('video');
    expect(store().editor?.mediaFiles).toEqual([]);
    store().setVideo('/m/clip.mp4');
    expect(store().editor?.mediaFiles).toEqual(['/m/clip.mp4']);
  });

  it('话题添加去重去 #，支持移除', () => {
    store().addTag(' # 育儿 ');
    store().addTag('育儿'); // 重复忽略
    store().addTag('  '); // 空白忽略
    expect(store().editor?.commonTags).toEqual(['育儿']);
    store().removeTag(0);
    expect(store().editor?.commonTags).toEqual([]);
  });

  it('平台标签上限：通用 12 个标签解析时小红书保留前 10 个、抖音保留前 5 个', () => {
    for (let i = 1; i <= 12; i += 1) {
      store().addTag(`#话题${i}`);
    }
    const editor = store().editor;
    expect(editor?.commonTags).toHaveLength(12);
    if (!editor) return;

    const draftView = editorToDraftView(editor);
    const xhs = resolvePlatformContent(draftView, 'xiaohongshu');
    const douyin = resolvePlatformContent(draftView, 'douyin');
    expect(xhs.tags).toHaveLength(PLATFORM_TAG_LIMITS.xiaohongshu);
    expect(xhs.tags).toEqual(editor.commonTags.slice(0, 10));
    expect(douyin.tags).toHaveLength(PLATFORM_TAG_LIMITS.douyin);
    expect(douyin.tags).toEqual(editor.commonTags.slice(0, 5));

    const douyinStats = limitPlatformTags('douyin', editor.commonTags);
    expect(douyinStats.totalCount).toBe(12);
    expect(douyinStats.truncatedCount).toBe(7);

    // 平台覆盖单独精简后不再超限
    store().setOverride('douyin', { tags: ['精选1', '精选2', '精选3'] });
    const updated = store().editor;
    if (!updated) return;
    const douyinOverridden = resolvePlatformContent(editorToDraftView(updated), 'douyin');
    expect(douyinOverridden.tags).toEqual(['精选1', '精选2', '精选3']);
    expect(limitPlatformTags('douyin', douyinOverridden.tags).truncatedCount).toBe(0);
  });
});

describe('平台覆盖与恢复同步', () => {
  beforeEach(() => {
    const editor = {
      ...emptyEditor('g1'),
      commonTitle: '通用标题',
      commonBody: '通用正文',
      commonTags: ['育儿'],
    };
    useAppStore.setState({ selectedGroupId: 'g1', editor });
  });

  it('填写平台覆盖后 resolve 合并生效，恢复同步后回退通用文案', () => {
    store().setOverride('douyin', { title: '抖音专属标题', tags: ['抖音话题'] });
    expect(store().dirty).toBe(true);
    const editor = store().editor;
    expect(editor).not.toBeNull();
    if (!editor) return;

    const douyin = resolvePlatformContent(editorToDraftView(editor), 'douyin');
    expect(douyin.title).toBe('抖音专属标题');
    expect(douyin.body).toBe('通用正文');
    expect(douyin.tags).toEqual(['抖音话题']);

    const xhs = resolvePlatformContent(editorToDraftView(editor), 'xiaohongshu');
    expect(xhs.title).toBe('通用标题');

    store().clearOverride('douyin');
    const restored = resolvePlatformContent(editorToDraftView(store().editor ?? editor), 'douyin');
    expect(restored.title).toBe('通用标题');
    expect(restored.tags).toEqual(['育儿']);
  });

  it('draftToEditor / editorToInput 往返一致', () => {
    const draft = makeDraft('d1', 'g1', {
      platformOverrides: { xiaohongshu: { title: '小红书标题' } },
    });
    const editor = draftToEditor(draft);
    const input = editorToInput(editor);
    expect(input.id).toBe('d1');
    expect(input.mediaFiles).toEqual(draft.mediaFiles);
    expect(input.platformOverrides).toEqual(draft.platformOverrides);
  });
});

describe('草稿保存与分发触发', () => {
  it('保存草稿：IPC 入参正确，保存后 dirty 复位并回填 id', async () => {
    const saved = makeDraft('d-saved', 'g1');
    mockInvoke({ save_draft: () => saved });
    const editor = { ...emptyEditor('g1'), mediaFiles: ['/m/1.png'], commonTitle: '标题' };
    useAppStore.setState({ selectedGroupId: 'g1', editor, dirty: true });

    const result = await store().saveDraft();
    expect(result?.id).toBe('d-saved');
    expect(mockedInvoke).toHaveBeenCalledWith('save_draft', { input: editorToInput(editor) });
    expect(store().dirty).toBe(false);
    expect(store().editor?.id).toBe('d-saved');
    expect(store().drafts[0]?.id).toBe('d-saved');
  });

  it('无素材时保存被拦截并给出中文提示', async () => {
    useAppStore.setState({ selectedGroupId: 'g1', editor: emptyEditor('g1') });
    const result = await store().saveDraft();
    expect(result).toBeNull();
    expect(store().error).toContain('素材');
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it('自动填充模式：先自动保存草稿，经风险确认后按勾选平台依次分发', async () => {
    const saved = makeDraft('d1', 'g1');
    const calls: string[] = [];
    mockInvoke({
      save_draft: () => {
        calls.push('save_draft');
        return saved;
      },
      prepare_dispatch: (args) => {
        calls.push(`prepare_dispatch:${String(args['platform'])}`);
        return makeRun(args['platform'] as PlatformId, 'ready_for_manual_publish');
      },
      list_dispatch_runs: () => [makeRun('xiaohongshu', 'ready_for_manual_publish')],
    });
    const editor = { ...emptyEditor('g1'), mediaFiles: ['/m/1.png'] };
    useAppStore.setState({
      selectedGroupId: 'g1',
      editor,
      dirty: true,
      dispatchTargets: ['xiaohongshu', 'douyin'],
      dispatchMode: 'auto_fill',
    });

    await store().prepareAll();
    expect(calls).toEqual([]);
    expect(store().riskConfirmOpen).toBe(true);
    await store().confirmAutoFillRisk();
    expect(calls).toEqual([
      'save_draft',
      'prepare_dispatch:xiaohongshu',
      'prepare_dispatch:douyin',
    ]);
    expect(store().lastRuns).toHaveLength(2);
    expect(store().lastRuns.every((run) => run.status === 'ready_for_manual_publish')).toBe(true);
    expect(store().dispatching).toBe(false);
    expect(store().recentRuns).toHaveLength(1);
  });

  it('自动填充模式单平台分发失败记录 failed 状态，不影响其余平台', async () => {
    const saved = makeDraft('d1', 'g1');
    mockInvoke({
      save_draft: () => saved,
      prepare_dispatch: (args) => {
        if (args['platform'] === 'xiaohongshu') throw new Error('选择器未命中');
        return makeRun('douyin', 'ready_for_manual_publish');
      },
      list_dispatch_runs: () => [],
    });
    const editor = { ...emptyEditor('g1'), mediaFiles: ['/m/1.png'] };
    useAppStore.setState({
      selectedGroupId: 'g1',
      editor,
      dispatchTargets: ['xiaohongshu', 'douyin'],
      dispatchMode: 'auto_fill',
    });

    await store().prepareAll();
    await store().confirmAutoFillRisk();
    expect(store().lastRuns).toHaveLength(2);
    expect(store().lastRuns[0]?.status).toBe('failed');
    expect(store().lastRuns[0]?.message).toContain('选择器未命中');
    expect(store().lastRuns[1]?.status).toBe('ready_for_manual_publish');
  });

  it('分发目标勾选切换', () => {
    useAppStore.setState({ dispatchTargets: ['xiaohongshu', 'douyin'] });
    store().toggleTarget('xiaohongshu');
    expect(store().dispatchTargets).toEqual(['douyin']);
    store().toggleTarget('xiaohongshu');
    expect(store().dispatchTargets).toEqual(['douyin', 'xiaohongshu']);
  });
});

describe('手动发布安全模式与自动填充风险门槛', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('默认手动模式：复制各平台生效文案到剪贴板、绝不调用 prepareDispatch、记录 manual_ready', async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    // Node 测试环境用 window.localStorage 桩验证模式持久化

    const saved = makeDraft('d1', 'g1', {
      commonTitle: '通用标题',
      commonBody: '通用正文',
      commonTags: ['育儿', '日常'],
      platformOverrides: {
        xiaohongshu: {
          title: '小红书专属标题',
          body: '小红书正文',
          tags: ['专属话题'],
        },
        douyin: { title: '抖音标题' },
      },
    });
    const calls: string[] = [];
    mockInvoke({
      save_draft: () => {
        calls.push('save_draft');
        return saved;
      },
      start_manual_dispatch: (args) => {
        calls.push(`start_manual_dispatch:${String(args['platform'])}`);
        return makeRun(args['platform'] as PlatformId, 'manual_ready');
      },
      list_dispatch_runs: () => [makeRun('xiaohongshu', 'manual_ready')],
    });
    useAppStore.setState({
      selectedGroupId: 'g1',
      editor: draftToEditor(saved),
      dirty: true,
      dispatchTargets: ['xiaohongshu', 'douyin'],
      dispatchMode: 'manual',
    });

    await store().prepareAll();

    expect(mockedInvoke.mock.calls.some(([command]) => command === 'prepare_dispatch')).toBe(false);
    expect(calls).toEqual([
      'save_draft',
      'start_manual_dispatch:xiaohongshu',
      'start_manual_dispatch:douyin',
    ]);
    expect(writeText.mock.calls.map(([text]) => text)).toEqual([
      '小红书专属标题\n\n小红书正文\n\n#专属话题',
      '抖音标题\n\n通用正文\n\n#育儿 #日常',
    ]);
    expect(store().lastRuns).toHaveLength(2);
    expect(store().lastRuns.every((run) => run.status === 'manual_ready')).toBe(true);
    expect(store().dispatching).toBe(false);
    expect(store().recentRuns).toHaveLength(1);
  });

  it('自动填充模式：未确认/取消风险确认均不发起 prepareDispatch，明确确认后才发起', async () => {
    const saved = makeDraft('d1', 'g1');
    const calls: string[] = [];
    mockInvoke({
      save_draft: () => {
        calls.push('save_draft');
        return saved;
      },
      prepare_dispatch: (args) => {
        calls.push(`prepare_dispatch:${String(args['platform'])}`);
        return makeRun(args['platform'] as PlatformId, 'ready_for_manual_publish');
      },
      list_dispatch_runs: () => [],
    });
    useAppStore.setState({
      selectedGroupId: 'g1',
      editor: { ...emptyEditor('g1'), mediaFiles: ['/m/1.png'] },
      dirty: true,
      dispatchTargets: ['xiaohongshu'],
      dispatchMode: 'auto_fill',
    });

    await store().prepareAll();
    expect(store().riskConfirmOpen).toBe(true);
    expect(calls).toEqual([]);
    expect(mockedInvoke).not.toHaveBeenCalled();

    store().cancelAutoFillRisk();
    expect(store().riskConfirmOpen).toBe(false);
    expect(calls).toEqual([]);

    await store().prepareAll();
    expect(store().riskConfirmOpen).toBe(true);
    await store().confirmAutoFillRisk();
    expect(store().riskConfirmOpen).toBe(false);
    expect(calls).toEqual(['save_draft', 'prepare_dispatch:xiaohongshu']);
    expect(store().lastRuns[0]?.status).toBe('ready_for_manual_publish');
  });

  it('发布模式默认 manual 并持久化到 localStorage', () => {
    const storage = new Map<string, string>();
    const fakeStorage = {
      getItem: vi.fn((key: string) => storage.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        storage.set(key, value);
      }),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    };
    vi.stubGlobal('window', { localStorage: fakeStorage });

    expect(loadDispatchMode()).toBe('manual');
    store().setDispatchMode('auto_fill');
    expect(fakeStorage.setItem).toHaveBeenCalledWith(DISPATCH_MODE_STORAGE_KEY, 'auto_fill');
    expect(loadDispatchMode()).toBe('auto_fill');
    store().setDispatchMode('manual');
    expect(loadDispatchMode()).toBe('manual');
  });
});

describe('定时发布设置与按平台定时覆写', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedGroupId: 'g1',
      editor: { ...emptyEditor('g1'), commonTitle: '通用标题' },
    });
  });

  it('通用定时发布设置生效并标记未保存', () => {
    store().patchEditor({ publishMode: 'scheduled', scheduledAt: '2026-12-23T19:30' });
    expect(store().dirty).toBe(true);
    const editor = store().editor;
    expect(editor?.publishMode).toBe('scheduled');
    expect(editor?.scheduledAt).toBe('2026-12-23T19:30');
    if (!editor) return;
    const resolved = resolvePlatformContent(editorToDraftView(editor), 'xiaohongshu');
    expect(resolved.publishMode).toBe('scheduled');
    expect(resolved.scheduledAt).toBe('2026-12-23T19:30');
  });

  it('按平台单独覆盖发布模式与定时时间（小红书立即、抖音 20:00）', () => {
    store().patchEditor({ publishMode: 'scheduled', scheduledAt: '2026-12-23T19:30' });
    store().setOverride('douyin', { publishMode: 'scheduled', scheduledAt: '2026-12-23T20:00' });
    store().setOverride('xiaohongshu', { publishMode: 'immediate' });
    const editor = store().editor;
    if (!editor) return;
    const douyin = resolvePlatformContent(editorToDraftView(editor), 'douyin');
    expect(douyin.publishMode).toBe('scheduled');
    expect(douyin.scheduledAt).toBe('2026-12-23T20:00');
    const xhs = resolvePlatformContent(editorToDraftView(editor), 'xiaohongshu');
    expect(xhs.publishMode).toBe('immediate');
    expect(xhs.scheduledAt).toBeNull();
  });

  it('draftToEditor / editorToInput 携带定时字段往返一致', () => {
    const draft = makeDraft('d1', 'g1', {
      publishMode: 'scheduled',
      scheduledAt: '2026-12-23T19:30:00+08:00',
    });
    const editor = draftToEditor(draft);
    expect(editor.publishMode).toBe('scheduled');
    expect(editor.scheduledAt).toBe('2026-12-23T19:30:00+08:00');
    const input = editorToInput(editor);
    expect(input.publishMode).toBe('scheduled');
    expect(input.scheduledAt).toBe('2026-12-23T19:30:00+08:00');
  });
});

describe('图文配乐设置与按平台覆写', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedGroupId: 'g1',
      editor: { ...emptyEditor('g1'), commonTitle: '极简杂志感穿搭' },
    });
  });

  it('新建编辑态默认启用 auto_instrumental 且 musicQuery 为 null', () => {
    const editor = store().editor;
    expect(editor?.musicMode).toBe('auto_instrumental');
    expect(editor?.musicQuery).toBeNull();
  });

  it('通用配乐设置与抖音单独覆写生效并正确解析', () => {
    store().patchEditor({ musicMode: 'custom', musicQuery: '治愈 吉他 纯音乐' });
    expect(store().dirty).toBe(true);
    store().setOverride('douyin', { musicMode: 'custom', musicQuery: '极简 钢琴 纯音乐' });
    store().setOverride('xiaohongshu', { musicMode: 'none' });

    const editor = store().editor;
    if (!editor) return;
    const douyin = resolvePlatformContent(editorToDraftView(editor), 'douyin');
    expect(douyin.musicMode).toBe('custom');
    expect(douyin.musicQuery).toBe('极简 钢琴 纯音乐');

    const xhs = resolvePlatformContent(editorToDraftView(editor), 'xiaohongshu');
    expect(xhs.musicMode).toBe('none');
    expect(xhs.musicQuery).toBeNull();
  });

  it('draftToEditor / editorToInput 携带配乐字段往返一致', () => {
    const draft = makeDraft('d1', 'g1', {
      musicMode: 'custom',
      musicQuery: '爵士 轻音乐 纯音乐',
      platformOverrides: { douyin: { musicMode: 'auto_instrumental' } },
    });
    const editor = draftToEditor(draft);
    expect(editor.musicMode).toBe('custom');
    expect(editor.musicQuery).toBe('爵士 轻音乐 纯音乐');
    const input = editorToInput(editor);
    expect(input.musicMode).toBe('custom');
    expect(input.musicQuery).toBe('爵士 轻音乐 纯音乐');
    expect(input.platformOverrides).toEqual({ douyin: { musicMode: 'auto_instrumental' } });
  });
});

describe('内容管理：删除草稿、复制草稿与右侧面板状态', () => {
  it('deleteDraft 删除非当前草稿时保留当前编辑态并刷新分发记录', async () => {
    const d1 = makeDraft('d1', 'g1', { commonTitle: '草稿1' });
    const d2 = makeDraft('d2', 'g1', { commonTitle: '草稿2' });
    const refreshedRun = makeRun('xiaohongshu', 'ready_for_manual_publish');
    mockInvoke({
      delete_draft: () => undefined,
      list_dispatch_runs: () => [refreshedRun],
    });
    useAppStore.setState({
      selectedGroupId: 'g1',
      drafts: [d1, d2],
      editor: { ...draftToEditor(d1), commonTitle: '正在编辑中的未保存标题' },
      dirty: true,
    });

    await store().deleteDraft('d2');
    expect(mockedInvoke).toHaveBeenCalledWith('delete_draft', { id: 'd2' });
    expect(mockedInvoke).toHaveBeenCalledWith('list_dispatch_runs', { groupId: 'g1' });
    expect(store().drafts.map((item) => item.id)).toEqual(['d1']);
    expect(store().editor?.id).toBe('d1');
    expect(store().editor?.commonTitle).toBe('正在编辑中的未保存标题');
    expect(store().dirty).toBe(true);
    expect(store().recentRuns).toHaveLength(1);
  });

  it('deleteDraft 删除当前编辑草稿时自动切换到剩余第一条，删空后切到空编辑器', async () => {
    const d1 = makeDraft('d1', 'g1', { commonTitle: '第一条' });
    const d2 = makeDraft('d2', 'g1', { commonTitle: '第二条' });
    mockInvoke({
      delete_draft: () => undefined,
      list_dispatch_runs: () => [],
    });
    useAppStore.setState({
      selectedGroupId: 'g1',
      drafts: [d1, d2],
      editor: draftToEditor(d1),
      dirty: true,
    });

    await store().deleteDraft('d1');
    expect(store().drafts.map((item) => item.id)).toEqual(['d2']);
    expect(store().editor?.id).toBe('d2');
    expect(store().editor?.commonTitle).toBe('第二条');
    expect(store().dirty).toBe(false);

    await store().deleteDraft('d2');
    expect(store().drafts).toEqual([]);
    expect(store().editor?.id).toBeNull();
    expect(store().editor?.groupId).toBe('g1');
    expect(store().editor?.mediaFiles).toEqual([]);
    expect(store().dirty).toBe(false);
  });

  it('duplicateDraft 完整复制定时、配乐与平台覆盖并自动切入编辑态', async () => {
    const source = makeDraft('d1', 'g1', {
      contentType: 'image_text',
      mediaFiles: ['/m/1.png', '/m/2.png'],
      coverPath: '/m/cover.png',
      commonTitle: '秋季极简穿搭',
      commonBody: '三套日常灵感',
      commonTags: ['穿搭', '极简'],
      publishMode: 'scheduled',
      scheduledAt: '2026-12-24T19:30',
      musicMode: 'custom',
      musicQuery: '极简 钢琴 纯音乐',
      originalDeclaration: true,
      platformOverrides: {
        douyin: {
          title: '抖音专属标题',
          publishMode: 'scheduled',
          scheduledAt: '2026-12-24T20:00',
          musicMode: 'auto_instrumental',
        },
        xiaohongshu: {
          tags: ['OOTD'],
        },
      },
    });

    let capturedInput: Record<string, unknown> | undefined;
    mockInvoke({
      save_draft: (args) => {
        const input = args['input'] as Record<string, unknown>;
        capturedInput = input;
        return makeDraft('d-copy', 'g1', {
          contentType: input['contentType'] as Draft['contentType'],
          mediaFiles: input['mediaFiles'] as string[],
          coverPath: (input['coverPath'] as string | null) ?? null,
          commonTitle: input['commonTitle'] as string,
          commonBody: input['commonBody'] as string,
          commonTags: input['commonTags'] as string[],
          publishMode: input['publishMode'] as Draft['publishMode'],
          scheduledAt: (input['scheduledAt'] as string | null) ?? null,
          musicMode: input['musicMode'] as Draft['musicMode'],
          musicQuery: (input['musicQuery'] as string | null) ?? null,
          originalDeclaration: (input['originalDeclaration'] as boolean | undefined) ?? false,
          platformOverrides: input['platformOverrides'] as Draft['platformOverrides'],
        });
      },
    });

    useAppStore.setState({
      selectedGroupId: 'g1',
      drafts: [source],
      editor: draftToEditor(source),
      dirty: true,
    });

    const duplicated = await store().duplicateDraft('d1');
    expect(duplicated?.id).toBe('d-copy');
    expect(capturedInput?.['id']).toBeUndefined();
    expect(capturedInput?.['commonTitle']).toBe('秋季极简穿搭（副本）');
    expect(capturedInput?.['coverPath']).toBe('/m/cover.png');
    expect(capturedInput?.['publishMode']).toBe('scheduled');
    expect(capturedInput?.['scheduledAt']).toBe('2026-12-24T19:30');
    expect(capturedInput?.['musicMode']).toBe('custom');
    expect(capturedInput?.['musicQuery']).toBe('极简 钢琴 纯音乐');
    expect(capturedInput?.['originalDeclaration']).toBe(true);
    expect(capturedInput?.['platformOverrides']).toEqual(source.platformOverrides);

    expect(store().drafts.map((item) => item.id)).toEqual(['d-copy', 'd1']);
    expect(store().editor?.id).toBe('d-copy');
    expect(store().editor?.commonTitle).toBe('秋季极简穿搭（副本）');
    expect(store().editor?.publishMode).toBe('scheduled');
    expect(store().editor?.musicQuery).toBe('极简 钢琴 纯音乐');
    expect(store().editor?.originalDeclaration).toBe(true);
    expect(store().editor?.platformOverrides).toEqual(source.platformOverrides);
    expect(store().dirty).toBe(false);
  });

  it('duplicateDraft 在源草稿无标题时命名为「未命名草稿（副本）」', async () => {
    const untitled = makeDraft('d-untitled', 'g1', { commonTitle: '   ' });
    let capturedTitle = '';
    mockInvoke({
      save_draft: (args) => {
        const input = args['input'] as { commonTitle: string };
        capturedTitle = input.commonTitle;
        return makeDraft('d-copy-2', 'g1', { commonTitle: input.commonTitle });
      },
    });
    useAppStore.setState({ selectedGroupId: 'g1', drafts: [untitled] });

    const result = await store().duplicateDraft('d-untitled');
    expect(result?.id).toBe('d-copy-2');
    expect(capturedTitle).toBe('未命名草稿（副本）');
  });

  it('rightPanelOpen 与 rightPanelTab 状态切换正常，loadRecentRuns 最多保留 30 条', async () => {
    expect(store().rightPanelOpen).toBe(true);
    expect(store().rightPanelTab).toBe('drafts');

    store().setRightPanelOpen(false);
    expect(store().rightPanelOpen).toBe(false);
    store().setRightPanelTab('runs');
    expect(store().rightPanelTab).toBe('runs');
    store().setRightPanelOpen(true);
    expect(store().rightPanelOpen).toBe(true);

    const manyRuns: DispatchRun[] = Array.from({ length: 35 }, (_, idx) => ({
      ...makeRun(idx % 2 === 0 ? 'xiaohongshu' : 'douyin', 'ready_for_manual_publish'),
      id: `run-${idx + 1}`,
    }));
    mockInvoke({ list_dispatch_runs: () => manyRuns });
    useAppStore.setState({ selectedGroupId: 'g1' });

    await store().loadRecentRuns();
    expect(store().recentRuns).toHaveLength(30);
    expect(store().recentRuns[0]?.id).toBe('run-1');
    expect(store().recentRuns[29]?.id).toBe('run-30');
  });
});
describe('原创声明设置与按平台覆写', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedGroupId: 'g1',
      editor: { ...emptyEditor('g1'), commonTitle: '通用标题' },
    });
  });

  it('新建编辑态默认 originalDeclaration=false，开启后标记未保存并解析为 true', () => {
    expect(store().editor?.originalDeclaration).toBe(false);
    store().patchEditor({ originalDeclaration: true });
    expect(store().dirty).toBe(true);
    const editor = store().editor;
    if (!editor) return;
    expect(editor.originalDeclaration).toBe(true);
    expect(resolvePlatformContent(editorToDraftView(editor), 'xiaohongshu').originalDeclaration).toBe(
      true,
    );
    expect(resolvePlatformContent(editorToDraftView(editor), 'douyin').originalDeclaration).toBe(
      true,
    );
  });

  it('按平台覆写原创声明关闭/开启生效，恢复同步后回退通用', () => {
    store().patchEditor({ originalDeclaration: true });
    store().setOverride('xiaohongshu', { originalDeclaration: false });
    const editor = store().editor;
    if (!editor) return;
    expect(resolvePlatformContent(editorToDraftView(editor), 'xiaohongshu').originalDeclaration).toBe(
      false,
    );
    expect(resolvePlatformContent(editorToDraftView(editor), 'douyin').originalDeclaration).toBe(
      true,
    );

    store().setOverride('xiaohongshu', { originalDeclaration: undefined });
    const restored = store().editor;
    if (!restored) return;
    expect(
      resolvePlatformContent(editorToDraftView(restored), 'xiaohongshu').originalDeclaration,
    ).toBe(true);

    store().patchEditor({ originalDeclaration: false });
    store().setOverride('douyin', { originalDeclaration: true });
    const edited = store().editor;
    if (!edited) return;
    expect(resolvePlatformContent(editorToDraftView(edited), 'douyin').originalDeclaration).toBe(
      true,
    );
    expect(
      resolvePlatformContent(editorToDraftView(edited), 'xiaohongshu').originalDeclaration,
    ).toBe(false);
  });

  it('保存草稿携带 originalDeclaration，切换草稿时回显对应状态', async () => {
    mockInvoke({
      save_draft: (args) => {
        const input = args['input'] as { originalDeclaration?: boolean };
        return makeDraft('d-new', 'g1', { originalDeclaration: input.originalDeclaration ?? false });
      },
    });
    const editor = { ...emptyEditor('g1'), mediaFiles: ['/m/1.png'], originalDeclaration: true };
    useAppStore.setState({ selectedGroupId: 'g1', editor, dirty: true });
    const saved = await store().saveDraft();
    expect(saved?.originalDeclaration).toBe(true);
    expect(mockedInvoke).toHaveBeenCalledWith('save_draft', { input: editorToInput(editor) });
    expect(store().editor?.originalDeclaration).toBe(true);

    const draftOn = makeDraft('d-on', 'g1', { originalDeclaration: true });
    const draftOff = makeDraft('d-off', 'g1', { originalDeclaration: false });
    useAppStore.setState({ drafts: [draftOn, draftOff] });
    store().selectDraft('d-on');
    expect(store().editor?.originalDeclaration).toBe(true);
    store().selectDraft('d-off');
    expect(store().editor?.originalDeclaration).toBe(false);
  });
});

describe('启动与切换账号组自动静默检测登录态', () => {
  it('bootstrap 后按平台顺序自动静默检测默认选中组并更新 loginStates', async () => {
    const g1 = makeGroup('g1', ['xiaohongshu', 'douyin']);
    const checkedPlatforms: PlatformId[] = [];
    let releaseXhs: (() => void) | undefined;
    mockInvoke({
      list_account_groups: () => [g1],
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      check_platform_status: (args) => {
        const platform = args['platform'] as PlatformId;
        checkedPlatforms.push(platform);
        if (platform === 'xiaohongshu') {
          return new Promise((resolve) => {
            releaseXhs = () =>
              resolve({
                groupId: 'g1',
                platform,
                status: 'logged_in',
                message: '已登录',
              });
          });
        }
        return {
          groupId: 'g1',
          platform,
          status: 'needs_login',
          message: '未登录',
        };
      },
    });

    await store().bootstrap();
    // 首屏渲染不被阻塞；第二个平台等待第一个完成后再检测
    await vi.waitFor(() => expect(checkedPlatforms).toEqual(['xiaohongshu']));
    expect(store().checkingLogins[loginKey('g1', 'xiaohongshu')]).toBe(true);
    expect(checkedPlatforms).not.toContain('douyin');

    releaseXhs?.();
    await vi.waitFor(() => {
      expect(store().loginStates[loginKey('g1', 'xiaohongshu')]?.status).toBe('logged_in');
      expect(store().loginStates[loginKey('g1', 'douyin')]?.status).toBe('needs_login');
    });
    expect(checkedPlatforms).toEqual(['xiaohongshu', 'douyin']);
    expect(store().checkingLogins).toEqual({});
    expect(mockedInvoke).toHaveBeenCalledWith('check_platform_status', {
      groupId: 'g1',
      platform: 'xiaohongshu',
      silent: true,
    });
  });

  it('selectGroup 切换到未检测账号组自动检测，切回已检测账号组不重复检测', async () => {
    const g1 = makeGroup('g1', ['xiaohongshu']);
    const g2 = makeGroup('g2', ['douyin']);
    const calls: string[] = [];
    mockInvoke({
      list_account_groups: () => [g1, g2],
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      check_platform_status: (args) => {
        const platform = args['platform'] as PlatformId;
        calls.push(platform);
        return {
          groupId: args['groupId'] as string,
          platform,
          status: platform === 'xiaohongshu' ? 'logged_in' : 'needs_login',
          message: 'ok',
        };
      },
    });

    await store().bootstrap();
    await vi.waitFor(() => {
      expect(store().loginStates[loginKey('g1', 'xiaohongshu')]?.status).toBe('logged_in');
    });
    expect(calls).toEqual(['xiaohongshu']);

    await store().selectGroup('g2');
    await vi.waitFor(() => {
      expect(store().loginStates[loginKey('g2', 'douyin')]?.status).toBe('needs_login');
    });
    expect(calls).toEqual(['xiaohongshu', 'douyin']);

    await store().selectGroup('g1');
    await Promise.resolve();
    expect(calls).toEqual(['xiaohongshu', 'douyin']);
  });

  it('并发调用 checkGroupLogins / checkLogin 去重，不重复发起 IPC', async () => {
    const g1 = makeGroup('g1', ['xiaohongshu', 'douyin']);
    const calls: string[] = [];
    mockInvoke({
      check_platform_status: (args) => {
        const platform = args['platform'] as PlatformId;
        calls.push(platform);
        return Promise.resolve({
          groupId: 'g1',
          platform,
          status: 'logged_in',
          message: '已登录',
        });
      },
    });
    useAppStore.setState({ groups: [g1], selectedGroupId: 'g1' });

    await Promise.all([
      store().checkGroupLogins('g1'),
      store().checkGroupLogins('g1'),
      store().checkGroupLogins('g1'),
    ]);
    expect(calls).toEqual(['xiaohongshu', 'douyin']);

    // 同一平台单点并发也只发起一次 IPC
    calls.length = 0;
    await Promise.all([
      store().checkLogin('g1', 'xiaohongshu'),
      store().checkLogin('g1', 'xiaohongshu'),
    ]);
    expect(calls).toEqual(['xiaohongshu']);
  });

  it('静默自动检测抛错时降级为 unknown 且不触发全局阻断 error banner', async () => {
    const g1 = makeGroup('g1', ['xiaohongshu']);
    mockInvoke({
      list_account_groups: () => [g1],
      list_drafts: () => [],
      list_dispatch_runs: () => [],
      check_platform_status: () => {
        throw new Error('Sidecar 暂不可用');
      },
    });

    await store().bootstrap();
    await vi.waitFor(() => {
      const state = store().loginStates[loginKey('g1', 'xiaohongshu')];
      expect(state?.status).toBe('unknown');
      expect(state?.message).toContain('检测失败');
    });
    expect(store().error).toBeNull();
    expect(store().checkingLogins).toEqual({});
  });

  it('更新账号组勾选新平台时仅静默检测新启用且未检测的平台', async () => {
    const g1 = makeGroup('g1', ['xiaohongshu']);
    const updated = makeGroup('g1', ['xiaohongshu', 'douyin']);
    const calls: PlatformId[] = [];
    mockInvoke({
      update_account_group: () => updated,
      check_platform_status: (args) => {
        const platform = args['platform'] as PlatformId;
        calls.push(platform);
        return {
          groupId: 'g1',
          platform,
          status: 'logged_in',
          message: '已登录',
        };
      },
    });
    useAppStore.setState({
      groups: [g1],
      selectedGroupId: 'g1',
      loginStates: { [loginKey('g1', 'xiaohongshu')]: { status: 'logged_in', message: '已登录' } },
    });

    await store().setGroupPlatforms('g1', ['xiaohongshu', 'douyin']);
    await vi.waitFor(() => expect(calls).toEqual(['douyin']));
    expect(store().loginStates[loginKey('g1', 'douyin')]?.status).toBe('logged_in');
  });
});
