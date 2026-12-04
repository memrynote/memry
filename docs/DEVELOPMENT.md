# Build from source

Run MemryNote locally, hack on it, or contribute.

## Prerequisites

- **Node 24** (see [`.nvmrc`](../.nvmrc))
- **pnpm 11** — the repo pins `pnpm@11.5.2` via `packageManager`; corepack picks the right version automatically
- **Git**

## Run the desktop app

```bash
git clone https://github.com/memrynote/memry.git
cd memry
pnpm install
pnpm dev
```

The Electron app launches with hot reload.

## Run the Tauri desktop app

The Tauri v2 app in `apps/desktop-tauri` runs next to the Electron app until the cutover, so `pnpm dev` still starts Electron.
On top of Node and pnpm it needs the Rust toolchain pinned in [`crates/rust-toolchain.toml`](../crates/rust-toolchain.toml)
and native build tools. [`apps/docs/src/contribute/desktop-tauri.md`](../apps/docs/src/contribute/desktop-tauri.md)
lists the prerequisites for each OS.

```bash
pnpm install
pnpm dev:tauri
```

## Other surfaces

```bash
pnpm dev:landing      # landing site
pnpm dev:sync-server  # sync server (Cloudflare Workers)
pnpm docs:dev         # docs site
```

## Verify before you push

```bash
pnpm lint         # oxlint
pnpm typecheck    # TypeScript 7 via oxlint --type-check
pnpm test         # Vitest
pnpm test:e2e     # Playwright (Electron)
```

## Monorepo layout

| Package                | Description                                   |
| ---------------------- | --------------------------------------------- |
| `apps/desktop`         | Electron 43 + React 19 + Vite                 |
| `apps/desktop-tauri`   | Tauri v2 desktop app (Rust shell + React)     |
| `apps/cli`             | `memrynote` CLI, bundled into the desktop app |
| `apps/ios`             | SwiftUI app over the Rust core                |
| `apps/sync-server`     | Cloudflare Workers sync server                |
| `apps/extension`       | Browser extension (WXT)                       |
| `apps/landing`         | Landing site                                  |
| `apps/docs`            | VitePress docs                                |
| `crates/memry-core`    | Rust core: sync, crypto, CRDT, storage        |
| `crates/memry-desktop` | Desktop services of the Tauri app             |
| `crates/memrynote-cli` | `memrynote` CLI on the Rust desktop services  |
| `packages/contracts`   | IPC + API contracts (Zod)                     |
| `packages/db-schema`   | Drizzle ORM schema                            |
| `packages/sync-client` | Desktop sync client                           |
| `packages/shared`      | Shared utilities                              |

## Contributing

Workflow, commit conventions, and PR expectations live in [CONTRIBUTING.md](./CONTRIBUTING.md).
Deeper architecture notes are in [ARCHITECTURE.md](./ARCHITECTURE.md) and the docs site's
`apps/docs/src/architecture/`. Coding agents follow [AGENTS.md](../AGENTS.md).
