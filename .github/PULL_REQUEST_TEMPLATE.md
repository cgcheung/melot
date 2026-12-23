## What changed

<!-- One or two sentences. Link the issue if there is one. -->

## How it was tested

<!-- Commands run and their outcomes. Paste real output, do not claim untested results. -->

- [ ] `pnpm typecheck`
- [ ] `pnpm lint`
- [ ] `pnpm test`
- [ ] `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`

## Publish guard declaration

Every PR must state its relationship to the publish guard:

- [ ] This PR does **not** touch the publish guard, selectors that resolve to Publish buttons, or
      the publish-click-zero assertions.
- [ ] This PR touches that area and **does not relax it** — the `FORBIDDEN_ACTION` guard and the
      zero-publish-click assertions still hold (explain below).

<!-- Explain any change near adapters/base.ts or the E2E publish assertions. -->

## Checklist

- [ ] No secrets, cookies, profiles, databases or real account data in the diff.
- [ ] Tests added or updated for behaviour changes.
- [ ] Docs updated if user-facing behaviour changed.
