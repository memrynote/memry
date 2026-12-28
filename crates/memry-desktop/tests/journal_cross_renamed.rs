//! Held journal days renamed outside the app away from their day (Step 14l-3c, #3531), through
//! a real vault session, tier and identity: listed on the vault's notices while their file names
//! no day, and turned into notes by the user (`NotesService::cross_renamed_days`), as Electron's
//! watcher crosses such a file at the rename (`renameKeepsJournalDate`): the day deleted, the
//! delete synced, the file a new note. The file itself is never touched.
//!
//! | Test                                                              | Rule                                |
//! | ----------------------------------------------------------------- | ----------------------------------- |
//! | a held day renamed away is listed until renamed back              | `held` lists, the open lists again  |
//! | a renamed day deleted outside leaves the notice                   | `on_removed` takes it off           |
//! | a renamed day turned into a note syncs its delete                 | the file is made a new note         |
//! | a renamed day with text its file lacks stays a day                | `file_crossed` keeps it             |
//! | a renamed day is not crossed while a journal change waits         | the change owns the days            |
//! | a locked renamed day is not crossed                               | `refuse_note`                       |
//! | an excluded renamed day is not crossed                            | `refuse_note`                       |
//! | a renamed day is not crossed while a save of it waits             | the save is not undone by a revive  |
//! | a turn into notes cut short after the delete is finished at open  | a deleted day is not held           |
//! | a day revived after a turn into notes cut short is listed         | `crossings` lists what it keeps     |

#[allow(unused_imports)]
use crate::device_key;
#[allow(unused_imports)]
use crate::vault_env;

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use memry_core::domain::notes::identity::{Crossing, Removed};
use memry_core::domain::vault_locks::TargetKind;
use memry_core::markdown::frontmatter::split_frontmatter_block;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::journal::update::DayUpdate;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::vault::config::config_path;
use memry_desktop::vault::consumer::Applied;
use memry_desktop::vault::consumer::identity::{
    Adoption, Candidate, IdentityCtx, IdentityError, NewFile, NoteIdentity, Removal, Rename,
    Settled,
};
use memry_desktop::vault::note_file::NoteFile;
use memry_desktop::vault::notices::{RenamedDay, VaultNotice, VaultNotices};
use vault_env::{Env, QUIET, indexed};

use crate::journal_folder::{DAY, crossed, daily, outbox, reopen, row};
use crate::journal_folder_held::recorded_elsewhere;
use crate::journal_folder_outside::moved_outside;
use crate::lock_service::lock;
use crate::vault_exclude_read_only::exclude;
use crate::vault_settings::opened_through;

const TRIP: &str = "Diary/Trip.md";
const OTHER_DAY: &str = "j2025-01-03";
const DATE: &str = "2025-01-02";
/// Longest a step of a test waits on another thread.
const WAIT: Duration = Duration::from_secs(25);

/// Two days in `journal/`, carried to `Diary/` outside the app while another build's journal
/// change holds them, then the first renamed to `Diary/Trip.md`, a name that is no day.
fn renamed_away() -> (Env, Arc<NotesService>, Arc<VaultNotices>) {
    let (e, notes, notices, _) = renamed_away_keeping();
    (e, notes, notices)
}

/// [`renamed_away`], with the vault's secure store.
fn renamed_away_keeping() -> (
    Env,
    Arc<NotesService>,
    Arc<VaultNotices>,
    Arc<dyn SecureStore>,
) {
    renamed_away_through(|identity| identity)
}

/// [`renamed_away_keeping`], the app's identity seen through `wrap`.
fn renamed_away_through(
    wrap: impl FnOnce(Arc<NotesIdentity>) -> Arc<dyn NoteIdentity>,
) -> (
    Env,
    Arc<NotesService>,
    Arc<VaultNotices>,
    Arc<dyn SecureStore>,
) {
    let (mut e, store, notices) = opened_through(
        daily("journal"),
        &[
            ("journal/2025-01-02.md", "A day\n"),
            ("journal/2025-01-03.md", "Another day\n"),
        ],
        wrap,
    );
    let notes = NotesService::new(e.tier.clone(), store.clone());
    recorded_elsewhere(&e, true);
    moved_outside(&mut e, "journal", "Diary");
    renamed_outside(&mut e, "Diary/2025-01-02.md", TRIP);
    (e, notes, notices, store)
}

/// `from` renamed to `to` outside the app: the day stays held, its row follows the file, and
/// no note is made or removed.
fn renamed_outside(e: &mut Env, from: &str, to: &str) {
    fs::rename(e.vault.join(from), e.vault.join(to)).unwrap();
    std::thread::sleep(QUIET);
    let facts = e.drain();
    assert!(!crossed(&facts), "{facts:?}");
    assert!(e.rows().contains(&row(DAY, to)), "{:?}", e.rows());
}

fn renamed_notice(notices: &VaultNotices) -> Option<VaultNotice> {
    notices
        .list()
        .into_iter()
        .find(|n| matches!(n, VaultNotice::JournalDaysRenamed { .. }))
}

fn listed(e: &Env) -> VaultNotice {
    VaultNotice::JournalDaysRenamed {
        days: vec![RenamedDay {
            note_id: DAY.to_owned(),
            path: e
                .vault
                .join("Diary")
                .join("Trip.md")
                .to_string_lossy()
                .into_owned(),
        }],
        more: false,
    }
}

fn cross(e: &Env, notes: &NotesService) -> Vec<String> {
    let open = e.session.current().unwrap();
    notes.cross_renamed_days(&open, &[DAY.to_owned()]).unwrap()
}

/// The day the user asked about stays a day, as it was: no delete is queued, its row and file
/// are where they were, and it is still listed.
fn stays_a_day(e: &mut Env, notices: &VaultNotices, before: &[u8]) {
    std::thread::sleep(QUIET);
    let facts = e.drain();
    assert!(!crossed(&facts), "{facts:?}");
    assert!(!outbox(e, DAY).contains(&"delete".to_owned()));
    assert!(e.rows().contains(&row(DAY, TRIP)), "{:?}", e.rows());
    assert_eq!(fs::read(e.vault.join(TRIP)).unwrap(), before);
    assert_eq!(renamed_notice(notices), Some(listed(e)));
}

/// Renamed away, the day is listed at its file; renamed back to its day, the notice goes; the
/// open lists it again from the held places, with nothing made or removed.
#[test]
fn a_held_day_renamed_away_is_listed_until_renamed_back() {
    let (mut e, _, notices) = renamed_away();
    assert_eq!(renamed_notice(&notices), Some(listed(&e)));

    renamed_outside(&mut e, TRIP, "Diary/2025-01-02.md");
    assert_eq!(renamed_notice(&notices), None, "{:?}", notices.list());

    renamed_outside(&mut e, "Diary/2025-01-02.md", TRIP);
    assert_eq!(renamed_notice(&notices), Some(listed(&e)));
    reopen(&mut e);
    assert_eq!(renamed_notice(&notices), Some(listed(&e)));
    assert!(e.rows().contains(&row(DAY, TRIP)));
}

/// A renamed day whose file is then deleted outside the app is no longer listed.
#[test]
fn a_renamed_day_deleted_outside_leaves_the_notice() {
    let (mut e, _, notices) = renamed_away();
    fs::remove_file(e.vault.join(TRIP)).unwrap();
    e.facts_until(|f| matches!(f, Applied::Removed { path, .. } if path == TRIP));
    assert_eq!(renamed_notice(&notices), None, "{:?}", notices.list());
}

/// Turned into a note, the day is deleted with its delete queued for every device, and the
/// watcher makes its file, untouched, a note with a new id; the other held day stays a day,
/// and the next open changes nothing.
#[test]
fn a_renamed_day_turned_into_a_note_syncs_its_delete() {
    let (mut e, notes, notices) = renamed_away();
    recorded_elsewhere(&e, false);
    let before = fs::read(e.vault.join(TRIP)).unwrap();

    assert_eq!(cross(&e, &notes), vec!["2025-01-02".to_owned()]);
    let facts =
        e.facts_until(|f| matches!(f, Applied::Added { path, created: true, .. } if path == TRIP));
    let note = facts
        .iter()
        .find_map(|f| match f {
            Applied::Added { note_id, path, .. } if path == TRIP => Some(note_id.clone()),
            _ => None,
        })
        .unwrap();
    assert_ne!(note, DAY);
    assert!(outbox(&e, DAY).contains(&"delete".to_owned()));
    // The new note's create is an `upsert` of its id.
    assert!(
        outbox(&e, &note).contains(&"upsert".to_owned()),
        "{:?}",
        outbox(&e, &note)
    );
    assert_eq!(fs::read(e.vault.join(TRIP)).unwrap(), before);
    assert!(e.rows().contains(&row(&note, TRIP)), "{:?}", e.rows());
    assert!(!e.rows().iter().any(|(id, _)| id == DAY), "{:?}", e.rows());
    assert!(e.rows().contains(&row(OTHER_DAY, "Diary/2025-01-03.md")));
    assert_eq!(renamed_notice(&notices), None, "{:?}", notices.list());

    reopen(&mut e);
    assert!(e.rows().contains(&row(&note, TRIP)), "{:?}", e.rows());
    assert!(e.rows().contains(&row(OTHER_DAY, "Diary/2025-01-03.md")));
    assert_eq!(fs::read(e.vault.join(TRIP)).unwrap(), before);
    assert_eq!(renamed_notice(&notices), None, "{:?}", notices.list());
}

/// A day whose record has text its file does not (an edit the file is behind, set here on its
/// row) stays a day: a delete would take that text from every device.
#[test]
fn a_renamed_day_with_text_its_file_lacks_stays_a_day() {
    let (mut e, notes, notices) = renamed_away();
    recorded_elsewhere(&e, false);
    let before = fs::read(e.vault.join(TRIP)).unwrap();
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            let sql = "UPDATE note_files SET content_hash = 'ahead' WHERE note_id = ?1";
            conn.execute(sql, [DAY]).unwrap();
            Ok(())
        })
        .unwrap();

    assert!(cross(&e, &notes).is_empty());
    stays_a_day(&mut e, &notices, &before);
}

/// While a journal setting change another build recorded waits, it owns the days: none is
/// turned into a note.
#[test]
fn a_renamed_day_is_not_crossed_while_a_journal_change_waits() {
    let (mut e, notes, notices) = renamed_away();
    let before = fs::read(e.vault.join(TRIP)).unwrap();

    assert!(cross(&e, &notes).is_empty());
    stays_a_day(&mut e, &notices, &before);
}

/// A locked day is not turned into a note.
#[test]
fn a_locked_renamed_day_is_not_crossed() {
    let (mut e, notes, notices) = renamed_away();
    recorded_elsewhere(&e, false);
    lock(&e, TargetKind::Note, DAY);
    std::thread::sleep(QUIET);
    e.drain();
    let before = fs::read(e.vault.join(TRIP)).unwrap();

    assert!(cross(&e, &notes).is_empty());
    stays_a_day(&mut e, &notices, &before);
}

/// A day in an excluded folder is not turned into a note.
#[test]
fn an_excluded_renamed_day_is_not_crossed() {
    let (mut e, notes, notices) = renamed_away();
    recorded_elsewhere(&e, false);
    exclude(&mut e, &["Diary"]);
    let before = fs::read(e.vault.join(TRIP)).unwrap();

    assert!(cross(&e, &notes).is_empty());
    stays_a_day(&mut e, &notices, &before);
}

/// A save of the day the editor sent before the click that waits behind the cross for the
/// day's turn keeps it a day: deleted first, the save would make the day again and undo its
/// sync delete. The save lands on the day, and the day is still listed for the next click.
#[test]
fn a_renamed_day_is_not_crossed_while_a_save_of_it_waits() {
    let (e, notes, notices) = renamed_away();
    recorded_elsewhere(&e, false);
    let mut save = None;
    let open = e.session.current().unwrap();
    let crossed = notes
        .cross_renamed_days_checked(&open, &[DAY.to_owned()], &mut || {
            let (saver, at) = (notes.clone(), open.clone());
            save = Some(std::thread::spawn(move || {
                saver.update_day(&at, typed("A day typed"))
            }));
            let waited = Instant::now();
            while notes.day_writes(DATE) < 2 {
                assert!(waited.elapsed() < WAIT, "the save never queued");
                std::thread::sleep(Duration::from_millis(5));
            }
        })
        .unwrap();
    assert!(crossed.is_empty());
    let saved = save.unwrap().join().unwrap().unwrap();
    drop(open);
    assert!(!saved.created, "{saved:?}");
    assert!(!outbox(&e, DAY).contains(&"delete".to_owned()));
    assert!(e.read(TRIP).contains("A day typed"));
    assert!(!e.vault.join("Diary/2025-01-02.md").exists());
    assert!(e.rows().contains(&row(DAY, TRIP)), "{:?}", e.rows());
    assert_eq!(renamed_notice(&notices), Some(listed(&e)));

    assert_eq!(cross(&e, &notes), vec![DATE.to_owned()]);
    assert!(outbox(&e, DAY).contains(&"delete".to_owned()));
}

/// A Turn into notes cut short ([`cut_short`]). The next open finishes the cross
/// ([`finished_by_the_open`]). Held still, the day was skipped by the open's crossings and its
/// file trashed as a deleted day's.
#[test]
fn a_turn_into_notes_cut_short_after_the_delete_is_finished_by_the_next_open() {
    let (mut e, _, notices, store) = renamed_away_keeping();
    let before = cut_short(&mut e, store);
    e.close();
    e.drain();

    e.open();
    finished_by_the_open(&mut e, &notices, &before);
}

/// #4258 L2 through the open: the vault config unreadable when the open's crossings ran, and
/// readable again before its trash pass. The crossings made nothing, so the file, the item the
/// crossing makes, is not a deleted day's: it stays, untouched and not in the trash, and the
/// next open finishes the cross.
#[test]
fn a_turn_into_notes_cut_short_keeps_its_file_when_the_config_reads_only_after_the_crossings() {
    let restore = Arc::new(Mutex::new(None));
    let put_back = restore.clone();
    let (mut e, _, notices, store) = renamed_away_through(move |inner| {
        Arc::new(ConfigBackAfterCrossings {
            inner,
            config: put_back,
        })
    });
    let before = cut_short(&mut e, store);
    e.close();
    e.drain();
    let config = config_path(&e.vault);
    *restore.lock().unwrap() = Some(fs::read(&config).unwrap());
    fs::write(&config, "{ not json").unwrap();

    e.open();
    e.facts_until(indexed);
    e.after_reconcile();
    assert!(
        restore.lock().unwrap().is_none(),
        "the crossings did not run"
    );
    assert_eq!(fs::read(e.vault.join(TRIP)).unwrap(), before);
    assert!(e.rows().contains(&row(DAY, TRIP)), "{:?}", e.rows());
    assert_eq!(deletes(&e), 1, "{:?}", outbox(&e, DAY));
    e.close();
    e.drain();

    e.open();
    finished_by_the_open(&mut e, &notices, &before);
}

/// The open just started finishes the cross [`cut_short`] left: the file, untouched and not in
/// the trash, is a new note, the day's delete is queued once, and the day is no longer listed;
/// the open after changes nothing.
fn finished_by_the_open(e: &mut Env, notices: &VaultNotices, before: &[u8]) {
    let facts =
        e.facts_until(|f| matches!(f, Applied::Added { path, created: true, .. } if path == TRIP));
    let note = facts
        .iter()
        .find_map(|f| match f {
            Applied::Added { note_id, path, .. } if path == TRIP => Some(note_id.clone()),
            _ => None,
        })
        .unwrap();
    assert_ne!(note, DAY);
    assert_eq!(fs::read(e.vault.join(TRIP)).unwrap(), before);
    assert!(e.rows().contains(&row(&note, TRIP)), "{:?}", e.rows());
    assert!(!e.rows().iter().any(|(id, _)| id == DAY), "{:?}", e.rows());
    assert!(e.rows().contains(&row(OTHER_DAY, "Diary/2025-01-03.md")));
    assert_eq!(deletes(e), 1, "{:?}", outbox(e, DAY));
    assert!(outbox(e, &note).contains(&"upsert".to_owned()));
    assert_eq!(renamed_notice(notices), None, "{:?}", notices.list());

    reopen(e);
    assert!(e.rows().contains(&row(&note, TRIP)), "{:?}", e.rows());
    assert_eq!(fs::read(e.vault.join(TRIP)).unwrap(), before);
    assert_eq!(deletes(e), 1, "{:?}", outbox(e, DAY));
    assert_eq!(renamed_notice(notices), None, "{:?}", notices.list());
}

/// A Turn into notes cut short between the core's delete of the day and the drop of its row:
/// the app killed there, made here by deleting the day as the cross does
/// (`NotesWriter::file_crossed`); the caller closes the vault. Answers the file's bytes.
fn cut_short(e: &mut Env, store: Arc<dyn SecureStore>) -> Vec<u8> {
    recorded_elsewhere(e, false);
    let before = fs::read(e.vault.join(TRIP)).unwrap();
    let writer = e.core().notes_writer(store).unwrap();
    assert_eq!(
        writer.owed_place(DAY).unwrap(),
        Some(("journal/2025-01-02.md".to_owned(), true))
    );
    let raw = e.read(TRIP);
    let crossing = Crossing {
        from_path: "journal/2025-01-02.md",
        path: TRIP,
        title: "Trip",
        folder_path: Some("Diary"),
        day: None,
        body: split_frontmatter_block(&raw).body,
        electron_db_beside: false,
    };
    let removed = writer.file_crossed(DAY, crossing, None, None).unwrap();
    assert_eq!(removed, Removed::Deleted);
    before
}

/// #4258 L3: a pulled edit revives the day after a Turn into notes cut short, before the next
/// open (made here by its stored outcome: the day live again, its body moved after its row's
/// stamp). The open's crossing keeps the day and its text, as deleting it would take the
/// pulled text from every device, leaves its file as it was, and lists the file as undecided
/// rather than leaving it waiting unseen.
#[test]
fn a_day_revived_after_a_turn_into_notes_cut_short_is_listed_at_the_next_open() {
    let (mut e, _, notices, store) = renamed_away_keeping();
    let before = cut_short(&mut e, store);
    e.core()
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(&format!(
                "UPDATE sync_items SET deleted_at = NULL
                  WHERE item_type = 'journal' AND item_id = '{DAY}';
                 UPDATE journal_entries SET deleted_at = NULL WHERE id = '{DAY}';
                 UPDATE note_files SET indexed_at = 0 WHERE note_id = '{DAY}';"
            ))
            .unwrap();
            Ok(())
        })
        .unwrap();
    let pulled = e.body(DAY);
    assert_eq!(pulled, "A day");
    e.close();
    e.drain();

    e.open();
    let facts = e.facts_until(indexed);
    assert!(!crossed(&facts), "{facts:?}");
    e.after_reconcile();
    std::thread::sleep(QUIET);
    assert!(e.rows().contains(&row(DAY, TRIP)), "{:?}", e.rows());
    assert_eq!(deletes(&e), 1, "{:?}", outbox(&e, DAY));
    assert_eq!(e.body(DAY), pulled);
    assert_eq!(fs::read(e.vault.join(TRIP)).unwrap(), before);
    let trip = e.vault.join(TRIP).to_string_lossy().into_owned();
    assert!(
        notices.list().iter().any(
            |n| matches!(n, VaultNotice::UndecidedFiles { paths, .. } if paths.contains(&trip))
        ),
        "{:?}",
        notices.list()
    );
}

/// The day's deletes queued for every device.
fn deletes(e: &Env) -> usize {
    outbox(e, DAY).iter().filter(|op| *op == "delete").count()
}

fn typed(content: &str) -> DayUpdate {
    DayUpdate {
        date: DATE.into(),
        content: Some(content.into()),
        tags: None,
        inline_tags: None,
        properties: None,
    }
}

/// The app's identity, which puts the vault config `config` back once the open's crossings ran
/// without it: the open's later passes read it.
struct ConfigBackAfterCrossings {
    inner: Arc<NotesIdentity>,
    config: Arc<Mutex<Option<Vec<u8>>>>,
}

impl NoteIdentity for ConfigBackAfterCrossings {
    fn adopts(&self) -> bool {
        self.inner.adopts()
    }

    fn leaves_vault(&self, ctx: &IdentityCtx<'_>) -> bool {
        self.inner.leaves_vault(ctx)
    }

    fn opened(&self, ctx: &IdentityCtx<'_>) {
        self.inner.opened(ctx);
    }

    fn watch_limited(&self, ctx: &IdentityCtx<'_>) {
        self.inner.watch_limited(ctx);
    }

    fn file_returned(&self, ctx: &IdentityCtx<'_>, note_id: &str) {
        self.inner.file_returned(ctx, note_id);
    }

    fn notices(&self) -> Option<Arc<VaultNotices>> {
        self.inner.notices()
    }

    fn adopt_or_create(
        &self,
        ctx: &IdentityCtx<'_>,
        file: &Candidate<'_>,
    ) -> Result<Adoption, IdentityError> {
        self.inner.adopt_or_create(ctx, file)
    }

    fn may_be_new(&self, ctx: &IdentityCtx<'_>, files: &[Candidate<'_>]) -> Vec<bool> {
        self.inner.may_be_new(ctx, files)
    }

    fn adopt_new_files(
        &self,
        ctx: &IdentityCtx<'_>,
        files: &[NewFile<'_>],
    ) -> Result<Vec<bool>, IdentityError> {
        self.inner.adopt_new_files(ctx, files)
    }

    fn on_removed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        path: &str,
    ) -> Result<Removal, IdentityError> {
        self.inner.on_removed(ctx, note_id, path)
    }

    fn on_renamed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        old_path: &str,
        new_path: &str,
    ) -> Result<Rename, IdentityError> {
        self.inner.on_renamed(ctx, note_id, old_path, new_path)
    }

    fn follow_held(&self, ctx: &IdentityCtx<'_>) -> bool {
        self.inner.follow_held(ctx)
    }

    fn cross_renamed_day(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        path: &str,
    ) -> Result<bool, IdentityError> {
        self.inner.cross_renamed_day(ctx, note_id, path)
    }

    fn settle_crossings(&self, ctx: &IdentityCtx<'_>) -> Settled {
        let settled = self.inner.settle_crossings(ctx);
        if let Some(config) = self.config.lock().unwrap().take() {
            fs::write(config_path(ctx.root), config).unwrap();
        }
        settled
    }

    fn on_changed(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        previous: &str,
        file: &NoteFile,
    ) -> Result<(), IdentityError> {
        self.inner.on_changed(ctx, note_id, previous, file)
    }

    fn keeps_kind(
        &self,
        ctx: &IdentityCtx<'_>,
        note_id: &str,
        new_path: &str,
    ) -> Result<bool, IdentityError> {
        self.inner.keeps_kind(ctx, note_id, new_path)
    }

    fn keeps_kinds(
        &self,
        ctx: &IdentityCtx<'_>,
        moves: &[(&str, &str, Option<&str>)],
    ) -> Result<Vec<bool>, IdentityError> {
        self.inner.keeps_kinds(ctx, moves)
    }
}
