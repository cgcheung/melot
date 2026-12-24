# Melot

[English](./README.en.md) | [简体中文](./README.md)

Melot 是一款本地私有化运行的桌面工具：它替你把内容填进小红书 / 抖音创作者发布页，然后把控制权交还给你，由**你自己**点击发布。

> ⚠️ **封号风险必读**：Melot 用浏览器自动化（CDP）替你填充创作者发布页。**即使它绝不自动点击发布、最后由你手点，小红书 / 抖音 / 视频号等平台仍会把「自动化填充、运营」判定为 AI 托管或非真人操作，可能导致限流、功能封禁乃至封号**（已有真实案例）。「停在发布前」只防误发，**防不了平台检测自动化**。各平台普遍禁止经非官方接口的自动化操作；合规的自动化只有平台自带定时发布、或官方开放平台 API 授权工具。求稳请改用「离线草稿＋手动粘贴发布」，不要依赖自动填充线上发布页。详见下方「安全红线」与免责声明。

![Melot 工作台](./docs/screenshots/workbench.webp)

## 功能

- **多平台分发**：小红书、抖音，支持图文与视频。
- **账号组隔离**：每组独立浏览器 Profile，登录态按组持久保留。
- **草稿管理**：本地 SQLite 草稿、素材排序、封面选择，以及按平台覆盖标题/正文/话题/封面。
- **可见浏览器预校对**：自动化跑在真实 Chrome 可见窗口中，可随时接管。
- **定时发布准备**：填充内容并设置定时控件，停留在确认页由你提交。
- **严格发布守卫**：每次点击前做选择器白名单与禁止动作校验。

## 安装

### 下载安装包

预构建的 macOS 安装包（Apple Silicon / arm64）见 [GitHub Releases](https://github.com/cgcheung/melot/releases/latest)。下载 `Melot_0.1.0_aarch64.dmg`，需本机装有 Google Chrome；应用未签名，首次打开若被 Gatekeeper 拦截，右键 → 打开。

### 从源码构建

环境要求：macOS、Node >= 22、pnpm 10.x、Rust stable，以及本机已安装 Google Chrome。

```bash
git clone https://github.com/cgcheung/melot.git
cd melot
pnpm install
rustup default stable

pnpm --filter @melot/desktop build   # 前端构建，Rust 构建脚本需要该产物
pnpm build:app                       # Tauri 打包（macOS .app / .dmg）
```

开发：

```bash
pnpm dev    # Vite 开发服务器
pnpm --filter @melot/desktop tauri dev   # 完整桌面壳联调
```

## 使用

1. 新建账号组，勾选要发布的平台。
2. 为每个平台打开登录窗口并手动登录（扫码或密码），登录态保存在该组的本地 Profile 中。
3. 新建草稿：导入图片或视频，填写标题/正文/话题与封面，需要时按平台微调覆盖字段。
4. 点击「准备发布」。Melot 打开创作者页面，完成上传与文案填充后停在核对页，由你检查并手动点击发布。

## 安全红线（Safety first）

Melot 只围绕一条硬规则设计：**绝不替你发布。**

- **绝不点击「发布」。** 代码级 `FORBIDDEN_ACTION` 守卫会拒绝任何指向平台「发布」或「定时发布」提交按钮的选择器；E2E 测试断言发布按钮点击次数严格为 `0`。
- **停在最终核对页。** 自动化只负责上传素材、填充文案，然后停留在发布前确认页。账号、封面、话题与必要声明由你本人核对，并由你手动发布。
- **不绕过验证码与风控。** 遇到验证码、滑块或风控页面时，Melot 暂停并返回 `needs_captcha` 状态，等待你在可见浏览器窗口中人工完成。
- **Profile 严格隔离、仅存本机。** 每个账号组在本机拥有独立的 Chrome Profile 目录；Cookie 与会话数据不会离开本机，账号组之间互不串号。
- **仅监听本机回环 + 一次性 Token。** 自动化 Sidecar 绑定 `127.0.0.1` 随机端口，并要求桌面端启动时注入的一次性 Bearer Token，本机其他网页无法调用。

## 开发

```bash
pnpm typecheck      # 全包严格 TypeScript 类型检查
pnpm lint           # ESLint
pnpm test           # Vitest 单测 + Sidecar Mock 创作者页 E2E（含发布点击断言）
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
pnpm --filter @melot/sidecar build
pnpm --filter @melot/desktop build
pnpm dev            # Vite 开发服务器
pnpm build:app      # Tauri 打包
```

> Rust 侧 `tauri::generate_context!` 需要 `apps/desktop/dist` 存在，且 Tauri 构建会查找
> `apps/desktop/src-tauri/resources/sidecar`。全新克隆请先执行
> `pnpm --filter @melot/desktop build` 与 `pnpm --filter @melot/desktop prepare:sidecar`，再跑 cargo 命令。

## 架构

三个 workspace 包：

- `apps/desktop`：Tauri v2 桌面壳（Rust 侧 `rusqlite` SQLite、IPC 命令、Sidecar 进程监护）与 React 19 + Vite + Tailwind v4 前端。
- `packages/sidecar`：Node.js Playwright 服务，通过持久化 BrowserContext 驱动 Chrome，每个平台一个适配器，发布守卫在 `adapters/base.ts`。
- `packages/shared`：Zod Schema、路径安全工具、定时/配乐辅助函数，以及两侧共用的 RPC 类型。

桌面端与 Sidecar 通过 `127.0.0.1` 随机端口上的回环 HTTP 通信，使用启动时通过环境变量注入的一次性 Bearer Token。

## 技术栈

Tauri v2 · Rust · rusqlite · React 19 · TypeScript（strict）· Vite · Tailwind CSS v4 · Zustand · Playwright（`playwright-core`）· Zod · Vitest · pnpm workspaces

## 常见问题与排查

**为什么 Melot 不直接替我发布？**
这是核心设计取舍，而非缺失功能。在第三方平台上自动点击最终「发布」会带来账号受限风险，也剥夺了你核对账号、封面、话题与必要声明的机会。Melot 刻意停在核对页，确保最终一步始终由人来决定。

**怎样降低封号风险？**
先认清一点：**「停在发布前、不自动点发布」并不等于平台检测不到自动化。** 平台判定的是「用技术手段非真实创作/运营」，CDP 自动填充发布页本身就可能被算作 AI 托管，哪怕发布是你手点的。要真正稳妥：① 把 Melot 当**离线草稿/素材管理**用，发布时人工在平台官方 App/网页粘贴、手点发布；② 内容真原创（实拍、自主设计、真实体验），不搬运、不 AI 批量生成；③ 评论/私信/群聊全人工，不脚本批量互动；④ 发布频率自然，真实设备单号登录，不多开群控。合规的自动化只有平台自带定时发布或官方开放平台 API 授权工具。

**出现验证码 / 滑块 / 风控页面怎么办？**
Melot 会暂停并返回 `needs_captcha`。请在可见的 Chrome 窗口中自行完成验证，页面通过后流程继续。Melot 绝不尝试绕过反爬校验。

**我的数据存在哪里？**
全部留在本机：草稿存于本地 SQLite 数据库，每个账号组的登录态存于应用数据目录下各自隔离的 Chrome Profile。不会上传到任何 Melot 服务器（根本没有服务器）。删除账号组会一并移除其 Profile 目录。

**登录态过期 / 创作者页要求重新登录？**
打开该账号组的登录窗口重新登录即可，刷新后的会话会保存到该组 Profile。

**全新克隆后 `cargo` / `tauri` 报错？**
先执行 `pnpm --filter @melot/desktop build` 与 `pnpm --filter @melot/desktop prepare:sidecar`。Rust 构建脚本需要 `apps/desktop/dist`，打包需要装配好的 `resources/sidecar` 运行时。

**Sidecar 无法启动 Chrome？**
请安装 Google Chrome（自动化通过 `playwright-core` 驱动你本机安装的 Chrome），并确认没有其他进程占用该组的 Profile 目录。

## 路线图

- 预构建 macOS 安装包，以及签名 / 公证的 bundle。
- 真实桌面端截图与简短使用演示。
- 在小红书 / 抖音图文与视频之外，支持更多平台与内容类型。
- 基于 Tauri 的跨平台桌面构建（Windows / Linux）。

## 许可证

[Apache-2.0](./LICENSE) © 2026 cgcheung。

## 免责声明

Melot 是独立项目，与小红书、抖音官方无任何关联、合作或背书关系。使用者须自行遵守各平台服务条款及所在地法律法规。第三方平台行为可能随时变化，作者不对账号受限或使用后果承担责任。
