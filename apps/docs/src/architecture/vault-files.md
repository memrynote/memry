# Vault Files (Tauri)

How the Tauri app (`apps/desktop-tauri`) keeps the Markdown files of a vault and the note documents in step. The code is in `crates/memry-desktop/src/vault/`. The Electron app does the same work in `apps/desktop/src/main/vault/` and `src/main/sync/crdt-writeback.ts`, described in [Local Storage](/architecture/local-storage) and [Markdown Write-Back](/architecture/crdt#markdown-write-back). How the app's own note, folder and journal operations use this tier is in [Notes and Folders (Tauri)](/architecture/notes-and-folders).

## The problem

A note lives twice. Its text is a CRDT document in `.memry/core/data.db`, which the editor and sync change. It is also a Markdown file in the vault folder, which you, another editor, Obsidian or a sync tool can change at any time. Each side must reach the other without losing a word.

For example: you type in a note, and a second later a sync tool replaces its file with an older copy. The app must not write your typing over the file blindly, and it must not take the old copy without keeping what you typed.

## Three parts

| Part       | Module             | What it does                                                                                                    |
| ---------- | ------------------ | --------------------------------------------------------------------------------------------------------------- |
| Watcher    | `vault::watch`     | Turns OS file events into facts: a file was added, changed, removed or renamed                                  |
| Consumer   | `vault::consumer`  | Applies those facts: records each file in the `note_files` table and feeds outside edits to the note's document |
| Write-back | `vault::writeback` | Writes a note's document to its file once the note is quiet                                                     |

`VaultTier` (`vault/consumer/tier.rs`) starts all three when a vault opens and stops them when it closes.

## The watcher

The watcher uses the OS file watcher through the `notify` crate: FSEvents on macOS, `ReadDirectoryChangesW` on Windows and inotify on Linux.

- **What it ignores.** Names that start with a dot, the `attachments` folder at the vault root (a folder named `attachments` deeper down is watched), the exclude patterns of `.memry/config.json`, and file types the app does not open. An unsupported file is reported as such, for the activity log.
- **When it looks.** A path is looked at once it has been quiet for 150 ms, so a file still being written is read once, when it is complete. A path that never goes quiet is read after 5 seconds.
- **What counts as a change.** The watcher hashes the file and compares the hash with the `note_files` row. Saving the same bytes again is not a change. An editor's atomic save (a temp file renamed over the note, or the note moved aside and written again) is one change of the same note.
- **Renames.** A removed note whose bytes show up at another path within 500 ms is a rename, so the note keeps its id. This also works for files moved while the app was closed: the start rescan pairs them.
- **The app's own writes.** The write-back tells the watcher what it is about to write (`EchoGuard`), so the app's own write never comes back as an outside edit.
- **A vault that goes away.** The vault counts as there while `.memry/core/data.db` is a file. When it is not, for example because a drive was unplugged, the watcher reports no removals and checks every 2 seconds. When the vault is back, the watcher starts again and rescans.
- **Many files gone at once.** When a rescan finds more than 20 files missing and they are more than 25 % of the `note_files` rows it checked, it reports no removal. It also reports none when its walk of the vault was cut short. This keeps a half-mounted or half-copied vault from deleting notes on every device.
- **Lost events.** Some OS watchers drop events without saying so. The watcher then rescans: after an overflow, after a burst of events on Windows, every 10 minutes on Windows, and every minute after any watcher error.

Known limitation: on Linux, when the inotify watch limit (`fs.inotify.max_user_watches`) runs out, the folders past the limit get no live events. A rescan 2 seconds after the error, and then one every minute, finds their changes. The app logs `the vault watcher failed` with `limit=true`, but it shows you no notice yet; the notice comes with Step 14 (#3531). To get live events back, raise the limit, for example `sudo sysctl fs.inotify.max_user_watches=524288`, and reopen the vault.

## The consumer

The consumer is the one writer of `note_files`. A row holds the file's path, size and the hash of the text the note's document holds. For a file no row names, the consumer asks the note identity which note or journal day the file is (`notes/identity.rs`, described in [Which note a file is](/architecture/notes-and-folders#which-note-a-file-is)).

When a file changes outside the app, the consumer feeds the new text to the note's document and keeps the body it replaces as a version. The row's hash is recorded only after the document took the whole file. The write-back trusts that hash, so a hash recorded too early would let it write over text the document never had.

An outside edit that meets typing the file does not have yet (the write-back's 500 ms wait, or a write the edit refused) does not reach the document. The typing wins: the consumer keeps the outside file as a version, the write-back writes the typing over it, and the note page shows a toast that opens version history. Typing still on its way from an editor window counts too. Before the consumer applies an outside edit of a note that windows have open, the editor host asks each of those windows to send the typing it has not sent yet, and waits up to 1.5 seconds for their answers (`editor/typing.rs`). A window that does not answer in time counts as having no typing. The ask comes before the consumer takes the rows, so a window that does not answer holds up no other write. From its answer until the outside edit's frame applies, a window refuses new typing. Without that hold, a keystroke made before the frame reaches the window would land in blocks the edit deleted, and be lost. When the typing wins and nothing is fed, a release frame ends the hold instead, and a window lets go by itself after 2 seconds. An IME composition is never cut: a window that is composing answers only once the composition ends, and a composition that outlasts the wait is left alone.

Whether typing is ahead of the file is decided by the update log, not the clock. Each note row records how far the note's body log had come when the row was stamped (`note_file_marks`), so an edit stored in the same millisecond as the stamp still counts. A body that moved without changing its text, such as a link turned into a chip, does not count, and neither does a change of the file's frontmatter: only the body's text is compared. A row an older build stamped has no mark. For such a row the consumer writes the body over the outside file the way the write-back would, and the body counts as ahead unless that makes the file the row names.

## The write-back

**When.** A note's file is written 500 ms after its last edit. Every edit starts the wait again, so typing writes the file once, when you pause. After every pass, whether it wrote the file or not, the note's next pass waits 9 times what that pass cost, at most 5 seconds, so a large note does not keep a core busy while you type. Every quit and every vault close writes all waiting notes first (the `flush-writebacks` step of [Quit and Shutdown](/architecture/shutdown)).

**What.** A pass writes the file only when the file still has the bytes the document is known to hold. It keeps the file as it is when:

- the file is missing: the pass does not create it again;
- the file was never read into the document (its row has no hash), so the document is not known to hold it;
- the file changed outside the app and the change has not reached the document yet; the consumer feeds it instead;
- the file is ahead of the document, or the note's server body has not been downloaded;
- writing the document would lose content, such as a block a newer build wrote.

A journal day's file is written by the same rules. The one frontmatter key a pass sets is the day's `date`, in place, and it never writes the day's tags (`vault/writeback/journal.rs`). The exception is a change to the writing-tools data, which rewrites the whole block (a version is kept first).

A pass that would write the same bytes writes nothing, so the file's modification time does not change. Before a write replaces bytes the app did not write, the old file is kept as a version.

An outside edit that arrives while the document holds typing its file does not have yet is not fed. The typing wins: the outside file is kept as a version and the next pass writes the document over it (`vault/consumer/body.rs`). An outside edit that arrives after the pass wrote the typing is fed as usual. The Windows write-back soak (`e2e/soak/writeback-soak.ts`) races both orders and reads the kept version back.

A note whose app is killed before its write still reaches its file: when the vault opens next, the open reconcile writes every note whose document is ahead of its file. Before that, it moves to the OS trash the file of every note and journal day deleted on another device, or whose file removal a crash cut short. A file goes only while its bytes are the ones its row read, so a file edited since stays with its row.

## Shared files

`.memry/config.json` and `.memry/properties.md` are read and written by the Electron app too, and by older and newer builds of both. The Tauri writers change only the keys they own and keep every other key in value and order. The readers read every file Electron's own writers produce as Electron reads it. `tests/config_compat.rs` and `tests/properties_file.rs` check this against files made by running the Electron code (`tests/fixtures/gen-config-vectors.mjs`, `gen-properties-vectors.mjs`).

### Renamed options

A select, multi-select or status option is stored in each note by its label, such as `Stage: Draft` or a `Labels:` list. The Tauri app does not add an option id to the frontmatter, so every build and other tools read the same value as before. When an option is renamed in Settings, the notes holding it are rewritten too (`notes/option_rename.rs`). Electron renamed only the definition, so notes kept the old label and stopped matching the option.

1. The rename is queued in `data.db` (`meta` key `properties.optionRenameJobs`, this device only) before `.memry/properties.md` changes.
2. The command returns once the definition is written. A background thread then waits for the note index and visits only the notes and journal days the index lists with the old label under that property, plus the notes an earlier rename of the same property wrote since the app started, because the index reads a written note a moment after the write. Each one is a property edit in its own write turn: the one value changes in place, every other key keeps its bytes, and the body is untouched. A note that does not hold the old label is not written, so a run that runs again changes nothing it already changed.
3. Each rewritten note's record takes the new value and syncs. Another device's write-back gives its file the new label, beside any edit that device made to the note.
4. The job is cleared and the count is logged. A locked note keeps the job until it is unlocked. A note held by an edit the write-back has not caught up with, or by a passing failure (another program holding the vault's rows, a database or document error), keeps the job for at most five runs; the next rename, the next open after its index build, and an unlock each run the queue again. A job whose definition lists the old option again (the rename never landed, or was renamed back) is dropped.
5. When a job is cleared with notes that still hold the old label (a frontmatter that does not parse, or a note held five times), the app shows how many, beside the log line.

A rename onto a label the definition already lists is refused, in Settings and in the command, with "is already an option of this property. Pick another name." Accepting it would give the notes of both options one label for good, and renaming back could not tell them apart. Electron accepted it and listed the label twice.

Every rename is queued, even one equal to a job that is already running, so `Draft` to `Ready`, back to `Draft`, and to `Ready` again ends with every note on `Ready`. The run stops before its next note when the vault closes or another vault opens, so it never reads or writes the definitions, the queue or the notes of a vault that is not open. The next open of that vault finishes the job.

The rewrite is not one undoable batch: each note is its own write and its own synced edit. Renaming the option back queues the inverse rename.

Two devices that rename the same option to different labels before either syncs do not converge on one label. Each device queues its own job and rewrites its own notes, and a pulled record never queues a job. The definition and each note record then resolve one record at a time by the sync's rule for concurrent edits (protocol chapter 06: a definition or a note takes the record it pulls, a journal day merges per property), so the definition can end on `Done` while some notes hold `Ready`. Those notes show `Ready` as a value the definition does not list until the user sets them.

## Measured cost

Measured on 30 October 2026 on an Apple M5 Pro running other builds (load average 7 to 20), release build:

| What                                                                                     | Result                                                    |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Watcher start on the `pnpm seed1k` vault (1000 notes, 14 folders), until `start` returns | 6 to 15 ms (7 runs)                                       |
| The same, until the start rescan is done                                                 | 8 to 33 ms                                                |
| Watcher CPU while the vault is idle, over 60 s                                           | 0.023 to 0.034 % of one core (7 runs)                     |
| One write-back pass on a 12 KB note                                                      | median 40 to 42 ms, p90 59 to 62 ms (2 runs of 50 passes) |

The write-back pass misses its 20 ms budget. About 30 ms of it is the Markdown converter's serialization, which also misses its own budget. The miss is accepted for Step 12 and tracked in #3600. Writing the file safely (a temp file, `fsync`, then a rename) takes most of the rest.

To measure again:

```bash
cargo test -p memry-desktop --release writeback_perf -- --ignored --nocapture
pnpm seed1k --vault=/tmp/seed1k
MEMRY_BENCH_VAULT=/tmp/seed1k cargo test -p memry-desktop --release --test watch_perf -- --ignored --nocapture
```
