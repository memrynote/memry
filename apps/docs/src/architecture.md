---
description: How memrynote's desktop apps (Electron and Tauri), the Rust core, the Cloudflare Workers sync server, and the shared packages fit together in the monorepo.
---

# Architecture

memrynote is a pnpm + Turborepo monorepo with a Cloudflare Workers sync server, shared TypeScript packages, and a Rust workspace in `crates/`. The repository holds two desktop apps. `apps/desktop` is the Electron app. `apps/desktop-tauri` is the Tauri v2 app, which runs the Rust core that the iPhone app also runs. [Desktop Runtime (Tauri)](/architecture/desktop-runtime) describes its processes, IPC, storage, and sync. Where the two apps differ, a section names the app it describes.

## Top-Level Map

| Path                   | Purpose                                                   |
| ---------------------- | --------------------------------------------------------- |
| `apps/desktop`         | Electron 43 + React 19 + Vite. Main / renderer / preload. |
| `apps/desktop-tauri`   | Tauri v2 shell (`src-tauri`) + React 19 renderer.         |
| `crates/memry-core`    | Rust core: domain, storage, CRDT, crypto, sync.           |
| `crates/memry-desktop` | Desktop services over the core. No Tauri dependency.      |
| `apps/sync-server`     | Cloudflare Workers + Hono. D1 + R2.                       |
| `apps/docs`            | This documentation site (VitePress).                      |
| `packages/contracts`   | IPC and API contracts (Zod).                              |
| `packages/db-schema`   | Drizzle ORM schemas.                                      |
| `packages/shared`      | Shared utilities.                                         |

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

This section describes the Electron build (`electron.vite.config.ts`). The renderer build sets no `manualChunks`. The main process build sets one, and the two
are not comparable. Main is CJS over a small fixed graph, where package-per-chunk stops
rollup splitting a circular package across chunks that then load in the wrong order. The
renderer is ESM over a large graph whose lazy boundaries rollup already derives from the
`import()` calls in the page switch.

The entry itself holds only the boot path: i18n, the startup locale, and a hash check that
imports `main-window-root` (auth and sync providers plus `App`), `quick-capture-root`,
`sticky-root` (the sticky) or `sticky-tab-root` (the sticky's edge tab). The main window
therefore never loads Quick Capture or the sticky, and those windows never load `App`. The edge tab is a `BaseWindow` holding a
`WebContentsView`, so it stays out of `BrowserWindow.getAllWindows()`. Shell surfaces that are closed on first paint (settings,
onboarding, the keyboard shortcuts dialog, the search and commands palettes) sit behind
`lazy()`; both palettes are mounted closed on the first idle callback so the first Cmd+K or
Cmd+P opens an already loaded palette. Keep new closed-by-default shell surfaces on the same pattern.

Excalidraw's font-subset worker is built as its own Vite worker entry by
`apps/desktop/scripts/excalidraw-subset-worker-plugin.ts` (production builds only). As a plain
lazy chunk, rollup hoisted shared modules into the renderer entry and made the worker import it,
so the worker crashed on the entry's top-level `window` read.

Before that split, exactly one chunk was reachable from the entry without an `import()`, a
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

The ~270 glyphs the UI references eagerly are re-exported from
`renderer/src/lib/icons/hugeicons-subset.ts`, which is generated by
`apps/desktop/scripts/generate-hugeicon-subset.mjs` and imports each glyph from its own
module file. Nothing imports the package barrel statically, so the barrel stays a
dynamic-only dependency and is fetched on demand for keys outside that subset.

Adding an icon to `icon-map.ts` means rerunning the generator; `--check` mode guards it
in the test suite. A static import of the package barrel anywhere in the renderer
silently pulls all ~5,000 glyphs back into the entry chunk.

The main process needs the whole set only to draw a library icon in a PDF or HTML
export, so `main/ipc/notes-handlers.ts` loads it with `await import()`. The package's
export map sends a development build to its barrel, which re-exports each glyph from its
own module, and a production build to the single-file `dist/esm/index.min.js`. The barrel
put 5,000+ modules, and one rollup annotation warning per module, into the main build of
every `pnpm dev` start. The main build in `electron.vite.config.ts` aliases the package to
the single-file build, so dev resolves the file production already uses.

## Startup Bootstrap

This section describes the Electron app. Theme, zoom factor and locale are resolved in the preload, before any renderer script
evaluates. Each reads a `localStorage` cache first and falls back to a synchronous IPC
channel (`settings:getStartupThemeSync`, `locale:getStartupSync`) only when there is no
usable cached value, which in practice means first run, first launch after an upgrade
that introduced the cache, or cleared storage. The synchronous channel is the authority,
so a missing cache can never produce a wrong first frame; the cache only removes the IPC
call from the common launch.

The renderer must not re-apply any of them. Setting the theme class, the zoom factor or
`<html dir>` a second time after the entry chunk has parsed is the visible flash this
arrangement exists to prevent. The renderer's job is to consume the resolved value:
`main.tsx` builds its i18n instance from `getStartupLocale()` at module scope, so the
locale namespace chunks start loading with no `await` in front of them, and reconciles
against `window.api.locale.get()` after the first render.

Every locale change broadcasts on `locale:changed`, and the preload is the only writer of
the locale cache, so a language switch from settings, onboarding, or a peer device keeps
the next launch correct without the renderer participating.

## Trust Boundary

The user's device is trusted. The server is not. Everything that leaves the device is encrypted; the server stores ciphertext and serves it back.

## Local Storage

Two SQLite databases per vault. The Electron app opens `<vault>/.memry/data.db` and `index.db` with better-sqlite3 + Drizzle. The Tauri app opens the Rust core's `<vault>/.memry/core/data.db` and `index.db`:

- **Data DB** — notes, journals, tasks, projects, inbox, templates, settings.
- **Index DB** — full-text search, link graph, embedding vectors.

→ [Local Storage (Dual SQLite)](/architecture/local-storage)

## Sync

- **D1**: encrypted sync item metadata (vector clocks, blob keys, hashes).
- **R2**: encrypted payload blobs (avoids the 1 MB D1 row limit).
- **Hybrid sync**: bulk snapshots through `SyncItemHandler` plus incremental Yjs updates through `/sync/crdt/updates`.

- **Bootstrap**: a fresh device opens a time-boxed elevated window, then seeds note bodies from immutable compaction packs before the item-granular pull.

→ [Sync Protocol](/architecture/sync-protocol) · [CRDT & Notes Sync](/architecture/crdt) · [Sync Item Handlers](/architecture/sync-handlers) · [Vault Packs](/architecture/vault-packs)

## Cryptography

XChaCha20-Poly1305 + Ed25519 + Argon2id, all via libsodium. The encryption keys derive from a 24-word recovery phrase. Constant-time comparisons.

→ [Cryptography](/architecture/cryptography) · [Security White Paper](/architecture/security-white-paper)

## IPC Boundary

Electron: shared Zod contracts in `packages/contracts`, validated at typecheck time via `pnpm ipc:check`. Tauri: Rust commands and events with TypeScript bindings that tauri-specta generates into `apps/desktop-tauri/src/generated/bindings.ts`, checked by the same `pnpm ipc:check`.

→ [IPC Boundary](/architecture/ipc)

## Observability

Local logging via electron-log in the Electron app and `memry_desktop::logging` in the Tauri app; switchable telemetry that ships only enums and surface names.

→ [Observability & Telemetry](/architecture/observability)

## Verification Gates

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm ipc:check
```
