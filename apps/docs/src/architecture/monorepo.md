# Monorepo Layout

memrynote is one repository with two workspaces. The pnpm and Turborepo workspace holds the TypeScript apps under `apps/` and the shared TypeScript packages under `packages/`. The Cargo workspace in `crates/Cargo.toml` holds the Rust crates under `crates/` and the desktop app's Rust side. Contracts and the protocol chapters in `docs/protocol/` stay the source of truth between them.

## Apps

| Path                    | Purpose                                                                     | Stack                                          |
| ----------------------- | --------------------------------------------------------------------------- | ---------------------------------------------- |
| `apps/desktop-tauri`    | The desktop app: the renderer, the Rust shell in `src-tauri`, and its `e2e` | Tauri v2, React 19, Vite, BlockNote, Yjs; Rust |
| `apps/ios`              | The iOS app, a SwiftUI shell over `crates/memry-core`                       | SwiftUI, UniFFI bindings                       |
| `apps/sync-server`      | Cloudflare Workers sync API                                                 | Workers + Hono, D1, R2                         |
| `apps/extension`        | Browser extension that captures pages into the desktop app                  | WXT, TypeScript                                |
| `apps/docs`             | This documentation site                                                     | VitePress                                      |
| `apps/landing`          | The marketing site                                                          | Vite                                           |
| `apps/marketing-emails` | Marketing email templates                                                   | React Email                                    |

## Rust Workspace

`crates/Cargo.toml` lists the members. `rust-toolchain.toml` at the repo root pins the Rust version that CI uses.

| Crate                                          | Purpose                                                                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `crates/memry-core`                            | The shared core of desktop and iOS: storage, sync, crypto, CRDT and domain rules. iOS reaches it through UniFFI. |
| `crates/memry-desktop`                         | The desktop services the Tauri commands call. It never depends on Tauri, so its tests run without a window.      |
| `apps/desktop-tauri/src-tauri` (`memry-tauri`) | The Tauri shell: commands, events, windows, menus, tray and the registry of what the renderer may call.          |
| `crates/memry-ml`                              | In-process embeddings: EmbeddingGemma on ONNX Runtime.                                                           |
| `crates/memry-ml-worker`                       | The out-of-process worker (pdfium, Tesseract, ONNX Runtime, whisper.cpp) and its supervisor.                     |
| `crates/memry-media`                           | Bounded decoding of untrusted vault images, pure Rust.                                                           |
| `crates/memrynote-cli`                         | The `memrynote` command line on the desktop services.                                                            |
| `crates/memry-cli`                             | `memry`, a headless client of the core used by the quickstart checks.                                            |
| `crates/memry-test-kit`                        | Shared test helpers for untrusted-input handling and CRDT documents. A dev-dependency only.                      |
| `crates/uniffi-bindgen-swift`                  | Generates the Swift bindings of `memry-core`.                                                                    |
| `crates/xtask`                                 | Developer tasks: `cargo xtask seed`, `cargo xtask sandbox` and `cargo xtask measure-memory`.                     |

## Packages

| Path                         | Purpose                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `packages/contracts`         | Zod-typed HTTP API contracts between clients and the sync server, and the protocol test vectors. |
| `packages/shared`            | Tiny set of shared utilities. Kept intentionally small to avoid coupling.                        |
| `packages/editor-schema`     | The BlockNote schema the editor builds from.                                                     |
| `packages/domain-tasks`      | UI-agnostic task logic used by the renderer.                                                     |
| `packages/i18n`              | Translated strings of the desktop app, one JSON file per namespace and locale.                   |
| `packages/article-extract`   | Article extraction (Defuddle) for the extension and, bundled, for iOS.                           |
| `packages/typescript-config` | Shared `tsconfig` bases.                                                                         |
| `packages/swift`             | The `MemryCore` Swift package through which the iOS app reaches `memry-core`.                    |

<!-- legacy:start -->

These paths served the earlier Electron desktop app and are removed in the cutover.

`apps/desktop` (the Electron app), `apps/cli` (replaced by `crates/memrynote-cli`), and the packages `app-core`, `rpc`, `storage-data`, `storage-vault`, `sync-client`, `sync-core`, `domain-notes`, `domain-inbox`, `importers` and `db-schema`. Their Rust counterparts live in `crates/memry-core` and `crates/memry-desktop`.
<!-- legacy:end -->

## Shared Assets

Reusable brand files live in `assets/brand/memry`: the logo, the color and white icons, and the social profile images under `assets/brand/memry/social/` with their dark variants. Landing and social surfaces reuse these files instead of keeping app-local copies. The desktop app icons are committed under `apps/desktop-tauri/src-tauri/icons/`, and the `bundle.icon` list in `src-tauri/tauri.conf.json` names them.

## Tooling

- **Package manager**: pnpm 11 (workspace-aware; the `packageManager` field of the root `package.json` pins it)
- **Task runner**: Turborepo for orchestration and caching of the TypeScript packages
- **Node**: pinned via `.nvmrc` (24.x)
- **Rust**: pinned via the root `rust-toolchain.toml`; Cargo builds every crate into `crates/target`
- **TypeScript**: strict mode across every package

## Cross-Cutting Scripts

```bash
# Dev
pnpm dev:tauri          # desktop app against the local sync server
pnpm staging:tauri      # desktop app against the staging sync server
pnpm dev:sync-server    # Cloudflare Worker dev
pnpm build:tauri        # debug build of the desktop app, no installer
pnpm sandbox --vault=<empty dir>  # build a populated showcase vault (cargo xtask)
pnpm seed               # seed a demo vault (cargo xtask)

# Deploy
pnpm run deploy:sync:staging     # deploy staging sync worker
pnpm run deploy:sync:production  # deploy production sync worker

# Verify
pnpm lint               # oxlint, type-aware, with the lint ratchet
pnpm typecheck          # TypeScript 7 via oxlint --type-check
pnpm format:check       # oxfmt
pnpm ipc:check          # the generated bindings match the Rust commands
pnpm ipc:generate       # regenerate the bindings from the Rust commands
pnpm --filter @memry/desktop-tauri test       # renderer Vitest
pnpm --filter @memry/desktop-tauri test:e2e   # WebdriverIO end-to-end specs

# Rust (from crates/)
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test -p memry-core
```

[Testing](/contribute/testing) lists the test suites and their commands.

The desktop app has no migration tool to run by hand. Its databases (`<vault>/.memry/core/data.db` and `<vault>/.memry/core/index.db`) are migrated by `crates/memry-core` when a vault opens, from hand-written SQL files; [Local Storage](/architecture/local-storage) describes them.

The `apps/sync-server` Cloudflare D1 database is separate: its schema lives in `apps/sync-server/migrations/` as wrangler D1 migrations. The staging and production deploy workflows run `wrangler d1 migrations apply` **before** `wrangler deploy`, so schema changes ship with the code that depends on them. Add a new `NNNN_*.sql` migration for any schema change and never edit an applied one; `pnpm sync:init-db` applies them locally.

## Runtime Environments

A desktop build has one environment, `MEMRY_ENV`, compiled in by `apps/desktop-tauri/src-tauri/build.rs` from the process environment, then `.env.<MEMRY_ENV>` (`crates/memry-desktop-kernel/src/config.rs`):

- `development` is the local desktop app talking to the local Wrangler sync server at `http://localhost:8787`.
- `staging` is the desktop staging command talking to Cloudflare staging at `https://sync-staging.memrynote.com`.
- `production` is the release build and talks to `https://sync.memrynote.com`. A build with no environment is a production build.

A development or staging build may be pointed elsewhere at launch with `MEMRY_ENV`, `SYNC_SERVER_URL` or `TELEMETRY_ENDPOINT`. A production build ignores them, so a released app cannot be pointed at another server by its environment. A release build also fails when its sync URL is not the production one (`scripts/release/assert-production-config.mjs`).

## Why Turborepo

Most actions can be cached and parallelized:

- `lint`, `typecheck`, `test` per package
- Builds can fan out
- The cache is keyed on inputs, so unchanged packages are skipped

## Why pnpm

- Strict module resolution (no phantom dependencies)
- Workspace protocol (`workspace:*`) makes cross-package imports explicit
- Faster CI installs vs npm/yarn

## Boundaries

- The renderer reaches the Rust side only through its services and the generated bindings (`apps/desktop-tauri/src/generated/bindings.ts`); [IPC Boundary](/architecture/ipc) describes them. It has no Node access and opens no database or file itself.
- `crates/memry-desktop` and `crates/memry-core` never depend on Tauri. Only `apps/desktop-tauri/src-tauri` does.
- The desktop app and iOS share behavior through `crates/memry-core`. TypeScript and Rust code agree through `docs/protocol/` and the vectors in `packages/contracts/test-vectors/`.
- `apps/sync-server` shares only types with the clients, through `packages/contracts`, never code.
