# IPC Boundary

Renderer ↔ main process communication is type-checked end-to-end by shared contracts.

The sections up to [Tauri app](#tauri-app) describe the Electron app (`apps/desktop`). The Tauri app (`apps/desktop-tauri`) has no preload and no main process in JavaScript. Its boundary is described in [Tauri app](#tauri-app), and its processes in [Desktop Runtime (Tauri)](/architecture/desktop-runtime).

## Shape

```
┌──────────────┐         ┌─────────────┐         ┌──────────────┐
│   renderer   │ ──IPC── │   preload   │ ──IPC── │     main     │
│  (window.api)│         │ (typed surf)│         │  (handlers)  │
└──────────────┘         └─────────────┘         └──────────────┘
        │                                                │
        └─────── packages/contracts (Zod) ───────────────┘
```

- **Contracts** live in `packages/contracts` and are Zod-typed.
- **Preload** exposes a typed `window.api` surface (no Node access in renderer).
- **Main** registers handlers against the same contract types.

## Files Worth Knowing

```
packages/contracts/
├─ ipc-channels.ts         # channel name constants
├─ <domain>-api.ts         # request/response Zod schemas
└─ telemetry-api.ts        # telemetry surfaces

apps/desktop/src/preload/
└─ index.ts                # window.api surface

apps/desktop/src/main/ipc/
└─ <domain>-handlers.ts    # one file per domain
```

## Invoke Map

`pnpm ipc:generate` regenerates the typed invoke map from contract types. `pnpm ipc:check` runs the typecheck that validates renderer↔main alignment.

When to run:

- After adding or renaming a channel
- After changing a request / response Zod schema
- Before opening any PR that touches the boundary

## Adding a New Channel

1. Add a channel constant to `packages/contracts/ipc-channels.ts`.
2. Define request and response Zod schemas in `packages/contracts/<domain>-api.ts`.
3. Add a handler in `apps/desktop/src/main/ipc/<domain>-handlers.ts`.
4. Expose the call on `window.api` via the preload script.
5. Run `pnpm ipc:generate && pnpm ipc:check`.
6. Use it from the renderer.

## Error Propagation

Renderer-side IPC errors carry Electron noise (stack frames, channel names). Always strip with:

```ts
import { extractErrorMessage } from '@/lib/ipc-error'

try {
  await window.api.notes.create(...)
} catch (err) {
  toast.error(extractErrorMessage(err, 'Could not create note'))
}
```

## Logging

Both sides use `createLogger(scope)` from electron-log. Never `console.*`.

```ts
import { createLogger } from '@/lib/logger'
const log = createLogger('NoteService')
log.info('created note', { id })
```

## Ownership Rules

- The main process owns SQLite, Yjs `Y.Doc`s, and the file system.
- The renderer owns UI state, tabs, and the BlockNote editor.
- CRDT updates flow renderer → main via the Yjs IPC provider; updates are tagged with `sourceWindowId` and Y.Doc origin parameters to prevent loops.

## Response Shape Narrowing

A handler that some caller invokes over the whole vault has to answer two different questions: "give me a row I can display in detail" and "give me just enough to draw a list entry". Answering both with one fat shape means the second caller pays for fields it never reads — on every fetch, and again on every cache invalidation.

`notes:list` is the worked example. The sidebar tree is the only caller that asks for the entire vault (`useNoteTreeData` requests `limit: 10000`), it re-fetches on every note create/update/rename/move, and it renders only `path`, `title`, `modified`, `tags`, `emoji`, `localOnly`, and `fileType`. The full row additionally carries a ~200-character `snippet` plus `mimeType`/`fileSize`, none of which reach the screen. So `NoteListSchema` takes an optional `fields: 'full' | 'tree'`, and `listNotes` builds the trimmed row when it is `'tree'`.

Two properties make this shape kind of narrowing safe to add to a shipped channel:

- **The flag is `.optional()`, not `.default()`.** A caller that omits it gets a byte-identical response to the one it got before the flag existed, so no existing consumer — renderer, MCP tool, or handler test — has to change or even know.
- **Only already-optional fields may be dropped.** A narrowed row stays a valid instance of the same response type, so it can flow into any consumer of that type without a guard and without a second interface to keep in sync. If a field a caller may rely on unconditionally has to go, that is a different, breaking change and needs its own type.

Put the flag in the query key on the renderer side (`notesKeys.list(options)` already includes the whole options object). The two shapes then cache separately, and a narrowed fetch can never overwrite a full-shape consumer's cache entry with rows missing the fields it reads.

Push the narrowing all the way down to the query, not just the mapping step. Dropping a field while building the response still makes SQLite read it and the driver marshal it into JS first. `listNotesFromCache` therefore takes a matching `shape: 'full' | 'tree'` and issues a narrowed `SELECT` for `'tree'`; for 500 rows that cuts the marshalled row data from 315 kB to 111 kB, at roughly half the query wall time. The narrowed row is deliberately a different, smaller type than the full row rather than a lie about the full one, and `'full'` stays the default so every other caller of the query keeps the whole row.

## Main → Renderer Broadcasts

Main-process code that fans an event out to every open window — sync status, task and calendar change events, inbox capture/filing/snooze/transcription events, search and embedding progress, updater state, reminders, agent events, and FTS rebuild progress — goes through `broadcastToAllWindows(channel, data)` in `src/main/lib/window-broadcast.ts`. The helper skips destroyed windows: short-lived windows (splash, quick capture, print/export) can still appear in `BrowserWindow.getAllWindows()` after destruction, and an unguarded `webContents.send()` throws — inside a sync item handler that throw escapes `ctx.emit` within the item's DB transaction and rolls it back. Use the helper instead of hand-rolling a `getAllWindows()` loop.

The helper also contains a per-window delivery failure: a window that dies between the guard and the send is logged and skipped, so the remaining windows still receive the event and the throw never reaches a caller that is mid-transaction. Payload arity is forwarded as given, so a zero-payload broadcast such as `broadcastToAllWindows('quick-capture:open')` reaches the renderer with no payload argument.

The oxlint rule `memry/no-window-fanout` (`tools/oxlint/memry/`) over `apps/desktop/src/main/**` rejects `for...of` and `.forEach` fan-out loops written directly against `BrowserWindow.getAllWindows()`, so the hand-rolled pattern cannot come back. Loops over a deliberate _subset_ of windows are a different thing and stay allowed — for example `crdt-provider` iterates a doc's own `windowIds` and must skip the source window to avoid an IPC echo, which a fan-out would break.

Picking a single window (focusing the app from a notification click, targeting the sender) is also not a fan-out. Those sites take the first _live_ window — `BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())` — rather than `getAllWindows()[0]`, which throws when the window at index 0 has been destroyed.

### Agent Chat streaming deltas

`agent:event` is one channel carrying two very different traffic shapes. Turn-lifecycle events (`message_upserted`, `conversation_updated`, `tool_call_*`, `turn_completed`, `turn_error`) are per turn and still fan out to every window through `broadcastToAllWindows`. `assistant_text_delta` and `assistant_reasoning_delta` are emitted once per token, and a window that does not display that conversation would run the whole agent reducer for text it never renders, so `broadcastAgentEvent` in `src/main/agent/runtime/event-bus.ts` addresses those to the windows that do.

Each window reports what it shows over `agent:setStreamTarget` (`{ conversationId: string | null }`, `null` meaning Agent Chat is open with nothing selected). `AgentProvider` sends it whenever its active conversation changes; main keys the report by `BrowserWindow.id` — the same id the renderer already sends as `sourceWindowId`.

Three properties keep the narrowing safe:

- A window that has never reported is _unknown_, not uninterested. While no live window has reported at all — bootstrap race, agent runtime still lazy-starting — deltas broadcast exactly as before, so a failed registration degrades to the old fan-out rather than to a transcript that never fills in. `agent:setStreamTarget` is answered by the lazy and unavailable handler sets too, so a window that mounts Agent Chat before the runtime exists still becomes known.
- Targeting is per conversation, not per turn, so two windows showing the same conversation both stream. A window skipped mid-stream is never stranded either: the terminal `message_upserted` carries the full text and still goes to everyone.
- Sends are guarded per window like the fan-out helper, and window ids that are no longer live are pruned on each delta, so a window destroyed mid-turn neither throws into the turn loop nor leaves an entry behind.

### Subscribing to a broadcast from the renderer

A high-frequency broadcast must not be subscribed to per component. `useAppUpdater` originally kept `useState` per instance, so its five mounted consumers each ran `updater.getState()` on mount, each registered `onUpdaterStateChanged`, and each re-rendered on every `download-progress` tick — including the one at the App root, which re-rendered the whole tree several times per second during a download.

The pattern to follow is in `src/renderer/src/hooks/use-app-updater.ts`:

- One module-level snapshot behind `useSyncExternalStore`. The first consumer opens the single subscription and does the single `getState()` round-trip; later consumers reuse both.
- Drop the snapshot when the last consumer unsubscribes, so a remount re-reads from main instead of rendering an arbitrarily stale value. Never cache a "nothing to report" result past that.
- Export a selector hook (`useAppUpdaterSelector`) for consumers that need one field. Selectors must return a primitive or an already-stable reference — `useSyncExternalStore` compares with `Object.is`, so returning a fresh object each call loops.

### The `settings:changed` echo

`settings:changed` is broadcast to **every** window, including the one whose write produced it, and the echo must stay that way. A single window holds many independent instances of the same settings hook — `useGeneralSettings` alone has 28 consumer files, each with its own `useState` and no shared context — and only the instance that called `updateSettings` applies the change optimistically. Excluding `event.sender` from the fan-out, or having the renderer drop the event by a `sourceWindowId`, would leave every sibling instance in the writer's own window stale until reload. That is the opposite of the `crdt-provider` case, where the source window genuinely must be skipped.

The redundant work is therefore removed at the value, not at the sender. Subscribers merge the payload through `mergeSettingsPatch(prev, patch)` in `src/renderer/src/lib/settings-patch.ts`, which returns `prev` **by identity** when every patched key already matches. React then bails out of the state update without re-rendering children or firing effects, so an echo that carries nothing new is free. The tabs `UPDATE_SETTINGS` reducer does the same and returns the existing state object unchanged.

This matters most on the sync path: `sync/item-handlers/settings-handler.ts` re-broadcasts the whole merged `general` / `editor` / `inbox` group on every applied settings item, not only the fields that differ, so without the identity check each apply re-rendered every settings consumer in every window. React cannot use its eager-state shortcut on the first dispatch after a real state change, so that one still renders the hook's own component once before bailing out; every subsequent no-op echo costs zero renders.

Write the merge as `setSettings((prev) => mergeSettingsPatch(prev, value))`, never `setSettings((prev) => ({ ...prev, ...value }))` — the spread mints a new object every time and defeats the bail-out. The comparison is shallow, matching the merge it guards; groups whose values are nested objects (keyboard bindings arrive as fresh references over IPC) simply never hit the bail-out, which is correct rather than a missed update.

## Main → Renderer Request/Response

Two main-process handshakes need an _answer_ from one specific window rather than a fan-out: `mainToRendererInvoke` in `src/main/lib/window-rpc.ts` (Vault MCP tools asking a window for the current note, a desktop API call, a canvas write) and the shutdown flush in `src/main/index.ts`, which asks each window to persist pending edits before the app quits. Both reply over `ipcMain`, which is process-wide, so both follow the same two rules.

**Scope every reply to its request.** `mainToRendererInvoke` gives each call its own response channel (`main:invoke:response:<uuid>`); the flush handshake shares one `app:flush-done` channel and carries the request id in the payload. Both then also compare `event.sender` against the window that was asked. Without the sender check a renderer could answer on another window's behalf — for the flush that means a window gets torn down with unsaved edits still in flight. A reply from an unexpected sender is dropped, never treated as a settled answer.

**Never leave a listener behind, and never scale listener count with window count.** Node warns (`MaxListenersExceededWarning`) past ten listeners on a single channel, so the flush keeps one shared `app:flush-done` listener plus a map of pending request ids: it attaches when the first flush starts and detaches when the last one settles, whether that was a reply or the 2 s timeout. A per-call listener is fine on a per-request channel, but it has to be released on every exit path — `mainToRendererInvoke` drops its listener on reply, on timeout, and as soon as the target `webContents` is destroyed, so a window closed mid-call resolves `null` right away instead of parking a listener for the rest of the timeout.

## Tauri app

The Tauri app (`apps/desktop-tauri`) has no preload and no Zod check at the boundary. The renderer calls generated functions, `commands.*` in `src/generated/bindings.ts`, and each one invokes a `#[tauri::command]` in `src-tauri/src/commands/<domain>.rs`. A command parses its arguments, calls one service method in `crates/memry-desktop` and maps the error. `pnpm ipc:generate` writes the bindings from the Rust types, and `pnpm ipc:check` fails when they are stale. [Desktop app (Tauri)](/contribute/desktop-tauri#add-a-command) shows how to add a command.

A command name is the Electron channel name with `:` and `-` turned into `_` and camelCase into snake_case: `notes:set-local-only` is `notes_set_local_only`, and `journal:getEntry` is `journal_get_entry`. The renderer's services (`src/renderer/src/services/notes-service.ts`, `journal-service.ts`, `tags-service.ts` and the others) keep the Electron method names and shapes, so components did not change. A call no step has ported yet still goes to `window.api`, which rejects it with `NotPortedError`.

A failed command throws `CommandError { kind, code, message }`. `extractErrorMessage` reads it, and `lib/ipc-error.ts` maps known codes to translated text, for example `note_too_large_to_sync` and `note_edit_kept`.

The command and event lists are in `src-tauri/src/registry/<area>.rs`, one file per area, and `src-tauri/src/registry.rs` joins them. A command that touches a database or a file runs that work on Tauri's blocking pool through `commands::blocking` (`src-tauri/src/commands/mod.rs`).

The Rust side owns what Electron's main process owned in [Ownership Rules](#ownership-rules):

- `memry_desktop::session` (`crates/memry-desktop/src/session/`) owns the open vault and its `data.db` and `index.db`.
- `memry_desktop::editor` (`crates/memry-desktop/src/editor/`) serves the note and journal Yjs documents that the core's `Editor` keeps. A window's updates arrive through the `crdt_*` commands in `src-tauri/src/commands/editor.rs`, and `EditorHost` sends each update to every other window that holds the document.
- `memry_desktop::vault` (`crates/memry-desktop/src/vault/`) owns every read and write of the vault folder.
- The renderer owns UI state, tabs and the BlockNote editor.

### Events

Each event is a Rust struct in `src-tauri/src/events/<area>.rs` that derives `tauri_specta::Event` and is named `<Domain><Noun><Verb>Event`, for example `CalendarChangedEvent`. tauri-specta derives the wire name, and the renderer subscribes with the generated `events.<name>.listen()`. No code calls `emit` directly. `events::broadcast` sends an event to every window once, and `events::send_to` sends it to one window (`src-tauri/src/events/mod.rs`). A failed delivery is logged and dropped, because the sender may be inside a database transaction.

### Bytes and streams

Bytes do not go through JSON. A command that takes a `tauri::ipc::Request` or returns a `tauri::ipc::Response` is listed in `COMMANDS` in `src-tauri/src/binary.rs`. These commands stay out of `bindings.ts`, and the renderer calls them through `lib/ipc-binary.ts`. A request carries its JSON metadata in the `x-memry-meta` header.

A command that streams results to its caller takes a `tauri::ipc::Channel`. The editor host sends document updates to each editor window on one ([CRDT & Notes Sync](/architecture/crdt#the-tauri-editor)), and the agent chat stream and the large-file scan use one each.

### Notes, folders and journal

The notes domain is split by module: `notes.rs`, `folders.rs`, `journal.rs`, `properties.rs`, `property_definitions.rs`, `tags.rs`, `templates.rs`, `custom_icons.rs`, `unsplash.rs`, `vault_index.rs` and `vault_files.rs`. What the services do is in [Notes and Folders (Tauri)](/architecture/notes-and-folders).

An event carries ids and small hints, and the renderer refetches what it shows. The note events (`NoteCreatedEvent`, `NoteUpdatedEvent`, `NoteDeletedEvent`, `NoteRenamedEvent`, `NoteMovedEvent`) have one sender, `src-tauri/src/shell/note_events.rs`. It turns the vault tier's row facts into events, so a note the app created and a file that appeared in Finder go out the same way. The fact's change source decides the event's `source`:

| Change source | Cause                                                                        | Event                                                                                                            |
| ------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `Save`        | The editor's save                                                            | `NoteUpdatedEvent`, source `internal`                                                                            |
| `AppEdit`     | An edit the app makes outside the editor (a link rewrite, a template apply)  | `NoteUpdatedEvent`, source `external`, so an open editor shows it                                                |
| `Watcher`     | A change made outside the app                                                | Sent, source `external`                                                                                          |
| `App`         | The app created, removed or renamed the file, or the write-back wrote a body | Create, delete and rename go out with source `internal`. A body write (`Changed`) sends nothing.                 |
| `Walk`        | What the open walk found                                                     | None. The index pass after the walk sends `VaultIndexProgressEvent`, and the renderer refetches its lists on it. |

When the forwarder falls behind, it sends one `NoteEventsDroppedEvent` in place of the facts it missed, and the renderer refetches its note lists, its tags and every note it shows. Electron has no such event, because it sends every event.

Journal events follow the same rules in `shell/journal_events.rs`, but only for changes made outside the app. The app's own day saves send `JournalEntryUpdatedEvent` from their command, because an `external` update drops what an open editor has not saved. `JournalEventsDroppedEvent` is the journal's dropped-events signal.
