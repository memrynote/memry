# Calendar Providers

memrynote reads calendars from Google Calendar, subscribed ICS feeds and CalDAV servers, and
writes events back to Google and CalDAV. This page describes how the providers share one model,
how a local change reaches the provider that owns it, and the rules that keep a live vault safe
while devices run different app versions.

The code sits in three layers:

- **Core**, `crates/memry-core/src/domain/calendar_items/`. It owns the rows: sources, mirrored
  events, bindings, the merge rules, the range projection, write routing, and the
  provider-neutral pull and push planning in `providers/`. The iCalendar parser is `ical/` and
  the iCalendar writer is `providers/ical_write.rs`. The desktop reaches them through
  `VaultCalendar` in `crates/memry-core/src/api/calendar_providers.rs` and
  `api/calendar_provider_sync.rs`.
- **Desktop services**, `crates/memry-desktop/src/calendar_providers/`. They do the network
  work: the ICS fetch (`ics_fetch.rs`, `feeds.rs`), CalDAV (`caldav_transport.rs`,
  `caldav_discover.rs`, `caldav_dav.rs`, `caldav_sync.rs`, `caldav_push.rs`), Google (`google/`,
  `google_sync.rs`, `google_pull.rs`, `google_push.rs`), the feed runner (`runner.rs`),
  credentials (`credentials.rs`) and the version check (`writer_compat.rs`).
- **Commands**, `apps/desktop-tauri/src-tauri/src/commands/calendar*.rs`, registered in
  `src-tauri/src/registry/calendar.rs`.

## Providers

|                  | Google                                                                   | ICS                                            | CalDAV                               |
| ---------------- | ------------------------------------------------------------------------ | ---------------------------------------------- | ------------------------------------ |
| Writes back      | yes                                                                      | no                                             | yes                                  |
| Mirror table     | `calendar_external_events` (synced)                                      | `calendar_local_events` (this device)          | `calendar_external_events` (synced)  |
| Incremental pull | sync token                                                               | conditional GET                                | `sync-collection` token, else ctag   |
| Auth             | OAuth 2                                                                  | none, the URL is the secret                    | Basic or Digest with an app password |
| Accounts         | several                                                                  | none                                           | several                              |
| When it pulls    | the Google runner: vault open, every 5 minutes, wake, focus, server hint | the feed runner: each feed on its own interval | connect, refresh, retry              |

**Write capability.** `provider_supports_write` in `projection_sources.rs` names the providers
that can write: Google and CalDAV. Every write decision reads it. The projection marks a mirrored
event editable only when its row is synced and its provider can write, promotion refuses a source
whose provider cannot (`write.rs`), and the push planner drops a queued item routed to any other
provider.

A provider id this build does not know gets nothing writable. Its events show read-only and
cannot be promoted: promoting them would write a binding for a provider this build cannot
reach.

### Mirror scope

`calendar_external_events` syncs; `calendar_local_events` never does
(`storage/migrations/data/0006_calendar.sql`). Each provider's module decides which table it
writes:

- **Google and CalDAV** mirror into the synced table, so a second device shows their events
  without its own sign-in. A device without the account's token or password shows the events,
  skips pulling, and shows the account as needing to reconnect.
- **ICS** mirrors into the device table. Every device reads the feed itself, and only the source
  row syncs.

The `sync_cursor` on a source row is this device's pull position. It stays in the synced payload,
so the format is unchanged, but the merge never adopts a remote one (`merge.rs`): a source first
seen from another device starts with no cursor and pulls in full. Taking another device's token
would make the next pull incremental from a point this device never reached.

Two more tables hold per-device state and never sync:

- `calendar_source_states`: each feed's last fetch outcome, its `ETag` and `Last-Modified`
  validators, and its refresh interval and next refresh time.
- `calendar_push_queue`: the changes this device still has to write to a provider. See
  [The push queue](#the-push-queue).

<!-- legacy:start -->

This part is for readers of data that the Electron version of memrynote, the desktop app released
before this one, left behind.

A third per-device table, `calendar_device_calendars`, holds the ids of the macOS Calendar
calendars an Electron install routed events to and never syncs. The Electron import fills it, and
write routing reads it so that an event on one of those calendars is never pushed to Google.

<!-- legacy:end -->

### All-day dates

Every provider reader stores an all-day date as UTC midnight of that calendar day, with an
exclusive end: Google `start.date`/`end.date` (`providers/google.rs`) and ICS and CalDAV
`VALUE=DATE` (`ical/`) all become `YYYY-MM-DDT00:00:00.000Z`. Events created in memrynote store
local midnight instead.

Writes take the day from the local date of the stored instant (`local_day` in
`providers/mod.rs`): the Google payload (`event_body` in `providers/google.rs`) and the CalDAV
`DTSTART;VALUE=DATE` and `DTEND` (`providers/ical_write.rs`). A missing end, or one on or before
the start, becomes an exclusive next-day end, because the event form saves a one-day event with
end = start. See [Known gaps](#known-gaps) for the mirrored UTC-midnight values.

## ICS feeds

A subscribed calendar is one `calendar_sources` row plus its rows in `calendar_local_events`. The
row has `provider = 'ics'` and `remote_id` = the normalized URL (`webcal:` and `webcals:` read as
`https:`), and its id is `ics-calendar:` plus a SHA-256 prefix of that URL, so two devices
converge on one row (`ics_url.rs`). `IcsFeeds` (`feeds.rs`) fetches the feed, and the core
parses all of it before anything is saved. It then writes only the rows that changed and deletes
the ones that left the window (`ics.rs`).

**Fetching** (`ics_fetch.rs`). Conditional GET with the stored validators, one 30-second deadline
for the whole exchange, and a 20 MB cap. The cap is enforced on the bytes as they stream in
(`read_capped` in `crates/memry-desktop-kernel/src/http.rs`), not only on `Content-Length`: a chunked
response has none and a hostile one can understate it. Redirects are followed by hand: at most
five hops, and only to `http:` or `https:`. A loop is `too_many_redirects`, a hop to any other
scheme is `unsupported_redirect`.

**Private addresses are allowed.** There is no SSRF filter on loopback or private ranges. A
source row only comes from the user's own vault, either pasted by them or synced from another of
their devices, so no third party can aim the fetch at a LAN. A calendar on the home network
(Radicale, Nextcloud, a NAS) is a real use for this audience, and blocking it would only break
those users.

**Plain `http://`** is accepted. The settings UI (`ics-calendar-subscriptions.tsx`) warns before
subscribing and marks the subscription "Not encrypted", because a secret feed link sent in
cleartext is a credential leak.

**Window.** Instances from 90 days back to a year ahead are mirrored. An override that moves an
instance from past the window's end into it is placed too, even though the series walk stops at
the window's end (`ical/series.rs`).

**Refresh.** Each feed keeps its own interval: the feed's `REFRESH-INTERVAL` or
`X-PUBLISHED-TTL`, held between 15 minutes and 24 hours, else one hour. The feed runner
(`runner.rs`) starts with the vault, refreshes the due feeds at once, and checks again every
5 minutes. The vault's close cancels it, so no fetch outlives its vault.

**Validators stay on the device.** `calendar_source_states` keeps each feed's validators, so a
restart does not download every feed again. A validator is only valid for the events this device
wrote from that response, so it never travels with the synced row.

**Name and colour** are fields on the synced source row, so a rename or recolour shows on every
device, and a refresh never overwrites them. `feed_update` (`api/calendar_providers.rs`) stores
the colour as `#rrggbb`, the format `calendar_sources.color` already carries for Google. There is
no "clear colour": the source merge keeps the old value when the incoming one is null.

## CalDAV

CalDAV (RFC 4791) reaches iCloud, Fastmail, Nextcloud, Radicale, Baïkal, mailbox.org, Posteo,
Zoho, Yahoo, Synology and self-hosted servers through one adapter.

**Discovery** (`caldav_discover.rs`). `/.well-known/caldav` → `current-user-principal` →
`calendar-home-set` → the collections. Hosts come from the server's answers; nothing is
hardcoded. Collections that cannot hold events (VTODO-only task lists) are skipped. The app
builds its own PROPFIND and REPORT bodies (`caldav_dav.rs`) and parses the multistatus answers
with `caldav_xml.rs`. Every request goes through `Transport` in `caldav_transport.rs`, which caps
a response body at 16 MiB.

**Credentials across redirects.** iCloud answers discovery with a redirect to a per-account
partition host such as `p67-caldav.icloud.com`. Re-attaching the `Authorization` header blindly
would send the app password wherever a server points. `CredentialScope` attaches credentials only
to the account's scope:

- the exact origin the user connected to (scheme, host and port);
- for a provider that owns its whole domain and spreads accounts over several hosts (`icloud.com`,
  `me.com`, `fastmail.com`, `yahoo.com`, `zoho.com`), any host in that domain over HTTPS on
  port 443. `caldav.icloud.com` covers `*.icloud.com`.

There is no general parent-domain rule: under a shared suffix such as `myname.synology.me` the
parent is every other customer. Credentials never move from HTTPS to plain HTTP. Plain HTTP gets
them only for the exact origin the user typed, which is how a LAN Radicale works, and an
`http:` origin on port 80 may move to `https:` on the same host. Servers that only offer HTTP
Digest are answered from their challenge (`caldav_digest.rs`).

**Reading** (`caldav_sync.rs`). The `sync_cursor` is `sync-token:<token>` when the collection
supports RFC 6578 `sync-collection`, and `ctag:<ctag>` otherwise.

- With a token, a `sync-collection` REPORT lists the changed objects, and a multiget reads them.
  The core skips a row whose ETag has not changed.
- With a ctag, a moved ctag re-reads the whole mirror window with a `calendar-query` and replaces
  it.
- `sync-collection` has no time-range filter, so the first pull (and every pull after the cursor
  is reset) reads the token first and then fetches only the objects inside the mirror window
  (90 days back, a year ahead) with a `calendar-query` time-range REPORT.
- A token the server no longer accepts (the `valid-sync-token` precondition) is
  `DavError::TokenGone`: the calendar is pulled in full and gets a new cursor.

**Instances per object.** A CalDAV object (an `href`) holds a master event and its overrides.
Mirrored instances are keyed `<href>` or `<href>::<recurrence-id>`, so a changed or deleted
object replaces or removes exactly its own instances. The mirror keeps each object's ETag on
every row and the whole iCalendar text on one row per object, for write-back
(`providers/caldav.rs`).

**One parser.** VEVENT expansion lives in `ical/` and is shared by ICS feeds and CalDAV: RRULE,
RDATE, EXDATE, RECURRENCE-ID overrides, VTIMEZONE, undefined TZIDs, floating times and cancelled
instances. It caps runaway rules and oversized output (`ical/mod.rs`, `ical/budget.rs`).

**Mirror scope: synced.** Credentials never leave the device. With a device-local mirror, a
second device would show the account as needing its password and no events at all until the
app password is entered there too. A synced mirror is what Google users already get, and an app
password per device is real friction, so CalDAV's mirror syncs.

**Auth.** Basic over TLS with an app password, stored as the `password` secret kind. A `401`
(or a `403` on a read) marks the account in the device-local setting
`calendar.caldav.authFailures`, so it shows `reconnect_required` on that device only: resetting
an Apple ID password revokes every app-specific password. The next successful sync or a
reconnect clears the mark.

**Writing** (`caldav_push.rs`).

- A create is a `PUT` of a new object with `If-None-Match: *`; an update is a `PUT` with
  `If-Match: <etag>`; a delete is a `DELETE` with `If-Match`.
- A 412 on an update is a conflict (`caldav_conflict.rs`). The app refetches the object, merges
  three-way against the last pushed snapshot (`api/calendar_caldav_merge.rs`), so a field the
  other client did not touch keeps the local edit, and sends once more. A second 412 leaves the
  item queued and marks the calendar with an error.
- A 412 on a delete means another client changed the object since the last push. The remote
  object stays, and the binding is retired.
- Bindings store `remote_calendar_id` = collection URL, `remote_event_id` = object URL
  (`<object URL>::<recurrence-id>` for one occurrence of a series), `remote_version` = ETag, and
  the object itself in `last_local_snapshot.caldavRaw` (`providers/bindings.rs`).
- Updates patch that stored object (`patch_object` in `providers/ical_write.rs`) instead of
  regenerating it, so properties and `X-` extensions other clients rely on survive. Memry marks
  objects it creates with `X-MEMRY-SOURCE-ID` and owns the recurrence rules only on those.
- Timed events carry a `TZID` and a generated `VTIMEZONE`, all-day events a `VALUE=DATE`;
  attendees, alarms, `CLASS`, `SEQUENCE` and an RFC 7986 `COLOR` are written when Memry has them.
- A create's object URL is kept in the device-local `calendar.caldav.pendingCreates` before the
  `PUT`, so a create whose answer was lost is found again instead of sent twice.

A pull that meets a bound object writes it back into the Memry item instead of mirroring it
(`providers/caldav_bound.rs`). It skips our own writes by ETag, and it leaves an item alone while
a local change to it is still queued.

No `PUT` or `DELETE` is sent once the calendar or its account is disconnected, or with the
one-way switch `calendar.caldav.pushEventsToProvider` off: the queued item is dropped. Without a
usable password on this device the item stays queued until one is entered.

## Google

The OAuth flow and the API client are in `google/`; every request has a 30-second deadline.

**Pulling** (`google_pull.rs`). Each selected calendar pulls with its sync token. A token Google
refuses clears the cursor and the calendar is listed in full. After Google refuses a sync token
the app cannot prove was valid, incremental requests for that calendar are suspended for a week
(`providers/google_incremental.rs`).

**The pass** (`google_sync.rs`). One pass lists the account's calendars
(`providers/google_discover.rs`), provisions the Memry-managed `memrynote` calendar for accounts
whose token is on this device (`providers/google_memry.rs`), drains the push queue, then pulls.
`GoogleRunner` runs a pass when the vault opens and every 5 minutes, and on wake and window focus
(with 10-second and 2-minute cooldowns). The sync server's `calendar_changes_available` hint also
asks for a pass. One pass runs at a time per vault, and a push and a pass share one send lock.

**Disconnecting during a pass.** A per-account disconnect archives the account's sources and
purges their mirrors while a pass may still be waiting on Google. Once the network call returns,
the pass re-reads the source and drops its result if the source is now archived or was turned
off (`syncable` in `providers/google.rs`); discovery likewise skips an account whose row is
archived. Without this check a pass would write its stale row back with `archivedAt` cleared,
which leaves the calendar and its events on screen with no account to sync or disconnect it
(#2516, #2555). Reconnecting the account revives its calendars through discovery, with their
cursors cleared.

## Write routing: one writer per item

**Problem.** Device A has Google and CalDAV, with a CalDAV "Work" calendar as the default, so a
task gets a binding to it. Device B has Google with pushing on. It receives the task and the
binding, the user edits the title, and a Google push that only looked for Google bindings would
find none and create the task in Google too. Every later edit then forks.

**Solution.** `route` in `providers/mod.rs` resolves the one provider allowed to write an item:

1. a live binding of **any** provider (the oldest, should two exist);
2. otherwise the event's `target_calendar_id`, looked up in `calendar_sources` across providers
   and in `calendar_device_calendars`. The column keeps its bare-id format because older builds
   read it as a Google calendar id. An id nothing knows stays Google's, and if two providers ever
   share an id, Google wins;
3. otherwise `calendar.defaultWriteTarget` (`{ provider, remoteCalendarId }`), which falls back
   to `calendar.google.defaultTargetCalendarId`, so an install with only Google settings routes
   exactly as before. A non-Google default counts only while its calendar source is live and
   selected; disconnecting or hiding it (here, or on another device whose rows sync in) falls
   back to the Google chain instead of routing items to a provider that writes nothing;
4. otherwise Google's managed `memrynote` calendar.

The push planner (`plan_push` in `api/calendar_provider_sync.rs`) hands each queued item only to
the provider its route names, and only when that provider can write. A drain for one provider
leaves an item routed to another in the queue, so the Google drain never writes an item a
CalDAV binding holds.

Promotion binds the copy to the source's own provider (`promote` in `write.rs`).

## The push queue

**Problem.** A change to an event has to reach Google or CalDAV, but the device may be offline,
the server may answer 503, or the app may quit before the request finishes. If the push runs once
in memory when the change is made, each of those loses the edit on the provider: the user moves a
meeting on a plane, the push fails, and the provider keeps the old time until the item is edited
again.

**Solution.** `calendar_push_queue` (`storage/migrations/data/0008_calendar_push_queue.sql`) is a
durable list of the items this device changed and has not yet written:

| Column                     | Meaning                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `source_type`, `source_id` | The item: `event`, `task`, `reminder` or `inbox_snooze`. The primary key, so an item is queued at most once |
| `queued_at`                | When the item last changed. It only grows                                                                   |
| `attempts`, `last_error`   | Failed sends since the last change                                                                          |

- **Enqueue.** The outbox queues the item in the same transaction as the local write
  (`crates/memry-core/src/sync/calendar_push.rs`), for a local change to a calendar event, task,
  reminder or inbox item. A reminder that fires queues its item too. Changes applied from sync
  never enqueue, and the table never syncs: the device that made a change is the one that pushes
  it, which keeps two devices on one account from writing the same edit twice.
- **Coalescing.** A second change to a queued item updates its row: `queued_at` moves forward by
  at least one, and `attempts` and `last_error` reset.
- **Draining.** `GoogleSync::drain` (`google_push.rs`) runs at the start of every Google pass, and
  an inbox change asks for a push-only pass. `CaldavSync::drain` (`caldav_push.rs`) runs after
  the pull when a CalDAV account connects or is refreshed. A drain reads the queue oldest first, and the core plans each item: route it,
  build the request, or answer that it waits or is dropped.
- **Removal.** A send that lands drops the row only if `queued_at` still matches the change the
  request was built from. An edit made while the request was in flight keeps the row, and the
  next drain sends it. An item that is dropped (its provider cannot write, the one-way switch is
  off, the calendar is disconnected) or deleted on the provider leaves the queue too.
- **Failure.** A failed send records `attempts` and `last_error` and keeps the row for the next
  drain. An auth error, a rate limit, a server error or a network error stops that account's
  drain for the pass. A request Google refuses for good (a 4xx other than 401 and 429) takes
  Google's copy into the item and drops the row; a 404 only drops the row. CalDAV keeps such an item queued and marks the calendar with
  an error.
- **Exactly once.** A create names its remote object before it is sent: Google takes a client
  event id, kept in `calendar.google.pendingCreates`, and CalDAV keeps the object URL in
  `calendar.caldav.pendingCreates`. After a crash or a lost answer, the next drain finds the
  object instead of creating it again.
- **Pulls wait.** A pull leaves a bound item alone while it is queued, so a provider's older copy
  never overwrites a local edit that has not been sent yet.

## Commands

| Command                                                                      | Provider       | What it does                                                                       |
| ---------------------------------------------------------------------------- | -------------- | ---------------------------------------------------------------------------------- |
| `calendar_subscribe_ics`, `calendar_unsubscribe_ics`, `calendar_refresh_ics` | ICS            | Subscribe, unsubscribe, refresh one feed (`calendar_ics.rs`)                       |
| `calendar_connect_provider`                                                  | Google, CalDAV | OAuth for Google; `connection.kind = 'basic'` for CalDAV (`calendar_providers.rs`) |
| `calendar_discover_provider_calendars`                                       | CalDAV         | List the collections an account offers                                             |
| `calendar_check_provider_writer_compat`                                      | CalDAV         | The version check below                                                            |
| `calendar_refresh_provider`                                                  | Google, CalDAV | A pass now, for one source or the whole account                                    |
| `calendar_retry_source_sync`                                                 | Google, CalDAV | Rerun one source's pass; `googleOnly` refuses other providers                      |
| `calendar_disconnect_provider`                                               | Google, CalDAV | Disconnect an account                                                              |
| `calendar_eventkit_request_access`                                           | macOS Calendar | Ask for EventKit access (`calendar_eventkit.rs`)                                   |
| `settings_get_calendar_provider`, `settings_set_calendar_provider`           | any            | Read or write one `calendar.<providerId>` settings group                           |

A provider a command does not handle gets `Unsupported calendar provider: <id>`. The renderer and
the Rust side ship in one build, so there are no permanent aliases. The renderer's
`calendar-service.ts` keeps the older method names as thin calls into these commands.

## Credentials and settings

- **Credentials** are stored per provider in the OS keychain under the service
  `com.memrynote.memry.calendar.<providerId>`, with the account key `<kind>-<accountId>`
  (`credentials.rs`). The kinds are `access-token`, `refresh-token` and `password`. Credentials
  never sync.
- **Settings** live in one `calendar.<providerId>` group per provider
  (`crates/memry-core/src/domain/app_settings/groups.rs`). `calendar.google` keeps its shape,
  including `pushEventsToGoogle` and `defaultTargetCalendarId`. Other providers share a base
  (`agentReadEventsConsent`); writable ones add the one-way switch `pushEventsToProvider`
  (`defaults.rs`).
- **Settings sync.** The synced leaves are `calendar.weekStartDay`,
  `calendar.showNotesOnCalendar`, `calendar.defaultWriteTarget`, `calendar.google.*` and
  `calendar.<provider>.{agentReadEventsConsent,pushEventsToProvider}` (`app_settings/syncable.rs`).
  They live only in the synced settings item, under per-path field clocks. `AppSettings::set_group`
  writes a group's synced fields there and its other fields to the device's blob in one
  transaction, and `get_group` reads the defaults, then the blob, then the synced values. When a
  vault opens, `promote_stranded` moves a synced leaf an older build left in the device blob into
  the synced item, once, unless the synced item already has a value or the leaf equals its
  default. Day-cell click behaviour, macOS Calendar settings and credentials stay on the device.
- **Agent read consent** is per provider. The agent's calendar reads carry an allow-list of the
  providers the user consented to (`externalProviders` on the range input,
  `crates/memry-desktop/src/calendar/service.rs`), and the projection returns mirrored events
  only from those. An ICS feed stays hidden from the agent until ICS itself is allowed, whatever
  the answer for Google was. See
  [AI access per calendar service](/user-guide/calendar#ai-access-is-asked-per-calendar-service).

<!-- legacy:start -->

This part is for readers of credentials that the Electron version of memrynote, the desktop app
released before this one, left behind.

The Electron app's `com.memry.calendar.<providerId>` keychain entries are read only by the import
of Electron data (`electron_import/secrets/`).

<!-- legacy:end -->

## Cross-version compatibility

Calendar sources, bindings and external events sync between devices, and devices update at
different times. A row written by a new build for a new provider reaches old builds.

### Why the server cannot filter it

Sync payloads are end-to-end encrypted and `provider` is inside the payload. The server only
sees the item type, so it cannot hold a CalDAV binding back from an older build.

### What older builds do with non-Google rows

Older desktop builds stored source rows, bindings and external events of any provider as sent:
not deleted, not archived, not rewritten to Google, with their vector clocks and `provider`
intact. Deletes resolved by vector clock the same way for every provider. But their Google code
assumed Google was the only writer:

- **Hazard 1, double push.** A task holds a CalDAV binding from device A. Old device B, with
  Google connected, edits the task. B's Google push looks only for a Google binding, finds none,
  and creates the task in Google too.
- **Hazard 2, failing push.** An event targets a CalDAV collection URL. Old device B reads the
  URL as a Google calendar id, and every push of that event fails.
- **Hazard 3, selection purge.** Old device B lists the CalDAV calendar in its filter. Unticking
  it there deletes the mirrored events and syncs the deletes, so they disappear on every device
  until the provider's next pull. That is also what new builds do when a calendar is unticked.

Disconnecting Google on an old build removes only `provider = 'google'` rows.

### Mitigation: a version floor when a second writer connects

Hazards 1 and 2 exist only once a second provider can write. Before a writable provider other
than Google connects, memrynote reads the account's devices from `GET /devices`, which includes
the build each device last connected with, and lists every other device below
`CALENDAR_MULTI_WRITER_MIN_APP_VERSION` (`domain/calendar_items/writer_compat.rs` in the core).

- A device with no recorded version counts as outdated.
- Phones and web clients (`ios`, `android`, `web`) are skipped: they never push to an external
  calendar or read `target_calendar_id`, so no version of them can cause either hazard.
- `CaldavAccounts::connect` (`caldav_accounts.rs`) runs the check itself and refuses with
  `OutdatedDevices` until the user updates those devices or explicitly accepts the risk. The
  connect form asks first through `calendar_check_provider_writer_compat` and spells out the
  double-push consequence (`calendar-writer-compat-notice.tsx`).
- When the device list cannot be read, or the keychain cannot, the user must accept blind
  (`verified: false` from `writer_compat::check`). Without a Memry account nothing syncs, so
  nothing is checked.

The sync server keeps `devices.app_version` current: every realtime connection records the
`X-App-Version` it arrived with (`crates/memry-core/src/sync/socket.rs` sends it). The change is
additive; older clients ignore the `appVersion` field.

A separate sync item type for non-Google bindings (so older builds never receive them) would
close hazard 1 on the server side, at the cost of a new type across handlers, contracts and
server. It stays on the table if the version floor proves leaky.

## Known gaps

- **Mirrored all-day events read as UTC midnight.** The range projection returns a mirrored
  all-day event with its stored UTC-midnight instants (`external_events` in
  `projection_sources.rs`). The calendar views read every instant in local time, so west of UTC
  a one-day Google event shows as two days starting the day before, and east of UTC it runs a
  day long. Writing such an event back takes the local date of the same instant, so west of UTC
  it sends the day before.
- **CalDAV has no scheduled pass.** CalDAV pulls only on connect, refresh and retry, and drains
  its push queue only on connect and refresh, so a local edit waits until one of those. `SyncSummary.retry_after_ms` is computed but nothing schedules from it.
- **Google write-back covers events and tasks.** A Google change to a bound reminder or inbox
  snooze is not written back into the item, and a Google delete of one leaves it scheduled
  (`apply_remote_fields` in `providers/google.rs`, `apply_remote_delete` in `providers/mod.rs`).
  CalDAV writes all four kinds back.
