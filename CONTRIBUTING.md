# Contributing to Melot

Thanks for taking a look. This document covers everything you need to build, test and open a pull
request.

## Development setup

Requirements: macOS, Node >= 22, pnpm 10.x (`pnpm@10.33.0`), Rust stable, Google Chrome installed.

```bash
git clone https://github.com/cgcheung/melot.git
cd melot
pnpm install
rustup default stable
pnpm --filter @melot/desktop build   # cargo needs apps/desktop/dist to exist
pnpm --filter @melot/desktop prepare:sidecar   # stages resources/sidecar needed by the Tauri build
```

## Branches and commits

- Branch from `main`; keep branches focused on one change.
- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`,
  `test:`, `refactor:`, `chore:`, `ci:`. Example: `fix(sidecar): retry topic suggestion once`.
- Keep the subject line short and imperative; put the why in the body.
- Do not mix formatting-only commits with behaviour changes.

## Running the checks

Run these before opening a PR:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm --filter @melot/desktop build
pnpm --filter @melot/desktop prepare:sidecar   # stage resources/sidecar (required by Tauri build)
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

The mock creator-page E2E tests in `packages/sidecar/tests/adapters.e2e.test.ts` are deterministic
and do not need real platform accounts.

## Pull requests

1. Open an issue first for anything larger than a small fix, so the approach can be agreed on.
2. Fill in the pull request template: what changed, how you verified it, and an explicit statement
   about the publish guard.
3. Make sure CI is green. Reviewers look for tests alongside behaviour changes.
4. Squash-merge with a conventional-commit title.

## Safety rules that do not bend

These are the whole point of the project. A PR that relaxes any of them will not be merged:

- **Never auto-click or auto-submit a platform's Publish button.** The `FORBIDDEN_ACTION` guard in
  `packages/sidecar/src/adapters/base.ts` must stay, and the publish-click-count assertions in the
  E2E tests must not be weakened or skipped.
- **Never bypass CAPTCHAs, sliders or anti-bot checks.** Pause and hand control to the user in the
  visible browser window.
- **Never upload cookies, browser profiles or drafts to an external server.** Sidecar stays on
  loopback with the one-time Bearer token.
- **Never commit secrets, `.env` files, browser profiles, SQLite databases or real account data.**
  Test fixtures must stay synthetic.
- **Keep account-group profiles isolated.** One `userDataDir` per (group, platform).

## Reporting bugs and feature requests

Use the issue templates. For security issues, follow [SECURITY.md](./SECURITY.md) instead of opening
a public issue.

## Code of conduct

By participating you agree to the [Code of Conduct](./CODE_OF_CONDUCT.md).

## License

Contributions are licensed under the Apache License 2.0. See [LICENSE](./LICENSE).
