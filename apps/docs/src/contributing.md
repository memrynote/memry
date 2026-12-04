---
description: How to set up a local memrynote development environment and contribute changes.
---

# Contributing

Thanks for helping build memrynote. Keep changes small, focused, and easy to review.

## Setup

```bash
git clone https://github.com/memrynote/memry.git
cd memry
nvm use
pnpm install
pnpm dev:tauri
```

`pnpm dev:tauri` starts the desktop app. It needs the Rust toolchain and the platform libraries listed in [Desktop app prerequisites](/contribute/desktop-tauri#prerequisites).

## Pick Work

- Check [open issues](https://github.com/memrynote/memry/issues)
- Comment before starting larger work
- Open an issue first when behavior or product direction is unclear

## Branch & Commit

Create a branch from `main`:

```bash
git checkout -b feat/your-feature main
```

Commit with Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`, `test:`, `ci:`, `perf:`).

## Code Style

- TypeScript strict mode
- Small, direct changes
- Tests for new behavior and regressions
- Renderer ↔ Rust goes through the generated `commands.*` functions in `apps/desktop-tauri/src/generated/bindings.ts`. Regenerate the file with `pnpm ipc:generate`; never edit it by hand ([Add a command](/contribute/desktop-tauri#add-a-command))
- User-facing renderer errors via `extractErrorMessage(err, fallback)` from `@/lib/ipc-error`
- Logging via `createLogger('Scope')` from `@/lib/logger`, which also forwards each record to the Rust `log_write` command and so to `main.log` — never `console.*`

## Pre-PR Checks

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @memry/desktop-tauri test
pnpm ipc:check     # if you touched a command or the IPC bindings
```

If you touched Rust, also run from `crates/`:

```bash
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
```

## Deeper Reading

- [Repo Workflow](/contribute/workflow)
- [Testing](/contribute/testing)
- [Common Gotchas](/contribute/gotchas)

## Security Issues

Do not open public issues for vulnerabilities. Follow the [security policy](https://github.com/memrynote/memry/blob/main/SECURITY.md) and report privately.
