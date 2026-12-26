# Desktop telemetry rehearsal for #8003

All four development rows passed on macOS arm64 at `c3446688dd493623cffa840df1400bcf315eb563` with the two-launch opt-out check in this change. The development app reported version `0.0.0`. The runner imported a synthetic Electron profile with prior version `2026.1217.0`.

```sh
MEMRY_ENV=development pnpm --filter @memry/desktop build:e2e
node scripts/rehearsal/rehearse-telemetry.mjs --binary crates/target/debug/MemryNote --format json
```

The CLI exited 0 in live mode. It used the development E2E guard, file-backed credentials and loopback capture. No signed release, real profile or deployed analytics service participated.

## Release rows

| ID                               | Sanitized capture                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rel:telemetry-upgrade-vs-clean` | Seven accepted batches, 11 clean events, 28 upgrade events, zero violations. Both reported `runtime=tauri`. The fresh install reported `fresh_install` without migration. The upgrade reported `upgrade`, started and completed a `first` migration with `clean` validation, and preserved the seeded identity. The two install hashes differed.                              |
| `rel:telemetry-save-recovery`    | A directory blocked the journal destination. The failed update delivered `note_save_failed` with `unresolved`. Removing the directory and retrying persisted the content. The snapshot counted one recovered installation and zero unresolved. The note-specific retry below also passed.                                                                                     |
| `rel:telemetry-opt-out-upgrade`  | With telemetry enabled in the environment, explicit opt-out and malformed preferences each produced zero requests and zero bytes across two launches per profile. Each launch stayed alive for 35 seconds after startup and import checks. Development disables automatic log shipping independently of consent. This proves observed silence, not the release log transport. |
| `rel:telemetry-alert-rehearsal`  | The pre-retry captures from three distinct upgrades had three unresolved saves in three installations. The release evaluator returned `UNRESOLVED_SAVE_FAILURE_RATE` with `pause_distribution` at the absolute threshold of three.                                                                                                                                            |

The imported vault opened automatically. An edit survived both an IPC read and a file read. After database damage on the stopped fixture, automatic reopen reported `app_error_seen` with `auto_open` and `storage_corrupt`. The local exception and log transforms contained neither the vault path nor the canary title.

## Additional WebDriver runs

These checks used the same development executable, sandbox launcher and schema-validating capture as the four rows. They were separate probes, not assertions in the CLI. Each run used a fresh disposable upgrade. The log below omits fixture values and identifiers.

- **Failed reopen.** Damage the imported database with `damageDatabase` while the app is stopped. Relaunch and call `vault_get_status`. The vault stayed closed. `vault_opened` reported `source=auto` and `result=failed`. The snapshot counted one failed installation out of one that attempted automatic open.
- **Restored editor.** Open the imported Markdown note with `memry:test-open-note`. Wait for the vault's stored tab to contain its indexed ID. Stop and restart on the same data without opening a tab. The editable element contained the fixture body. The renderer marked `memry:note-readable` once and delivered `app_launch_phase_completed` with `action=note_readable`. Opening the vault alone did not set this mark.
- **Pending note.** Remove write permission from the note and its directory. `notes_update` failed and delivered `note_save_failed` with `source=ipc_update` and `recovery_state=pending_local`. Restore permissions and retry the same input. The file contained the edit. The capture received `note_save_recovered` with `recovered_after_retry`. The snapshot counted one recovered installation, zero pending and zero unresolved.
- **First enabled sync.** On that profile, use `startSharedSyncBootstrap` and `e2e_bootstrap_sync_device` with device A. A loopback proxy routed sync HTTP to the local Miniflare Worker and telemetry and diagnostics to capture. The first enabled full `sync_run_completed` succeeded. The same migration snapshot counted one each for vault opened, editor ready, saved note, sync enabled and first sync succeeded.
- **Stuck sync.** On another upgraded profile, let a full sync succeed. Return HTTP 503 on sync requests only, edit the note and invoke `sync_trigger`. Ten requests received 503. Two failed full runs reported `pending_local` and the snapshot counted one unresolved installation out of one syncing. Restore the Worker route and trigger again. The next full success reported `recovered_after_retry`.
- **Hang.** Block the renderer event loop for 10.5 seconds and then let it resume. The same running app delivered `app_hang_detected` twice for `renderer_unresponsive`, first `unresponsive` then `recovered`. The snapshot counted zero outstanding hangs and zero crashes. Killing that process without cleanup and relaunching yielded `app_crashed` with `unclean_shutdown`.
- **Native crash.** In a separate sandbox with a short temporary directory for the monitor socket, invoke `e2e_trigger_crash`. The app exited and the monitor wrote a minidump larger than 1,000 bytes. Relaunching delivered `app_crashed` with `confirmed_dump`. The capture also included a main-thread stall during the crash, not a recovered main-thread stall.

These results do not establish hosted delivery, a signed candidate's behavior or release readiness. Repeat the rows on the release commit.
