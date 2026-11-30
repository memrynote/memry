# Local Storage (Dual SQLite)

Both desktop apps keep a vault's data in two SQLite databases beside the vault's Markdown files. The file formats inside the vault are shared by both apps. [The Tauri app](#the-tauri-app) describes where the Tauri app (`apps/desktop-tauri`) keeps its data. The other sections describe the Electron app (`apps/desktop`), which opens the databases with better-sqlite3 and Drizzle ORM, unless they say otherwise.

## Why Two Databases

- **Data DB** — primary, durable storage. Notes, journals, tasks, projects, inbox items, templates, settings, and metadata.
- **Index DB** — derived, rebuildable. Full-text search, link graph, tag indexes, and embedding vectors.

Splitting them buys three properties:

1. **Crash isolation.** Rebuilding the index database never threatens user data.
2. **Cheap reset.** The index can be dropped and rebuilt without re-uploading anything to sync.
3. **Performance.** Heavy read indexes and FTS triggers don't compete with the write path on the data DB.

## The Tauri app

The Tauri app keeps the same split, but the databases belong to the Rust core, `crates/memry-core`, and have the core's schema. The iPhone app uses the same schema. One owner opens a vault: `memry_desktop::session::Session` (`crates/memry-desktop/src/session/mod.rs`).

### Databases

| File                           | Holds                                                                                                                                                                       | Rebuilt from                        |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `<vault>/.memry/core/data.db`  | Notes, journals, tasks, projects, inbox, settings, the note bodies' update log (`yjs_updates`, `yjs_snapshots`) and the sync state (`sync_items`, `outbox`, `sync_cursors`) | Nothing. It is the source of record |
| `<vault>/.memry/core/index.db` | Full-text search (tag search included), links, note statistics, extracted file text and the embedding vectors                                                               | `data.db` and the vault files       |

The migrations are the SQL files in `crates/memry-core/src/storage/migrations/data/` and `index/`. `data.db` only migrates forward. `index.db` is moved aside and rebuilt when it is damaged, newer than the build, fails a migration of its own, or lacks `fts_inbox` (`crates/memry-core/src/storage/index_db.rs`). The old file becomes `index.db.corrupt-<ms>`, `.newer-<ms>` or `.old-<ms>`, and only the newest of each kind is kept. The embedding vectors live in `sqlite-vec` tables of `index.db` (`crates/memry-core/src/storage/vec.rs`). Those tables are created when the index opens, never by a migration, so an index migration cannot drop them.

Each database has one writer connection and four read-only reader connections (`READER_COUNT` in `crates/memry-core/src/storage/pool.rs`). A list or a note read does not wait behind a sync write. Every connection runs the pragmas in `crates/memry-core/src/storage/pragmas.rs`: WAL, `synchronous = NORMAL`, `temp_store = MEMORY`, `mmap_size = 0`, and the Electron app's cache sizes. A reader also runs `query_only`, so a write sent to a reader fails instead of corrupting the file.

A damaged `data.db` stops the open. The app asks the user once per session. **Repair** keeps the damaged file as `data.db.corrupt-<timestamp>`, builds a fresh database and copies back every table it can read. A damaged `index.db` is rebuilt without asking, because it is derived. The core has no LevelDB store. A note's document is the replay of its update log in `data.db`, as [CRDT & Notes Sync](/architecture/crdt#the-tauri-editor) explains.

The Electron app's `<vault>/.memry/data.db` and `index.db` stay on disk. The first launch after the update copies them and imports the copies into `.memry/core/` (`crates/memry-desktop/src/electron_import/vault_db/mod.rs`). After that, the Tauri app never opens them. If `.memry/core/data.db` itself is an Electron database, the open fails with `foreign_schema` and leaves the file alone.

### Vault folder

```
<vault>/
├─ <folders and notes>.md
├─ journal/
├─ attachments/           # files of the notes, attachments/<noteId>/
├─ canvases/              # one .excalidraw file per canvas
└─ .memry/
   ├─ config.json         # vault settings and portable preferences
   ├─ activity.jsonl      # activity log
   ├─ icons/              # custom icons
   ├─ home-covers/        # home board covers
   ├─ moves/              # folder moves in flight
   ├─ uploads/            # attachment uploads in flight
   ├─ core/
   │  ├─ data.db          # plus data.db-wal and data.db-shm
   │  └─ index.db
   ├─ data.db             # the Electron app's database, never opened
   └─ index.db            # the Electron app's index, never opened
```

Most names are constants in `crates/memry-desktop/src/vault/layout.rs`, shared with the Electron app. In the same crate, `config.json` is in `vault/config/mod.rs`, `activity.jsonl` in `vault/activity/disk.rs`, and `core` in `electron_import/vault_db/mod.rs`. `vault::init::init_vault` creates `.memry/config.json`, `journal/` and `attachments/` when a folder becomes a vault. [Vault Files](/architecture/vault-files) describes how the watcher and the write-back keep the Markdown files and the databases in step.

### App data folder

State that is not part of one vault lives in Tauri's `app_data_dir()` for the identifier `com.memrynote.memry`:

| OS      | App data folder                                                                       | Log folder                                                                                      |
| ------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| macOS   | `~/Library/Application Support/com.memrynote.memry`                                   | `~/Library/Logs/com.memrynote.memry`                                                            |
| Windows | `%APPDATA%\com.memrynote.memry`                                                       | `%LOCALAPPDATA%\com.memrynote.memry\logs`                                                       |
| Linux   | `$XDG_DATA_HOME/com.memrynote.memry`, by default `~/.local/share/com.memrynote.memry` | `$XDG_DATA_HOME/com.memrynote.memry/logs`, by default `~/.local/share/com.memrynote.memry/logs` |

`MEMRY_APP_DATA_DIR` replaces the app data folder and `MEMRY_TEST_LOG_DIR` replaces the log folder (`crates/memry-desktop/src/paths.rs`). A device profile (`MEMRY_DEVICE`) adds `.<device>` to the identifier, so each profile has its own folders.

The app data folder holds:

- `memry-config.json`: the known vaults, the current vault, the startup theme and zoom, and the window bounds. It has the shape of the Electron file of the same name (`crates/memry-desktop/src/registry/config.rs`).
- `telemetry.json`, `telemetry-event-queue.json`, `telemetry-log-queue.json` and `session-marker.json`: telemetry settings, queues and the crash marker.
- `crash-dumps/`: minidumps from the crash monitor. They never upload.
- `models/transformers/` and `models/voice-transcription/`: the downloaded embedding and Whisper models.
- `ocr-languages/` and `ocr-cache/`: OCR language data.
- `webview/`: the web view's storage on Windows and Linux. On macOS 14 and later, WKWebView keeps a data store per app data folder. macOS 13 has one store for the app.
- `electron-import.json` and `electron-import-report.json`: the marker and the report of the first-launch import of Electron data.

`main.log` in the log folder rotates at 5 MiB and keeps five files.

### OS keychain

Secrets never go into a database or a file. `memry_desktop::seams::secure_store` (`crates/memry-desktop/src/seams/secure_store/mod.rs`) stores them in the OS keychain:

| OS      | Store                                     |
| ------- | ----------------------------------------- |
| macOS   | Keychain                                  |
| Windows | Credential Manager                        |
| Linux   | Secret Service, for example gnome-keyring |

The sync keys and tokens (`master-key`, `access-token`, `refresh-token`, `setup-token`) and the `device-signing-key` use the service `com.memrynote.memry`. Other secrets, such as AI provider keys and OAuth tokens, use a service `com.memrynote.memry.<feature>`. A locked or missing keychain is an error, never "no key". There is no file fallback. On Linux without a Secret Service the app writes no secret to disk. [Desktop app (Tauri)](/contribute/desktop-tauri#keychain-seam) lists the rules and the tests.

## Vault Markdown Files

Vault `.md` files carry no MemryNote-managed frontmatter. The app reads only `tags` and
`aliases` from a note's frontmatter; every other key is a plain user property. A note with
no user keys has no YAML block at all.

- **The file path is the note's identity.** The internal note id and created/modified dates
  are stored in canonical `note_metadata` in the data DB, keyed by vault-relative path — never
  written into the files. Legacy keys older versions wrote (`id`, `title`, `created`, `modified`)
  are treated as plain user properties: never interpreted, never rewritten.
- **The filename is the title.** The verbatim basename (without `.md`) round-trips to the note
  title exactly.
- **Rebuilds don't re-identify notes.** Indexing an unknown path adopts the canonical id from
  `note_metadata` by path before minting a fresh one, so dropping and rebuilding the index DB
  preserves note identity.
- **The Tauri app** keeps the same file format with other tables. A note's path, size and
  hash live in `note_files` in `<vault>/.memry/core/data.db`, and its id, title and folder in
  the core record, never in `note_metadata`. Its watcher is `crates/memry-desktop/src/vault/watch/`,
  described in [Vault Files (Tauri)](/architecture/vault-files), and its note, folder and journal
  operations are in [Notes and Folders (Tauri)](/architecture/notes-and-folders). The bullets
  below describe the Electron watcher.
- **External renames match by content hash.** The file watcher pairs a delete with a following add
  inside a short window using the cached content hash (identical-content collisions match FIFO),
  since files carry no embedded id to match on. A removal under a folder the app itself is moving
  or deleting waits until that change ends, however long it takes, because the app re-keys or
  deletes those rows itself (`src/main/vault/app-folder-changes.ts`).
- **A vanished vault is not a deleted vault.** A vault on a removable or network drive that is
  away for a moment, or a vault folder renamed away, makes the watcher see every file removed at
  once. A removal becomes a delete only while `<vault>/.memry/data.db` is still a file
  (`isVaultReachable` in `src/main/vault/init.ts`), checked when the removal arrives and again
  when the rename window ends. While the vault is away the watcher drops removals, queues no
  delete and polls for the vault every two seconds. When it is back the watcher restarts, since
  chokidar hears nothing after its root was moved, and rescans: an indexed file that is gone takes
  the normal delete path, a file newer than its index stamp takes the change path, and a file the
  index does not know takes the add path (`src/main/vault/watcher.ts`). The rescan lists the gone,
  new and changed files before it starts any delete, then issues the deletes and the adds back to
  back, so a note renamed while the vault was away matches its old id by content hash inside the
  rename window however long the vault takes to walk.

## Derived State Projections

Index-DB state is not written inline by the code that changes a note. Write paths persist
canonical data (the file plus `note_metadata` in the data DB) synchronously, then publish a
projection event; projectors apply it to the index DB — `note_cache` and the link/tag tables,
the FTS tables, and the embedding vectors.

**Every projector has its own queue.** Each one still receives events in publish order, but a
slow projector only delays itself. This matters because the embedding projector awaits a
multi-second model load inside `project()`: on a single shared queue that stalled every other
projector head-of-line, which left `note_cache` holding a renamed note's _old_ path long enough
for reads of that note to resolve a file that no longer existed and come back `null` — a live
note appearing deleted throughout the renderer.

Two consequences worth knowing:

- **Ordering between projectors is not guaranteed.** A projector must work from the event
  payload, never from another projector's output.
- **Index reads are eventually consistent.** They settle a microtask after the canonical write,
  not synchronously with it. Callers needing the index to reflect a write immediately must
  `await flushProjectionEvents()`, which drains every _foreground_ lane.

A lane whose output nothing reads back in the same turn marks itself `background`, and
`flushProjectionEvents()` does not wait for it. Only the embedding lane does: it awaits a ~23MB
model load plus per-note CPU inference, and the indexer flushes once per file, so waiting for it
put that cost in front of every file the indexer touched. A background lane still receives every
event in publish order and still drains on its own — only the barrier is lifted.

**Closing a vault does not wait out the whole backlog.** `closeVault()` drains the projections
before closing the databases, but the drain stops accepting new events first (so a lane that is
still being refilled cannot keep it alive) and gives up after a few seconds. Whatever is still
queued at that point is derived state; the next open re-derives it. The event already inside
`project()` is always awaited, so the databases never close underneath a running projector.

**Reconcile passes run one at a time and are all cancellable.** Alongside the event queues,
projectors expose a reconcile pass that repairs derived state wholesale. More than one can be
requested at once — opening a vault fires a full pass in the background, and a reindex or a
structural config change fires an embedding-only pass on top of it — so the passes are chained
and run sequentially rather than concurrently over the same index database. Every outstanding
pass receives a cancellation signal when the vault closes, and the close waits for all of them
to unwind before the databases are closed; a pass requested after the close has started never
reaches a projector. This keeps vault switching and app quit bounded no matter how many repairs
are in flight.

## Where the Files Live

The Electron app keeps its databases in the vault directory (chosen during [first run](/guide/first-run)) and its Yjs store in its own app data folder (`userData`):

```
<vault>/
├─ attachments/      # file payloads
├─ canvases/         # one .excalidraw file per canvas + library.excalidrawlib
└─ .memry/
   ├─ data.db        # primary database
   ├─ data.db-wal    # write-ahead log
   ├─ index.db       # derived database
   └─ index.db-wal

<userData>/crdt-stores/<vault-uuid>/   # y-leveldb store for Yjs CRDTs
```

The Tauri app's layout is in [The Tauri app](#the-tauri-app).

## Vault Config Cache

`<vault>/.memry/config.json` holds the vault's exclude patterns, default note folder, journal
folder and date format, and attachments folder. `getConfig()` reads it on most vault operations
— note IO, folder listing, journal resolution, embed resolution, indexing, inbox filing and the
per-note sync handler — so the parsed result is cached per vault in the main process rather than
re-read and re-parsed on every call.

The config's `attachmentsFolder` field is kept so older builds can read the file, but nothing
uses it. Desktop and the CLI always keep attachments in `attachments/<noteId>/`
(`ATTACHMENTS_DIR`), and the indexer, the watcher and the folder tree skip that folder. Only the vault-root folder is skipped: a
nested folder named `attachments` (Obsidian's per-folder attachments layout) is the user's own,
and its notes are indexed like any other (#3161). A vault
whose config names another folder keeps its files there; that folder is indexed like any other
vault folder. [Note rows made of attachment files](#note-rows-made-of-attachment-files) covers
how the skip is decided.

The cache is validated against the file itself, not against a list of known writers:

- Every read stats `config.json` and reuses the cached value only when the **inode, size and
  nanosecond mtime** all match. Any change on disk is therefore picked up on the next call,
  whether it came from the app, from sync, or from editing the file by hand.
- The inode check specifically covers atomic replacement (write temp file, then rename), which
  is how the preferences writer updates `config.json`.
- In-app writes through `writeVaultConfig` drop the entry outright, so back-to-back writes stay
  correct even on filesystems whose timestamps are too coarse to separate them.
- Opening and closing a vault clears the whole cache, so one vault never serves another's
  config.

The on-disk format is unchanged; the cache is purely a runtime concern.

## Settings Storage

Portable settings — theme, font size and family, accent colour, language, the tab and folder
behaviours, and the editor preferences — live in the `preferences` block of
`<vault>/.memry/config.json`. That file is the source of truth, which is what lets the settings
travel with the vault folder. The `general` and `editor` rows in `data.db` are a cache of it,
rewritten from `config.json` on every vault open, and are what the rest of the app reads.

Settings predate `config.json`, so vault open also seeds that block from the SQLite rows once per
vault. The guard is the presence of the `preferences` block itself: the seeding is the only thing
that writes the first one and it runs before any other writer can reach the file, so a block on
disk means the seeding is already done. Nothing derives settings from the SQLite rows after that
point — by then those rows are the seeding's own output, and reading them back would overwrite
whatever the user has changed since. The rows are left in place; they are the cache, not a
legacy source.

## App Config File

App-level state that must be readable before any vault opens lives in a single JSON file,
`<userData>/memry-config.json` (`src/main/store.ts`): the known-vault list, current vault,
locale, sync state, cached entitlement, capture allowlist, updater preferences and the last
main-window geometry.

It is read once into an in-memory cache and every `store.set` rewrites the **whole**
pretty-printed file synchronously. That makes the file cheap to read but expensive to write,
so high-frequency writers must batch.

The Tauri app keeps a file of the same name and shape in its app data folder ([The Tauri app](#app-data-folder)), so the first-launch import copies the Electron file as it is.

### Window Geometry

The main window's size and position are persisted so the next launch (or macOS dock reopen)
restores them — including whether the window was left **maximized or fullscreen**. `resize`,
`move`, `maximize`, `unmaximize`, `enter-full-screen` and `leave-full-screen` all feed one
trailing debounce
(`createWindowBoundsPersister` in `src/main/window-bounds.ts`,
`WINDOW_BOUNDS_PERSIST_DELAY_MS` = 1500 ms), so a continuous drag settles into a single
config write instead of rewriting the file throughout the gesture. The persister also drops
writes whose geometry matches the previous one — `maximize`/`unmaximize` each fire alongside
their own `resize`, and a window nudged back to where it started re-emits `move` unchanged.
The window `close` handler flushes the pending write so the final geometry is never lost to
a timer that never fired.

A maximized or fullscreen window is stored as its **normal** (restore) rectangle plus the
flag, so the next launch can both place the window and re-apply the mode.

Two rules exist because a window closed while maximized used to reopen small on Windows:

- `captureWindowState` refuses to persist a snapshot taken from a **hidden, minimized or
  destroyed** window. Windows reports such a window as not maximized and returns the restored
  rectangle, so writing then would quietly downgrade the saved state. `hide` and `minimize`
  therefore flush the last visible state before a later `close` can read an untrustworthy one.
- The maximized/fullscreen mode is applied at window creation **and again once the window is
  actually shown**, because Windows can drop `maximize()` on a still-hidden window. The
  re-apply is guarded, so a window that is already in the requested mode is left alone.

The persister is deliberately free of Electron imports (it takes `read`/`write` callbacks) so
the debounce and the capture rules can be unit tested with fake timers.

## Canvas Files

A canvas is a plain `.excalidraw` document in `<vault>/canvases/`, the same way a note is a
`.md` file: **the file is the source of truth, the `canvases` table is an index** that carries
identity, title, timestamps and sync state (`file_path` points at the document).

- **Nothing is encrypted at rest.** Canvas scenes used to live in an encrypted
  `snapshot_ciphertext` column keyed by the vault key. That tied the ink to one machine's
  master key, so it was lost whenever the key changed — a local-only user turning on sync gets
  a brand-new account master key — or when the vault folder was copied to another machine,
  since the key lives in the OS keychain, not in the folder. Everything else in the folder
  (notes, journals, attachments) is already plaintext, so the encryption protected nothing.
- **The file is self-describing.** A `memry` key (`{ id, createdAt, updatedAt }`) rides along
  inside the document. Excalidraw ignores unknown top-level keys, so the file still opens in
  excalidraw.com, and a single copied file keeps its identity.
- **Canonical text.** Scenes are written with a fixed key order (unknown keys, including the
  `memryAssets` image sidecar, are preserved and sorted). Two devices emit identical bytes for
  identical ink, which is what the sync conflict-copy comparison relies on.
- **Paths are portable.** `file_path` is always stored forward-slashed (`canvases/Plan.excalidraw`)
  and re-joined natively at read time, the same convention `normalizeRelativePath` uses for notes —
  a vault written on Windows has to open on macOS. Filenames avoid what only Windows rejects
  (reserved device names like `CON`, trailing dots/spaces), and "same file?" comparisons are
  case- and Unicode-insensitive (`canvasPathKey`), because macOS and Windows are case-insensitive
  and macOS hands back decomposed (NFD) filenames for the composed names we write.
- **Vault open reconciles.** `canvas/reconcile.ts` migrates any legacy encrypted snapshot to a
  file once, and adopts documents that arrived with the folder (USB, git, Dropbox) — a file
  with no index row becomes a canvas, and a file renamed outside the app re-points its row
  instead of duplicating. Rows whose file is missing are reported, never tombstoned.
- **Unreadable is explicit.** A legacy snapshot this device holds no key for keeps its
  ciphertext and is served as `unreadable`; the editor refuses to mount rather than autosave an
  empty scene over recoverable ink.
- **Sync is unchanged on the wire.** Push reads the file, apply writes it; transport encryption
  still wraps a per-item key under the vault key, so the server never sees plaintext.

The shapes library is one `canvases/library.excalidrawlib` in Excalidraw's own format. It is
not a sync type — the file is the only store.

## Schemas

Drizzle schemas live in `packages/db-schema`. Tables of note:

- `notes`, `journals`, `tasks`, `projects`, `inbox_items`, `templates`
- `canvases` (index over the vault's `.excalidraw` files: `file_path`, title, clock)
- `vault_metadata` (stable vault UUID singleton)
- `agent_conversations`, `agent_messages` (encrypted agent chat history)
- `tags`, `tag_links`, `note_links` (graph)
- `properties`, `property_values`
- `sync_items`, `sync_pull_cursor`, `sync_outbox` (sync state)
- `field_clocks` JSON column on tasks and projects (per-field vector clocks)

The Tauri app uses none of these tables. Its schema is the core's, migrated from
`crates/memry-core/src/storage/migrations/data/` and `index/`. The note tables are listed in
[Which note a file is](/architecture/notes-and-folders#which-note-a-file-is), and `note_stats`
(index migration `0005`) holds the counts and snippet Electron kept in `note_cache`.

### Graph Queries

`apps/desktop/src/main/database/queries/graph.ts` answers two different questions with two
different query shapes:

- **Whole graph** (`getGraphData`) scans every markdown note, tag, unarchived task, unarchived
  project, wikilink, relation ref and task↔note row. The graph view asks for all of it, so it
  costs what it costs.
- **Local graph** (`getLocalGraph`) walks outwards from one note, one hop at a time, with
  indexed lookups on both sides of every relationship. It reads the neighbourhood, not the
  vault, so a note's local graph costs the same on a 5,000-note vault as on a small one.

The local traversal still enumerates the edges touching its outermost ring without following
them, because a node's `connectionCount` is its degree in the whole graph rather than inside the
returned slice.

### Graph Layouts

`graph_layouts` in index.db holds the saved node positions of the graph view, one row per view
(`view_key`, currently only `global`). `positions` is a versioned JSON blob
(`GraphLayoutSchema` in `packages/contracts/src/graph-api.ts`): `{ version: 1, nodes: { [id]:
{ x, y, pinned? } } }`. Opening the graph reads one row, not one per node.

The table is per-device and disposable. A missing row, a blob that does not parse, or an
unknown version reads as "no layout", and the graph falls back to a fresh arrangement. The
renderer writes the row when the simulation comes to rest and immediately on pin or unpin,
through one serialized queue, so an older write never lands after a newer one.

### Note Fold Cache

`note_fold_chunks` in index.db caches what the agent wrote for a fold chunk (a heading and its
paragraphs, or a slice of a long section). It is keyed by `(chunk_hash, language, model_id)`, so an
edit elsewhere in the note never invalidates it, and another agent never reads its rows. `payload`
is validated JSON. Nothing here syncs and the table is safe to drop: the next open writes the
levels again. Rows older than 90 days are pruned when a vault opens. Word maps for the slide
animation and inline Markdown for Brief are computed from the cached output on each read, so they
need no stored copy. Users see this as [Folding Long Notes](/user-guide/notes/folding).

### Extracted Text

Text read out of PDFs, images and HTML blocks lives in index.db, so every device reads its own
files and nothing here syncs. Two kinds of file are read: a filed PDF or image (its own
`note_cache` row), and a PDF, image or `.html`/`.htm` file in a markdown note's
`attachments/<note-id>/` folder that the note still embeds.

- `extracted_text` (`note_id`, `source`, `part`, `method`, `text`) holds one row per page, keyed
  by `(note_id, source, part)`. `source` is empty for a filed file's own text and is the stored
  file name for an attachment. A PDF's `part` is its 1-based page; an image and an HTML file are
  part 1. `method` is `pdf-text` (the page's text layer), `ocr`, `html` (an HTML block's visible
  text), or `unreadable` (failed twice; kept so a resumed job skips it).
- `file_text_jobs` (`note_id`, `source`, `signature`, `status`, `page_count`, `error`,
  `app_version`, `ocr_languages`) holds the job state per file.
  `ocr_languages` is the Tesseract language string the job's `ocr` rows were read with
  (`eng+deu`), null for builds that read English only. Index migration 0024 adds it. `signature` is the size and mtime of the bytes the
  rows came from; a file whose signature moves starts over. Renaming or moving a filed file keeps
  its job; renaming an attachment is a new `source` and is read again. A `failed` job, or a `done`
  job with `unreadable` rows, runs again when another app version opens the vault or a day after
  it last ran. Its `unreadable` rows go first and the job reads every page it has no row for, so a
  gap before a good page is read again and the text it already read stays. Three adjacent
  `unreadable` pages fail a PDF's job. A page the job skips because it already has a row breaks
  the run, so on a retry unreadable pages split by readable ones never add up to three, and the
  job goes on to the pages the first run never reached (#6084). iOS's `AttachmentOCRPass` counts
  the same way. A `done` job with
  `ocr` rows whose `ocr_languages` lacks a language OCR now reads with runs again too. It keeps
  its rows and reads its `ocr` pages again, so search keeps the old text until each page is
  replaced. A page whose new read fails keeps its old text, and the job fails with its old
  `ocr_languages`, so it waits for the failure retry above. Removing a language queues nothing.

Both reference `note_cache` with `ON DELETE CASCADE`. The rows are keyed by the note they make
searchable: an attachment's text sits under the markdown note that owns the folder, so a search
hit opens that note. Text from a note's HTML blocks sits under the note the same way.

`src/main/file-text/runner.ts` is the only writer. It starts after the open-time index pass and
works through one file and one page at a time, oldest job first. Every `note.upserted` for a
filed PDF or image, or for a markdown note, makes it compare that note's files again; a finished
attachment download does the same. It looks the changed notes up 500 ids at a time, since a large
sync or reindex can change more notes than SQLite binds in one statement, and a pass that throws
keeps its notes for the next pass. An attachment the note no longer embeds loses its rows, even
though its file stays on disk. A PDF page with a text layer is read with pdfjs-dist; a page
without one, and every image, goes through tesseract.js. An HTML file is parsed with jsdom, which
never runs its scripts; the text outside `script`, `style`, `noscript`, `template` and `head` is
kept, with a paragraph break at each block element. `code`, `kbd` and `samp` are written as
markdown code spans and `pre` as a fenced block, so the link scan skips link syntax in them as it
skips code in a note's markdown. The parse runs in the main process and costs
over 100 times the file in memory, so a file over 2 MB (`HTML_TEXT_MAX_BYTES`, four times the
agent tool's 512K-character cap) is never parsed: its job fails with one `unreadable` part and is
not retried while its bytes stay the same. Each page is stored as it finishes, and
a job reads only the pages it has no row for, so a restart resumes where it stopped. The runner
publishes `note.text-extracted` at pages 1, 2, 4, 8, … and at the end. The search projector then
writes the text into `fts_notes`: a filed file's text as its row, an attachment's text after the
owning note's body. The embedding projector embeds a filed file's opening, and appends the opening
of a note's attachment text to the note's body when the body leaves room. The note-derived-state
projector reads `[[wiki links]]` out of the note's `html` rows and stores them in `note_links`
with the links of the body, on every `note.upserted` and, re-reading the note file, on every
`note.text-extracted`. When that re-read changes the links, it sends `notes:updated` with empty
`changes` for the note and for every note that gained or lost a backlink, so open links panels
refresh. A large-file note keeps no links, as before. The AF-006 code-link reindex writes a note's
links through the same `setMarkdownNoteLinks`, so it keeps the HTML block links too. The CLI graph
reads the same `html` rows (`listHtmlBlockText` in `@memry/app-core`) and the same
`extractWikiLinks` (`@memry/shared/wiki-target`). A rename never rewrites a block's file: the file
is a synced attachment that Memry only reads.

Two helper processes do the heavy work, both at low OS priority and closed after a minute idle:

- **OCR.** A utility process (`ocr-worker.ts`) runs one Tesseract worker with the languages
  `ocr-languages.ts` hands it: English from `out/main/tessdata/`, unpacked from `app.asar`, as
  tesseract.js `langPath`, and the downloaded languages from `userData/ocr-languages/` as its
  `cachePath` with `cacheMethod: 'readOnly'`. A change of languages starts a new worker. `ocr-reader.ts` turns each image upright, grey
  and on white, doubles a small one (under 1600 px) and caps a large one at 4000 px before
  Tesseract reads it. Under Node, tesseract.js 7.0.0 loads the full `tesseract-core*.js` builds
  even for LSTM-only work, so the afterPack prune keeps those and drops the LSTM and browser
  builds. `check-packaged-runtime-deps.js` reads a fixture image through the packaged tree and
  fails when a module resolves outside the packaged app. Without `eng.traineddata.gz` Tesseract
  waits instead of failing, so `ocr-engine.ts` checks for it first: every OCR request fails at
  once, and the error is logged once per run.
- **PDF pages.** Node has no canvas, so `pdf-host.ts` loads `pdf-host.html` into a
  `WebContentsView` that belongs to no window. It never shows, stays out of
  `BrowserWindow.getAllWindows()`, and reads the file in byte ranges over `memry-file://`. A range
  that cannot be read fails the whole document, so a deleted file errors instead of stalling. It
  renders with the `print` intent, because the display intent waits for animation frames a hidden
  view never gets. `openPdfDocument(path, size)` and `renderPage(page, maxEdge)` are the page
  renderer for any feature that needs a PDF page as an image.

The sync server serves Tesseract's `tessdata_fast` models for every language Memry has UI
translations for at `GET /ocr/v1/<lang>.traineddata.gz` (`apps/sync-server/src/routes/ocr.ts`).
The route is public, answers only the names in `src/lib/ocr-languages.ts`, and marks each file
`immutable`. The files sit under `ocr/v1/` in the R2 bucket bound as `OCR_DATA`, which is the same
bucket as `STORAGE`. `scripts/upload-ocr-language-data.ts` uploads them by hand together with
`ocr/v1/manifest.json` (`{lang, bytes, sha256}` per file), and refuses to replace a file whose
hash the manifest already records.

`src/main/file-text/ocr-languages.ts` owns the languages on desktop. The choice lives in the
machine-local `memry-config.json` as `ocrLanguages`. Null means the app language plus English, so
it follows the app language until the user picks. English is always on.
`packages/contracts/src/ocr-language-data.ts` pins every downloadable file's `{bytes, sha256}` as the manifest records
it. `syncOcrLanguages` converges `userData/ocr-languages/` on the choice, one file at a time. It
deletes files of languages not chosen, checks a file an earlier run left against its pin, and
downloads the rest with `net.fetch` from the sync server URL into a temp file. A file is renamed
to `<lang>.traineddata` only when its size and sha256 match. OCR reads a downloaded language only
after its file matched in this run. A failed download stays failed until the next start or a
retry from Settings. Each change is broadcast as `ocr-languages:changed`, and a change of the
languages OCR reads with makes the runner compare every file again.

## Migrations

```bash
pnpm db:generate    # propose SQL from schema diff
pnpm db:push        # apply pending migrations
pnpm db:studio      # open GUI
```

These commands and the Drizzle journal belong to the Electron app. The Tauri app's migrations are the SQL files in `crates/memry-core/src/storage/migrations/`.

> Migrations are hand-written from `0020` onward — see [Common Gotchas](/contribute/gotchas).

Each data DB journal entry needs a `when` larger than every earlier entry's. Drizzle applies a
migration only when its `when` is newer than the last one applied, so a stacked branch that is
renumbered on rebase must also take a new, larger `when`; reusing the neighbour's value makes installs
that already have the neighbour skip it silently. `migrate.test.ts` enforces the order (`0023` is the
one shipped exception).

Sync bookkeeping tables added this way, each additive and ignored by older builds:

| Migration                    | Table                   | Holds                                                                                                                                                     |
| ---------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0059_sync_intents`          | `sync_intents`          | local changes that still owe their clock bump and queue row (#2301)                                                                                       |
| `0060_crdt_body_debts`       | `crdt_body_debts`       | notes and journals whose server CRDT body this device has not merged (#2297); see [CRDT](/architecture/crdt)                                              |
| `0062_crdt_body_withheld`    | `crdt_body_withheld`    | ids whose change-feed body was dropped because no row existed yet (#2421); see [CRDT](/architecture/crdt)                                                 |
| `0065_crdt_owed_file_bodies` | `crdt_owed_file_bodies` | notes whose vault file holds a body their CRDT doc has not taken, with no store (#2646); see [CRDT](/architecture/crdt)                                   |
| `0066_attachment_files`      | `attachment_files`      | note-attachment files this device knows the server has, by vault-relative path (#2651); see [Sync protocol](/architecture/sync-protocol#note-attachments) |

## Vault Markdown Files

Notes are plain `.md` files in the vault, and the write path is built around byte preservation: no write happens without a semantic change.

- Every save site compares against the on-disk bytes first; identical content skips the write entirely — no mtime churn, no watcher echo, no sync item, no snapshot.
- The raw frontmatter block is captured at parse time and re-emitted verbatim unless a property/tag edit actually happened; only then is the block re-stringified.
- CRLF vs LF and the presence of a final newline are detected per file and preserved. New files get LF with a single trailing newline.
- A frontmatter block whose closing `---` ends the file, with no line end after it, gets the file's line end before a body is written below it. Without it the fence would run into the body (`---added`) and the whole block would read back as body text (#3800). Protocol chapter 12 §12.4.2 specifies the rule, and the `block-at-eof-*` cases of `markdown-convert/frontmatter.json` hold the TypeScript and Rust writers to it.

A golden round-trip test suite (`apps/desktop/src/main/vault/byte-preservation.golden.test.ts`) holds this contract against adversarial files (YAML comments/anchors, CRLF, BOM, missing final newline, Obsidian syntax).

Atomic writes retry transient `EBUSY`/`EPERM`/`EACCES` failures with bounded backoff before surfacing an error — cloud-sync clients (Koofr, OneDrive, Dropbox) and antivirus scanners hold short-lived locks on vault files, especially on Windows.

## Serving Vault Files to the Renderer (memry-file)

Attachments and vault media reach the renderer through the custom `memry-file://local/<absolute path>` protocol, never `file://`.

- URLs are built in the renderer by `toMemryFileUrl` (`src/renderer/src/lib/memry-file-url.ts`): backslashes normalized to slashes, a guaranteed leading slash before Windows drive letters (`memry-file://local/C:/...`), and per-segment percent-encoding so spaces and non-ASCII filenames round-trip. Building URLs by string concatenation is a Windows-fatal bug — the drive letter gets parsed as the URL host and the handler receives a relative path.
- The main-process handler decodes the path and serves it only if it resolves inside an allowlist (the open vault and `userData`). Containment is checked with the platform separator (`isPathInsideDirs` in `src/main/lib/external-url.ts`); a plain `startsWith(dir + '/')` never matches Windows backslash paths.
- `window.open` on a memry-file URL never opens a window or reaches `shell.openExternal`: the main process resolves the path with the same rules and, if it passes the directory check, opens the file in the OS default app via `shell.openPath`.
- In-window navigation is guarded the same way: a `will-frame-navigate` listener on every window's webContents (`src/main/index.ts`, policy in `src/main/lib/frame-navigation.ts`) pins the main frame to the local app document (the packaged `file://` page, or the dev-server origin in dev) plus `memry-file:`. External `http(s)`/`mailto` links cancel the navigation and open in the OS browser; `javascript:`, `data:`, `file:` and unknown schemes are denied outright. Subframes stay permissive for `http(s)` — the CSP `frame-src` directive is the origin gate for embeds like youtube-nocookie — while local and script schemes remain blocked there too.

### Identifying the embedder for http(s) embeds

The packaged renderer is loaded with `loadFile()`, so the note document's origin is `file://`, and Chromium sends no `Referer` from a `file://` document to an https subframe. YouTube refuses to configure its player for an embedder it cannot identify: the embed HTML comes back carrying `ERROR_CODE_EMBEDDER_IDENTITY_MISSING_REFERRER`, and the player renders "Error 153 — Video player configuration error" instead of the video.

An `onBeforeSendHeaders` handler (`src/main/index.ts`, policy in `src/main/lib/embed-referer.ts`) names the app's own site as the embedder — `Referer: https://memrynote.com/` — on a youtube-nocookie request that carries no referrer of its own. Only the `file://` subframe load arrives bare: the dev-server document's `http://localhost` origin, and every request the player itself makes from inside the loaded frame, keep their own referrer and are left untouched. That asymmetry is also why the bug is unreachable in dev.

### What a note stores for an attachment

A note never stores the absolute `memry-file://` URL. That URL carries one machine's vault path, so the same note on a second device resolves it to nothing. The markdown stores a path to the attachment inside the vault:

- `![caption](../attachments/<noteId>/abc123-photo.png)` for an image
- `<!-- file:{"url":"../attachments/<noteId>/abc123-plan.pdf", …} -->` for the file block

Desktop writes these paths relative to the note. Mobile may write the same
attachment as `attachments/<noteId>/filename`, relative to the vault root.
Desktop accepts both forms when it reads a note. It treats the second form as a
vault-root path only when `<noteId>` matches the note being read. Other plain
relative paths keep their note-relative meaning.

`saveAttachment` (`src/main/vault/attachments.ts`) builds that ref for every caller — the editor's paste/drop, sidebar drops, and every importer — by looking the note's own path up in the index. A note the index cannot place (an importer writing assets before the note exists) falls back to the absolute URL and logs it; that is the shape attachments had before, so nothing is left worse off. Attachment bytes are unaffected either way: sync moves them by the note's `attachments/<noteId>/` folder, not by parsing URLs.

Nothing is rewritten on disk during this read. Notes written by older versions
keep their absolute URLs and keep rendering on the device that wrote them.

The relative ref resolves back to a `memry-file://` URL at render time only, so the vault stays readable by Obsidian:

- Built-in image/video/audio blocks go through BlockNote's `resolveFileUrl` (`createNoteFileUrlResolver` → `resolveNoteRelativeUrl`).
- The `file` block is a custom spec that renders its own URL, so the same resolver reaches it through `note-file-url-context.tsx`. The resolved URL is never written back to the block's props — that would put the machine path back into the markdown.
- Only the note page passes the note's path as a prop; the journal, canvas cards and a project's home note look it up by note id, from the same index row the write side reads.

Because note-relative refs point from the note's folder and attachments stay under `attachments/<noteId>/`, moving a note to a different folder would leave those refs pointing at the wrong place. `moveNote` therefore re-points them: it resolves each note-relative ref against the _old_ note folder and expresses the same target relative to the new one (`rewriteNoteRefsForMove` in `@memry/editor-schema/note-refs`, shared with the CLI's `notes move`). A mobile root-relative ref for the moved note stays unchanged. When a block moves to another note, the same function converts that root-relative ref to a ref relative to the target note. The function covers both the `![alt](ref)` image embed and the `<!-- file:{"url":…} -->` marker, whose other members stay byte-identical. Refs with a URL scheme, root-anchored refs, refs that climb above the vault root, and wiki-links stay exactly as written by this function. Inbound path-form wiki-links (`[[Folder/Note]]`) are a separate rewrite: `moveNote`, `renameNote` and a folder rename (`moveIndexedNotesWithFolder`) all call `rewriteInboundWikiLinks` in `vault/rename-link-rewrite.ts`, which rewrites each source note through the shared `rewriteWikiLinksToNote`.

Two properties that matter more than the arithmetic:

- **A move that changes nothing writes nothing.** A rename inside one folder, or a move that leaves every ref resolving, skips the file write entirely — no `mtime` churn, no snapshot, no sync traffic. A percent-encoded ref keeps its original escapes rather than being re-encoded.
- **The open editor is corrected too.** Main owns the note's Y.Doc and keys it by note id, so a move never invalidates it; the doc would still hold the pre-move body and the next CRDT write-back would put it straight back over the corrected file. `moveNote` pushes the rewritten body into the live doc with `replaceNoteBodyInCrdt` right after the write, the same order `applyTemplateToNote` uses.

A block's **Move to** appends markdown to the end of the target note's file, so its target is
always a markdown note. The picker leaves out image, PDF, audio and video notes, and
`appendBlocksToNote` refuses one with `errors:note.appendIntoBinary`, which the editor shows
as a toast. The block stays in its note. Before this refusal, a block moved into a binary note
was written as markdown over the file's bytes. Both sides decide with `isBinaryNoteRow`
(`packages/shared/src/file-types.ts`), so a binary row that an older build saved as markdown
is refused too.

### Note rows made of attachment files

No note lives in the vault-root `attachments` folder. The indexer and the watcher skip it, and
one check, `isInAttachmentStore` in `packages/shared/src/attachment-store.ts`, decides that for the
indexer's walk, the watcher's `ignored` matcher and the watcher's add handler. The check reads
the path relative to the vault with either separator.

A read by path makes no note there either. `getNoteByPath` (`src/main/vault/notes-crud.ts`)
answers `notes.getByPath`, from the app and from an agent through `vault_desktop_read`. For a
path the index does not hold, it reads the file and indexes it as a markdown note. It does that
only for a `.md` file outside the attachment store. Any other path with no row reads as not
found (`null`) and gets no row. Before this check, `notes.getByPath` on
`attachments/host/k3f9x2-photo.png` made a markdown note of the image, with the image's bytes as
its text. An image, PDF, audio or video file in a note folder gets its binary row from the
indexer or the watcher. A path that has a row still reads that row.

Builds before this check missed the folder on Windows. Chokidar hands the matcher paths with
forward slashes there, and those builds compared them to a path with backslashes. So every
image or PDF pasted into a note on Windows became a note of its own. For example, a paste into
the note `host` wrote `attachments/host/k3f9x2-photo.png`, and the watcher then made an image
note with that path. That note synced, and every device that pulled the record made a row for
it too (#5607).

These stray rows are cleaned up on each device, locally:

- **At vault open**, `forgetStrayAttachmentRows` (`src/main/vault/stray-attachment-rows.ts`)
  removes every binary row whose path is in the attachment store. It removes the index and
  canonical rows, the sidebar position, the queued sync items and uploads, the owed CRDT
  bodies and the CRDT doc. It also removes the `attachment_files` and `note_body_sync` rows
  keyed by the stray's id, which record the upload and the body pushes the server took for
  it. Every reader of those rows looks up a note this device still syncs, and the stray's id
  is declined, so nothing reads them again. The host note's rows for the same file stay. It
  runs before the removal replay, which would otherwise take a
  stray row whose file went missing for a delete. It needs the CRDT store, so with no store
  open the rows stay until the next open. With no stray row it does nothing, so it runs at
  every open.
- **No file is touched.** The file is the embed of the note that pasted it, and that note
  still shows it.
- **No delete is synced.** A peer on an older build unlinks a deleted note's file when it
  applies the delete, and here that file is another note's embed. The pass records each id as
  declined (`declinedSyncRefs` in `sync_state`), so the manifest check does not fetch the
  record back. The note handler declines a binary record whose folder is in the attachment
  store, so a pull does not make the row again. A delete of such an id that arrives later is
  skipped: there is no row, and no file is touched.
- **The server keeps the records and their blobs.** Each stray record also uploaded a copy of
  the file. The server stores ciphertext, so it cannot tell a stray from a note, and a device
  can remove one only by syncing a delete, which a peer on an older build applies by
  unlinking the file another note embeds.

A stray row this device still holds is protected the same way. The sync runtime starts beside
the vault-open pass, and with no CRDT store open the pass waits for the next open, so nothing
of a stray leaves the device whichever runs first:

- The record push retires a queued record of a stray unsent (`retireStrayAttachmentRecords`
  in `src/main/sync/engine/push-stray-guard.ts`), whatever queued it: an older build, a
  recovery pass or an edit.
- The note-body outbox drops a binary note's queued body rows unsent. An older build queued
  them for the doc it made of one.
- The upload outbox skips a stray's upload.
- Deleting a stray on this device drops the row and keeps the file, and queues no delete, now
  or deferred: the "never leaves this device" switch (`staysOnDevice` in
  `src/main/sync/content-sync-base.ts`) covers a stray as it covers a local-only note. The
  delete frees none of its blob either. The CLI's `notes delete` follows the same rule
  (`isAttachmentStoreRow`, shared with desktop).
- A peer's delete that applies here drops the row and keeps the file (`isAttachmentStoreRow`).

### Text colors in markdown

Editor colors persist in two Obsidian-compatible forms:

- **Block-level colors** (drag-handle menu) serialize as an HTML comment marker line before the block: `<!-- colors:{"textColor":"red"} -->` (`packages/shared/src/block-colors.ts`).
- **Inline colors** (formatting toolbar on selected text) serialize as raw HTML spans — `<span style="color:red">…</span>` / `background-color` — which Obsidian renders natively (`packages/shared/src/inline-colors.ts`). Because BlockNote's markdown pipeline drops both literal spans and inline color styles, both serializers route colored runs through markdown-inert tokens: wrapped before `blocksToMarkdownLossy` and swapped for span HTML after; masked before `tryParseMarkdownToBlocks` and re-applied as styles after. Spans inside fenced or inline code are left untouched. Files without markers or spans parse unchanged, and older app versions reading span-bearing files keep the text and lose only the color.

The pipeline is wired into both duplicated serializers: the renderer save path (`markdown-utils.ts`) and the main/CRDT path (`blocknote-converter.ts`).

### HTML comments in markdown

An author's `<!-- … -->` comment is kept in the document as an inline `htmlComment` node whose `source` prop holds the comment byte for byte (`packages/editor-schema/src/inline/html-comment.ts`). The editor shows a small muted marker in its place, never the text. A comment on its own line is a paragraph holding only the node; one inside or glued to a line of text stays in that paragraph, so an edit beside it changes only the edited line.

Both parse paths mask each comment into one `MEMRYCMT<word><hex>X` token before anything splits the note into lines (`maskHtmlComments`, `packages/shared/src/html-comments.ts`), so a multi-line comment holding blank lines, a heading or a fence stays one comment. `<word>` is drawn once per process, so note text that only looks like a token, such as `MEMRYCMT41X` in a note about Memry, stays text through the parse and the write-back. The serializer writes the node as the same token, and `normalizeSerializedMarkdown` turns it back into the comment last. The node writes its token only inside `writeHtmlCommentTokens`, which the renderer and main markdown writers wrap around `blocksToMarkdownLossy`. Every other external HTML export, the clipboard's `text/html` and the markdown BlockNote derives from it for `text/plain` included, writes the node as an empty span, so a token never leaves the process. A paste into another note gets the comment back from the `blocknote/html` flavor, whose node carries `source` as an attribute. Comments inside fenced code or code spans stay code. Memry's own marker comments (block colors and alignment, table layout, file and nesting markers, writing tools markers) keep their own readers. A build that predates the node finds it unrepresentable and keeps the note's file unchanged.

### Layout markers in markdown

A block's text alignment has no markdown syntax either, so it travels the same way the block colour marker does: a comment line immediately above the block it describes.

```text
<!-- align:center -->
Centred paragraph
```

`center`, `right` and `justify` are the only values written. `left` is BlockNote's default and is never written, so every note already in a vault keeps exactly the bytes it has, and a block that has never been aligned adds nothing on its next save. The three values are also the only ones the parser matches, so a hand-written `<!-- align:left -->` or any other HTML comment is not claimed as a marker and takes whatever path the markdown pipeline already gives an unrecognised comment. The marker attaches to the block on the next line only; a following block is unaffected.

Colour, alignment and table layout markers share one registry (`packages/shared/src/block-markers.ts`), which fixes their on-disk order (colours, table colours, table cell alignment, alignment, table layout) so a block carrying more than one always writes the same bytes. Both serializers read and write through the registry, the renderer save path and the main/CRDT path alike. `textAlignment` is one of BlockNote's `defaultProps`, so ProseMirror's `computeAttrs` keeps it across the CRDT hop with no schema change on either side.

An older app version reading a marked file drops the comment line on its next save and shows the block left-aligned. A toggle's own alignment is not written: toggle regions are split off before the marker-line scanner runs, and the splitter lifts only the colours line. A callout under a marker is claimed as a callout on both paths: the renderer's blockquote splitter treats the marker lines above a `> [!type]` run as part of that block, lifts them onto the claimed run, and applies them to the callout, which is also what makes a coloured callout read back on the renderer path.

A table's column widths travel the same way. GFM has no column width, so a table somebody has dragged wider carries a marker of its own:

```text
<!-- table-layout:{"columnWidths":[120,null]} -->
| Name | Status |
| ---- | ------ |
| Ship | Done   |
```

One slot per column, in column order. A column nobody has resized is `null`, and a table whose slots are all null writes no marker at all, so every table already in a vault keeps its bytes. When a table carries cell colours too, the layout marker sits after the `table-colors` line, which is the registry order.

The column count that wins on read is the parsed table's own, not the marker's. A marker naming fewer columns than the table has is padded with the widths BlockNote chose, and one naming more is truncated, so a column added or removed in another markdown editor degrades to a width that moved rather than to a rejected note. A malformed marker (a `columnWidths` that is not an array of positive finite numbers or nulls) is not claimed at all and stays a foreign comment.

A table cell's alignment lives on the cell, not the block, so an aligned table carries `<!-- table-align:{"1:0":"center"} -->`, keyed `row:column` like `table-colors`. Only `center`, `right` and `justify` cells are written, so a table nobody has aligned keeps its bytes. A key naming a cell the table no longer has is skipped, and a marker holding any other value is not claimed and stays a foreign comment. An older app version does not claim the line: it shows the cells left-aligned and treats the line like any other foreign HTML comment.

There is no row height half to this. BlockNote's table content holds `columnWidths`, `headerRows` and `headerCols` and nothing about row sizes, so there is no row height in the block model to persist.

### Toggle blocks in markdown

BlockNote's HTML export writes a `toggleListItem` as a plain `<li>`, so a toggle used to reach the vault file as an ordinary bullet — the fold gone and every block nested under it flattened out beside it. Toggles therefore have an on-disk form of their own (`packages/editor-schema/src/blocks/markdown.ts`):

```markdown
<details data-memry-toggle>
<summary>Research notes</summary>

Hidden detail

![](../attachments/<noteId>/abc123-diagram.png)

</details>
```

The summary line holds the toggle's own inline markdown; everything nested under it lives inside the region, serialized by the same top-level walk — so nested toggles, images and blank-line gaps inside a toggle behave exactly as they do on a page. A toggle carrying a non-default block colour gets the `<!-- colors:{…} -->` marker line immediately above the `<details>`.

A toggle left expanded is written as `<details data-memry-toggle open>`, using HTML's own `open` attribute, so GitHub and Obsidian render the section unfolded too. The fold is a block prop (`open`, default `false`) rather than editor state: BlockNote keeps it in `window.localStorage` under the block's id, which is per-device and keyed by an id that is minted fresh on every markdown parse, so a fold set there survived neither a re-open nor a sync. The attribute is written only when the toggle is expanded, which is what keeps every collapsed toggle already on disk byte-identical on its next save. Both processes register the block — ProseMirror drops any attribute its schema does not declare, so a spec on one side only would strip the fold on every write-back — and an older app version reading a file with the attribute simply shows the toggle collapsed.

`<details>`/`<summary>` is valid HTML inside GFM, so GitHub and Obsidian render the note as a real collapsible section rather than as markup.

The `data-memry-toggle` attribute is what makes the block Memry's. A bare `<details>` block written by hand in Obsidian is left exactly as the author wrote it: claiming it would run its body through BlockNote's markdown parser, and anything that parser cannot represent comes back different — write-back byte-compares, so that difference would rewrite a file Memry never wrote. A toggle quoted inside a code fence is left as code for the same reason.

Toggle regions are split off before the blank-line and marker-line scanners run, because those read one line at a time and would shred a toggle body apart at its own paragraph gaps. As with colors, both serializers carry it: the renderer save path (`markdown-utils.ts`) and the main/CRDT path (`blocknote-converter.ts`).

A toggle nested under a _list item_ still reaches markdown through the block-nesting markers and flattens to a bullet, as it always has.

## Concurrency

better-sqlite3 is synchronous and single-process. The main process is the only writer. The renderer never touches SQLite directly — all reads and writes go through IPC.

In the Tauri app the renderer cannot reach SQLite either. Each database has one writer and four readers in the app process, as [The Tauri app](#databases) describes.

## Background Polling (Shared Minute Tick)

Three features watch the clock rather than an event: due reminders, snoozed inbox items that should
resurface, and the daily inbox review nudge. They share one 60-second timer in
`main/lib/minute-tick.ts` instead of each owning an interval, so an idle app wakes the process once
a minute, not three times. The timer is `unref`'d — polling alone never keeps the process alive —
and it only exists while at least one poller is registered.

Each poller stays cheap when there is nothing to do:

- **Reminders** count pending/snoozed rows first. Zero means nothing can be due, so the due lookup
  is skipped and the tick costs one indexed count. The dock badge is only re-asserted when the
  count actually changes.
- **Inbox snooze** runs a single filtered query that returns no rows when nothing is due.
- **Inbox review** returns before touching the database when the reminder is disabled (the default).

All three also short-circuit when no vault is open. Add a new minute-cadence job by registering it
on the shared tick — do not start another interval.

## SQLite Memory Budget

The Electron main process opens both databases with bounded SQLite page caches. The Tauri app uses the same cache sizes (`crates/memry-core/src/storage/pragmas.rs`). The benchmark below was run on the Electron app.

- `data.db`: `PRAGMA cache_size = -8000` (about 8 MiB)
- `index.db`: `PRAGMA cache_size = -16000` (about 16 MiB)
- both databases use WAL, `synchronous = NORMAL`, and `temp_store = MEMORY`

SQLite never shrinks a page cache on its own, so the vault-open index build would otherwise leave
both caches at their cap for the rest of the session. `releaseDatabaseMemory()` runs
`PRAGMA shrink_memory` on both connections when that build finishes and again when the embedding
backfill settles.

The original caps were about 64 MiB for `data.db` and 128 MiB for `index.db`. A controlled
main-process benchmark with 15,000 notes, 5,000 tasks, 2,000 inbox items, FTS, graph links, and
`sqlite-vec` showed the smaller caches kept focused query latency flat while reducing the maximum
SQLite page-cache budget by about 144 MiB. Observed warm RSS was effectively flat because SQLite
does not preallocate the full cache cap. The later cut from 16 / 32 MiB to 8 / 16 MiB repeated the
benchmark four times per configuration and stayed within run-to-run noise on warm RSS (199.0 vs
199.2 MiB) and on every query p50. It lowers the ceiling for large vaults, not typical RSS.

| Configuration                               |  Warm RSS | Search p50 / p95 |  Graph p50 / p95 | Tasks p50 / p95 | Inbox p50 / p95 | Vector p50 / p95 |
| ------------------------------------------- | --------: | ---------------: | ---------------: | --------------: | --------------: | ---------------: |
| 64 MiB data / 128 MiB index / `MEMORY` temp | 173.1 MiB |   8.86 / 9.56 ms | 35.56 / 40.95 ms |  0.83 / 1.12 ms |  0.19 / 0.24 ms |   0.34 / 0.46 ms |
| 16 MiB data / 32 MiB index / `MEMORY` temp  | 174.1 MiB |   8.75 / 9.33 ms | 34.45 / 37.65 ms |  0.74 / 0.92 ms |  0.18 / 0.19 ms |   0.30 / 0.58 ms |

`temp_store = MEMORY` stays in place because an isolation run with smaller caches and `FILE` temp
store did not reduce RSS in the smaller smoke benchmark and slightly worsened graph p50. Re-run the
benchmark when search, graph, inbox, or vector query shapes change:

```bash
pnpm --filter @memry/desktop db:benchmark -- --iterations 25
```

## Native Media Processing

Image, PDF, and video thumbnail generation stays local, but the native image stack is not part of
the always-on main process. The desktop app starts an image-processing utility process only when
thumbnail or inbox image metadata work is requested. That worker owns the lazy `sharp` / `libvips`
load, returns the generated metadata or thumbnail bytes over IPC, and shuts down after it has been
idle.

The bridge to that worker is bounded. At most four requests are in flight at once; anything beyond
that waits in a queue in the main process and is dispatched as earlier results come back. Only
dispatched requests carry the 60-second request timeout, so a large import cannot time out while it
is merely waiting its turn. The wait queue itself is capped at 256 requests — past that, new image
work is rejected with a "busy" error rather than growing the queue, which callers surface as a
missing thumbnail or basic file metadata. Every request is settled exactly once, including when the
worker crashes or is stopped.

## CRDT Store Preflight

This section describes the Electron app only. The Tauri app has no LevelDB store.

The Yjs store (`leveldb/`) is opened through `classic-level`, a native binding that can abort the
whole process instead of throwing — no JS error, nothing to catch. So it is exercised in a disposable
child process first (`crdt-preflight.ts`), against the real store directory, and only loaded in main
if that child survives. A store whose on-disk state aborts the binding (a torn LDB or MANIFEST from a
past crash) is quarantined to `leveldb.broken-<timestamp>` and re-probed once on a fresh directory: if
that passes, the data was the problem and the fresh store is kept; if it fails too, the binding is the
problem and the original is moved back.

When neither works, the CRDT layer runs **in memory**. Notes still load from vault markdown and still
write back to disk — markdown remains the source of truth — but merge history is not persisted across
launches. The log line is:

```
CRDT persistence unavailable — continuing in-memory (notes still load from vault files)
```

The child is forked twice on failure. The first attempt is an Electron `utilityProcess`; on some
Windows installs that dies during Chromium/crashpad startup before any of our code runs, which says
nothing about the store, so it is retried as a plain node child (`ELECTRON_RUN_AS_NODE`) that boots no
Chromium at all. Which transport produced the verdict matters when reading telemetry: a failure
reported with `transport: node` means the Chromium-free fallback failed too, so the binding is broken
on that machine rather than the utility process merely failing to start.

Because the preflight child is _expected_ to die in the recovered case, its `child-process-gone` report
(`Utility:crashed:CrdtPreflight`) does not indicate breakage. The event that does is
`app_error_seen` with `errorCode: CRDT_PERSISTENCE_UNAVAILABLE:<stage>`, emitted only when the store
genuinely could not be opened.

## better-sqlite3 ABI Quirk

This applies to the Electron app only. The native module must match the JS runtime. If you see `ERR_DLOPEN_FAILED`, rebuild for the right target:

- **Node tests**: `pnpm rebuild better-sqlite3`
- **Electron app / E2E**: `bash apps/desktop/scripts/ensure-native.sh electron`

Using the Node fix for Electron leaves vault open silently failing — the app falls through to the welcome screen.
