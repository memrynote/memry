# 06 — Vector clocks and field merge

**Status**: normative. Every normative sentence carries a `path:line` citation
(chapter 00 §0.1).

This is the chapter FR-002 names explicitly and the one where an ambiguity costs
a user their edit. It is written so that two implementations given the same
inputs produce the **same winner and the same conflict set**, with no appeal to
"whatever the TypeScript does".

## 6.1 The clock algebra

**Normative** (`packages/sync-client/src/vector-clock.ts`):

- A vector clock is a map from device id to a non-negative integer. **A missing
  key reads as 0** (`:11`, `:17`, `:29-30`).
- A tick is at most `2^53 - 1`: `VectorClockSchema` is
  `z.number().int().nonnegative()` (`packages/contracts/src/sync-api.ts:386`),
  and zod 4's `int()` accepts safe integers only. The server is untrusted, so a
  client MUST refuse a clock read off the wire with a larger tick. The Rust core
  reads every envelope and purged-tombstone clock through `read_tick`
  (`crates/memry-core/src/sync/clock.rs:43`;
  `crates/memry-core/src/protocol/envelope.rs:532`;
  `crates/memry-core/src/sync/hardening/purged.rs:238`). A pulled record or
  tombstone carrying one is one corrupt item, and a marker carrying one is
  refused. Its `increment` saturates rather than wraps (`clock.rs:58`).
- `increment(clock, deviceId)` adds exactly 1 and is non-mutating (`:9-12`).
- `merge(a, b)` is the **pointwise maximum** and is commutative (`:14-20`).
- `compare(a, b)` returns `equal | before | after | concurrent`, computed over
  the **union** of both key sets (`:22-41`). `before` means a happened-before b;
  `after` means a dominates b. The loop short-circuits to `concurrent` as soon as
  both directions are seen (`:35`).
- `getTick(clock, deviceId)` is `clock[deviceId] ?? 0` (`:43`).

`_offline` is a reserved pseudo device id, the literal string `_offline`
(`packages/contracts/src/sync-api.ts:183`). **The clock algebra gives it no
special treatment**: it is an ordinary key in `increment`, `merge` and `compare`.
It is special only in the merge tie-break (§6.3) and in rebinding (§6.6).

### 6.1.1 The clock a re-create ticks from (#2409)

**Normative** (`packages/sync-core/src/record-sync.ts`, `recreateBaseClock`;
`crates/memry-core/src/sync/clock.rs`, `recreate_base`). Given the local clock
`local` (absent reads as empty), the id's known tombstone clock `T` (absent when
the client never saw a delete of the id) and the write's operation:

- `T` absent: the base is `local`, unchanged.
- a `create`, or any write whose `local` is empty: the base is `merge(local, T)`.
- otherwise (an `update` of a clocked row): the base is `local`, unchanged.

The written clock is `increment(base, device)`. `T` keeps every key it carries,
`_offline` included (§6.1): dropping one could leave the tombstone dominating the
re-create. Chapter 05 §5.8 states when a client applies it.

**The shared vectors are `recreate-clock.json`**
(`packages/contracts/test-vectors/`), generated from `recreateBaseClock` and
asserted by `packages/contracts/src/__tests__/recreate-clock.test.ts` and
`crates/memry-core/tests/recreate_clock_vectors.rs`.

## 6.2 `clockTotal`

**Normative.** `clockTotal(clock)` is the plain sum of **every** tick in the
clock, `_offline` included; no key is filtered
(`packages/sync-client/src/field-merge.ts:75-79`).

A second implementation MUST accumulate in a 64-bit signed integer. Key iteration
order is irrelevant to the sum.

## 6.3 The complete winner-selection rule

**Normative**, per field `f`, iterating `syncableFields` **in list order**
(`packages/sync-client/src/field-merge.ts:118`):

1. `L = localFieldClocks[f] ?? {}`, `R = remoteFieldClocks[f] ?? {}`
   (`:118-119`). **A missing field clock is the empty clock.**
2. `tL = clockTotal(L)`, `tR = clockTotal(R)` (`:121-122`).
3. `cmp = compare(L, R)` (`:120`). **Computed, but used only for the conflict
   flag — never for the winner.**
4. `differ = canonical(vL) != canonical(vR)` (`:127`; see §6.4).
5. Winner:
   - `tR > tL` → remote (`:129-130`)
   - `tL > tR` → local (`:131-132`)
   - `tL == tR` → **local iff `'_offline' ∈ keys(L)` and `'_offline' ∉ keys(R)`
     and `differ`** (`:134-137`); **otherwise remote** (`:138-139`).
6. Conflict flag, **only inside the tie branch**: `cmp === 'concurrent' &&
   differ` (`:141-151`). The recorded conflict carries `mergedClock =
   merge(L, R)` (`:149`).
7. `mergedFieldClocks[f] = merge(L, R)` **unconditionally**, on every field,
   whichever branch won (`:154`).
8. `merged[f] = winner` **even when the winner is `undefined`**; the caller's
   spread then leaves that column untouched
   (`crates/memry-core/src/sync/field_merge.rs:168-171`,
   `crates/memry-core/src/domain/task_merge.rs:207-218`).

Three things a second implementation must get exactly right:

- **The winner is chosen by sum of ticks, never by `compare`.**
- **The `_offline` tie-break is a key-presence test, not a tick-value test**:
  `OFFLINE_CLOCK_DEVICE_ID in localFC`
  (`packages/sync-client/src/field-merge.ts:136`), so `{_offline: 0}` counts as
  present. Note the asymmetry with §6.6: `rebindClockDevice` only acts when the
  tick is `> 0` (`packages/sync-client/src/offline-clock.ts:41`), so a
  zero-valued `_offline` key survives rebinding **and** still wins ties.
- **The test is asymmetric**: there is no branch for "remote has `_offline` and
  local does not". Remote is the default winner on every tie.

### 6.3.1 The document-level gate runs first

**Normative.** Before `mergeFields` runs at all,
`resolveClockConflict(localClock, remoteClock)` decides the document's fate
(`packages/sync-client/src/item-handlers/types.ts:58-68`):

| `compare(local, remote)`      | Action                                                       |
| ----------------------------- | ------------------------------------------------------------ |
| local clock is null or absent | **apply** remote wholesale (`:62`)                           |
| `after`                       | **skip** the remote entirely (`:65`)                         |
| `concurrent`                  | **merge**, with `mergedClock = merge(local, remote)` (`:66`) |
| `before` or `equal`           | **apply** remote wholesale (`:67`)                           |

**Remote wins on `equal` here too.** On the apply path the remote's field clocks
are stored verbatim
(`crates/memry-core/src/domain/task_merge.rs:366-372`,
`crates/memry-core/src/storage/repositories/sync_items.rs:491`, `:508`).

**Exception (Rust core): a `task` whose delete is still queued and whose row
is absent or not tombstoned.** A repair of a damaged `data.db` salvages the
outbox and can lose the `sync_items` row, which leaves a queued `delete` with
no local clock. The first row would then apply the server's live copy and bring
back the task the user deleted. Instead, when the inbound `task` record is
live, no tombstoned local row exists, and a `delete` for the item is queued,
the core stores the remote and tombstones it in one transaction, ticked for
this device's clock id, as a local delete tombstones a row
(`crates/memry-core/src/domain/task_merge.rs:308-333`, called at `:183`). A
local row that is not tombstoned counts as absent: a local delete tombstones
its row before it queues, so only an earlier pull over the lost row leaves one
(a copy stored corrupt or metadata-only, or applied by a pull with no clock
device). The queued delete then pushes a tombstone whose clock is `after` the
server's, so §6.5.2 P1 accepts it. A pull with no clock device takes the first
row. A `project` takes the first row too (`:317`, and no clock device is passed at
`crates/memry-core/src/domain/projects/mod.rs:359-361`): its delete would reach
a server that still holds a task moved out of the project before the repair
lost the move, and orphan repair cascades a project's tombstone to its tasks
(`crates/memry-core/src/sync/hardening/orphans.rs:63`).

### 6.3.2 Worked examples

Every row below is the output of the rule above. `x` and `y` are two distinct
values; `vL`/`vR` are the local and remote values.

| #   | L                  | R                  |  tL |  tR | vL  | vR          | winner                                             | conflict     | merged field clock     |
| --- | ------------------ | ------------------ | --: | --: | --- | ----------- | -------------------------------------------------- | ------------ | ---------------------- |
| 1   | `{A:2,B:1}`        | `{C:5}`            |   3 |   5 | x   | y           | remote `y`                                         | no           | `{A:2,B:1,C:5}`        |
| 2   | `{A:1}`            | `{B:1}`            |   1 |   1 | x   | y           | remote `y`                                         | **yes**      | `{A:1,B:1}`            |
| 3   | `{A:3,B:1}`        | `{A:3,B:1}`        |   4 |   4 | x   | y           | remote `y`                                         | no (`equal`) | `{A:3,B:1}`            |
| 4   | `{A:1,_offline:1}` | `{B:2}`            |   2 |   2 | x   | y           | **local `x`**                                      | yes          | `{A:1,B:2,_offline:1}` |
| 5   | `{A:1,_offline:1}` | `{B:1,_offline:1}` |   2 |   2 | x   | y           | remote `y`                                         | yes          | `{A:1,B:1,_offline:1}` |
| 6   | `{A:1,_offline:1}` | `{B:2}`            |   2 |   2 | x   | x           | remote `x` (rule needs `differ`)                   | no           | as row 4               |
| 7   | `{}`               | `{}`               |   0 |   0 | x   | y           | remote `y`                                         | no (`equal`) | `{}`                   |
| 8   | `{A:4}`            | `{A:1,B:1,C:1}`    |   4 |   3 | x   | y           | **local `x`** though `compare` is `concurrent`     | no           | `{A:4,B:1,C:1}`        |
| 9   | `{A:2}`            | `{A:1}`            |   2 |   1 | x   | y           | local `x`                                          | no           | `{A:2}`                |
| 10  | `{A:1}`            | `{A:2}`            |   1 |   2 | x   | `undefined` | remote; the column is left untouched by the spread | no           | `{A:2}`                |

Rows 1 and 8 are the cases where the **sum overrides causality**. Row 1 is pinned
by `packages/sync-client/src/field-merge.test.ts:120-141`, row 4 by
`crates/memry-core/src/sync/field_merge.rs:358-378`, row 3 by
`packages/sync-client/src/field-merge.test.ts:107-118`.

## 6.4 Value equality — Q06.3

### 6.4.1 What the code did before #2185

`JSON.stringify(a) !== JSON.stringify(b)` over the raw JavaScript values.
Reproducing that in Rust means reproducing ECMAScript `JSON.stringify` byte for
byte: `undefined` differs from `null` while `undefined` equals `undefined`;
**object key order is significant**, in ES own-property order (integer-like keys
ascending first, then string keys in insertion order); nested `undefined` omits a
key in an object but becomes `null` in an array; `NaN` and `±Infinity` become
`null`; `-0` becomes `0`; numbers use JavaScript shortest-round-trip formatting
with the `1e+21` exponent form that `serde_json` does not produce; lone
surrogates escape as `\uXXXX`. **This is history, not the rule; §6.4.2 is the
rule.**

**Only one field in scope carries an object**: `repeatConfig` in
`TASK_SYNCABLE_FIELDS` (`packages/sync-client/src/field-merge.ts:22`,
`packages/contracts/src/sync-payloads.ts:50`). `PROJECT_SYNCABLE_FIELDS` has
none; everything else is string, number, boolean or null. Key order comes from
whoever last wrote the row, so two devices that build `repeatConfig` from the UI
with different insertion orders compare as differing **forever**, even when
semantically identical.

### 6.4.2 The rule this specification states

**Decision, 2026-09-13 — a canonical comparison is mandated. This is the
normative rule.** `differ` is computed over a canonical form:

1. recursively sort object keys by their UTF-16 code-unit sequence;
2. format numbers with `serde_json`-style shortest round-trip, with no
   `1e+21`-style exponent special case;
3. keep `null` distinct from absent: a key whose value is `null` is present and
   encodes as `null`; a key that is absent is omitted; `undefined` is treated as
   absent.

Consequently `{a:1,b:2}` and `{b:2,a:1}` are **equal**, and `null` and
`undefined` **differ**.

`valuesEqual` (`packages/sync-client/src/field-merge.ts:58-73`, called at
`:128`) implements it: a recursive structural comparison, so key order cannot
reach the result and no canonical string is built. Arrays stay
**order-significant**; a key whose value is `undefined` compares as absent.
Shipped for **#2185**. This chapter states the canonical form, not
`JSON.stringify`.

**Negative zero canonicalises to `0`.** IEEE 754 has two spellings of zero and
the three rules above do not choose between them, which leaves the one hole a
port can fall into silently: `-0` and `0` are `==` in every language here, so a
naive comparison calls them equal while a naive serialiser writes `-0` and
makes the canonical forms differ. Normalise both to `0` before comparing or
emitting, which is also what `JSON.stringify(-0)` already does.

### 6.4.3 Blast radius of the decision, exhaustive

`differ` flips true → false **only** for pairs that are JSON-equal modulo key
order and number formatting.

| Consumer                          | Effect                                                                                                                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| winner rules 1 and 2 (`:129-132`) | do not read `differ`; unaffected                                                                                                                                                                                                            |
| winner rule 3 (`:136`)            | for an order-only difference both sides hold the same value, so only the stored serialisation changes: remote's key order persists instead of local's. **No semantic change.**                                                              |
| the conflict flag (`:141`)        | stops firing for such pairs, so there are fewer `'conflict'` returns (`crates/memry-core/src/domain/task_merge.rs:234-237`) and fewer `superseded` activity rows. **This is the only user-visible effect, and it removes false positives.** |
| the wire                          | nothing changes; the clock union is untouched                                                                                                                                                                                               |

**Disposition of Q06.3: answered and implemented (canonical comparison, #2185).**

## 6.5 Convergence — Q06.1 and Q06.2

### 6.5.1 Is the outcome evaluator-dependent

Two devices X and Y holding `(Cx, vx)` and `(Cy, vy)`; X evaluates `W(Cx, Cy)`
and Y evaluates `W(Cy, Cx)`:

| Case | Totals               | `_offline` present in | X picks          | Y picks          | Converge |
| ---- | -------------------- | --------------------- | ---------------- | ---------------- | -------- |
| 1    | `tx ≠ ty`            | any                   | the larger total | the larger total | yes      |
| 2    | `tx = ty`, `vx = vy` | any                   | same             | same             | yes      |
| 3a   | `tx = ty`, differ    | X only                | `vx` (rule 3)    | `vx` (rule 4)    | **yes**  |
| 3b   | `tx = ty`, differ    | Y only                | `vy` (rule 4)    | `vy` (rule 3)    | **yes**  |
| 3c   | `tx = ty`, differ    | neither               | `vy`             | `vx`             | **no**   |
| 3d   | `tx = ty`, differ    | both                  | `vy`             | `vx`             | **no**   |

**The asymmetric `_offline` test is the part that saves 3a and 3b**: from either
seat, rule 3 means "the side carrying `_offline` wins". The branch that flips
with the seat is the plain "remote wins" default at
`packages/sync-client/src/field-merge.ts:139-140`.

### 6.5.2 Why 3c and 3d do not diverge in production

**The merge rule alone does not converge. Three system properties carry FR-002,
and a client that breaks any of them reintroduces divergence.**

- **P1 — one row per item; any push with one component ahead is accepted.**
  `ON CONFLICT … DO UPDATE SET … clock = excluded.clock`
  (`apps/sync-server/src/services/sync.ts:678-696`), `version = existing.version
  - 1` (`:575`), and `detectReplay`
    (`apps/sync-server/src/services/sync.ts:189-200`), which rejects only when **no**
    incoming component exceeds the stored one. A concurrent push overwrites the
    row, so the earlier concurrent payload stops existing.
- **P2 — a queued push is rebuilt from the live row at dequeue.**
  `push_payload` reads the payload from the live `sync_items` row at send time
  (`crates/memry-core/src/storage/repositories/sync_items.rs:368-383`).
  Electron does the same through `resolvePushPayload` → `buildPushPayload`,
  which spreads the current task or project row.
  **Exception (Rust core): a queued `task` delete whose row is absent or not
  tombstoned at send time** (the repair of §6.3.1's exception). There is no
  tombstone to build the delete from, and a delete sealed from a live row is
  refused by the sealer or acked by the server as a replay, which drops it. So
  the wave pulls the id through `POST /sync/pull`
  (`crates/memry-core/src/sync/push/tombstone_intent.rs:52-86`, from
  `crates/memry-core/src/sync/push.rs:451` for an absent row and
  `crates/memry-core/src/sync/push/gate.rs:33-35` for one that is not
  tombstoned, after the unknown-signer hold). When the apply leaves a
  tombstone, the next iteration builds the delete from it
  (`tombstone_intent.rs:73`). The hold lasts across waves until then: each
  wave pulls the id again. The delete retires only when no row is left and the
  server proved it holds no copy (`:74`, `:94-104`): its pull envelope names
  nothing for the id, or names it only in a purged tombstone marker, the
  server's word that it deleted the item (chapter 05 §5.12.3), and refuses no
  item as corrupt or quarantined. Every other outcome holds it in the outbox
  under the retry backoff and logs the hold (`:60-62`, `:66`, `:77-84`,
  `:108-120`; backoff `crates/memry-core/src/sync/push/answer.rs:53-56`): no
  by-id pull wired, a failed pull, an answer that is not a pull envelope, a
  corrupt or quarantined item, an id listed in `blobMissing` (a live row whose
  payload the server lost, never a delete, chapter 05 §5.12.4; counted at
  `crates/memry-core/src/sync/pull/shared_apply.rs:82`, `:243-252`), or a
  pulled copy that is not deleted. A queued key of any other type or op whose
  row is absent retires (`tombstone_intent.rs:57-58`).
- **P3 — a merge apply re-queues the merged row, and the union clock makes that
  push dominate the server's row.** Electron's task handler itself stores the
  union clock and enqueues nothing (union from
  `packages/sync-client/src/field-merge.ts:155` and
  `packages/sync-client/src/item-handlers/types.ts:66`), but a `'conflict'`
  return re-queues the item one level up, in Electron's pull coordinator, and
  an enqueue requests a push. The queued row is rebuilt from
  the live — merged — row by P2, and its union clock has one component the
  stored row lacks, so `detectReplay` accepts it. Rust core: every §6.3.1
  `concurrent` branch re-queues the row in the transaction that stores the
  merge, as an upsert with no payload, the union clock untouched, unless a
  `create`, `upsert` or `delete` row is already queued for the item, which
  then stays as it is; a merge over a local tombstone whose delete is still
  queued keeps the tombstone, so that delete still goes out as a delete
  (`crates/memry-core/src/sync/hardening/requeue.rs:36-102`); it does so on
  every concurrent merge, not only one with a conflicted field, because a
  merge that kept a local field is just as absent from the server row.
- **P4 — an EQUAL incoming clock applies the remote row, it does not skip it.**
  `packages/sync-client/src/item-handlers/types.ts` (`resolveClockConflict`).
  This is what settles the two devices whose P3 re-pushes collide: the first is
  accepted, the second is refused as a replay
  (`apps/sync-server/src/services/sync.ts:189-200`) and marked done anyway
  (`crates/memry-core/src/sync/push.rs:406-407`), and the
  refused device then pulls the accepted row under the same clock and takes it.
  **The one exception is an identical payload** (#2294): an equal clock MAY be
  skipped when the local row's push payload, parsed by the type's payload
  schema, is equal to the incoming one under the §6.4.2 canonical comparison.
  Applying it would write the same values, so skipping cannot strand a device;
  it is what makes a device's own row pulled back, and a page re-pulled after
  a crash (chapter 05 §5.11), a no-op. A client that cannot build the local
  payload for a type MUST apply. Desktop: `BaseItemHandler.resolveUpsertClock`
  (`packages/sync-client/src/item-handlers/base-handler.ts`). Rust core:
  `resolve_clock_conflict` (`crates/memry-core/src/sync/field_merge.rs`), asked
  by `document_gate` (`crates/memry-core/src/domain/task_merge.rs`) for every
  type but `settings`. It compares the stored `sync_items` payload, which is
  the payload it pushes (P2), and a local row that is deleted or flagged
  corrupt applies (#2304). Whatever the clock outcome, a desktop note apply
  keeps the later of the local and incoming `modifiedAt`, compared as
  instants, because a note body edit moves `modifiedAt` without advancing the
  record clock (#2616).

In the ordinary interleavings P1 to P3 leave **at most one device running
`mergeFields` on a given concurrent pair**; the other sees its own row (`equal` →
apply) or a strictly dominating one (`before` → apply). Trace, with ancestor
`{X:1,Y:1}`, X editing `title` to `{X:2,Y:1}` and Y editing `title` to
`{X:1,Y:2}`, both totals 3:

| Interleaving                   | Server row               | X ends                                       | Y ends                    | Merger |
| ------------------------------ | ------------------------ | -------------------------------------------- | ------------------------- | ------ |
| X push, Y push, both pull      | `(vy, {X:1,Y:2})`        | merge, tie, remote → `vy`, clock `{X:2,Y:2}` | own row, `equal` → `vy`   | X      |
| X push, Y pull, Y push, X pull | `(vx, {X:2,Y:2})` via P2 | `before` → `vx`                              | merge, tie, remote → `vx` | Y      |

Both converge. **Which value survives is "last pusher wins", not a property of
the merge rule.** A third device pulls the single latest row and behaves
identically.

**Core obligation — this is the load-bearing one.** An outbox that freezes the
push payload at enqueue time reintroduces the 3c divergence **deterministically,
not as a race**. A conforming client MUST rebuild the payload from the live row
at send time (P2), MUST re-queue a merged item so the union-clocked row is
pushed (P3), MUST apply — never skip — a remote row whose clock is EQUAL to the
local one unless its payload is identical to the local one (P4), and MUST implement rule 3's asymmetric key-presence test
exactly — a "symmetric" rewrite breaks 3a and 3b against desktop.

P3 and P4 are what make the seat-dependent winner of 3c/3d survivable: the value
that wins is whichever merged row the server accepted first, and every other
device ends up on it. A core that stored the union clock **without** re-queueing
would strand a pair of devices that both merged, on values they never push and
that no later pull can dislodge until the item is edited again.

**Disposition of Q06.1: answered (converges via P1 + P2 + P3 + P4, not via the
merge rule).**

### 6.5.3 The tick sum is a proxy for edit count, not causality — Q06.2

**Normative and frozen.** A device with more edits wins a concurrent pair,
regardless of causality (row 8 of §6.3.2). This is not a standard vector clock
rule. It is frozen because desktop's activity log and its pinning tests are built
on it.

The core MUST use the sum, never `compare`, for the winner; MUST iterate the
field list in order, because `conflictedFields` is consumed in order by activity
logging; and MUST treat a missing field clock as `{}`.

**Disposition of Q06.2: answered (tick-sum frozen as an edit-count proxy).**

### 6.5.4 A concurrent pair with unequal totals — Q06.4

**Normative.** A field is reported as conflicted **iff** the field-clock totals
are **equal**, `compare(L,R)` is `concurrent`, **and** the serialised values
differ. The conflict block sits inside the tie branch
(`packages/sync-client/src/field-merge.ts:134-153`, with the `isConcurrent &&
valsDiffer` test at `:114` nested under the `else` of `:102`/`:104`).

**A concurrent pair with unequal totals is resolved by the larger total and is
not a conflict: an edit is lost with nothing surfaced to the user.**
`hadConflicts` stays false, the handler returns `'applied'` rather than
`'conflict'` (`crates/memry-core/src/domain/task_merge.rs:234-237`),
and no `superseded` activity row is written
(`crates/memry-core/src/domain/task_activity/superseded.rs:170` iterates
the conflict set). Pinned by
`packages/sync-client/src/field-merge.test.ts:120-141`.

**Decision — freeze.** Changing it would rewrite desktop's activity log and break
the pinning test for a notice nobody asked for.

**Core obligation.** The core MUST NOT report it. A core that surfaced it would
write `superseded` rows desktop never writes, and those rows sync as
`task_activity` items to every device.

**Disposition of Q06.4: answered (decision: freeze).**

## 6.6 `_offline` minting and rebinding

**Normative.** While the sync runtime is down, edits tick `_offline` instead of a
device id: the document clock at
`packages/sync-client/src/offline-clock.ts:112` and each changed field's clock at
`:96`.

When the device later has an id, `rebindClockDevice` **deletes** the `_offline`
key and **adds** its tick count to the target device's existing tick
(`packages/sync-client/src/offline-clock.ts:39-47`), and the same transformation
runs over every field clock (`:49-57`, driven from `:68-84`). Rebinding is a
no-op when the tick is `<= 0` (`:41`, `:51`).

**A clock containing `_offline` MUST never reach the server**, and rebinding MUST
happen before the first push.

A session whose sync runtime is up but has no device id (device keys missing,
#2866) also ticks `_offline`, and it queues the change instead of dropping it
(#2897): `RecordSyncController` falls back to `OFFLINE_CLOCK_DEVICE_ID` for a
create or update of a type with no `handleMissingDevice`, and for every delete
(`packages/sync-core/src/record-sync.ts`); settings tick the field the same way
(`packages/sync-client/src/settings-sync.ts`, `updateField`). The first push
that can sign under a registered device rebinds them before it dequeues
(Electron's offline queue rebind, called from its push coordinator): a queued
create or update goes back through its
service, whose `recoverPendingChange` rebinds the stored clock first; a queued
delete has no row left, so its payload is rebound in place
(`rebindOfflinePayloadClocks` in `packages/sync-client/src/offline-clock.ts`);
settings rebind their field clocks (`recoverOfflineClocks`). The stored clock
and the pushed clock must agree: a push that rebound only the payload would
leave `_offline` in the row, and the pulled echo would read as a concurrent
edit on every cycle.

Each queued row is fixed by its queue id, whatever its `attempts`: the queue
coalesces a new enqueue only into an `attempts = 0` row, so a retried
`_offline` row would otherwise sit next to its rebound copy. A create or update
whose service queues nothing fresh (the row is gone, `shouldSkip` rejects it,
or the type has no local adapter) stays queued and is logged once per session.

The rebind is skipped while the device row and the signing keys disagree (the
#2866 repair window), and it can fail. The push is therefore fail-closed on
its own: an item whose resolved `clock` or `fieldClocks` names `_offline` is
held back, left queued with its attempts untouched, and logged once per row
per session (`holdBackOfflineClocks` in Electron's push coordinator).

**Known risk, downgrade.** A build older than #2897 has neither the rebind nor
the hold-back. Downgrading with `_offline` rows still queued pushes them as
they are, with the consequences §6.6.1 describes.

### 6.6.1 Fixed — `_offline` no longer rides the record create path (#2179)

Desktop used to violate the rule above. `recoverDirtyItems` routes
`syncedAt IS NULL` rows to `enqueueCreate`, not `enqueueRecoveredUpdate`
(`enqueueCreateOrRecoveredUpdate` in Electron's dirty recovery), and
rebinding ran only
from `recoverPendingChange`, which only `enqueueRecoveredUpdate` called;
`applyLocalChange` increments the real device id but never strips `_offline`,
and `seedUnclocked` only touches `clock IS NULL` rows, so an
offline-created task carrying `{_offline:1}` was never seeded either. Using the
app with no account, creating and editing a task, then signing in shipped
`clock = {_offline: 2, A: 1}` on the first recovery.

**Fix.** `RecordSyncController.enqueueMutation` now calls `recoverPendingChange`
before `applyLocalChange` (`packages/sync-core/src/record-sync.ts`), so every
create _and_ update of a record-shaped item rebinds and persists first. A row
with nothing offline about it returns `null` and is untouched. Pinned by
`packages/sync-core/src/record-sync.test.ts` and the create-path case in
Electron's dirty-recovery tests.

**Residual, still open.** The fix reaches the types that implement
`recoverPendingChange`: tasks and projects (field clocks), since #2286 the
doc-clock types inbox, saved filters, templates, home pages, custom icons,
bookmarks, reminders, canvas folders and task activity, and since #2897 tag
definitions, tag categories, property definitions, folder configs, canvases and
the calendar types, through `recoverOfflineDocClock`
(`packages/sync-client/src/offline-clock.ts`; calendar events through
`rebindOfflineClockData`). Canvases still mint `_offline` through
`local-mutations.ts` while the runtime is down and are not swept, so their tick
is rebound only when the canvas is next edited. Notes and journals are unaffected:
`incrementNoteClockOffline` ticks the real device id and skips the bump when
none is registered (`packages/sync-client/src/offline-clock.ts`). **The server
filters nothing**: there is no reference to `_offline` anywhere under
`apps/sync-server/src`.

Why it matters wherever it remains: `_offline` is a device id two machines can
both claim, so their clocks compare equal for edits that are genuinely
concurrent, and a peer that later rebinds its own `_offline` folds the
**remote's** ticks into its own device id
(`packages/sync-client/src/offline-clock.ts:39-47`). **It is also what makes case
3d of §6.5.1 reachable at all.**

**Core obligation.** Never emit `_offline` on the wire. On inbound, treat it as an
ordinary key with no special case, exactly as
`packages/sync-client/src/vector-clock.ts` does, so clocks stay comparable with
desktop's.

### 6.6.2 The push-build / pull-apply race (#2180) — not a divergence

**Normative, and it supersedes the "undefined" note this section used to
carry.** The race itself is real to describe: two devices can both run
`mergeFields` on the same concurrent pair and end mirrored — X holding `vy`, Y
holding `vx`, both under clock `{X:2,Y:2}`. **It does not leave them there.**

On desktop the window is additionally narrow, because a push drain and a pull
apply cannot interleave: the core runs both inside one pass under the vault's
pass gate (`crates/memry-core/src/sync/engine.rs:8-9`), which is held across
the whole push including its `POST /sync/push`. Electron takes one engine sync
lock for both, and only its stale-lock watchdog (15 minutes) can overlap them.
The socket fast path (chapter 09 §9.13) is held to the rule the gate enforces
for the pull: **it never applies while a push is in flight**. The core applies
a frame's items under the same pass gate and waits for it
(`crates/memry-core/src/sync/driver/socket_items.rs:53-68`). Electron's socket
path applies without the lock and waits for the push to settle instead, and the
stale-lock watchdog caveat above applies to it too: a push the watchdog
abandons stops holding that gate, so its late ack
can still delete a requeue coalesced into a row it dequeued. The rule matters
for P3: a conflict requeue carries the placeholder payload `'{}'`, and one
coalesced into a row that push already dequeued (itself a `'{}'` requeue) is
invisible to the payload-conditional ack, which deletes it and stamps the row
synced. The merged union-clock row would then never be pushed.
A client without such a lock — or a core with a background outbox — hits the
mirrored state routinely.

What happens from the mirrored state, by P3 and P4 of §6.5.2:

1. both devices return `'conflict'` and re-queue the merged row;
2. both push it under the union clock; the first is accepted (one component
   ahead of the stored row), the second is refused `SYNC_REPLAY_DETECTED` (no
   component ahead of an identical clock) and its queue row is marked done;
3. the refused device pulls the accepted row, whose clock EQUALS its own, and
   `resolveClockConflict` applies it wholesale (P4).

Both devices end on the value whose re-push landed first, within one sync cycle.
Pinned by `crates/memry-core/tests/sync_requeue_convergence.rs:154` and
`packages/sync-client/src/item-handlers/types.test.ts`.

**Residual, cosmetic.** Both devices also write a `superseded` activity row with
the **same id**, minted from `mergedClock` (§6.6.3), carrying opposite
`winningValue`s. One overwrites the other on the server (P1), so an activity
entry can name as "winning" the value that the convergence step then discarded.
The task itself is not affected.

**Core obligation.** Implement P3 and P4. A core that merges without re-queueing,
or that treats an equal clock with a different payload as a no-op, turns this race back into the
permanent divergence this section once described.

### 6.6.3 The `superseded` activity id

A task field this device lost in a merge (`mergedValue` differs from
`localValue`, `crates/memry-core/src/sync/apply/feed.rs:131`)
is written as one `task_activity` row with `action: 'superseded'`
(`crates/memry-core/src/domain/task_activity/superseded.rs:72-113`). Its id is

```
"tac_" + hex(sha256(taskId + "\0" + field + "\0" + canonicalJson(mergedClock)))[0..20]
```

(`crates/memry-core/src/domain/task_activity/superseded.rs:53-63`). The separators are
U+0000 bytes, not spaces. `canonicalJson` writes object keys sorted by UTF-16
code unit, with no whitespace (`crates/memry-core/src/sync/field_merge.rs:299-304`).
`mergedClock` is the field's merged clock, which both devices of one conflict
compute alike, so both mint the same id. Inbound, a `task_activity` id that is
already present is skipped, never merged
(`packages/sync-client/src/item-handlers/task-activity-handler.ts:55-56`), which
keeps one row per conflict.

**Core obligation.** Mint the id byte for byte as above; vectors:
`packages/contracts/test-vectors/task-superseded-id.json`. An id that differs
writes a second row for the same conflict on every device.

## 6.7 Field lists

**Normative.**

`TASK_SYNCABLE_FIELDS`, **16** entries in order
(`packages/sync-client/src/field-merge.ts:11-28`):

```
title, description, projectId, statusId, parentId, priority, position,
dueDate, dueTime, startDate, repeatConfig, repeatFrom, sourceNoteId,
completedAt, archivedAt, durationMinutes
```

**`durationMinutes` was appended as the sixteenth entry** (`:27`), so the first
fifteen keep their positions. A build from before it merges fifteen fields and
never writes a `durationMinutes` field clock; a missing clock reads as `{}`
(`:119-120`), total 0, so a side whose `durationMinutes` clock has ticked wins
against it (§6.3).
No version byte moves: the list is not negotiated (chapter 00 §0.2 has no
version that covers it), and the HTTP write floor (chapter 11 §11.11) gates
clients by build, not by field set. What carries the field across an older
build is the payload remainder of chapter 13 §13.2.1, covered in §13.7.3.

`PROJECT_SYNCABLE_FIELDS`, **9** entries in order
(`packages/sync-client/src/field-merge.ts:30-40`):

```
name, description, color, icon, position, isInbox, archivedAt, modifiedAt,
homeNoteId
```

**A field absent from the list is not merged at all** and does not appear in
`merged` (`packages/sync-client/src/field-merge.ts:118`). Two exceptions ride
beside the field merge: a task's three list fields, unioned by §6.7.1, and a
project's two nested arrays, replaced by the remote's by §6.7.2.

`initAllFieldClocks(docClock, fields)` seeds **every listed field** with a copy of
the document clock (`packages/sync-client/src/field-merge.ts:42-46`). It is what
a client uses when a row has a document clock but no field clocks yet
(`packages/sync-client/src/offline-clock.ts:76`, `:92`).

### 6.7.1 A task's list fields are unioned on a concurrent merge

**Normative.** `tags`, `linkedNoteIds` and `linkedCanvasIds` are outside
`TASK_SYNCABLE_FIELDS` and carry no field clock. On §6.3.1's concurrent branch
of a `task` apply, a client MUST replace each of the three lists that the remote
payload carries with the union of the local list and the remote list
(`crates/memry-core/src/domain/task_merge/carried.rs:63-92`, `:200-232`):

1. **Presence.** The union runs only for a list the remote carries
   (`if (data.tags)`, `:53-58`, `:73-75`). A remote that omits the key or
   carries `null` leaves the local list unchanged. A remote empty array is
   present, so the result is the local list. A remote list of any other shape
   is refused: `TaskSyncPayloadSchema` accepts only an array of strings
   (`packages/contracts/src/sync-payloads.ts:56-58`), and the core flags the
   record corrupt with the item id and list name
   (`crates/memry-core/src/domain/task_merge/carried.rs:200-232`).
2. **Order.** Order is not part of the rule, and a reader MUST NOT depend on
   it. Electron builds the union as the local entries, then the remote's new
   ones (`[...new Set([...local, ...remote])]`), but
   stores it in junction tables and reads it back in index order: `task_tags`
   has the primary key `(task_id, tag)` on a `NOCASE` column
   (`packages/db-schema/src/schema/task-relations.ts:35-44`), and `queryTags`
   has no `ORDER BY`. Electron stores
   `["Alpha", "beta", "gamma", "zeta"]` where the core stores
   `["zeta", "Alpha", "beta", "gamma"]`. Both hold the same set.
3. **Tags.** `writeTags` stores the result
   (`crates/memry-core/src/domain/task_merge/carried.rs:223-229`). It trims each tag with
   JavaScript `trim`, drops an empty tag, and dedupes by `foldTag`
   (`packages/shared/src/tag-fold.ts:25`; vector class `tag-fold`), keeping the
   first spelling. A local `urgent` and a remote `Urgent` give `urgent`.
4. **Links.** Note and canvas ids dedupe by exact string equality, so `n1` and
   `N1` are two links (`crates/memry-core/src/domain/task_merge/carried.rs:230-231`).
5. **No removal set.** The union cannot express a removal. When one device
   removes an entry and the other device makes any concurrent edit to the task
   while it still holds the entry, the merge brings the entry back on every
   device. Electron accepts this trade: a stray link is visible and
   removable, and a silently dropped link is not.
6. **Wholesale branch.** On §6.3.1's apply branch (the remote dominates, or
   there is nothing to compare), a client MUST keep each of the three lists
   that the remote omits or carries as `null` at its local value. Electron
   writes a junction list only when the remote carries it. Electron builds
   from before #1879
   (2026-08-28) push no `linkedCanvasIds`, builds from before 2026-03-19 push
   no `tags` or `linkedNoteIds` either, and the write floor (chapter 11
   §11.11) lets them push. A client that stored such a row verbatim would drop
   the local list and push the shorter list with its next edit. The core copies
   the local value into the remote payload before it stores the row
   (`crates/memry-core/src/domain/task_merge/carried.rs:244-296`, called at
   `crates/memry-core/src/domain/task_merge.rs:188`).
   A tombstone, a remote that will not parse, and a deleted or corrupt local
   row keep nothing.

The merged row is re-queued at the union clock by §6.5.2 P3, so the union
reaches the server and the peer. A client that kept only the local lists would
re-push them under a clock that dominates the peer's row, and an entry the peer
added would be lost on every device. Desktop's Rust core does the union in
`crates/memry-core/src/domain/task_merge/carried.rs` (`union_list`), on the one apply
path that pull, first sync and relay share
(`crates/memry-core/src/sync/apply/record.rs:96`).

The `field-merge` vector class does not cover this rule: the union is inline in
the task handler and not in `mergeTaskFields`. The two-device tests in
`crates/memry-core/tests/sync_list_fields_union.rs` pin it.

### 6.7.2 A project's nested arrays take the remote's on both branches

**Normative.** `statuses` and `links` are outside `PROJECT_SYNCABLE_FIELDS` and
carry no field clock (Kaan, 18 Nov: match Electron). On every `project` apply
that §6.3.1 does not skip, a client MUST replace each of the two arrays that the
remote payload carries with the remote's array, and MUST keep each array that
the remote omits at its local value. Electron runs `if (data.statuses)` and
`if (data.links)` after the field merge of the concurrent branch and after the
apply branch alike, and the core passes the two arrays to both of its branches
(`crates/memry-core/src/domain/task_merge.rs:187-190`, `:219-226`):

1. **Concurrent branch.** The remote's array wins whole. The arrays are not
   unioned and not merged entry by entry: `reconcileStatuses` deletes every
   local status the remote does not list and writes the remote's, and
   `reconcileLinks` does the same for the links; the core writes the remote's
   array (`crates/memry-core/src/domain/task_merge/carried.rs:77-84`). When
   one device renames a status and the other device
   concurrently retitles the project, the device that merges takes the other
   device's statuses, and §6.5.2 P3's re-push carries that result to every
   device. The rename survives only when the renaming device pushes first.
   A status that one device adds, with tasks moved onto it, is dropped the
   same way, and those tasks keep a `statusId` no status has: Electron clears
   it to `null` on receipt (`resolveStatusId`), the core
   reads it as a to-do status
   (`crates/memry-core/src/domain/tasks/structure.rs:164`), and no task data
   is lost.
2. **Wholesale branch.** A remote that omits an array keeps the local array.
   Electron builds that predate the project hub push no `links`, and the write
   floor (chapter 11 §11.11) lets them push. A client that stored such a row
   verbatim would drop the local array and push the shorter row with its next
   edit.
3. **`null`.** `ProjectSyncPayloadSchema` declares both arrays optional and not
   nullable (`packages/contracts/src/sync-payloads.ts:261`, `:263`), so
   Electron refuses a record that carries `null`. The core applies it as
   chapter 13 §13.4's clear on both branches, because its projector already
   reads an explicit `null` array as empty
   (`crates/memry-core/src/storage/repositories/projectors/projects.rs:113`).
4. **Shape.** A remote array of any other shape is refused, and so is an
   array with an entry that `StatusSyncSchema` or `ProjectLinkSyncSchema`
   refuses (`packages/contracts/src/sync-payloads.ts:227-247`: a required key
   missing, or a key of the wrong type, `null` included). On the concurrent
   branch the core flags the record corrupt with the item id, the array name
   and the entry's index
   (`crates/memry-core/src/domain/task_merge/carried.rs:116-186`); stored, a
   bad entry would be re-pushed at the union clock and every Electron peer
   would refuse the row. On the wholesale branch the projector flags a
   non-array (`Kind::Array`, `projectors/projects.rs:41-42`) and skips an
   entry without an `id`; the core does not re-push that row.
5. **A markdown note's link.** A markdown note's membership is its own
   `project` property, a list of project names, and Electron derives the
   note's link row from it. `reconcileLinks` deletes only table-owned rows
   (`listTableOwnedProjectLinks`), so no inbound project removes a
   markdown note from a project. The core mirrors that link into the `links`
   array (`crates/memry-core/src/domain/projects/links.rs:1-19`), so on both
   branches it keeps each local `links` entry whose item is a markdown note
   that the remote array does not list (matched by `itemId`) and whose
   `project` property still names the project, under its local name or the
   remote's. The kept entries follow the remote's entries
   (`crates/memry-core/src/domain/projects/links.rs:212-243`).

**Known divergence, inside an entry.** The core stores the remote array as the
payload. Electron reconciles rows: a remote link without `pinned` keeps the
local row's pin, a remote status keeps the local row's `createdAt`, and a
markdown note's link applies only `pinned` and `position` to
the row this device derived from the note's `project` property, never
membership. The core has no per-device derived link
row. A markdown note's remote entry, `pinned` and `position` included, replaces
the local one, and a remote that lists a markdown note this device's property
does not name still adds it to the hub. Item 5 keeps the membership the remote
omits; it does not remove membership the remote adds.

The core runs the rule in
`crates/memry-core/src/domain/task_merge/carried.rs` (`Carry::Remote`), passed
by `crates/memry-core/src/domain/projects/mod.rs:347-360`. The `field-merge`
vector class does not cover it: the rule is inline in the project handler and
not in `mergeProjectFields`. The two-device tests in
`crates/memry-core/tests/sync_project_nested_arrays.rs` pin it.

## 6.8 Which types merge which way — Q06.5

**Normative.**

| Type                            | Algorithm                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| `task`                          | field-level merge over `TASK_SYNCABLE_FIELDS`, plus the list union of §6.7.1               |
| `project`                       | field-level merge over `PROJECT_SYNCABLE_FIELDS`, plus the nested arrays of §6.7.2         |
| `calendar_event`                | field-level merge over the fourteen `CALENDAR_EVENT_SYNCABLE_FIELDS` (chapter 13 §13.7.17) |
| `settings`                      | dotted-path field clocks, §6.9                                                             |
| `journal`                       | the document-level resolver of §6.3.1, with `tags` and `properties` merged per unit, §6.12 |
| `canvas`                        | the document-level resolver of §6.3.1, plus a conflict copy (chapter 13 §13.7.21)          |
| `note`                          | the document-level resolver of §6.3.1, plus the reference union of §6.8.1                  |
| **every other subscribed type** | the document-level resolver of §6.3.1                                                      |

The field-level path exists only where a payload carries `fieldClocks`
(chapter 13 §13.5), and `journal` carries them for two keys only (§6.12); the task and project lists live in
`packages/sync-client/src/field-merge.ts:11-40`, the calendar event list in
`crates/memry-core/src/domain/calendar_items/merge.rs:50`. Every other type carries only
`clock` and takes the `resolveClockConflict` path
(`packages/sync-client/src/item-handlers/types.ts:58-68`).

**A client MUST NOT infer the algorithm from the absence of a list.** The table
above is the enumeration.

**Two keys bypass both the field list and the document gate**: `task.fields` and
`tag_definition.schema` are versioned values, joined by §6.11 on every apply path
whatever the row's algorithm decided.

**Disposition of Q06.5: answered** (this section).

### 6.8.1 A note's attachment references are unioned on apply

**Normative.** `attachmentReferences` (chapter 14 §14.7) carries no field
clock. When a client applies a remote `note` over a live local note, on
§6.3.1's concurrent branch and on its apply branch alike, it MUST store the
union of the local list and the remote list in place of the remote list
(`crates/memry-core/src/domain/notes/merge.rs:27-71`, `:98-130`):

1. **Presence.** A remote list that is absent, `null` or `[]` leaves the local
   list unchanged (`:107-114`). Electron pushes the key only when the list is
   non-empty, so a peer that removed its last reference sends no key.
2. **Order.** The result starts with the local entries in their order, local
   duplicates kept, then adds each remote id the result does not hold yet, in
   the remote's order (`crates/memry-core/src/domain/notes/merge.rs:115-121`).
   Ids compare by exact string equality.
3. **Prune.** The client then drops each id it has itself proved gone, and
   only when all three of these hold
   (`pruneUnresolvableReferences`,
   `packages/sync-client/src/attachment-download-state.ts:324-366`;
   `crates/memry-core/src/domain/notes/merge.rs:122-128`;
   `crates/memry-core/src/sync/attachments/store/download_failures.rs:213-246`):
   - this device recorded `MISSING_PROBE_LIMIT` (3) failures of reason
     `missing` for the id under this note, each probe at least 24 h after the
     one before (`attachment-download-state.ts:26-34`, `:205-210`;
     `download_failures.rs:24-27`, `:133-135`). A 404 or 410 counts as
     missing, and so does a manifest signature that does not verify
     (`attachment-download-state.ts:108-118`; `download_failures.rs:9-11`);
   - the failure has no retry left: `next_attempt_at IS NULL`, which the
     third missing record sets (`attachment-download-state.ts:346`;
     `download_failures.rs:229-230`);
   - no `attachment_upload_queue` row is queued for the note
     (`attachment-download-state.ts:331-337`; `download_failures.rs:222`).

   One 404, a transient failure, or an id never probed drops nothing, so a
   slow upload is never pruned. A prune that fails keeps every id, and the
   note still applies (`attachment-download-state.ts:362-364`).

4. **No removal set.** The union cannot express a removal. An id one device
   removes stays on every device that still holds it, whichever clock wins, and
   that device's next push of the note brings it back everywhere. Only the
   prune of rule 3 drops an id for good.
5. **Scope.** A new note, a tombstone and a skip store the remote's value
   unchanged (`crates/memry-core/src/domain/notes/merge.rs:33-39`, `:104-106`).
   Electron leaves the list of a local binary note untouched and pushes no
   list for one, so a remote binary note carries none and rule 1 gives the same result.

On the concurrent branch the union is part of the merged row that §6.5.2 P3
re-queues at the union clock, so it reaches the server and the peer. A client
that stored the remote list there would re-push it under a clock that
dominates the local row, and the id only this device held would be lost on
every device. The two devices of a concurrent upload can hold the same ids in
different orders: the merging device keeps its own first, and the other device
unions the merged row over its own list on the apply branch.

The Rust core runs the union in `crates/memry-core/src/domain/notes/merge.rs`,
on the one apply path that pull, first sync and relay share
(`crates/memry-core/src/sync/apply/record.rs:99`). No vector class covers this
rule. The two-device tests in
`crates/memry-core/tests/sync_note_attachment_union.rs` pin it.

## 6.9 Settings use a third shape

**Normative.** Field clocks for `settings` are keyed by **dotted path at
arbitrary depth** — `general.theme`, `journal.weekdayTemplates.3`,
`sidebar.sortModes.collections`
(`packages/contracts/src/settings-sync.ts:78-93`, `:111-116`). The whole settings
blob is **one sync item** with `itemId = 'synced_settings'`
(`packages/sync-client/src/settings-sync.ts:185`,
`packages/sync-client/src/settings-sync-keys.ts:12`).

**The settings item is never deleted.** A receiver MUST skip a pulled
`settings` tombstone: the item stays live, its queued edit stays queued, and
later edits keep syncing
(`crates/memry-core/src/sync/apply/tombstone.rs:63-71`, #5433). A core that marked it
deleted on an earlier build clears that delete on the item's next merged write
(`crates/memry-core/src/domain/settings.rs:260-275`). When that earlier build
left the row with no payload, a local edit seeds an empty payload, and its push
waits until a by-id re-pull merges the server's copy, so the edit cannot
replace the account's settings with one key
(`crates/memry-core/src/domain/settings.rs:173-181`,
`crates/memry-core/src/sync/unknown_signer.rs:95-101`, `:119-138`).

**Every unknown-signer hold follows one rule, settings or not.** A pulled
record refused only because its signer is missing from the pass's device
directory records a hold on its `(type, id)`, and a queued edit of that row
stays out of the push while the hold waits
(`crates/memry-core/src/sync/unknown_signer.rs:95-101`, `:119-138`). Each pass
re-pulls every waiting hold by id over that pass's fresh directory: each
settings hold on its own, so another record's answer never counts toward it,
and every other hold in one batch (`:146-163`). A verified record for the id
ends the hold (`:105-115`). Otherwise the hold gives up after 5 attempts or 50
failures, whichever comes first, and the queued edit then pushes
(`:68`, `:73`, `:277`). One re-pull counts as follows
(`:197-225`, `:227-256`):

- **Attempt**: only a well-formed page that leaves the id out, with no dropped
  page and no record still unverifiable.
- **Failure**: the server's own answer about the request: a record still
  unverifiable, or a 4xx other than 429 that carries the server's error code
  and that the client keeps as a plain status
  (`crates/memry-core/src/protocol/http.rs:491-495`).
- **Never counts**: a transport failure, a 5xx, a 429, a 200 that is no pull
  envelope (a dropped page or a malformed body), or a 4xx with no error code.
  A captive portal or proxy answers in these shapes (a sign-in page, `{}`, a
  403, a 407). Counted, they would release the hold, and a held settings edit
  would push over the account's settings on the next good network
  (VERIFY-5447 r4 #8). Nor does a 4xx the client turns into its own error,
  because it is about the session, device or plan, not the record: any 401, a
  revoked device, a 402 vault limit, a 403 with writes disabled, a 409 device
  limit, or a 426 upgrade-required
  (`crates/memry-core/src/protocol/http.rs:427-461`).

**Electron divergence.** Electron has no hold and no re-pull. It skips a pulled
record whose signer has no public key as a decrypt failure that is not a crypto
error, and applies the rest of the page. The page's corrupt re-fetch takes only
crypto and parse failures, so it never retries that record.

Some sub-objects are deliberately single-clocked as a unit, and the reasons are
in the schema comments:

- `sidebar.sectionOrder` — one list, one clock, because reordering is a
  whole-list operation and the last device to drag wins rather than two partial
  orders interleaving (`packages/contracts/src/settings-sync.ts:97-100`);
- `sidebar.navCollapsed` — one flag, one clock, because collapsing hides the
  whole block at once (`packages/contracts/src/settings-sync.ts:102-105`);
- `sidebar.notesFirst` and `sidebar.showFiles` — one flag and one clock each,
  same shape as `navCollapsed`: each is one whole-tree view choice for the
  Collections tree, and absent means today's tree (folders first, files shown)
  (`packages/contracts/src/settings-sync.ts:107-112`).

`editor.calloutTypes.<name>` is clocked per entry like the weekday templates:
each user-defined callout type (§12.6.2 of chapter 12) is one field, a deleted
type is `null`, and an entry that fails validation is ignored by readers
(`packages/contracts/src/settings-sync.ts`).

By contrast `journal.weekdayTemplates.<day>` carries a clock per day, so two
devices editing different days both keep their edit
(`packages/contracts/src/settings-sync.ts:78-87`).

**A key outside the modelled set MUST ride along rather than fail the payload**:
the schemas leave these keys unconstrained strings precisely so that one
malformed or future key cannot stall every other synced setting
(`packages/contracts/src/settings-sync.ts:83-86`, `:99-100`). This is chapter 13
§13.2 applied to settings.

### 6.9.0 The winner rule, and what an absent winner means here

§6.9 gives settings a key space and §6.9.1 gives the write rules; neither gave
the **arbitration** rule, so a port had to infer one.

**Normative: a settings path is arbitrated by §6.3's rule, unchanged.** They are
called field clocks because they are field clocks — the tick sum, the asymmetric
`_offline` key-presence tie-break of row 8, and §6.4.2's canonical comparison all
apply per path exactly as they apply per field. The merge unit set is the
**union of both payloads' `fieldClocks` keys**, which is also what makes the
single-clocked sub-objects work without a table: the unit is whatever key the
writer declared, so `sidebar.sectionOrder` arrives as one key holding the whole
list and `journal.weekdayTemplates.3` as a key per day. A port that derived the
unit from a hard-coded list of paths instead would drift from the writer the
first time a new setting was added.

Desktop runs this rule in `mergeSettingsPayloads`
(`packages/sync-client/src/settings-merge.ts`), which calls `mergeFields` with
the path list as the field list, so there is one tie rule, not two (#2383).
Before #2383 desktop picked a concurrent winner by the **largest single tick**
and kept the local value on a tie.

**Normative, amended by #2383: when the winning side has no value at that path,
the local value is kept, exactly as §6.3.2 row 10 does.** The rule this section
first stated was the opposite — remove the path — on the premise that §13.2
makes a settings payload carry every preference its sender holds, so an absent
path could only mean a removal. **Desktop breaks that premise.** It parses a
settings payload with a closed schema
(`SettingsSyncPayloadSchema`, `packages/contracts/src/settings-sync.ts:236`), so a
build that does not model a path strips its **value** while `fieldClocks`, a
plain record, keeps its **clock**; the build then echoes that clock without the
value on its next push. Removing on absence turns that echo into a deletion on
every device that does model the path — the `inbox` group (#16), the `journal`
group, and `sidebar.notesFirst` / `sidebar.showFiles` all have builds in the
field that strip them. A receiver cannot tell the echo from a removal: a real
removal ticks the clock (§6.9.1), but an old build that merged two concurrent
peer clocks re-pushes their union, which dominates both, with no value.

The cost is the case the removal rule existed for: a cleared preference does not
reach a peer still holding the old value. The peer keeps its value under the
clearing device's clock, and its next push brings the value back, because that
clock ties and the remote wins. **Removal waits until desktop keeps unmodelled
settings keys (#2183, the nesting ceiling of chapter 13 §13.2.1).** The Rust
core keeps the local value on an absent winner too
(`crates/memry-core/src/sync/settings_merge.rs`, #2399).

**A `fieldClocks` key that is not an addressable path** — `""`, or one with an
empty segment such as `general.` — **rides along as a clock and arbitrates
nothing.** §6.9 already requires a key outside the modelled set to ride along
rather than fail the payload; an unaddressable key is that rule's limiting case,
and refusing the payload over one would stall every other synced setting.

**A merge in which any path's local clock compared `concurrent` with or
`after` the remote's MUST re-queue the merged settings**
(`packages/sync-client/src/settings-merge.ts:62-65`,
`packages/sync-client/src/settings-sync.ts:124`; the Rust core enqueues in the
merge's own transaction, `crates/memry-core/src/sync/settings_merge.rs`, #2399,
#5506). This is §6.5.2 P3 for settings, which reach it without the pull
coordinator's conflict re-queue: the handler reports `applied`, and settings
have no `buildPushPayload`, so the queued payload is what gets pushed. Without
it, a device that kept a value the server lacks is the only one holding it, and
the devices stay on different values. Two shapes reach that state: a concurrent
pair, where the server keeps the peer's row (#2287); and a local clock that
dominates, because a peer pushed a payload it built before pulling this
device's tick on another path. Settings carry no record clock, so the server
takes that stale payload whole (#5506). A merge where every local clock is
`equal` or `before` re-queues nothing, so a device that pulls its own push back
does not push again.

**A mixed pair converges through that re-queue, not through the rule.** A #2287
build (tick max, local keeps a tie) and a #2383 build can pick different winners
for the same concurrent pair. Whichever device merges first re-pushes the union
clock, which dominates the other device's clock for that path, so the other
device takes the row as `before` and applies it under either rule. Electron pinned this
with a settings merge-rule test that runs the old rule as a peer.

**The shared vectors are `settings-merge.json`**
(`packages/contracts/test-vectors/`), generated from `mergeSettingsPayloads` and
run by both the TypeScript verifier and the Rust core's `settings_merge.rs`
tests.

### 6.9.1 Every clocked path is a leaf, including a removal

Every example above is a leaf, and that left two questions a writer has to
answer on its first line of code.

**A write MUST clock the path it wrote, and MUST NOT clock an ancestor of it.**
Ticking `journal` because `journal.weekdayTemplates.3` changed would make an
edit to Wednesday beat a concurrent edit to Thursday, which is exactly the
interleaving the per-day clock exists to allow. The single-clocked sub-objects
above are single-clocked because their **declared** path is the whole object,
not because a writer chose to clock higher.

**Removing a key MUST tick that key's clock.** A removal is a write. While §6.9.0
keeps the local value on an absent winner, the tick does not yet carry the
removal to a peer; it is still required, so the clearing device's clock is
ahead when removal ships.

**A write MUST tick the writing device's own id (chapter 01 §1.5), never a
shared constant.** The core ticks the locally derived id
(`crates/memry-core/src/domain/app_settings/mod.rs:136-140`, `:223`, `:232`);
the Electron desktop ticks its server-assigned id. Desktop
builds before #2287 ticked the literal key `local` on every device, so two
concurrent edits compared `equal` and the pull took the remote with no merge.
Stored `local` components stay where they are and are never rebound the way
`_offline` is (§6.6): they already reached every peer, so they are shared
history, and folding one into a device id would turn a peer's `before` into
`concurrent`. A reader treats `local` as an ordinary key (§6.1). With no
registered device, desktop writes nothing to the synced settings (`:77-80`).

**This specification defines no rule for pruning the clocks under a path whose
value is replaced by a non-object, and a client MUST NOT invent one.** Dropping
a clock is not reversible and changes a future winner, so it falls under §6.10's
reasoning: it would be a format change under chapter 00 §0.8 obligation 3. A
client that replaces a subtree leaves the descendant clocks where they are; they
are keys outside the modelled set, and the paragraph above already says those
ride along.

## 6.9.2 Unknown keys on the merge branch, and the tombstone short-circuit

Chapter 13 §13.2 rule 3 says what a **local edit** does with a key this build
does not model: it keeps it. Nothing said what the **merge** branch does, and
the two are not the same operation — a merge has two payloads and has to choose
whose unmodelled keys survive.

**Normative: a field merge keeps the local copy's unmodelled keys and does not
carry the remote's.** This is the generalisation of §6.7's rule that a field
absent from the syncable list is not merged at all: the merge writes exactly the
listed fields it decided, and everything else in the stored payload is left
where it was. A remote key this build does not model is not lost — it is in the
remote payload, which the sender still holds, and it arrives through the listed
fields the moment a build that models it adds them to the list. Carrying it
instead would make a merge silently import state no clock arbitrated.

**Normative: a tombstone bypasses the field merge entirely.** §13.7.2 already
says deletes never reach any parser; the consequence for this chapter is that a
delete is applied without reading `fieldClocks`, without the document gate, and
without a per-field decision. There is nothing to merge — a deleted row has no
fields — and a merge attempted on one would fail to parse a payload that is
legitimately absent and record a delete as corrupt.

## 6.10 Clock growth — Q06.6

**Normative: nothing prunes a vector clock, and this specification defines no
pruning rule.** There is no pruning in
`packages/sync-client/src/vector-clock.ts`, none in
`packages/sync-client/src/field-merge.ts`, and none on the server: the push path
stores `clock = excluded.clock` verbatim
(`apps/sync-server/src/services/sync.ts:678-696`).

The growth is bounded by the device cap, not by time: at most 50 active devices
per account (chapter 02 §2.3.3), so at most 50 keys per document clock and 50 per
field clock, times 16 fields for a task. **A conforming client MUST accept a
clock with a key for a device it has never heard of and MUST NOT drop it**;
dropping a key lowers `clockTotal` and changes the winner.

**This is recorded as a known unbounded-in-principle growth.** A pruning rule
cannot be added by one implementation alone: dropping a key changes
`clockTotal` and therefore the winner, so any future rule is a format change
under chapter 00 §0.8 obligation 3.

**Disposition of Q06.6: answered (no pruning rule; growth is bounded by the
device cap and recorded).**

## 6.11 Versioned values

**Normative.** `task.fields` (chapter 13 §13.7.3.1) and `tag_definition.schema`
(§13.7.7.1) carry their own version `t` inside the value and merge by it,
independently of the document clock (`packages/shared/src/versioned.ts`).

### 6.11.1 Why the version lives inside the value

Three shipped peers can deliver an old value under a newer document clock:

- a desktop before #2265 strips a key it does not model and pushes without it;
- a desktop since #2265 echoes the key it captured from the last pulled payload,
  and the capture runs before the clock gate, so it can come from a payload
  the gate skipped;
- a Rust core before #3310 keeps its local copy of an unmodelled key on a
  concurrent task merge (§6.9.2).

A clock kept beside the value does not survive those peers, because their
merges keep only the listed field clocks (§6.7). A version carried inside the
value travels with it through all three. It is a Lamport counter rather than a
vector clock: stamping needs no device id, so `_offline` (§6.6) never enters a
value, and a union of vector clocks on a tie is not associative.

### 6.11.2 Order and join

- `version(x)` is `x.t` when it is a safe integer `>= 0`, and 0 otherwise
  (`packages/shared/src/versioned.ts:33-37`).
- `canonical(x)` is §6.4.2's canonical form written out: object keys sorted by
  UTF-16 code units at every depth, arrays in order, no whitespace, numbers as
  the shortest round-trip digits with no exponent, `-0` as `0`, `undefined`
  members dropped (`:43-72`). It is the same string as the Rust core's writer
  (`crates/memry-core/src/sync/field_merge.rs:241`).
- `a` wins over `b` iff `version(a) > version(b)`, or the versions are equal and
  `canonical(a)` is greater than `canonical(b)` compared as UTF-16 code units
  (`packages/shared/src/versioned.ts:74-80`). Equal canonical forms are the
  same value.
- **`schema`**: the joined value is the winner of local and remote
  (`packages/shared/src/versioned.ts:102-112`).
- **`fields`**: per field name, the winner of the two entries, and an entry
  present on one side only is taken from that side
  (`packages/shared/src/versioned.ts:114-135`). A removal (`v: null`) is an
  entry like any other, so a removal at `t = 3` beats a value at `t = 2` and
  loses to one at `t = 4`; a stale echo cannot resurrect a value.
- A remote `null` carries no information: the join keeps the local value and
  owes no heal (`packages/shared/src/versioned.ts:104`, `:116`). A remote that
  is absent or not an object reads as absent.

The join is commutative, associative and idempotent and uses no device id. It
MUST run on every apply path, insert, apply, merge and a document-gate skip
included (`crates/memry-core/src/domain/tasks/mod.rs:379`,
`crates/memry-core/src/sync/apply/record.rs:128-130`). A skip
still joins because a #2265 capture can carry a value the receiver never saw
directly. A client writes the joined value only when it differs from its own.

### 6.11.3 Stamping a local edit

- A task field edit stamps every key it changes with one
  `t = max(clockTotal(C), highest t in the map) + 1`, where `C` is the task's
  document clock before this edit ticks it, `_offline` included (§6.2)
  (`packages/shared/src/versioned.ts:143-156`, called from
  `packages/storage-data/src/tasks-repository.ts:244-257`). An edit made after
  seeing more history therefore outranks one made before it. A key whose value
  does not change keeps its entry, an entry keeps the keys a newer build added,
  and a new task's values start at `t = 1` (`:160-163`).
- A schema edit stamps `t = version(previous) + 1` with no clock floor, so a
  device that never learned a newer schema cannot outrank it with one edit
  (`packages/shared/src/versioned.ts:163-169`). An edit that changes nothing
  keeps the previous value and its `t`.
- Neither stamp carries a device id, so rebinding `_offline` (§6.6) never touches
  a value: rebinding moves ticks without changing `clockTotal`.

### 6.11.4 Healing

After an apply, or a merge that does not return `'conflict'`, whose join left the
remote behind (the key was absent, older, or missing entries), a client that
models the key MUST re-push the item (`packages/shared/src/versioned.ts:181-187`).
Desktop enqueues a local update after the apply's transaction
(`crates/memry-core/src/sync/versioned_apply.rs:117-134`). The
enqueue ticks this device into the document clock, which is what lets the
re-push pass the server's replay check
(`apps/sync-server/src/services/sync.ts:239-250`): the apply stored the remote's
clock, and a push at that clock is refused. A task's heal names no changed
field, so it ticks no field clock (`packages/sync-client/src/task-sync.ts:87-88`).

- A merge that returns `'conflict'` already re-queues the merged row at the union
  clock (§6.5.2 P3), so it enqueues nothing more. A desktop tag definition merge
  always returns it. The Rust core re-queues every concurrent merge, the tag
  definition's and the task's included, so it heals only after a wholesale
  apply (`crates/memry-core/src/sync/apply/record.rs:128-130`, `:183-194`,
  `crates/memry-core/src/sync/versioned_apply.rs:103-111`).
- A skip, an insert and a remote `null` never heal, and `'conflict'` is never
  used as a heal signal, because it shows the user a conflict count.
- An echo of a client's own push joins to an identical value and heals nothing,
  so two clients never ping-pong.

Convergence against every shipped peer below is pinned by a seeded property
test over the production join, stamps and heal rule
(`packages/shared/src/versioned-convergence.test.ts`).

### 6.11.5 Older peers

| Peer                              | What it does with the two keys                                                                                                                                                       | Outcome                                                                            |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| desktop before #2265              | strips both on apply and never sends them                                                                                                                                            | a newer desktop keeps its value (absent keeps) and heals                           |
| desktop since #2265, before §6.11 | keeps them in `sync_unknown_fields` and echoes the last capture, possibly stale, under a newer clock                                                                                 | the join rejects the stale value by `t`, and the receiver heals                    |
| desktop upgrading to §6.11        | data migration 0073 adopts a captured object into the new column once                                                                                                                | the values show at once and push as stored                                         |
| Rust core before #3310            | stores both verbatim, keeps local `fields` on a concurrent task merge, takes the remote payload on a concurrent tag definition, copies `fields` to a duplicate and a next occurrence | desktop joins and heals for it (`crates/memry-core/tests/versioned_keys_carry.rs`) |
| Rust core before #4002            | joins and heals `fields`; stores `schema` verbatim, takes the remote payload on a concurrent tag definition and never edits it                                                       | desktop joins and heals for it                                                     |
| server                            | stores ciphertext                                                                                                                                                                    | no change, and no version floor: an Electron desktop sends no client header        |

A downgrade is inert: an older desktop never selects the two columns, strips
the two keys, and has no migration newer than 0073 to apply.

The Rust core implements §6.11.2 to §6.11.4 for both keys: the joins and
stamps (`crates/memry-core/src/sync/versioned.rs:73`, `:107`, `:155`, `:177`),
and one apply step that joins either key after its type's apply and heals
(`crates/memry-core/src/sync/versioned_apply.rs:39`, `:46`, `:74`), run by the
task apply and by the tag definition apply
(`crates/memry-core/src/domain/tasks/mod.rs:379`,
`crates/memry-core/src/sync/apply/record.rs:128-130`). It edits
`tag_definition.schema` since #4002, so a core that joins the schema is the
only one that edits it. The vectors below are reproduced by an independent
implementation in its tests and asserted against the production functions.

**The shared vectors are `versioned-values.json`**
(`packages/contracts/test-vectors/`), generated from
`packages/shared/src/versioned.ts` and asserted by
`packages/contracts/src/__tests__/versioned-values.test.ts` and
`crates/memry-core/tests/versioned_values_vectors.rs`.

## 6.12 Journal tags and properties merge per unit (#5508)

**Normative, amended 2026-11-25 (#5508, #5572).** Before this section a `journal`
took §6.3.1 alone: on `concurrent` the remote payload applied whole, and P2
rebuilt the outbox row from that live row. Four devices that each added a tag,
removed one, or set a property kept only the last pusher's edit, and a removed
tag came back. Every other journal key still takes §6.3.1; the body is the
CRDT's (chapter 07).

### 6.12.1 Units, floors, and when a side's unit clocks are trusted

A unit is `tags.<tagKey>`, the trimmed, folded tag of §1.9.1 step 6, or
`properties.<key>`, the raw key after the prefix, never split on `.`
(`packages/sync-client/src/journal-merge.ts:52-62`, `crates/memry-core/src/sync/journal_merge.rs:68-84`). `fieldClocks` maps a unit to the
**document clock at which a device last wrote it**, so a unit clock never
exceeds the `clock` of the payload carrying it. A unit clocked but absent from
the value is a removal; its clock is what stops a stale copy re-adding it.

**`fieldClocksFloor` covers every unit `fieldClocks` does not name** (#5572):
the payload supersedes every write to such a unit at or before the floor, so a
unit under the floor and absent from the value is a removal there.
**`fieldFloors` overrides that floor for the units it names**: it maps a unit
to its own floor, keyed as `fieldClocks` is, and never names a unit
`fieldClocks` names. A side's floor for a unit is its `fieldFloors` entry, else
its `fieldClocksFloor` (`packages/sync-client/src/journal-merge.ts:90-93`, `crates/memry-core/src/sync/journal_merge.rs:116-149`).

A floor is a dominance claim, not a unit clock. Against the other side's claim
on a unit, its stamped unit clock or else its floor, a floor reads at its clock
only when it **strictly dominates** that claim (§6.3.1 `before`), or when the
other side has no claim (`packages/sync-client/src/journal-merge.ts:150-156`, `crates/memry-core/src/sync/journal_merge.rs:245-251`). A write
concurrent with the floor is one its writer never saw, so the floor does not
decide it. Read under §6.3's tick sum instead, a floor would beat such a write
on a tie (`q` in `issue-5572-relay`).

`fieldClocksAt` is the `clock` the writer stamped the units at
(`packages/contracts/src/sync-payloads.ts:387-398`). **A side's
`fieldClocks`, `fieldClocksFloor` and `fieldFloors` are trusted only when
`fieldClocks` is present and `fieldClocksAt` equals its `clock`** under §6.4.2
(`packages/sync-client/src/journal-merge.ts:69-75`, `crates/memry-core/src/sync/journal_merge.rs:116-149`). **An untrusted side, local or
remote, clocks no unit, and its `clock` is its floor on every unit**: it was
written whole at that clock, which is the rule its writer ran. Each unit in the
union of both sides (§6.12.3) therefore reads that clock as a floor, so an
older build's removal of a unit it saw is a removal at its clock
(`old-build-removes-tag-and-property`), and a write concurrent with it is not
overruled (`old-build-remote-is-whole-record`). An untrusted local side is read
the same way, so a device that pushed with no base and then merged keeps its
own adds and removals; its body-only ticks are a floor, not a write, so they do
not outrank an older build's concurrent removal
(`no-base-2-saves-old-build-removes`). Desktop reads a day with no synced base
this way (§6.12.2), and the core reads a stored payload that is not trusted
this way, such as one an older core build edited.

**A record's clock never becomes a unit clock.** A document clock is not a
write clock. Only a trusted side's stamped unit clocks are writes, and
everything an untrusted record proves goes into the floor:

- **Applied whole** (§6.3.1 `before` or `equal`, or a first sighting), an
  untrusted remote is kept as `fieldClocks: {}`, `fieldClocksAt: C` and
  `fieldClocksFloor: C`, where C is its `clock`. A trusted remote is kept as
  received, `fieldFloors` included (`packages/sync-client/src/journal-merge.ts:139-142`, `crates/memry-core/src/sync/journal_merge.rs:226-240`;
  `wholesales`). Every unit the device held and the record lacks reads at C
  through the floor, so a concurrent merge keeps the record's removals, and so
  does the next edit, which carries the floor (§6.12.2). The floor also covers
  units the device never held but the record's writer saw removed
  (`issue-5572-relay`, `issue-5572-relay-pulls-stale-copy`). The core stores
  the stamped payload (`crates/memry-core/src/sync/journal_merge.rs:517-542`), and Electron keeps it as the synced
  base. An equal-clock re-pull of the same record
  compares against the stamped payload, so it is still §6.5.2 P4's skip.

That is the version gate. No version byte covers a JSON record payload
(chapter 00 §0.2), and moving `CRYPTO_VERSION` would make an older build refuse
the record. An older build keeps the stamp keys but ticks `clock` past the
stamp, so its edit is read whole at its clock: a mixed-version pair merges by
today's rule and never below it, and needs no client version floor. For
`fieldClocksFloor` and `fieldFloors`, each added after `fieldClocks` with no
released build between them:

- An older desktop parses with a plain `z.object`, which strips an unknown key
  into the `sync_unknown_fields` remainder (§13.2.1), and pushes it back under its
  own payload with its own ticked `clock`. The stamp no longer matches, so a
  newer build ignores the stale floors with the stale `fieldClocks` and reads
  the push whole at its clock (`older-build-echo-of-field-floors-is-whole`). A
  build that drops `fieldFloors` and ticks `clock` reads the same way
  (`older-build-dropped-field-floors-is-whole`).
- An older core stores the payload verbatim (§13.2). Its edits tick `clock` the
  same way.
- A trusted record from a build that knows `fieldClocksFloor` but not
  `fieldFloors` carries none, so every unclocked unit reads its
  `fieldClocksFloor`, the rule that build ran (`pre-field-floors-peer-record`).

No migration is needed: desktop keeps the floors in the `sync_state` base it
already writes, and the core keeps them in the stored payload. A payload with
no `fieldClocks` is read the same way. Every unit clock is at most the document
clock that saw it, so a side read at its clock dominates every unit it saw.

### 6.12.2 A local edit clocks the units it changed

A writer diffs the fields it pushes against the last synced ones: each unit
whose value differs (§6.4.2; a new spelling of the same tag key differs) takes
the new `clock`, the rest keep theirs, and `fieldClocksAt` is set to `clock`
(`packages/sync-client/src/journal-merge.ts:104-116`, `crates/memry-core/src/sync/journal_merge.rs:196-219`). **A trusted base keeps its
`fieldClocksFloor` and the `fieldFloors` entry of every unit the edit did not
clock**; a unit the edit clocks drops its unit floor, because its write clock
now decides it (`edit-keeps-unit-floors-it-did-not-clock`,
`edit-drops-the-unit-floor-it-clocks`). **An untrusted base clocks no unit, and
its `clock` becomes the floor**, because it was written whole at that clock
(`trusted-base-carries-its-floor`, `untrusted-base-edit-then-concurrent-removal`).
**With no synced base an edit carries no unit clocks**, because the writer
cannot tell which units it wrote since it last synced (`journal-merge.json`,
`no-base`). The core restamps on every journal write, in the one function every
local edit goes through
(`crates/memry-core/src/storage/repositories/sync_items.rs:285`,
`crates/memry-core/src/sync/journal_merge.rs:452-457`). Electron reads tags and properties from the day file, so it
diffs against a base kept in `sync_state` under `journal.fields:<id>`, written
on every apply and on every push build that has a base. A day last synced by an
older build has no base. Electron
pushes it without the stamp keys, so peers read it whole at its clock as they
read an older build's push, and writes no base. A
concurrent pull reads its local side untrusted (§6.12.1), and the next pull
that applies writes the base. The §6.5.2 P4 identity check builds the same
payload without unit clocks and compares it to the remote with the stamp keys
removed, so an identical legacy row still skips and the check writes no base.

### 6.12.3 The merge

`before` and `equal` apply wholesale and `after` skips, as §6.3.1 has it. On
`concurrent` the units are the union of both sides' `fieldClocks` keys, trusted
or not, and value units (`packages/sync-client/src/journal-merge.ts:204-307`, `crates/memry-core/src/sync/journal_merge.rs:300-447`). Each unit
is decided by its claims (§6.12.1):

1. A side's claim is its stamped unit clock, else its unit floor where that
   floor strictly dominates the other side's stamped unit clock or unit floor.
2. A claim that dominates the other wins. Two concurrent claims tie-break:
   more ticks win; on equal ticks a value beats an absence, then the greater
   §6.4.2 canonical value wins, compared as UTF-16 code units
   (`packages/sync-client/src/journal-merge.ts:178-188`, `crates/memry-core/src/sync/journal_merge.rs:260-276`). Both sides compute the same
   winner. With no claim on either side the remote's value stands, as the
   document rule has it.
3. **A winner with no value removes the unit**; §6.9.0's keep-on-absent does
   not apply, because `tags` is an array and `properties` an open record,
   which no build strips.

Local survivors keep local order and local spelling, then remote-only
survivors follow in remote order. A result that holds the remote's fields, as
a set for tags and by §6.4.2 for properties, takes the remote's `tags` and
`properties` verbatim.

**The merged stamp.** A unit a stamped write won keeps that write clock, or the
join of both write clocks when the sides hold the same value. Every other unit
keeps **the floor its value supersedes**: the join of both sides' unit floors
when they hold the same value, otherwise the winner's unit floor alone
(`packages/sync-client/src/journal-merge.ts:265`, `crates/memry-core/src/sync/journal_merge.rs:379`). The merged `fieldClocksFloor` is the
**record floor**, the join of each side's `fieldClocksFloor`, or `clock` for an
untrusted side (`packages/sync-client/src/journal-merge.ts:225`, `crates/memry-core/src/sync/journal_merge.rs:326`). A unit floor that
differs from the record floor goes into `fieldFloors`
(`field-floors-concurrent-floors`). Without it the record floor would claim the
loser's copy too: in that case, D's base held `d` at `{X:1,D:1}` and E's
older build removed it at `{X:1,E:1}`. Neither floor claims `d`, so E's
removal stands, but a record floor of `{X:1,D:1,E:1}` would then claim it
supersedes D's copy, and a later removal of `d` that saw only D's copy would
read as concurrent with it and lose (seed newUntrusted 15890).

**The clock and the re-queue.** `requeue` is true when the merged `tags` or
`properties` differ from the remote's (`packages/sync-client/src/journal-merge.ts:293`, `crates/memry-core/src/sync/journal_merge.rs:431`).
A merge with `requeue` is stored at the union of both clocks ticked once for
the merging device (§6.1), with `fieldClocksAt` equal to it, and **MUST be
re-queued** (§6.5.2 P3), so its push dominates both inputs and an older core
applies it whole. A merge without it holds the remote's record: it is stored at
the union clock and not pushed, because a push would only clobber an older
device's unpushed edit (`packages/sync-client/src/journal-merge.ts:298`). The core ticks under the pull's
clock device id and enqueues in the apply's transaction, as settings do; a pull
with no clock device id stores nothing and records the item corrupt, as a
diverged canvas does
(`crates/memry-core/src/sync/journal_merge.rs:482`, `:505`). Electron ticks under its sync device id
and returns `'conflict'`, which re-queues the day, only on `requeue`. Every key other than `tags`,
`properties`, `clock` and the stamp keys is the remote's.

**Tombstones are never collected.** A removed unit keeps its clock in
`fieldClocks` for the life of the day, or stays under a floor, because
dropping it would let a stale copy re-add the value. The cost is bounded: a day
carries at most one unit per distinct tag key and property key ever written to
it, and each unit clock or unit floor has at most one entry per device that
wrote the day, the same bound as the document `clock`. No pruning rule exists,
so a peer MUST NOT drop a clocked unit absent from the value.

**Known residue.** A unit named only in `fieldFloors`, absent from both values
and clocked by neither side, is not in the union, so its unit floor folds back
into the record floor (`floored-record-pulls-new-edit`). The fleet simulator
(`packages/sync-client/src/journal-sim`) still finds about 5 losses per 120 000
runs when neither side claims a unit and both floors come from desks that
pushed with no base (class (d), #5508); its ship bar is open.

Pinned by the `journal-merge` vector class:
`packages/contracts/test-vectors/journal-merge.json`, generated from
`packages/contracts/scripts/vectors/journal-merge.ts`, and
`packages/contracts/test-vectors/journal-merge-sim.json`, every merge (and every
edit from a base with `fieldFloors`) a new build made in the simulator's five
floor over-claim seeds and seeds 1..20 of each fleet configuration. Both run in
`packages/contracts/src/__tests__/journal-merge.test.ts` and
`crates/memry-core/tests/journal_merge_vectors.rs`.
