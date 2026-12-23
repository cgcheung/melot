# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 0.1.x   | ✅        |

## Security model

Melot is designed to run entirely on the user's machine:

- **Local only.** No cloud service. Cookies, browser profiles, drafts and media never leave the
  device. Credentials are never stored — the user logs in manually in the visible browser window.
- **Loopback sidecar.** The Playwright sidecar binds to `127.0.0.1` on an ephemeral port and
  requires a one-time Bearer token that the desktop app injects through the environment at launch.
  Requests without a valid token get `401`.
- **Profile isolation.** Each account group gets its own `userDataDir` per platform. Profile paths
  are validated to prevent directory traversal, so one group cannot read another group's session.
- **Publish guard.** A code-level `FORBIDDEN_ACTION` guard rejects selectors that resolve to a
  platform's Publish or scheduled-publish submit button. The E2E suite asserts the Publish button
  click count is `0`. CAPTCHAs and risk-control pages pause the run for human handling.
- **No secret storage.** Melot does not store platform passwords, API keys or session cookies
  outside the browser profile directories.

## Reporting a vulnerability

Please report security issues privately — do not open a public issue.

- Preferred: use GitHub's private vulnerability reporting on this repository (Security → Report a
  vulnerability / GitHub Security Advisory).
- Alternative: email cgcheung0@gmail.com.

Include the affected version, a description of the issue, reproduction steps and the impact you
expect. We aim to acknowledge reports within a few days and will coordinate a fix and disclosure
timeline with you.

Please do not run tests against other people's accounts, and do not include real cookies, session
tokens or personal data in a report.
