# Spec: Melot — Local Multi-Platform Content Distribution Assistant (V1)

## 1. Objective

Melot is a locally-run, private desktop application (**Tauri v2 + Playwright sidecar**) that removes
the repetitive copy-paste work of publishing the same content across multiple accounts and
platforms:

- **Account-group isolation**: each account group keeps its own local browser profile per platform.
  Cookies, localStorage and IndexedDB are physically isolated per group and never leave the machine.
- **One import, synced copy**: import image sets (drag to reorder) or a single video, then write one
  shared caption (title, body, hashtags, cover). Per-platform overrides let you fine-tune fields
  without touching the shared copy.
- **Autofill, human publishes**: one click opens the platform's creator page in a visible local
  browser, uploads the media and fills the copy, then **stops at the pre-publish review screen** by
  design. The creator reviews the account, cover, hashtags and required disclosures and clicks
  "Publish" in person.

### V1 scope and assumptions

1. **Target platforms (V1)**: Xiaohongshu (creator platform) and Douyin (creator centre); both
   support image-text and video content.
2. **Browser engine**: `playwright-core` drives an already-installed local Google Chrome
   (`channel: 'chrome'`) through `launchPersistentContext(profileDir)`, which gives per-group
   isolation and reduces the chance of the platform treating the session as an automated browser.
3. **Environment**: Node >= 22, pnpm 10.x, and a stable Rust toolchain.
4. **Purely local**: no cloud service, no upload of cookies or media, no stored plaintext
   credentials — the user signs in by scanning the QR code or logging in manually inside the
   isolated browser window.

---

## 2. Capability map

| Module ID | Responsibility | Depends on |
| :--- | :--- | :--- |
| `shared` | Shared TypeScript types, Zod schemas (AccountGroup, Draft, PlatformOverride, DispatchJob, sidecar RPC protocol) | — |
| `account-groups` | Account-group CRUD, local SQLite persistence (Tauri Rust `rusqlite`), profile directory allocation and cleanup, login-state probing and login-window launch | `shared` |
| `content-composer` | Local video/image import, image ordering and metadata (resolution/size/duration), shared copy plus per-platform override drafts | `shared` |
| `platform-adapters` | Node/TS Playwright sidecar: persistent BrowserContext lifecycle, `xiaohongshu` and `douyin` image-text/video adapters (upload + fill + fall back to human takeover; never click Publish) | `shared`, `account-groups`, `content-composer` |
| `desktop-ui` | Tauri v2 + React workbench: account-group panel, image-text/video editor, per-platform tabs, one-click dispatch progress and human-review prompts | `shared`, `account-groups`, `content-composer`, `platform-adapters` |

**Build order**: `shared` → `account-groups` + `content-composer` → `platform-adapters` → `desktop-ui`

---

## 3. Tech stack and architecture

```text
┌──────────────────────────────────────────────────────────┐
│                Tauri v2 Desktop App (Rust)               │
│  ┌──────────────────────┐   ┌─────────────────────────┐  │
│  │  React 19 + TS UI    │◄─►│ Rust Core (IPC + SQLite)│  │
│  │  Tailwind v4 + UI    │   │ - rusqlite local database│ │
│  └──────────────────────┘   │ - file selection / checks│ │
│                             │ - sidecar process + token│ │
│                             └────────────┬────────────┘  │
└──────────────────────────────────────────┼───────────────┘
                                           │ Loopback HTTP/WS
                                           │ (127.0.0.1 + one-time Bearer token)
                                           ▼
┌──────────────────────────────────────────────────────────┐
│          Playwright Sidecar (Node.js + TypeScript)       │
│  - BrowserPool: separate userDataDir per (groupId, platform)│
│  - XiaohongshuAdapter (image-text + video)               │
│  - DouyinAdapter      (image-text + video)               │
│  - Guardrail: fill only, never click Publish; pause on CAPTCHA │
└──────────────────────────────────────────────────────────┘
                                           │
                                           ▼
                   Local visible Chrome window (isolated profile)
                     └── creator reviews and clicks "Publish" manually
```

### Core technology choices

- **Workspace**: `pnpm` workspaces (`pnpm 10.x`, `Node >= 22`)
- **Desktop shell and backend**: `Tauri v2` (Rust `stable`, `rusqlite` embedded SQLite,
  `tauri-plugin-dialog`)
- **Frontend**: `React 19` + `TypeScript 5.x (strict)` + `Vite` + `Tailwind CSS v4` +
  `Lucide Icons` + `Zustand`
- **Automation sidecar**: `TypeScript` + `playwright-core` + `zod` + `node:http` (listens on
  `127.0.0.1:0`, an ephemeral port announced to the parent over stdout handshake)
- **Testing**: `Vitest` (unit tests and sidecar integration tests), `cargo test` (Rust data layer
  and safety tests), and local mock creator-page E2E tests that validate the upload and fill paths
  without a real account.

---

## 4. Commands

```bash
# 0. First-time setup
rustup default stable
pnpm install

# 1. Type check and lint
pnpm typecheck
pnpm lint

# 2. Unit tests + sidecar mock creator-page E2E tests (includes the never-publish assertions)
pnpm test
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml

# 3. Build checks (sidecar + frontend + Tauri debug bundle)
pnpm --filter @melot/sidecar build
pnpm --filter @melot/desktop build
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml

# 4. Local development
pnpm dev
```

---

## 5. Project structure

```text
melot/
├── package.json                 # pnpm workspace root and shared scripts
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── spec/
│   ├── capability-map.md
│   └── SPEC-v1.md
├── packages/
│   ├── shared/                  # Zod schemas, PlatformId, Draft, RPC protocol definitions
│   │   ├── src/
│   │   └── tests/
│   └── sidecar/                 # Playwright sidecar service and platform adapters
│       ├── src/
│       │   ├── server.ts        # 127.0.0.1 ephemeral port + Bearer token auth + lifecycle
│       │   ├── browser-pool.ts  # Per-group userDataDir isolation and persistent contexts
│       │   ├── adapters/
│       │   │   ├── base.ts      # PlatformAdapter interface and publish-ban guard
│       │   │   ├── xiaohongshu.ts
│       │   │   └── douyin.ts
│       │   └── index.ts
│       └── tests/
│           ├── fixtures/        # Local mock Xiaohongshu/Douyin publish pages for deterministic E2E
│           └── adapters.e2e.test.ts
└── apps/
    └── desktop/
        ├── src/                 # React workbench frontend
        │   ├── components/      # Account-group cards, media ordering, copy editor, dispatch bar
        │   ├── stores/
        │   └── lib/tauri.ts     # Typed Tauri invoke wrappers
        └── src-tauri/           # Tauri v2 Rust project
            ├── Cargo.toml
            └── src/
                ├── main.rs
                ├── db.rs        # SQLite schema & CRUD (account_groups, drafts, jobs)
                ├── sidecar.rs   # Child process launch, token injection, exit cleanup
                └── commands.rs  # Tauri IPC commands
```

---

## 6. Data model and interfaces

### Core SQLite structures

1. **`account_groups`**: `id`, `name`, `enabled_platforms` (JSON: `["xiaohongshu","douyin"]`),
   `profile_dir` (isolated directory), `created_at`, `updated_at`
2. **`drafts`**: `id`, `group_id`, `content_type` (`image_text` | `video`), `media_files` (ordered
   local absolute paths), `cover_path`, `common_title`, `common_body`, `common_tags` (string array),
   `platform_overrides` (JSON map overriding title/body/tags/cover per platform), `updated_at`
3. **`dispatch_runs`**: `id`, `draft_id`, `group_id`, `platform`, `status` (`pending` |
   `launching` | `needs_login` | `needs_captcha` | `filling` | `ready_for_manual_publish` |
   `failed`), `message`, `updated_at`

### Sidecar loopback protocol (`127.0.0.1:<ephemeral_port>`)

- **Auth**: every request must carry `Authorization: Bearer <token>`. The Tauri app injects the
  token through an environment variable when it launches the sidecar, so other local web pages
  cannot call the sidecar.
- **Endpoints**:
  - `GET /health`
  - `POST /accounts/login`: open the creator login page for the given account group and platform in
    a visible Chrome window, then detect login completion and return.
  - `POST /accounts/check-status`: check whether the given group/platform is logged in.
  - `POST /dispatch/prepare`: open the platform publish page → upload media → fill title, body,
    hashtags and cover → stop on the publish review page and return `ready_for_manual_publish`. On
    missing login, CAPTCHA or selector drift it returns an explicit status with human-takeover
    instructions and leaves the window open.

---

## 7. Code style and testing strategy

### Code style

- TypeScript runs with `strict: true` and `noUncheckedIndexedAccess: true`. Every cross-process
  boundary (Tauri IPC, sidecar HTTP) is validated with the Zod schemas in `packages/shared`.
- Platform selectors live in a `SELECTORS` candidate array at the top of each adapter (tried in
  order for graceful degradation). They must not be scattered through business logic, so a
  platform redesign can be patched quickly.
- Rust uses a single `thiserror` error enum; IPC handlers must not call `unwrap()` on user input.

### Testing strategy

1. **Shared and Rust DB unit tests**: account-group CRUD, profile path traversal rejection, and
   per-platform draft field merging (shared copy + platform override).
2. **Sidecar security tests**: requests without a valid Bearer token must return `401`; different
   account groups must map to separate `userDataDir` values.
3. **Adapter deterministic E2E tests**: Playwright opens local fixture HTML that mimics the
   Xiaohongshu and Douyin image-text and video publish pages (file inputs, title/body/hashtag
   editors, Publish button) and verifies:
   - multiple images upload in drag order, videos upload correctly;
   - shared copy and platform overrides are filled correctly;
   - **Publish button click count is exactly `0`** (hard regression rule).
4. **Manual smoke checklist**: with a real logged-in Chrome session, publish one image-text and one
   video post per platform, confirming the flow stops at the final review screen.

---

## 8. Boundaries (development guardrails)

- **Always**
  - Keep the browser window open after automation and tell the user to check the account, cover,
    hashtags and required disclosures, then publish manually on each platform.
  - Reap the sidecar child process on exit, while leaving the review window open when configured to
    do so (or clearly telling the user).
- **Never**
  - **Never click or simulate Enter on a platform's Publish button anywhere in the code.**
  - **Never bypass a CAPTCHA, slider or anti-bot check** — pause and ask the user to complete it in
    the visible browser window.
  - **Never upload cookies, browser profiles or local drafts to any external server.**
  - Never commit `.env` files, user profile directories or hardcoded test account data.

---

## 9. V1 success criteria

1. **Groups and isolation**: create two or more account groups, enable Xiaohongshu/Douyin per group,
   log in through separate Chrome windows; sessions persist independently after restart.
2. **Media and copy**: import multiple images (reorderable by drag) or one video; shared title/body/
   tags sync to selected platforms, and per-platform edits do not overwrite each other.
3. **Autofill plus manual publish**: clicking "Prepare to publish" opens the platform creator page,
   uploads media and fills copy, then stops at the review screen for both platforms and both content
   types. Code and tests guarantee Publish is never clicked.
4. **Engineering quality**: `pnpm typecheck`, `pnpm lint`, `pnpm test`, `cargo test` and
   `cargo check` all pass with 0 errors.

---

## 10. Out of scope (deferred to V2)

- **Additional platforms**: WeChat Channels, Kuaishou, Bilibili (reuse the `PlatformAdapter`
  interface).
- **Commercial packaging**: macOS DMG signing/notarisation, Windows installer, license keys or
  subscription entitlement, revenue-share systems.
- **Advanced operations**: scheduled-publish reminders, multi-account batch queues, AI rewriting of
  copy per platform style, historical publish statistics.
