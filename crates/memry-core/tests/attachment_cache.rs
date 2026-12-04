//! The local attachment cache and note references (N203, N204).
//!
//! Real SQLite, through the domain. No transport.
//!
//! | Test                                                  | Rule                        |
//! | ----------------------------------------------------- | --------------------------- |
//! | an absent reference list changes nothing              | §14.7, chapter 13 §13.4     |
//! | an explicitly empty list does clear                   | same, the other half        |
//! | a reference to an unfetched attachment still gets a row | a placeholder needs one   |
//! | a dropped reference stops pointing at the note        | §14.7                       |
//! | the metered policy, per path and per override         | FR-045                      |
//! | eviction clears paths, keeps rows, spares pins        | data-model §A.4             |
//! | the budget is measured in ciphertext bytes            | §14.8                       |
//! | a manifest re-fetch keeps the user's settings         | a pin is the user's         |
//! | renamed blocks of one note read its body once         | #6703                       |

use std::sync::atomic::{AtomicU64, Ordering};

use memry_core::api::vault::Vault;
use memry_core::domain::attachment_refs;
use memry_core::domain::attachments;
use memry_core::domain::body_write;
use memry_core::domain::notes::{self, NewNote};
use memry_core::seams::reachability::Reachable;
use memry_core::storage::{Db, open_data};
use rusqlite::Connection;
use rusqlite::trace::{TraceEvent, TraceEventCodes};

const DEVICE: &str = "device-a";
const NOW: i64 = 1_760_000_000_000;

static SCRATCH: AtomicU64 = AtomicU64::new(0);

fn vault(label: &str) -> Db {
    let unique = SCRATCH.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "memry-attachments-{label}-{}-{unique}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("the scratch directory");
    Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open");
    open_data(&dir.join("data.db")).expect("second open")
}

/// A stored manifest plus downloaded bytes, which is the ordinary state.
fn cached(db: &Db, id: &str, size: i64, path: &str, downloaded_at: i64) {
    let id = id.to_owned();
    let path = path.to_owned();
    db.call_blocking(move |conn: &mut Connection| {
        attachments::put_manifest(conn, &id, "{}", size, "f.png", "image/png")?;
        attachments::record_download(conn, &id, &path, downloaded_at)?;
        Ok(())
    })
    .expect("the write");
}

/// `notes` rows whose list never arrived. A merge drops a note only from rows
/// a projected note can name, and in production every merge is for one.
fn known_notes(
    conn: &Connection,
    ids: &[&str],
) -> Result<(), memry_core::api::errors::StorageError> {
    for id in ids {
        conn.execute("INSERT INTO notes (id, title) VALUES (?1, '')", [id])
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            })?;
    }
    Ok(())
}

// MARK: - N204, absence is not emptiness

/// §14.7: `attachmentReferences` is nullable and optional, so absent means
/// "this sender does not know". Clearing on that would delete a note's
/// pictures from this device because a different device stayed quiet.
#[test]
fn an_absent_reference_list_changes_nothing() {
    let db = vault("absent");
    cached(&db, "att-1", 100, "a.png", 1);
    db.call_blocking(|conn: &mut Connection| {
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
        Ok(())
    })
    .expect("the first merge");

    db.call_blocking(|conn: &mut Connection| {
        // The shape an older client's push has.
        attachment_refs::merge_note_references(conn, "note-1", None)?;
        let still = attachments::for_note(conn, "note-1")?;
        assert_eq!(
            still.len(),
            1,
            "an absent list must not clear what another sender told us"
        );
        Ok(())
    })
    .expect("the absent merge");
}

/// The other half, and the reason `Option` is the right shape: a sender that
/// *knows* there are none says so, and that does clear.
#[test]
fn an_explicitly_empty_list_clears() {
    let db = vault("empty");
    cached(&db, "att-1", 100, "a.png", 1);
    db.call_blocking(|conn: &mut Connection| {
        known_notes(conn, &["note-1"])?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
        assert_eq!(attachments::for_note(conn, "note-1")?.len(), 1);

        attachment_refs::merge_note_references(conn, "note-1", Some(&[]))?;
        assert!(
            attachments::for_note(conn, "note-1")?.is_empty(),
            "a sender that knows there are none is believed"
        );
        // The row survives: it still remembers the manifest and the bytes.
        assert!(attachments::get(conn, "att-1")?.is_some());
        Ok(())
    })
    .expect("the merges");
}

/// A reference this device has never fetched still needs somewhere to land,
/// or the note cannot draw a placeholder and a later fetch has no row.
#[test]
fn a_reference_to_an_unfetched_attachment_still_gets_a_row() {
    let db = vault("unfetched");
    db.call_blocking(|conn: &mut Connection| {
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-new".to_owned()]))?;
        let row = attachments::get(conn, "att-new")?.expect("a row");
        assert_eq!(row.note_refs, vec!["note-1".to_owned()]);
        assert!(row.manifest.is_none(), "known about, not yet pulled");
        assert!(row.local_path.is_none());
        // FR-045's default arrives with the row.
        assert!(row.unmetered_only, "the default is unmetered-only");
        Ok(())
    })
    .expect("the merge");
}

#[test]
fn a_dropped_reference_stops_pointing_at_the_note() {
    let db = vault("dropped");
    cached(&db, "att-1", 100, "a.png", 1);
    cached(&db, "att-2", 100, "b.png", 2);
    db.call_blocking(|conn: &mut Connection| {
        known_notes(conn, &["note-1"])?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-1".to_owned(), "att-2".to_owned()]),
        )?;
        assert_eq!(attachments::for_note(conn, "note-1")?.len(), 2);

        // The user deleted one picture from the note.
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
        let remaining = attachments::for_note(conn, "note-1")?;
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].attachment_id, "att-1");
        Ok(())
    })
    .expect("the merges");
}

/// One attachment in two notes: dropping it from one must not unhook the
/// other.
#[test]
fn an_attachment_shared_by_two_notes_keeps_the_other_reference() {
    let db = vault("shared");
    cached(&db, "att-1", 100, "a.png", 1);
    db.call_blocking(|conn: &mut Connection| {
        known_notes(conn, &["note-1", "note-2"])?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
        attachment_refs::merge_note_references(conn, "note-2", Some(&["att-1".to_owned()]))?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&[]))?;

        assert!(attachments::for_note(conn, "note-1")?.is_empty());
        assert_eq!(
            attachments::for_note(conn, "note-2")?.len(),
            1,
            "note-2 still references it"
        );
        Ok(())
    })
    .expect("the merges");
}

// MARK: - N214/N215, the note's reference list

/// A note can embed several pictures and each upload lands separately, so a
/// replace drops every id but the last. Desktop's own writer carries a comment
/// about exactly this bug.
#[test]
fn adding_a_reference_merges_rather_than_replaces() {
    let db = vault("merge");
    db.call_blocking(|conn: &mut Connection| {
        notes::create(
            conn,
            &NewNote {
                id: "note-1",
                title: "a note",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            DEVICE,
            NOW,
        )?;
        notes::add_attachment_reference(conn, "note-1", "att-1", DEVICE, NOW)?;
        notes::add_attachment_reference(conn, "note-1", "att-2", DEVICE, NOW)?;

        let refs = notes::read_attachment_references(conn, "note-1")?;
        assert_eq!(refs, vec!["att-1".to_owned(), "att-2".to_owned()]);
        Ok(())
    })
    .expect("the merges");
}

/// A retried upload must not enqueue a second push of an unchanged note.
#[test]
fn adding_a_reference_twice_writes_nothing_the_second_time() {
    let db = vault("idempotent");
    db.call_blocking(|conn: &mut Connection| {
        notes::create(
            conn,
            &NewNote {
                id: "note-1",
                title: "a note",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            DEVICE,
            NOW,
        )?;
        assert!(notes::add_attachment_reference(conn, "note-1", "att-1", DEVICE, NOW)?.is_some());
        assert!(
            notes::add_attachment_reference(conn, "note-1", "att-1", DEVICE, NOW)?.is_none(),
            "a repeat is not a change and must not enqueue a push"
        );
        Ok(())
    })
    .expect("the merges");
}

/// The one place a positive removal is right: the user deleted the picture, so
/// this device has evidence of absence rather than silence.
#[test]
fn removing_a_reference_prunes_only_that_one() {
    let db = vault("prune");
    db.call_blocking(|conn: &mut Connection| {
        notes::create(
            conn,
            &NewNote {
                id: "note-1",
                title: "a note",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            DEVICE,
            NOW,
        )?;
        notes::add_attachment_reference(conn, "note-1", "att-1", DEVICE, NOW)?;
        notes::add_attachment_reference(conn, "note-1", "att-2", DEVICE, NOW)?;
        notes::remove_attachment_reference(conn, "note-1", "att-1", DEVICE, NOW)?;

        assert_eq!(
            notes::read_attachment_references(conn, "note-1")?,
            vec!["att-2".to_owned()]
        );
        assert!(
            notes::remove_attachment_reference(conn, "note-1", "att-1", DEVICE, NOW)?.is_none(),
            "removing what is not there is not a change"
        );
        Ok(())
    })
    .expect("the prune");
}

/// A picture embedded in two notes must not lose its bytes because one of
/// them dropped it.
#[test]
fn a_shared_attachment_is_still_referenced_after_one_note_drops_it() {
    let db = vault("shared-release");
    db.call_blocking(|conn: &mut Connection| {
        known_notes(conn, &["note-1", "note-2"])?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "a.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
        attachment_refs::merge_note_references(conn, "note-2", Some(&["att-1".to_owned()]))?;

        assert_eq!(
            attachments::for_note_count_excluding(conn, "att-1", "note-1")?,
            1,
            "note-2 still holds it, so the chunks must not be released"
        );
        attachment_refs::merge_note_references(conn, "note-2", Some(&[]))?;
        assert_eq!(
            attachments::for_note_count_excluding(conn, "att-1", "note-1")?,
            0,
            "now nothing else holds it"
        );
        Ok(())
    })
    .expect("the counts");
}

// MARK: - N206a, binding a block to an attachment (Q4)

/// The rule desktop already implements in both directions: it writes an
/// embedded attachment to `attachments/<noteId>/<basename(manifest.filename)>`
/// and resolves a block url against that same path.
#[test]
fn a_block_url_binds_by_the_manifest_basename() {
    let db = vault("bind");
    db.call_blocking(|conn: &mut Connection| {
        attachments::put_manifest(conn, "att-1", "{}", 10, "diagram.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        // The url form desktop writes for an embedded attachment.
        let bound =
            attachments::resolve_for_block(conn, "note-1", "attachments/note-1/diagram.png")?;
        match bound {
            attachments::BlockAttachment::Bound { attachment } => {
                assert_eq!(attachment.attachment_id, "att-1");
            }
            other => panic!("expected a binding, got {other:?}"),
        }
        Ok(())
    })
    .expect("the binding");
}

#[test]
fn a_percent_encoded_url_still_binds() {
    let db = vault("encoded");
    db.call_blocking(|conn: &mut Connection| {
        attachments::put_manifest(conn, "att-1", "{}", 10, "my file.pdf", "application/pdf")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let bound = attachments::resolve_for_block(conn, "note-1", "my%20file.pdf")?;
        assert!(matches!(bound, attachments::BlockAttachment::Bound { .. }));
        Ok(())
    })
    .expect("the binding");
}

/// Each note has its own attachments directory, so the same basename in two
/// notes is not a collision — which is why the match is scoped to the note's
/// own references.
#[test]
fn two_notes_with_the_same_basename_do_not_collide() {
    let db = vault("scoped");
    db.call_blocking(|conn: &mut Connection| {
        attachments::put_manifest(conn, "att-a", "{}", 10, "screenshot.png", "image/png")?;
        attachments::put_manifest(conn, "att-b", "{}", 10, "screenshot.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-a", Some(&["att-a".to_owned()]))?;
        attachment_refs::merge_note_references(conn, "note-b", Some(&["att-b".to_owned()]))?;

        for (note, expected) in [("note-a", "att-a"), ("note-b", "att-b")] {
            match attachments::resolve_for_block(conn, note, "screenshot.png")? {
                attachments::BlockAttachment::Bound { attachment } => {
                    assert_eq!(attachment.attachment_id, expected);
                }
                other => panic!("{note}: expected a binding, got {other:?}"),
            }
        }
        Ok(())
    })
    .expect("the bindings");
}

/// One note holding two attachments with the same basename. Desktop cannot
/// tell them apart either — both materialise to one path and one overwrites
/// the other — so picking one here risks showing the wrong picture.
#[test]
fn an_ambiguous_basename_is_refused_rather_than_guessed() {
    let db = vault("ambiguous");
    db.call_blocking(|conn: &mut Connection| {
        attachments::put_manifest(conn, "att-a", "{}", 10, "a/shot.png", "image/png")?;
        attachments::put_manifest(conn, "att-b", "{}", 10, "b/shot.png", "image/png")?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-a".to_owned(), "att-b".to_owned()]),
        )?;

        match attachments::resolve_for_block(conn, "note-1", "shot.png")? {
            attachments::BlockAttachment::Ambiguous { basename } => {
                assert_eq!(basename, "shot.png");
            }
            other => panic!("an ambiguous match must be refused, got {other:?}"),
        }
        Ok(())
    })
    .expect("the refusal");
}

/// A note whose body is `markdown`, so the rename binding can see which file
/// names the body still uses.
fn note_with_body(
    conn: &Connection,
    id: &str,
    markdown: &str,
) -> Result<(), memry_core::api::errors::StorageError> {
    notes::create(
        conn,
        &NewNote {
            id,
            title: "a note",
            folder_path: None,
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        },
        DEVICE,
        NOW,
    )?;
    body_write::append_markdown(conn, id, markdown, DEVICE, NOW).map_err(|error| {
        memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        }
    })?;
    Ok(())
}

/// A write that changes nothing the resolver reads. It moves the connection's
/// change count, so the next resolve reads the body afresh (#6703).
fn unrelated_write(conn: &Connection) {
    conn.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS unrelated(x); INSERT INTO unrelated VALUES (1);",
    )
    .expect("the unrelated write");
}

/// Resolves `url` twice: once with the body names whatever earlier url of the
/// test left read, once with a fresh read. The two must agree, so every
/// fallback case below also proves that reading the body once per note gives
/// what reading it per url gives (#6703).
fn resolves_to(
    conn: &Connection,
    url: &str,
) -> Result<attachments::BlockAttachment, memry_core::api::errors::StorageError> {
    let shared = attachments::resolve_for_block(conn, "note-1", url)?;
    unrelated_write(conn);
    let fresh = attachments::resolve_for_block(conn, "note-1", url)?;
    assert_eq!(
        shared, fresh,
        "{url}: the shared body read must match a fresh one"
    );
    Ok(fresh)
}

static LOG_READS: AtomicU64 = AtomicU64::new(0);

fn count_log_reads(event: TraceEvent<'_>) {
    if let TraceEvent::Stmt(_, sql) = event
        && sql.contains("FROM yjs_snapshots")
    {
        LOG_READS.fetch_add(1, Ordering::SeqCst);
    }
}

/// #6703: iOS resolves one url per call, and each prefix fallback read the
/// body by replaying the note's log. N renamed blocks of one note now replay
/// it as often as one does, until a write, which reads it again.
#[test]
fn renamed_blocks_of_one_note_read_its_body_once() {
    let db = vault("renamed-one-read");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-new.pdf)\n\n\
             ![](attachments/note-1/zzz999-renamed.png)\n\n\
             ![](attachments/note-1/qqq111-moved.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.pdf", "application/pdf")?;
        attachments::put_manifest(conn, "att-2", "{}", 10, "zzz999-photo.png", "image/png")?;
        attachments::put_manifest(conn, "att-3", "{}", 10, "qqq111-first.png", "image/png")?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-1".to_owned(), "att-2".to_owned(), "att-3".to_owned()]),
        )?;
        let urls = [
            ("attachments/note-1/abc123-new.pdf", "att-1"),
            ("attachments/note-1/zzz999-renamed.png", "att-2"),
            ("attachments/note-1/qqq111-moved.png", "att-3"),
        ];
        let reads_for = |conn: &Connection, urls: &[(&str, &str)]| {
            unrelated_write(conn);
            let before = LOG_READS.load(Ordering::SeqCst);
            for (url, expected) in urls {
                let resolved =
                    attachments::resolve_for_block(conn, "note-1", url).expect("the resolve");
                assert_eq!(bound_id(resolved).as_deref(), Some(*expected), "{url}");
            }
            LOG_READS.load(Ordering::SeqCst) - before
        };

        conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(count_log_reads));
        let one = reads_for(conn, &urls[..1]);
        let all = reads_for(conn, &urls);
        conn.trace_v2(TraceEventCodes::empty(), None);
        assert!(one > 0, "the first resolve reads the body");
        assert_eq!(all, one, "three urls of one note read its body once");
        Ok(())
    })
    .expect("one body read");
}

/// #6671: desktop's rename keeps the `{6-char nanoid}-` prefix, changes the
/// rest of the file name and the block url, and re-uploads nothing, so the
/// manifest keeps the upload name. The block still binds through the prefix.
#[test]
fn a_block_renamed_on_desktop_binds_by_its_stored_prefix() {
    let db = vault("renamed");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-new.pdf)\n\n\
             ![](../attachments/note-1/abc123-Grandma's%20cookbook.pdf)\n\n\
             ![](attachments/note-1/zzz999-renamed.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.pdf", "application/pdf")?;
        attachments::put_manifest(conn, "att-2", "{}", 10, "zzz999-photo.png", "image/png")?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-1".to_owned(), "att-2".to_owned()]),
        )?;

        match resolves_to(conn, "attachments/note-1/zzz999-renamed.png")? {
            attachments::BlockAttachment::Bound { attachment } => {
                assert_eq!(attachment.attachment_id, "att-2");
            }
            other => panic!("expected a binding, got {other:?}"),
        }
        // Two names arrived for `abc123-`: desktop's `planAttachmentRenames`
        // leaves that prefix alone, and so does the binding.
        assert!(matches!(
            resolves_to(conn, "attachments/note-1/abc123-new.pdf")?,
            attachments::BlockAttachment::Ambiguous { .. }
        ));
        // Desktop's `extractAttachmentFilenames` stops a name at `'`, so this
        // file never arrives under its full name, on desktop or here.
        assert!(matches!(
            resolves_to(
                conn,
                "../attachments/note-1/abc123-Grandma's%20cookbook.pdf"
            )?,
            attachments::BlockAttachment::Unknown
        ));
        Ok(())
    })
    .expect("the renamed bindings");
}

/// The prefix fallback follows desktop's `planAttachmentRenames`: exactly one
/// candidate or nothing. Two rows sharing the prefix are refused, a name
/// without the prefix shape never falls back, and another note's row with the
/// prefix never binds.
#[test]
fn the_stored_prefix_binds_only_a_single_row_of_this_note() {
    let db = vault("renamed-refused");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(conn, "note-1", "![](attachments/note-1/abc123-new.pdf)\n")?;
        attachments::put_manifest(conn, "att-a", "{}", 10, "abc123-one.pdf", "application/pdf")?;
        attachments::put_manifest(conn, "att-b", "{}", 10, "abc123-two.pdf", "application/pdf")?;
        attachments::put_manifest(conn, "att-c", "{}", 10, "Report old.pdf", "application/pdf")?;
        attachments::put_manifest(
            conn,
            "att-d",
            "{}",
            10,
            "qqq111-other.pdf",
            "application/pdf",
        )?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-a".to_owned(), "att-b".to_owned(), "att-c".to_owned()]),
        )?;
        attachment_refs::merge_note_references(conn, "note-2", Some(&["att-d".to_owned()]))?;

        match resolves_to(conn, "attachments/note-1/abc123-new.pdf")? {
            attachments::BlockAttachment::Ambiguous { basename } => {
                assert_eq!(basename, "abc123-new.pdf");
            }
            other => panic!("a shared prefix must be refused, got {other:?}"),
        }
        for url in [
            "attachments/note-1/qqq111-renamed.pdf",
            "attachments/note-1/Report%20new.pdf",
            "attachments/note-1/ABC123-new.pdf",
        ] {
            assert!(
                matches!(
                    resolves_to(conn, url)?,
                    attachments::BlockAttachment::Unknown
                ),
                "{url} must stay unknown"
            );
        }
        Ok(())
    })
    .expect("the refusals");
}

/// A row of this note with no manifest yet has no name, and it may be the
/// file the block names. Binding the block to the one named sibling with the
/// prefix would persist a wrong binding, and removing that block would then
/// detach the sibling's bytes, so the block stays unknown until the manifest
/// arrives.
#[test]
fn a_sibling_without_a_manifest_keeps_the_prefix_from_binding() {
    let db = vault("renamed-unnamed-sibling");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(conn, "note-1", "![](attachments/note-1/abc123-new.pdf)\n")?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.pdf", "application/pdf")?;
        // A reference whose manifest this device has not fetched: a row with
        // no filename.
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-1".to_owned(), "att-unfetched".to_owned()]),
        )?;

        let rows = attachments::for_note(conn, "note-1")?;
        assert!(
            rows.iter()
                .any(|row| row.attachment_id == "att-unfetched" && row.filename.is_none()),
            "the precondition: an unnamed row of this note"
        );
        assert!(
            matches!(
                resolves_to(conn, "attachments/note-1/abc123-new.pdf")?,
                attachments::BlockAttachment::Unknown
            ),
            "an unnamed sibling must keep the block unknown"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// Desktop pairs a rename only when the old name left the body. A row whose
/// own name another block still uses was not renamed away, so a new block
/// sharing its prefix is a different file (a copy, a sibling upload), not it.
#[test]
fn a_candidate_the_body_still_names_is_not_renamed_away() {
    let db = vault("renamed-still-referenced");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-old.pdf)\n\n\
             ![](attachments/note-1/abc123-new.pdf)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.pdf", "application/pdf")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        assert!(matches!(
            resolves_to(conn, "attachments/note-1/abc123-old.pdf")?,
            attachments::BlockAttachment::Bound { .. }
        ));
        assert!(
            matches!(
                resolves_to(conn, "attachments/note-1/abc123-new.pdf")?,
                attachments::BlockAttachment::Unknown
            ),
            "a name still in the body must not bind a second block"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// The resolver binds any url shape by its basename, so the body scan must
/// count a name in any shape too: an old name still embedded as
/// `attachments/images/x` was not renamed away, whichever folder it sits in.
#[test]
fn a_name_the_body_uses_in_any_url_shape_is_not_renamed_away() {
    let mut bound = Vec::new();
    for (index, shape) in [
        "attachments/images/",
        "../attachments/images/",
        "",
        "./",
        "attachments/",
    ]
    .into_iter()
    .enumerate()
    {
        let db = vault(&format!("renamed-shape-{index}"));
        db.call_blocking(|conn: &mut Connection| {
            note_with_body(
                conn,
                "note-1",
                &format!("![]({shape}report-q1.pdf)\n\n![]({shape}report-q2.pdf)\n"),
            )?;
            attachments::put_manifest(conn, "att-1", "{}", 10, "report-q1.pdf", "application/pdf")?;
            attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

            let url = format!("{shape}report-q2.pdf");
            let resolved = resolves_to(conn, &url)?;
            if !matches!(resolved, attachments::BlockAttachment::Unknown) {
                bound.push(url);
            }
            Ok(())
        })
        .expect("the resolution");
    }
    assert!(
        bound.is_empty(),
        "a name still in the body must not bind a second block: {bound:?}"
    );
}

/// Desktop's `planAttachmentRenames` pairs renames per prefix, so two files
/// renamed in one body with different prefixes both bind.
#[test]
fn two_renames_with_different_prefixes_both_bind() {
    let db = vault("renamed-two-prefixes");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-new.pdf)\n\n\
             ![](attachments/note-1/zzz999-renamed.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.pdf", "application/pdf")?;
        attachments::put_manifest(conn, "att-2", "{}", 10, "zzz999-photo.png", "image/png")?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-1".to_owned(), "att-2".to_owned()]),
        )?;

        for (url, expected) in [
            ("attachments/note-1/abc123-new.pdf", "att-1"),
            ("attachments/note-1/zzz999-renamed.png", "att-2"),
        ] {
            match resolves_to(conn, url)? {
                attachments::BlockAttachment::Bound { attachment } => {
                    assert_eq!(attachment.attachment_id, expected, "{url}");
                }
                other => panic!("{url}: expected a binding, got {other:?}"),
            }
        }
        Ok(())
    })
    .expect("both renames bind");
}

/// #6703: the body read is shared only until the database changes. Another
/// connection's commit, a sync pull or another process, counts as a change:
/// here it puts the old name back in the body, so the renamed block stops
/// binding the row whose file the body still names.
#[test]
fn another_connections_body_edit_is_seen_by_the_next_resolve() {
    let dir = std::env::temp_dir().join(format!(
        "memry-attachments-other-writer-{}-{}",
        std::process::id(),
        SCRATCH.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("the scratch directory");
    Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open");
    let reader = open_data(&dir.join("data.db")).expect("the reader");
    let writer = open_data(&dir.join("data.db")).expect("the writer");
    let url = "attachments/note-1/abc123-new.pdf";
    reader
        .call_blocking(|conn: &mut Connection| {
            note_with_body(conn, "note-1", &format!("![]({url})\n"))?;
            attachments::put_manifest(
                conn,
                "att-1",
                "{}",
                10,
                "abc123-old.pdf",
                "application/pdf",
            )?;
            attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
            let resolved = attachments::resolve_for_block(conn, "note-1", url)?;
            assert_eq!(bound_id(resolved).as_deref(), Some("att-1"));
            Ok(())
        })
        .expect("the first binding");
    writer
        .call_blocking(|conn: &mut Connection| {
            body_write::append_markdown(
                conn,
                "note-1",
                "![](attachments/note-1/abc123-old.pdf)\n",
                DEVICE,
                NOW,
            )
            .map_err(|error| memry_core::api::errors::StorageError::Failed {
                what: error.to_string(),
            })
        })
        .expect("the other connection's edit");
    reader
        .call_blocking(|conn: &mut Connection| {
            let resolved = attachments::resolve_for_block(conn, "note-1", url)?;
            assert!(
                matches!(resolved, attachments::BlockAttachment::Unknown),
                "the old name is back in the body, got {resolved:?}"
            );
            Ok(())
        })
        .expect("the binding after the edit");
}

/// One renamed block bound through the prefix, its body read kept.
fn renamed_and_bound(conn: &Connection) -> Result<(), memry_core::api::errors::StorageError> {
    note_with_body(conn, "note-1", "![](attachments/note-1/abc123-new.pdf)\n")?;
    attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.pdf", "application/pdf")?;
    attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
    let resolved = attachments::resolve_for_block(conn, "note-1", RENAMED_URL)?;
    assert_eq!(bound_id(resolved).as_deref(), Some("att-1"));
    Ok(())
}

const RENAMED_URL: &str = "attachments/note-1/abc123-new.pdf";

/// Puts the old name back in the body, so the renamed block no longer binds.
fn old_name_back(conn: &Connection) -> Result<(), memry_core::api::errors::StorageError> {
    body_write::append_markdown(
        conn,
        "note-1",
        "![](attachments/note-1/abc123-old.pdf)\n",
        DEVICE,
        NOW,
    )
    .map(drop)
    .map_err(|error| memry_core::api::errors::StorageError::Failed {
        what: error.to_string(),
    })
}

/// #6703: this connection's own body edit is a change too, though it moves no
/// `data_version`.
#[test]
fn this_connections_body_edit_is_seen_by_the_next_resolve() {
    let db = vault("renamed-own-writer");
    db.call_blocking(|conn: &mut Connection| {
        renamed_and_bound(conn)?;
        old_name_back(conn)?;
        let resolved = attachments::resolve_for_block(conn, "note-1", RENAMED_URL)?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Unknown),
            "the old name is back in the body, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the binding after the edit");
}

/// #6703: a read inside a transaction is not kept. A rollback undoes the edit
/// it saw without moving the change count back, so a kept read would outlive
/// the body it was read from.
#[test]
fn a_read_inside_a_rolled_back_transaction_is_not_kept() {
    let db = vault("renamed-rollback");
    db.call_blocking(|conn: &mut Connection| {
        renamed_and_bound(conn)?;
        conn.execute_batch("BEGIN").expect("begin");
        old_name_back(conn)?;
        let inside = attachments::resolve_for_block(conn, "note-1", RENAMED_URL)?;
        assert!(
            matches!(inside, attachments::BlockAttachment::Unknown),
            "inside the transaction the old name is back, got {inside:?}"
        );
        conn.execute_batch("ROLLBACK").expect("rollback");
        let after = attachments::resolve_for_block(conn, "note-1", RENAMED_URL)?;
        assert_eq!(
            bound_id(after).as_deref(),
            Some("att-1"),
            "the rollback restored the body the binding came from"
        );
        Ok(())
    })
    .expect("the binding after the rollback");
}

/// A caption names no file the resolver binds, so a caption spelling one
/// row's name must not take that row out of the gone side and turn two
/// candidates into one.
#[test]
fn a_caption_naming_a_sibling_does_not_narrow_the_candidates() {
    let db = vault("renamed-caption");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![abc123-a.pdf](attachments/note-1/abc123-c.pdf)\n",
        )?;
        attachments::put_manifest(conn, "att-a", "{}", 10, "abc123-a.pdf", "application/pdf")?;
        attachments::put_manifest(conn, "att-b", "{}", 10, "abc123-b.pdf", "application/pdf")?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-a".to_owned(), "att-b".to_owned()]),
        )?;

        let resolved = resolves_to(conn, "attachments/note-1/abc123-c.pdf")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Ambiguous { .. }),
            "two gone rows must stay ambiguous, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// The old name still in the body as a variant (a fragment, a query, other
/// case) is a second arrived name for the prefix, so neither block binds the
/// row: two blocks bound to one row would let removing either detach it.
#[test]
fn an_old_name_kept_as_a_variant_keeps_the_new_name_from_binding() {
    for (index, variant) in [
        "abc123-old.pdf#page=2",
        "abc123-old.pdf?v=1",
        "abc123-OLD.pdf",
    ]
    .into_iter()
    .enumerate()
    {
        let db = vault(&format!("renamed-variant-{index}"));
        db.call_blocking(|conn: &mut Connection| {
            note_with_body(
                conn,
                "note-1",
                &format!(
                    "![](attachments/note-1/{variant})\n\n![](attachments/note-1/abc123-new.pdf)\n"
                ),
            )?;
            attachments::put_manifest(
                conn,
                "att-1",
                "{}",
                10,
                "abc123-old.pdf",
                "application/pdf",
            )?;
            attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

            let resolved = resolves_to(conn, "attachments/note-1/abc123-new.pdf")?;
            assert!(
                !matches!(resolved, attachments::BlockAttachment::Bound { .. }),
                "{variant}: the new name must not bind, got {resolved:?}"
            );
            Ok(())
        })
        .expect("the refusal");
    }
}

/// Desktop needs exactly one arrived name per prefix. Two new names sharing
/// the prefix of one gone row are both refused rather than both bound.
#[test]
fn two_arrived_names_sharing_a_prefix_are_ambiguous() {
    let db = vault("renamed-two-arrived");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-a.pdf)\n\n![](attachments/note-1/abc123-b.pdf)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.pdf", "application/pdf")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        for url in [
            "attachments/note-1/abc123-a.pdf",
            "attachments/note-1/abc123-b.pdf",
        ] {
            let resolved = resolves_to(conn, url)?;
            assert!(
                matches!(resolved, attachments::BlockAttachment::Ambiguous { .. }),
                "{url}: expected ambiguous, got {resolved:?}"
            );
        }
        Ok(())
    })
    .expect("the refusal");
}

fn bound_id(resolved: attachments::BlockAttachment) -> Option<String> {
    match resolved {
        attachments::BlockAttachment::Bound { attachment } => Some(attachment.attachment_id),
        _ => None,
    }
}

/// iOS binds a table cell's `inlineImage` src (`NoteReadParts.swift`), so a
/// cell still naming the old file keeps it in use: a renamed block sharing
/// its prefix is a different file, and binding it too would give one row two
/// blocks.
#[test]
fn a_table_cell_image_keeping_the_old_name_keeps_the_block_from_binding() {
    let db = vault("renamed-cell-old");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-new.png)\n\n\
             | a |\n| --- |\n| ![i](attachments/note-1/abc123-old.png) |\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let new = resolves_to(conn, "attachments/note-1/abc123-new.png")?;
        assert!(
            matches!(new, attachments::BlockAttachment::Unknown),
            "the block must not bind a row the cell still names, got {new:?}"
        );
        assert_eq!(
            bound_id(resolves_to(conn, "attachments/note-1/abc123-old.png")?).as_deref(),
            Some("att-1")
        );
        Ok(())
    })
    .expect("the refusal");
}

/// A table cell image renamed on desktop binds by its prefix like a block.
#[test]
fn a_renamed_table_cell_image_binds_by_its_prefix() {
    let db = vault("renamed-cell-new");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "| a |\n| --- |\n| ![i](attachments/note-1/abc123-new.png) |\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        assert_eq!(
            bound_id(resolves_to(conn, "attachments/note-1/abc123-new.png")?).as_deref(),
            Some("att-1")
        );
        Ok(())
    })
    .expect("the binding");
}

/// iOS binds a cover ref against the note (`NoteCoverSource`), and desktop's
/// scan reads frontmatter, so a cover still naming the old file keeps it in
/// use: the renamed block does not bind it a second time.
#[test]
fn a_cover_keeping_the_old_name_keeps_a_block_from_binding() {
    let db = vault("renamed-cover");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(conn, "note-1", "![](attachments/note-1/abc123-new.png)\n")?;
        notes::set_cover(
            conn,
            "note-1",
            Some("attachments/note-1/abc123-old.png"),
            0.5,
            DEVICE,
            NOW,
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        // The url `NoteCoverSource.of` hands the resolver for this cover.
        assert_eq!(
            bound_id(resolves_to(conn, "abc123-old.png")?).as_deref(),
            Some("att-1")
        );
        let new = resolves_to(conn, "attachments/note-1/abc123-new.png")?;
        assert!(
            matches!(new, attachments::BlockAttachment::Unknown),
            "the block must not bind the cover's row too, got {new:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// A cover desktop picked from another note's images names
/// `attachments/<thatNote>/<file>`, and iOS binds it against that note. It
/// keeps the old name in use there the same way.
#[test]
fn another_notes_cover_naming_the_old_file_keeps_a_block_from_binding() {
    let db = vault("renamed-foreign-cover");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(conn, "note-1", "![](attachments/note-1/abc123-new.png)\n")?;
        note_with_body(conn, "note-2", "text\n")?;
        notes::set_cover(
            conn,
            "note-2",
            Some("../attachments/note-1/abc123-old.png"),
            0.5,
            DEVICE,
            NOW,
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let new = resolves_to(conn, "attachments/note-1/abc123-new.png")?;
        assert!(
            matches!(new, attachments::BlockAttachment::Unknown),
            "the block must not bind the foreign cover's row too, got {new:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// Desktop's scan reads only `attachments/<thisNote>/`, so a url into
/// another note's folder names no file of this note's folder and cannot
/// arrive here, however its prefix matches a gone row.
#[test]
fn a_block_naming_another_notes_folder_does_not_bind_by_prefix() {
    let db = vault("renamed-other-folder");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](../attachments/note-2/abc123-new.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let resolved = resolves_to(conn, "../attachments/note-2/abc123-new.png")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Unknown),
            "another folder's file must not bind this note's row, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// Another note's cover naming this note's folder keeps a name in use here
/// but is not this note's body: it cannot arrive, so it binds only exactly.
#[test]
fn another_notes_cover_alone_does_not_bind_by_prefix() {
    let db = vault("renamed-foreign-cover-alone");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(conn, "note-1", "text\n")?;
        note_with_body(conn, "note-2", "text\n")?;
        notes::set_cover(
            conn,
            "note-2",
            Some("../attachments/note-1/abc123-new.png"),
            0.5,
            DEVICE,
            NOW,
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        // The url `NoteCoverSource.of` hands the resolver for that cover.
        let resolved = resolves_to(conn, "abc123-new.png")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Unknown),
            "another note's cover must not bind by prefix, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// Desktop's `matchAll` consumes a whole match, so a folder nested in this
/// note's folder arrives as its full tail, never as the inner basename.
#[test]
fn a_nested_folder_path_does_not_arrive_by_its_basename() {
    let db = vault("renamed-nested");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](../attachments/note-1/attachments/note-1/abc123-new.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let resolved = resolves_to(
            conn,
            "../attachments/note-1/attachments/note-1/abc123-new.png",
        )?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Unknown),
            "desktop pairs nothing here, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// Desktop's regex takes `/` or `\\` on either side of the note id, so a
/// mixed-separator sibling is a second arrived name for the prefix.
#[test]
fn a_backslash_separated_sibling_counts_as_arrived() {
    let db = vault("renamed-backslash");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-a.png)\n\n![](attachments/note-1\\abc123-b.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let resolved = resolves_to(conn, "attachments/note-1/abc123-a.png")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Ambiguous { .. }),
            "two arrived names must be ambiguous, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// Desktop scans the whole markdown, prose included, so a folder path typed
/// in a paragraph is a second arrived name for the prefix.
#[test]
fn a_folder_path_in_prose_counts_as_arrived() {
    let db = vault("renamed-prose");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-a.png)\n\nsee attachments/note-1/abc123-b.png here\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let resolved = resolves_to(conn, "attachments/note-1/abc123-a.png")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Ambiguous { .. }),
            "two arrived names must be ambiguous, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// Desktop counts a source as a row of the prefix that left this note's
/// folder, so a sibling still named in another folder is a second source and
/// the prefix is refused.
#[test]
fn a_sibling_used_in_another_folder_still_counts_as_a_source() {
    let db = vault("renamed-sibling-elsewhere");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![](attachments/note-1/abc123-new.png)\n\n![](attachments/note-2/abc123-keep.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachments::put_manifest(conn, "att-2", "{}", 10, "abc123-keep.png", "image/png")?;
        attachment_refs::merge_note_references(
            conn,
            "note-1",
            Some(&["att-1".to_owned(), "att-2".to_owned()]),
        )?;

        let resolved = resolves_to(conn, "attachments/note-1/abc123-new.png")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Ambiguous { .. }),
            "two sources must be ambiguous, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// An image name holding a folder path and a file: desktop's regex runs from
/// the name across `](` and consumes the url, so the url never arrives.
#[test]
fn a_folder_path_in_an_image_name_swallows_the_url() {
    let db = vault("renamed-name-path-file");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![attachments/note-1/notes](attachments/note-1/abc123-new.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let resolved = resolves_to(conn, "attachments/note-1/abc123-new.png")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Unknown),
            "desktop pairs nothing here, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// An image name ending at the folder separator: desktop's capture starts at
/// `]` and runs through the url, so the url never arrives either.
#[test]
fn a_bare_folder_in_an_image_name_swallows_the_url() {
    let db = vault("renamed-name-path-bare");
    db.call_blocking(|conn: &mut Connection| {
        note_with_body(
            conn,
            "note-1",
            "![see attachments/note-1/](attachments/note-1/abc123-new.png)\n",
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "abc123-old.png", "image/png")?;
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;

        let resolved = resolves_to(conn, "attachments/note-1/abc123-new.png")?;
        assert!(
            matches!(resolved, attachments::BlockAttachment::Unknown),
            "desktop pairs nothing here, got {resolved:?}"
        );
        Ok(())
    })
    .expect("the refusal");
}

/// A remote image is ordinary content, not a failed download. Desktop refuses
/// to resolve these against the vault for the same reason.
#[test]
fn a_url_with_a_scheme_is_not_a_vault_attachment() {
    let db = vault("remote");
    db.call_blocking(|conn: &mut Connection| {
        for url in [
            "https://example.com/a.png",
            "http://example.com/a.png",
            "data:image/png;base64,AAAA",
            "/absolute/a.png",
        ] {
            match attachments::resolve_for_block(conn, "note-1", url)? {
                attachments::BlockAttachment::Remote { url: seen } => assert_eq!(seen, url),
                other => panic!("{url} must be remote, got {other:?}"),
            }
        }
        Ok(())
    })
    .expect("the remote urls");
}

#[test]
fn a_block_naming_nothing_this_device_holds_is_unknown() {
    let db = vault("unknown");
    db.call_blocking(|conn: &mut Connection| {
        assert!(matches!(
            attachments::resolve_for_block(conn, "note-1", "missing.png")?,
            attachments::BlockAttachment::Unknown
        ));
        // An empty url is not a remote url and not a binding either.
        assert!(matches!(
            attachments::resolve_for_block(conn, "note-1", "")?,
            attachments::BlockAttachment::Unknown
        ));
        Ok(())
    })
    .expect("the unknowns");
}

// MARK: - N203, the metered policy

/// FR-045: lazy, defaulting to unmetered, with an explicit per-item override.
#[test]
fn the_metered_policy_is_a_function_of_the_path_and_the_override() {
    let db = vault("metered");
    cached(&db, "att-1", 100, "a.png", 1);

    db.call_blocking(|conn: &mut Connection| {
        let row = attachments::get(conn, "att-1")?.expect("a row");
        assert!(row.unmetered_only, "the default");

        // Offline is never a download, whatever the override says.
        assert!(!attachments::may_download(&row, Reachable::Offline));
        // On an unmetered path the override is irrelevant: the setting says
        // "not on metered data", not "only when I ask".
        assert!(attachments::may_download(&row, Reachable::Wifi));
        // The one interesting case.
        assert!(!attachments::may_download(&row, Reachable::Cellular));

        attachments::set_unmetered_only(conn, "att-1", false)?;
        let overridden = attachments::get(conn, "att-1")?.expect("a row");
        assert!(
            attachments::may_download(&overridden, Reachable::Cellular),
            "the explicit override is what makes a cellular fetch allowed"
        );
        assert!(!attachments::may_download(&overridden, Reachable::Offline));
        Ok(())
    })
    .expect("the policy");
}

// MARK: - N203, the bounded cache

/// data-model §A.4: eviction removes files and clears `local_path`; it never
/// removes rows. The row is what remembers the manifest and the references, so
/// deleting it would turn an evicted picture into an unknown one.
#[test]
fn eviction_clears_paths_and_keeps_rows() {
    let db = vault("evict");
    cached(&db, "old", 600, "old.png", 1);
    cached(&db, "new", 600, "new.png", 2);

    db.call_blocking(|conn: &mut Connection| {
        assert_eq!(attachments::cached_bytes(conn)?, 1200);

        let eviction = attachments::evict_to_budget(conn, 700)?;
        assert_eq!(eviction.paths, vec!["old.png".to_owned()], "oldest first");
        assert_eq!(eviction.reclaimed, 600);
        assert_eq!(attachments::cached_bytes(conn)?, 600);

        // The row survives, with its bytes forgotten.
        let row = attachments::get(conn, "old")?.expect("the row survives eviction");
        assert!(row.local_path.is_none());
        assert!(row.downloaded_at.is_none());
        assert_eq!(row.manifest.as_deref(), Some("{}"), "the manifest is kept");
        Ok(())
    })
    .expect("the eviction");
}

/// A pin is an explicit instruction, and a cache cannot both honour it and
/// guarantee a ceiling. The pin wins and the pass returns over budget.
#[test]
fn eviction_never_touches_a_pinned_row() {
    let db = vault("pinned");
    cached(&db, "pinned", 1000, "p.png", 1);
    cached(&db, "loose", 100, "l.png", 2);

    db.call_blocking(|conn: &mut Connection| {
        attachments::set_pinned(conn, "pinned", true)?;
        let eviction = attachments::evict_to_budget(conn, 50)?;

        assert_eq!(eviction.paths, vec!["l.png".to_owned()]);
        assert!(
            attachments::get(conn, "pinned")?
                .expect("row")
                .local_path
                .is_some(),
            "a pinned row survives even when it alone exceeds the budget"
        );
        assert_eq!(
            attachments::cached_bytes(conn)?,
            1000,
            "the pass ends over budget rather than breaking the pin"
        );
        Ok(())
    })
    .expect("the eviction");
}

#[test]
fn a_cache_already_within_budget_evicts_nothing() {
    let db = vault("within");
    cached(&db, "att-1", 100, "a.png", 1);
    db.call_blocking(|conn: &mut Connection| {
        let eviction = attachments::evict_to_budget(conn, 1000)?;
        assert!(eviction.paths.is_empty());
        assert_eq!(eviction.reclaimed, 0);
        Ok(())
    })
    .expect("the eviction");
}

/// §14.8: quota and the cache budget are both ciphertext figures. A cache
/// sized against `manifest.size` under-counts by a nonce and a tag per chunk,
/// so `remote_size` is what is summed.
#[test]
fn the_budget_is_measured_in_the_ciphertext_size() {
    let db = vault("ciphertext");
    // A 10-byte plaintext file whose ciphertext is 50 bytes.
    cached(&db, "att-1", 50, "a.png", 1);
    db.call_blocking(|conn: &mut Connection| {
        assert_eq!(
            attachments::cached_bytes(conn)?,
            50,
            "the ciphertext figure, not the plaintext one"
        );
        Ok(())
    })
    .expect("the read");
}

/// A manifest is re-fetched whenever a note is opened on a device that evicted
/// the bytes. `pinned` and `unmetered_only` are the **user's** settings and
/// must survive that, or a re-open silently undoes what they asked for.
#[test]
fn a_manifest_refetch_keeps_the_users_settings_and_references() {
    let db = vault("refetch");
    cached(&db, "att-1", 100, "a.png", 1);

    db.call_blocking(|conn: &mut Connection| {
        attachment_refs::merge_note_references(conn, "note-1", Some(&["att-1".to_owned()]))?;
        attachments::set_pinned(conn, "att-1", true)?;
        attachments::set_unmetered_only(conn, "att-1", false)?;

        // The same attachment's manifest, fetched again.
        attachments::put_manifest(
            conn,
            "att-1",
            r#"{"id":"att-1"}"#,
            140,
            "f2.png",
            "image/png",
        )?;

        let row = attachments::get(conn, "att-1")?.expect("the row");
        assert!(row.pinned, "a pin survives a re-fetch");
        assert!(!row.unmetered_only, "so does the override");
        assert_eq!(row.note_refs, vec!["note-1".to_owned()], "so do references");
        assert_eq!(row.remote_size, Some(140), "the manifest itself is updated");
        Ok(())
    })
    .expect("the refetch");
}

/// The sweep that reclaims bytes orphaned when a shell died between clearing
/// the column and unlinking the file.
#[test]
fn the_cache_reports_every_path_it_believes_is_on_disk() {
    let db = vault("orphans");
    cached(&db, "att-1", 100, "a.png", 1);
    cached(&db, "att-2", 100, "b.png", 2);

    db.call_blocking(|conn: &mut Connection| {
        let mut paths = attachments::orphan_candidates(conn)?;
        paths.sort();
        assert_eq!(paths, vec!["a.png".to_owned(), "b.png".to_owned()]);

        attachments::evict_to_budget(conn, 100)?;
        let after = attachments::orphan_candidates(conn)?;
        assert_eq!(
            after.len(),
            1,
            "an evicted path is no longer claimed, so a sweep can reclaim its file"
        );
        Ok(())
    })
    .expect("the sweep");
}

/// **A picture this device uploaded binds to its block.** The upload writes
/// the note's `attachmentReferences` and the cached row, but not the row's
/// `note_refs`; the block still has to resolve, or the phone that just put
/// the picture in shows "not downloaded yet" over bytes it holds.
#[test]
fn an_uploaded_attachment_binds_through_the_note_reference() {
    let db = vault("uploaded");
    db.call_blocking(|conn: &mut Connection| {
        notes::create(
            conn,
            &NewNote {
                id: "note-1",
                title: "a note",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            },
            DEVICE,
            NOW,
        )?;
        attachments::put_manifest(conn, "att-1", "{}", 10, "photo.jpeg", "image/jpeg")?;
        attachments::record_download(conn, "att-1", "att-1", NOW)?;
        notes::add_attachment_reference(conn, "note-1", "att-1", DEVICE, NOW)?;

        match attachments::resolve_for_block(conn, "note-1", "attachments/note-1/photo.jpeg")? {
            attachments::BlockAttachment::Bound { attachment } => {
                assert_eq!(attachment.attachment_id, "att-1");
            }
            other => panic!("expected a bound attachment, got {other:?}"),
        }
        Ok(())
    })
    .expect("the upload's rows");
}
