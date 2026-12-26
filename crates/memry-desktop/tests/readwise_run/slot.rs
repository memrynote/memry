//! The open vault's run service across opens, switches and closes (`readwise::slot`), on a
//! real session. The services are the rig's: none has a first import, so a started one never
//! runs, and a stopped one answers a Sync now with `Closing`.
//!
//! | Test                                                                  | Electron                 |
//! | --------------------------------------------------------------------- | ------------------------ |
//! | a switch stops the old vault's runs and starts the new vault's        | `runtime-effects.ts` stop/start |
//! | a late launch build, built or failed, leaves the new vault's runs     | -                        |
//! | a late launch build after a close holds nothing; the reopen waits     | -                        |
//! | a close leaves the slot empty                                         | `stop()`                 |
//! | a quit holds no build that reaches the slot after it                  | `stopReadwiseScheduler`  |
//! | a quit mid image download leaves the sync stop its turn               | `runtime-effects.ts:94-97` |
//! | a quit mid book re-import image download cancels it, exits clean      | `book-commands.ts` (departure) |
//! | a vault close ends a book command's slow image download, no write     | `book-commands.ts` (departure) |
//! | a vault close waits for a book command it cannot interrupt            | `book-commands.ts` (departure) |

use std::fs;
use std::sync::Condvar;
use std::sync::mpsc;

use memry_desktop::shell::shutdown::{
    Deadline, ShutdownContext, ShutdownCore, ShutdownEffects, ShutdownReason, StepFn,
};
use memry_desktop::telemetry::crash::ShutdownFailure;

use memry_desktop::readwise::connection::Sentence;
use memry_desktop::readwise::scheduler::{ReadwiseRuns, SyncNowError};
use memry_desktop::readwise::slot::ReadwiseSlot;
use memry_desktop::session::{OpenSource, OpenVault, SessionError};

use super::schedule::{Rig, rig};
use super::*;

/// The rig's vault open, a slot attached as the shell attaches it, and the services its
/// builder hands out in order (`None` once they run out: a failed build).
struct Lane {
    r: Rig,
    slot: Arc<ReadwiseSlot>,
    built: Arc<Mutex<Vec<Arc<ReadwiseRuns>>>>,
}

fn lane() -> Lane {
    let r = rig("dev-a", Box::new(|| false));
    let slot = Arc::new(ReadwiseSlot::default());
    let built: Arc<Mutex<Vec<Arc<ReadwiseRuns>>>> = Arc::default();
    let handed = Arc::clone(&built);
    slot.attach(
        &r.v.e.session,
        Arc::new(move |_: &OpenVault| {
            let mut handed = handed.lock().unwrap();
            (!handed.is_empty()).then(|| handed.remove(0))
        }),
    );
    Lane { r, slot, built }
}

impl Lane {
    /// The next vault open builds `runs`.
    fn next_build(&self, runs: &Arc<ReadwiseRuns>) {
        self.built.lock().unwrap().push(Arc::clone(runs));
    }

    fn open(&self) -> OpenVault {
        self.r.v.e.session.current().expect("a vault is open")
    }

    fn switch_to_b(&self) {
        let b = self.r.v.e._dir.path().join("b");
        fs::create_dir_all(&b).unwrap();
        self.r.v.e.session.replace(&b, OpenSource::Switch).unwrap();
    }

    fn holds(&self, runs: &Arc<ReadwiseRuns>) -> bool {
        self.slot
            .current()
            .is_some_and(|held| Arc::ptr_eq(&held, runs))
    }
}

impl Drop for Lane {
    fn drop(&mut self) {
        // The tick threads block on the rig's runtime, which drops with the rig.
        self.slot.clear();
    }
}

fn stopped(runs: &ReadwiseRuns) -> bool {
    matches!(runs.sync_now(), Err(SyncNowError::Closing))
}

#[test]
fn a_switch_stops_the_old_vaults_runs_and_starts_the_new_vaults() {
    let l = lane();
    let (a, b) = (l.r.service(), l.r.service());
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&a)));
    assert!(l.holds(&a), "the launch build");

    l.next_build(&b);
    l.switch_to_b();
    assert!(stopped(&a), "the switch stopped A's runs");
    assert!(l.holds(&b), "and holds B's");
}

#[test]
fn a_late_launch_build_built_or_failed_leaves_the_new_vaults_runs() {
    let l = lane();
    let launch_a = l.open();
    let b = l.r.service();
    l.next_build(&b);
    l.switch_to_b();

    let late = l.r.service();
    l.slot.settle(&l.r.v.e.session, &launch_a, Some(late));
    assert!(l.holds(&b), "a late build for A replaced B's runs");
    l.slot.settle(&l.r.v.e.session, &launch_a, None);
    assert!(l.holds(&b), "a late failed build for A stopped B's runs");
}

/// The launch build holds the vault's handle, and the session never opens a second live handle
/// for one vault, so a reopen during the build is refused rather than racing it.
#[test]
fn a_late_launch_build_after_a_close_holds_nothing_and_the_reopen_waits_for_it() {
    let mut l = lane();
    let launch = l.open();
    l.r.v.e.close();
    assert!(matches!(
        l.r.v.e.session.open(&l.r.v.e.vault, OpenSource::Select),
        Err(SessionError::Held(_))
    ));

    l.slot
        .settle(&l.r.v.e.session, &launch, Some(l.r.service()));
    assert!(l.slot.current().is_none(), "runs on the closed handle");
}

#[test]
fn a_close_leaves_the_slot_empty() {
    let mut l = lane();
    let a = l.r.service();
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&a)));
    l.r.v.e.close();
    assert!(l.slot.current().is_none());
    assert!(stopped(&a));
}

/// The shell's async runtime, apart from the rig's, which serves the fake Readwise.
fn shell_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Runtime::new().unwrap()
}

fn quit() -> (ShutdownContext, Deadline) {
    let context = ShutdownContext {
        installing_update: false,
        reason: ShutdownReason::Quit,
    };
    (context, Deadline::after(ShutdownReason::Quit.budget()))
}

/// The launch build finishing after the quit step, while the vault is still open, is stopped
/// instead of started; the runs the step cancelled stay held for the vault close to wait on.
#[test]
fn a_quit_holds_no_build_that_reaches_the_slot_after_it() {
    let l = lane();
    let a = l.r.service();
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&a)));
    let (context, deadline) = quit();
    shell_runtime()
        .block_on(l.slot.quit_step()(context, deadline))
        .unwrap();
    assert!(stopped(&a), "the step cancelled A's runs");

    let late = l.r.service();
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&late)));
    assert!(l.holds(&a), "the late build replaced the cancelled runs");
    assert!(stopped(&late), "the late build was not stopped");
}

/// Logs each exit the sequence takes.
#[derive(Default)]
struct Exits(Mutex<Vec<&'static str>>);

impl ShutdownEffects for Exits {
    fn step_started(&self, _: &str) {}
    fn mark_failure(&self, _: ShutdownFailure, _: Option<&str>) {}
    fn clear_marker(&self) {}
    fn exit_clean(&self) {
        self.0.lock().unwrap().push("exit_clean");
    }
    fn terminate(&self) {
        self.0.lock().unwrap().push("terminate");
    }
}

/// A gate the image download waits at until it opens.
#[derive(Default)]
struct Gate(Mutex<bool>, Condvar);

impl Gate {
    fn wait(&self) {
        let open = self.0.lock().unwrap();
        drop(self.1.wait_while(open, |open| !*open).unwrap());
    }

    fn open(&self) {
        *self.0.lock().unwrap() = true;
        self.1.notify_all();
    }
}

/// The quit's `stop-schedulers` step must not wait for a run in its image download, or the
/// quit's budget runs out before `stop-sync-runtime` pushes the last changes. The vault close
/// behind it waits for the run.
#[test]
fn a_quit_mid_image_download_leaves_the_sync_stop_its_turn() {
    let l = lane();
    let image = format!("![]({}/img/a.png)", l.r.v.server_url);
    l.r.v.add_highlight(13, &image, "2026-10-23T09:00:00.000Z");
    let gate = Arc::new(Gate::default());
    let (reached, downloading) = mpsc::channel();
    let (hook_gate, reached) = (Arc::clone(&gate), Mutex::new(reached));
    *l.r.v.image.lock().unwrap() = Some(Box::new(move || {
        let _ = reached.lock().unwrap().send(());
        hook_gate.wait();
    }));
    let runs = l.r.service();
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&runs)));
    let (ended, run) = mpsc::channel();
    let running = Arc::clone(&runs);
    std::thread::spawn(move || ended.send(running.sync_now()));
    downloading
        .recv_timeout(Duration::from_secs(60))
        .expect("the run reached the image");

    let (exits, order) = quit_through_sync_stop(&l, &gate);
    assert_eq!(exits, ["exit_clean"]);
    assert_eq!(order, ["stop-sync-runtime", "close-vault"]);
    let result = run
        .recv_timeout(Duration::from_secs(60))
        .expect("the run ended")
        .expect("the run ends cancelled");
    assert!(result.cancelled, "{result:?}");
    assert!(!runs.is_running(), "the vault closed under a run");
    assert_eq!(l.r.v.state().cursor().unwrap(), None);
}

/// The quit as the shell orders it: `stop-schedulers`, then `stop-sync-runtime`, which opens
/// `gate`, then `close-vault`. Answers the exits taken and the order of the last two steps.
fn quit_through_sync_stop(l: &Lane, gate: &Arc<Gate>) -> (Vec<&'static str>, Vec<&'static str>) {
    let order: Arc<Mutex<Vec<&'static str>>> = Arc::default();
    let core = Arc::new(ShutdownCore::default());
    core.registry
        .register("stop-schedulers", l.slot.quit_step())
        .unwrap();
    let (sync_order, sync_gate) = (Arc::clone(&order), Arc::clone(gate));
    let sync: StepFn = Arc::new(move |_, _| {
        sync_order.lock().unwrap().push("stop-sync-runtime");
        // The download ends only now, so a step before this one that waits for it never ends.
        sync_gate.open();
        Box::pin(async { Ok(()) })
    });
    core.registry.register("stop-sync-runtime", sync).unwrap();
    let (close_order, session) = (Arc::clone(&order), l.r.v.e.session.clone());
    let close: StepFn = Arc::new(move |_, _| {
        let (order, session) = (Arc::clone(&close_order), session.clone());
        Box::pin(async move {
            tokio::task::spawn_blocking(move || session.close())
                .await
                .map_err(|e| e.to_string())?;
            order.lock().unwrap().push("close-vault");
            Ok(())
        })
    });
    core.registry.register("close-vault", close).unwrap();
    let exits = Arc::new(Exits::default());
    let effects: Arc<dyn ShutdownEffects> = exits.clone();
    let (quitted, quit_ended) = mpsc::channel();
    std::thread::spawn(move || {
        shell_runtime().block_on(core.run(ShutdownReason::Quit, &effects));
        let _ = quitted.send(());
    });
    // A step that waits for the download holds the vault close too, until the gate opens.
    let ended_in_time = quit_ended.recv_timeout(Duration::from_secs(30));
    gate.open();
    if ended_in_time.is_err() {
        quit_ended.recv().unwrap();
    }
    let exits = exits.0.lock().unwrap().clone();
    let order = order.lock().unwrap().clone();
    (exits, order)
}

/// The rig's library imported by a Sync now of held runs, then book 1 given an image highlight
/// whose download waits at the gate. Answers the runs, book 1's note, and the download's
/// arrival at the gate.
fn imported_with_held_image(
    l: &Lane,
    gate: &Arc<Gate>,
) -> (Arc<ReadwiseRuns>, NoteView, mpsc::Receiver<()>) {
    let runs = l.r.service();
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&runs)));
    runs.sync_now().expect("the import");
    let image = format!("![]({}/img/a.png)", l.r.v.server_url);
    l.r.v.add_highlight(13, &image, "2026-10-23T09:00:00.000Z");
    let (reached, downloading) = mpsc::channel();
    let (hook_gate, reached) = (Arc::clone(gate), Mutex::new(reached));
    *l.r.v.image.lock().unwrap() = Some(Box::new(move || {
        let _ = reached.lock().unwrap().send(());
        hook_gate.wait();
    }));
    (runs, l.r.v.note(1), downloading)
}

/// A re-import from the book menu, run as the command runs it, on a thread of its own.
fn reimport(runs: &Arc<ReadwiseRuns>, note: &NoteView) -> mpsc::Receiver<Result<(), Sentence>> {
    let (ended, outcome) = mpsc::channel();
    let (runs, id) = (Arc::clone(runs), note.id.clone());
    std::thread::spawn(move || ended.send(runs.reimport_book(&id)));
    outcome
}

/// Cancelled with an empty sentence: the command answers its own failure sentence.
fn ended_cancelled(outcome: &mpsc::Receiver<Result<(), Sentence>>) {
    let ended = outcome
        .recv_timeout(Duration::from_secs(60))
        .expect("the re-import ended");
    assert!(
        matches!(&ended, Err(Sentence::Raw(text)) if text.is_empty()),
        "{ended:?}"
    );
}

/// A book command joins the run's stop path (#7457): the quit's `stop-schedulers` step cancels
/// a re-import held in its image download without waiting for it, the download ends only in
/// `stop-sync-runtime`, and the re-import then writes nothing.
#[test]
fn a_quit_mid_book_reimport_image_download_cancels_it_and_exits_clean() {
    let l = lane();
    let gate = Arc::new(Gate::default());
    let (runs, note, downloading) = imported_with_held_image(&l, &gate);
    let before = l.r.v.file(&note);
    let outcome = reimport(&runs, &note);
    downloading
        .recv_timeout(Duration::from_secs(60))
        .expect("the re-import reached the image");

    let (exits, order) = quit_through_sync_stop(&l, &gate);
    assert_eq!(exits, ["exit_clean"]);
    assert_eq!(order, ["stop-sync-runtime", "close-vault"]);
    ended_cancelled(&outcome);
    assert_eq!(
        l.r.v.file(&note),
        before,
        "the cancelled re-import wrote the note"
    );
    assert_eq!(
        l.r.v.attachment_files(&note.id),
        Vec::<String>::new(),
        "the image answered after the quit was saved"
    );
    let retry = l.r.v.state().retry_list().unwrap();
    assert_eq!(
        retry.iter().map(|e| e.readwise_book_id).collect::<Vec<_>>(),
        [1],
        "the next run finishes the cancelled book"
    );
    assert!(
        matches!(runs.reimport_book("no-such-note"), Err(Sentence::Raw(text)) if text.is_empty()),
        "a book command started after the quit"
    );
}

/// The vault close cancels a book command held in a slow image download (#3550 L1): the
/// download ends at once instead of after its 90 s timeout, and the command writes neither the
/// note nor the image.
#[test]
fn a_vault_close_ends_a_book_commands_slow_image_download_and_it_writes_nothing() {
    let l = lane();
    let runs = l.r.service();
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&runs)));
    runs.sync_now().expect("the import");
    let image = format!("![]({}/img/slow.png)", l.r.v.server_url);
    l.r.v.add_highlight(13, &image, "2026-10-23T09:00:00.000Z");
    let (reached, downloading) = mpsc::channel();
    let reached = Mutex::new(reached);
    *l.r.v.image.lock().unwrap() = Some(Box::new(move || {
        let _ = reached.lock().unwrap().send(());
    }));
    let note = l.r.v.note(1);
    let before = l.r.v.file(&note);
    let outcome = reimport(&runs, &note);
    downloading
        .recv_timeout(Duration::from_secs(60))
        .expect("the re-import reached the image");

    let (closed, close_ended) = mpsc::channel();
    let session = l.r.v.e.session.clone();
    std::thread::spawn(move || {
        session.close();
        let _ = closed.send(());
    });
    close_ended
        .recv_timeout(Duration::from_secs(60))
        .expect("the close ended");
    ended_cancelled(&outcome);
    assert_eq!(
        l.r.v.file(&note),
        before,
        "the cancelled re-import wrote the note"
    );
    assert_eq!(l.r.v.attachment_files(&note.id), Vec::<String>::new());
}

/// The vault close waits for a book command in flight even where the stop cannot reach it, here
/// its keychain read, so the command never writes into a closed vault.
#[test]
fn a_vault_close_waits_for_a_book_command_it_cannot_interrupt() {
    let l = lane();
    let runs = l.r.service();
    l.slot
        .settle(&l.r.v.e.session, &l.open(), Some(Arc::clone(&runs)));
    runs.sync_now().expect("the import");
    let note = l.r.v.note(1);
    let before = l.r.v.file(&note);
    let reads = l.r.keychain.2.load(Ordering::SeqCst);
    let held = l.r.keychain.0.lock().unwrap();
    let outcome = reimport(&runs, &note);
    super::schedule::wait_until(|| l.r.keychain.2.load(Ordering::SeqCst) > reads);

    let (closed, close_ended) = mpsc::channel();
    let session = l.r.v.e.session.clone();
    std::thread::spawn(move || {
        session.close();
        let _ = closed.send(());
    });
    // A lower bound only: the close cannot end while the command it waits for is held.
    assert!(
        close_ended.recv_timeout(Duration::from_secs(2)).is_err(),
        "the vault closed under a book command"
    );
    drop(held);
    close_ended
        .recv_timeout(Duration::from_secs(60))
        .expect("the close ended");
    ended_cancelled(&outcome);
    assert_eq!(
        l.r.v.file(&note),
        before,
        "the cancelled re-import wrote the note"
    );
}
