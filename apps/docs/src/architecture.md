---
description: How memrynote's Tauri desktop app, the Rust core, the Cloudflare Workers sync server, and the shared packages fit together in the monorepo.
---

# Architecture

memrynote is a pnpm + Turborepo monorepo with a Cloudflare Workers sync server, shared TypeScript packages, and a Rust workspace in `crates/`. The desktop app is `apps/desktop-tauri`, a Tauri v2 app that runs the Rust core the iPhone app also runs. [Desktop Runtime](/architecture/desktop-runtime) describes its processes, IPC, storage, and sync, and [Monorepo Layout](/architecture/monorepo) describes every app, crate and package.

## Top-Level Map

| Path                          | Purpose                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------- |
| `apps/desktop-tauri`          | The desktop app: the React 19 renderer, the Rust shell in `src-tauri`, `e2e`. |
| `apps/ios`                    | The iOS app, a SwiftUI shell over `crates/memry-core`.                        |
| `apps/sync-server`            | Cloudflare Workers + Hono. D1 + R2.                                           |
| `apps/extension`              | Browser extension that captures pages into the desktop app.                   |
| `apps/docs`                   | This documentation site (VitePress).                                          |
| `crates/memry-core`           | Rust core: domain, storage, CRDT, crypto, sync.                               |
| `crates/memry-desktop`        | Desktop services over the core. No Tauri dependency.                          |
| `crates/memry-ml`             | In-process embeddings on ONNX Runtime.                                        |
| `crates/memry-ml-worker`      | Out-of-process worker: pdfium, Tesseract, ONNX Runtime, whisper.cpp.          |
| `crates/memry-media`          | Bounded decoding of untrusted vault images.                                   |
| `crates/memrynote-cli`        | The `memrynote` command line on the desktop services.                         |
| `crates/memry-cli`            | `memry`, a headless client of the core used by the quickstart checks.         |
| `crates/memry-test-kit`       | Shared test helpers. A dev-dependency only.                                   |
| `crates/uniffi-bindgen-swift` | Generates the Swift bindings of `memry-core`.                                 |
| `crates/xtask`                | Developer tasks (`cargo xtask seed`, `sandbox`, `measure-memory`).            |
| `packages/contracts`          | API contracts (Zod) and the protocol test vectors.                            |
| `packages/shared`             | Shared utilities.                                                             |
| `packages/editor-schema`      | The BlockNote schema the editor builds from.                                  |
| `packages/domain-tasks`       | UI-agnostic task logic used by the renderer.                                  |
| `packages/i18n`               | Translated strings, one JSON file per namespace and locale.                   |
| `packages/article-extract`    | Article extraction for the extension and, bundled, for iOS.                   |
| `packages/typescript-config`  | Shared `tsconfig` bases.                                                      |
| `packages/swift`              | The `MemryCore` Swift package through which iOS reaches `memry-core`.         |

`crates/Cargo.toml` lists the Rust workspace: the crates above and `apps/desktop-tauri/src-tauri` (`memry-tauri`).

<!-- legacy:start -->

These paths served the earlier Electron desktop app and are removed in the cutover.

`apps/desktop` (the Electron app), `apps/cli` (replaced by `crates/memrynote-cli`), and the packages `app-core`, `rpc`, `storage-data`, `storage-vault`, `sync-client`, `sync-core`, `domain-notes`, `domain-inbox`, `importers` and `db-schema`. Their Rust counterparts live in `crates/memry-core` and `crates/memry-desktop`.
<!-- legacy:end -->

## Renderer Page Loading

Every page in the tab content switch is loaded through `React.lazy`, so no page's
dependency tree lands in the entry chunk. The editor stack (`@blocknote`, ProseMirror,
Yjs) reaches the renderer only through pages that mount an editor, which means it is
fetched when the user first opens a note or the Inbox rather than parsed on every
launch.

The trade is deliberate. Keeping those modules out of the entry chunk removes parse
work from the launch path and moves it onto the first navigation that needs it, off
local disk. A page added to that switch with a static import silently returns the
whole tree to the entry chunk, so new pages follow the same lazy shape as their
siblings.

## Renderer Chunking

The renderer build (`apps/desktop-tauri/vite.config.ts`) sets no `manualChunks`. The
renderer is ESM over a large graph whose lazy boundaries rollup already derives from the
`import()` calls in the page switch.

The entry itself holds only the boot path: i18n, the startup locale, and a hash check that
imports `main-window-root` (auth and sync providers plus `App`), `quick-capture-root`,
`sticky-root` (the sticky) or `sticky-tab-root` (the sticky's edge tab). The main window
therefore never loads Quick Capture or the sticky, and those windows never load `App`. Shell surfaces that are closed on first paint (settings,
onboarding, the keyboard shortcuts dialog, the search and commands palettes) sit behind
`lazy()`; both palettes are mounted closed once the window is idle, so the first Cmd+K or
Cmd+P opens an already loaded palette. Keep new closed-by-default shell surfaces on the same pattern.

Excalidraw's font-subset worker is built as its own Vite worker entry by
`apps/desktop-tauri/scripts/excalidraw-subset-worker-plugin.ts` (production builds only). As a plain
lazy chunk, rollup hoisted shared modules into the renderer entry and made the worker import it,
so the worker crashed on the entry's top-level `window` read. The plugin fails the build when the
worker chunk statically imports any other chunk.

Before the page split, exactly one chunk was reachable from the entry without an `import()`, a
single file of roughly 4.5 to 4.9 MB. `manualChunks`
cannot shrink the startup path, because it moves modules between chunks rather than off the startup
path, and V8 compiles function bodies lazily either way.

It can grow it. `manualChunks` assigns a module to its named chunk whether or not the
module was reachable only through `import()`, so one eagerly imported module in a bucket
drags the whole bucket onto the startup path. A vendor split over react, Radix, motion,
and the rest of `node_modules` was measured at 5 eager chunks totalling 45,050,500 bytes,
against 4,789,586 at the time. It pulled Shiki's grammars, Excalidraw, Mermaid, and hls.js into
launch. The narrowest rule that could help, react and react-dom and scheduler alone,
leaves the eager total byte-identical and only spreads it over two files.

Reducing launch parse work therefore means cutting a lazy boundary so bytes stop being
reachable from the entry, the shape used for pages above and for icons below.

## Icon Loading

`@hugeicons/core-free-icons` ships ~5,000 glyphs in one module. The icon picker lets a
user choose any of them and persists the chosen key, so the set of keys the app must be
able to resolve is the whole package, not a curated list.

The ~280 glyphs the UI references eagerly are re-exported from
`renderer/src/lib/icons/hugeicons-subset.ts`, which is generated by
`apps/desktop-tauri/scripts/generate-hugeicon-subset.mjs` and imports each glyph from its own
module file. Nothing imports the package barrel statically, so the barrel stays a
dynamic-only dependency and is fetched on demand for keys outside that subset.

Adding an icon to `icon-map.ts` means rerunning the generator; `--check` mode guards it
in the test suite. A static import of the package barrel anywhere in the renderer
silently pulls all ~5,000 glyphs back into the entry chunk.

A note exported to PDF or HTML with a library icon draws that icon in Rust
(`memry_desktop::export::library_icon`). It reads every glyph from
`crates/memry-desktop/resources/export-icons.json.gz`, which
`apps/desktop-tauri/scripts/generate-export-icons.mjs` writes from the package;
`pnpm --filter @memry/desktop-tauri check:export-icons` fails when the table is stale.

## Startup Bootstrap

Theme, color theme, accent color, zoom factor, platform and locale are resolved in Rust before
any renderer script evaluates. `startup_state` (`apps/desktop-tauri/src-tauri/src/shell/services.rs`)
computes them from the open vault's settings, or the config cache when no vault is open, and the
live locale. Every app window gets them through an initialization script that publishes a frozen
`window.__MEMRY_STARTUP__` (`apps/desktop-tauri/src-tauri/src/startup.rs`). `main.tsx` calls
`applyStartupState()` before first paint, so the first frame already has the right theme, zoom,
locale and text direction.

The renderer must not re-apply any of them. Setting the theme class, the zoom factor or
`<html dir>` a second time after the entry chunk has parsed is the visible flash this
arrangement exists to prevent. The renderer's job is to consume the resolved value:
`main.tsx` builds its i18n instance from `getStartupLocale()` at module scope, so the
locale namespace chunks start loading with no `await` in front of them.

Every locale change emits the locale-changed event, which each window applies to its i18n
instance and document. The next window or launch reads the new locale from Rust, so a language
switch from settings, onboarding, or a peer device needs no renderer cache.

## Trust Boundary

The user's device is trusted. The server is not. Everything that leaves the device is encrypted; the server stores ciphertext and serves it back.

## Local Storage

Two SQLite databases per vault, opened by the Rust core: `<vault>/.memry/core/data.db` and `<vault>/.memry/core/index.db`.

- **Data DB** — notes, journals, tasks, projects, inbox, templates, settings.
- **Index DB** — full-text search, link graph, embedding vectors.

→ [Local Storage (Dual SQLite)](/architecture/local-storage)

## Sync

- **D1**: encrypted sync item metadata (vector clocks, blob keys, hashes).
- **R2**: encrypted payload blobs (avoids the 1 MB D1 row limit).
- **Hybrid sync**: item records that the Rust core encodes, decodes and merges per type, plus incremental Yjs updates through `/sync/crdt/updates`.

- **Bootstrap**: a fresh device opens a time-boxed elevated window, then seeds note bodies from immutable compaction packs before the item-granular pull.

→ [Sync Protocol](/architecture/sync-protocol) · [CRDT & Notes Sync](/architecture/crdt) · [Sync Item Handlers](/architecture/sync-handlers) · [Vault Packs](/architecture/vault-packs)

## Cryptography

XChaCha20-Poly1305 + Ed25519 + Argon2id, all via libsodium. The encryption keys derive from a 24-word recovery phrase. Constant-time comparisons.

→ [Cryptography](/architecture/cryptography) · [Security White Paper](/architecture/security-white-paper)

## IPC Boundary

Rust commands and events with TypeScript bindings that tauri-specta generates into `apps/desktop-tauri/src/generated/bindings.ts`. `pnpm ipc:check` fails when the bindings, the menu table or the OCR language data are stale.

→ [IPC Boundary](/architecture/ipc)

## Observability

Local logging through `memry_desktop::logging`; switchable telemetry that ships only enums and surface names.

→ [Observability & Telemetry](/architecture/observability)

## Verification Gates

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm ipc:check

# from crates/
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test -p <touched crates>
```
