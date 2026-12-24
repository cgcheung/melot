# Melot

[English](./README.en.md) | [简体中文](./README.md)

Melot is a local, private desktop app that fills in your Xiaohongshu and Douyin creator pages for
you — then hands the keyboard back so **you** press Publish.

> ⚠️ **Read this — account-ban risk.** Melot fills the creator publish page via browser automation
> (CDP). **Even though it never clicks Publish and you press it yourself, Xiaohongshu / Douyin /
> WeChat Channels and similar platforms still treat automated filling/operation as AI-hosted or
> non-human activity, which can lead to reach limits, feature bans, or a full account ban** (real
> cases exist). "Stopping before Publish" prevents accidental posting — it does **not** hide the
> automation from platform detection. Most platforms prohibit automation through unofficial
> interfaces; the only compliant automation is a platform's own scheduled publishing or an
> officially authorized open-platform API tool. To stay safe, use an offline draft + manual
> copy-and-paste publishing flow instead of auto-filling the live publish page. See "Safety first"
> and the Disclaimer below.

![Melot workbench](./docs/screenshots/workbench.webp)

## Features

- **Multi-platform dispatch** — Xiaohongshu and Douyin, image-text and video.
- **Account-group isolation** — separate local browser profile per group, login state persisted
  per group, no cross-contamination.
- **Draft management** — local SQLite drafts, media ordering, cover selection, per-platform
  overrides for title, body, hashtags and cover.
- **Visible browser pre-flight** — the automation runs in a real Chrome window you can watch and
  take over.
- **Scheduled-publish preparation** — fills content and sets the schedule controls, then stops on
  the confirmation page for you to submit.
- **Strict publish guard** — selector allow-listing and forbidden-action checks at every click.

## Install

### Download

Prebuilt macOS builds (Apple Silicon / arm64) are on the [GitHub Releases](https://github.com/cgcheung/melot/releases/latest)
page. Download `Melot_0.1.0_aarch64.dmg`; Google Chrome must be installed locally. The app is
unsigned — if Gatekeeper blocks it on first launch, right-click → Open.

### Build from source

Requirements: macOS, Node >= 22, pnpm 10.x, Rust stable, and Google Chrome installed.

```bash
git clone https://github.com/cgcheung/melot.git
cd melot
pnpm install
rustup default stable

pnpm --filter @melot/desktop build   # frontend build; needed by Rust build script
pnpm build:app                       # Tauri bundle (macOS .app / .dmg)
```

For development:

```bash
pnpm dev    # Vite dev server
pnpm --filter @melot/desktop tauri dev   # full desktop shell
```

## Usage

1. Create an account group and enable the platforms you publish to.
2. Open the login window for each platform and sign in manually (QR code or password). The session
   is stored in that group's local profile.
3. Create a draft: import images or a video, add title/body/hashtags and a cover, and adjust any
   per-platform overrides.
4. Click "Prepare to publish". Melot opens the creator page, uploads and fills the content, then
   stops on the review screen. Check everything and press Publish yourself.

## Safety first

Melot is built around one hard rule: **it never publishes for you.**

- **Never clicks Publish.** A code-level `FORBIDDEN_ACTION` guard rejects any selector that resolves
  to a platform's Publish or scheduled-publish submit button, and the E2E suite asserts a Publish
  click count of exactly `0`.
- **Stops at the review screen.** Automation uploads media and fills copy, then stops on the final
  confirmation page. You check the account, cover, hashtags and required disclosures, and publish
  yourself.
- **No CAPTCHA or anti-bot bypass.** When a CAPTCHA, slider or risk-control page appears, Melot
  pauses with a `needs_captcha` status and waits for you to solve it in the visible browser window.
- **Local profiles, strictly isolated.** Each account group gets its own Chrome profile directory on
  your machine. Cookies and session storage never leave the device, and groups never share a session.
- **Loopback only, token-gated.** The automation sidecar binds to `127.0.0.1` on an ephemeral port
  and requires a one-time Bearer token injected by the desktop app, so other local pages cannot
  drive it.

## Development

```bash
pnpm typecheck      # strict TypeScript across all packages
pnpm lint           # ESLint
pnpm test           # Vitest unit tests + sidecar mock-creator E2E (includes publish-click assertions)
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
pnpm --filter @melot/sidecar build
pnpm --filter @melot/desktop build
pnpm dev            # Vite dev server
pnpm build:app      # Tauri bundle
```

> Rust's `tauri::generate_context!` needs `apps/desktop/dist` to exist and the Tauri build looks for
> `apps/desktop/src-tauri/resources/sidecar`. On a fresh clone, run
> `pnpm --filter @melot/desktop build` and `pnpm --filter @melot/desktop prepare:sidecar` before any
> cargo command.

## Architecture

Three workspace packages:

- `apps/desktop` — Tauri v2 shell (Rust: SQLite via `rusqlite`, IPC commands, sidecar supervision)
  and the React 19 + Vite + Tailwind v4 UI.
- `packages/sidecar` — Node.js Playwright service that drives Chrome through persistent contexts,
  with one adapter per platform and the publish guard in `adapters/base.ts`.
- `packages/shared` — Zod schemas, path-safety helpers, schedule/music helpers and the RPC types
  shared by both sides.

Desktop and sidecar talk over loopback HTTP on an ephemeral `127.0.0.1` port with a one-time Bearer
token; the token is passed through the environment at sidecar launch.

## Tech stack

Tauri v2 · Rust · rusqlite · React 19 · TypeScript (strict) · Vite · Tailwind CSS v4 · Zustand ·
Playwright (`playwright-core`) · Zod · Vitest · pnpm workspaces

## FAQ & troubleshooting

**Why doesn't Melot just publish for me?**
That is the core design choice, not a missing feature. Automating the final Publish click on third-party
platforms risks account restrictions and removes your chance to review the account, cover, hashtags and
required disclosures. Melot deliberately stops on the review screen so a human always makes the final call.

**How do I reduce the risk of a ban?**
First, be clear: **"stopping before Publish / never auto-clicking Publish" does not mean the platform
can't detect the automation.** Platforms judge "using technical means for non-human creation/operation";
CDP auto-filling the publish page can itself count as AI-hosting, even if you press Publish by hand. To
stay safe: ① use Melot as an **offline draft / media manager** and paste + publish manually in the
platform's official app/web; ② keep content genuinely original (real photos, your own designs, real
experience) — no scraping, no bulk AI generation; ③ do all comments/DMs/group chat by hand, never
scripted bulk interaction; ④ keep a natural posting cadence, sign in on a real device with a single
account, no multi-instance/群控. The only compliant automation is a platform's own scheduled publishing
or an officially authorized open-platform API tool.

**A CAPTCHA / slider / risk-control page appeared.**
Melot pauses and reports `needs_captcha`. Solve it yourself in the visible Chrome window; the run resumes
once the page is clear. Melot never attempts to bypass anti-bot checks.

**Where is my data stored?**
Everything stays on your machine: drafts in a local SQLite database, and each account group's login state
in its own isolated Chrome profile under the app data directory. Nothing is uploaded to any Melot server
(there is none). Deleting an account group removes its profile directory.

**My login expired / the creator page asks me to sign in again.**
Open the group's login window and sign in again; the refreshed session is saved to that group's profile.

**`cargo` / `tauri` fails on a fresh clone.**
Run `pnpm --filter @melot/desktop build` and `pnpm --filter @melot/desktop prepare:sidecar` first. The Rust
build script needs `apps/desktop/dist`, and the bundle needs the staged `resources/sidecar` runtime.

**The sidecar cannot launch Chrome.**
Install Google Chrome (the automation drives your installed Chrome via `playwright-core`). Make sure no
other process is holding the group's profile directory.

## Roadmap

- Prebuilt macOS releases and signed / notarized bundles.
- Real desktop screenshots and a short usage walkthrough.
- More platforms and content types beyond Xiaohongshu / Douyin image-text and video.
- Cross-platform desktop builds (Windows / Linux) on top of Tauri.

## License

[Apache-2.0](./LICENSE) © 2026 cgcheung.

## Disclaimer

Melot is an independent project and is not affiliated with, endorsed by, or sponsored by Xiaohongshu
or Douyin. You are responsible for complying with each platform's terms of service and with the laws
that apply to you. Automation behaviour on third-party platforms can change without notice, and the
authors accept no liability for account restrictions or other consequences of use.
