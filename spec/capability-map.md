# Capability Map: Melot — Local Multi-Platform Content Distribution Assistant

| Module ID | Responsibility | Depends on |
| :--- | :--- | :--- |
| `shared` | 共享 TypeScript 类型、Zod Schema（AccountGroup、Draft、PlatformOverride、DispatchJob、Sidecar RPC 协议） | — |
| `account-groups` | 账号组 CRUD、本地 SQLite 持久化（Tauri Rust `rusqlite`）、独立浏览器 Profile 目录分配与隔离、登录态检测与窗口唤起 | `shared` |
| `content-composer` | 本地视频/多图素材导入、拖拽排序、通用文案与按平台差异化覆盖草稿管理 | `shared` |
| `platform-adapters` | Node/TS Playwright Sidecar：持久化 BrowserContext 生命周期、`xiaohongshu` 与 `douyin` 图文/视频自动上传填充适配器（严禁自动点击发布） | `shared`, `account-groups`, `content-composer` |
| `desktop-ui` | Tauri v2 + React 工作台 UI：账号组管理、素材与文案编辑器、按平台微调、一键拉起待核对页面与状态反馈 | `shared`, `account-groups`, `content-composer`, `platform-adapters` |

Build order: `shared` → `account-groups`, `content-composer` → `platform-adapters` → `desktop-ui`
