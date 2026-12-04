//! The model's process in the background (`embeddings.ts:296-379,773-783`): a request past its
//! deadline reads the process's state, and a search query lifts it out of background QoS while it
//! waits.

use super::*;

/// A process the test owns, killed when it ends.
#[cfg(unix)]
struct Process(std::process::Child);

#[cfg(unix)]
impl Process {
    fn sh(script: &str) -> Self {
        Self(
            std::process::Command::new("/bin/sh")
                .args(["-c", script])
                .spawn()
                .expect("sh"),
        )
    }
}

#[cfg(unix)]
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(unix)]
fn deadline_of(time: Duration) -> Timing {
    Timing {
        request_deadline: time,
        ..Timing::default()
    }
}

/// A model process that keeps computing is working, not hung: its request outlives the deadline
/// (up to eight more periods) and answers.
#[cfg(unix)]
#[test]
fn a_request_past_its_deadline_waits_while_the_model_process_computes() {
    let c = case(deadline_of(Duration::from_millis(300)));
    let busy = Process::sh("while :; do :; done");
    *lock(&c.script.worker) = Some(busy.0.id());
    lock(&c.script.embeds).push_back(Step::Sleep(Duration::from_millis(600)));

    let service = c.service.clone();
    assert_eq!(
        returns(move || service.embed(TEXT)),
        Some(vec![0.5; EMBEDDING_DIMENSION])
    );
    assert!(c.service.status().error.is_none());
}

/// A model process that sleeps through the deadline is hung: the request times out as before.
#[cfg(unix)]
#[test]
fn a_request_past_its_deadline_times_out_while_the_model_process_sleeps() {
    let c = case(deadline_of(Duration::from_millis(200)));
    let asleep = Process::sh("exec sleep 600");
    *lock(&c.script.worker) = Some(asleep.0.id());
    let (gate, reached) = Gate::new();
    lock(&c.script.embeds).push_back(Step::Block(gate.clone()));

    let service = c.service.clone();
    let answer = background(move || service.embed(TEXT));
    reached.recv_timeout(HANG).expect("the embed started");
    assert_eq!(answer.recv_timeout(HANG).expect("timed out"), None);
    assert_eq!(c.error(), "Embedding request timed out");
    gate.release();
}

fn queries_within(budget: Duration) -> Timing {
    Timing {
        query_budget: budget,
        ..long_deadline()
    }
}

#[test]
fn a_query_lifts_the_model_process_until_its_vector_is_answered() {
    let c = case(queries_within(HANG));
    assert!(c.service.load());
    let (gate, reached) = Gate::new();
    lock(&c.script.embeds).push_back(Step::Block(gate.clone()));

    let service = c.service.clone();
    let answer = background(move || service.embed_query(TEXT));
    reached
        .recv_timeout(HANG)
        .expect("the query reached the model");
    assert_eq!(*lock(&c.script.lifts), [true]);
    gate.release();
    assert_eq!(
        answer.recv_timeout(HANG).expect("answered"),
        Some(vec![0.5; EMBEDDING_DIMENSION])
    );
    assert_eq!(*lock(&c.script.lifts), [true, false]);

    // The background pass and a query too short to embed lift nothing.
    assert!(c.service.embed(TEXT).is_some());
    assert_eq!(c.service.embed_query("short"), None);
    assert_eq!(*lock(&c.script.lifts), [true, false]);
}

/// A vector not there within the budget answers `None` while the model still computes it; the
/// model then finishes, counts the success, drops the vector and goes back to the background.
#[test]
fn a_late_query_vector_is_dropped_and_its_embed_still_completes() {
    let c = case(queries_within(Duration::ZERO));
    assert!(c.service.load());
    let (gate, reached) = Gate::new();
    lock(&c.script.embeds).push_back(Step::Block(gate.clone()));

    assert_eq!(
        returns({
            let service = c.service.clone();
            move || service.embed_query(TEXT)
        }),
        None
    );
    reached
        .recv_timeout(HANG)
        .expect("the query reached the model");
    assert_eq!(*lock(&c.script.lifts), [true]);
    gate.release();
    until("the late embed finished", || {
        *lock(&c.script.lifts) == [true, false]
    });
    assert_eq!(*lock(&c.script.order), ["text"]);
    assert!(c.service.status().loaded && c.service.status().error.is_none());
}

/// A search per keystroke on a held-back model: one query embeds at a time and only the latest
/// waits behind it, so twenty queries start one thread and two embeds, not twenty of each.
#[test]
fn rapid_queries_share_one_thread_and_embed_only_the_latest_waiting() {
    let c = case(queries_within(Duration::ZERO));
    assert!(c.service.load());
    let (gate, reached) = Gate::new();
    lock(&c.script.embeds).push_back(Step::Block(gate.clone()));

    assert_eq!(c.service.embed_query(TEXT), None);
    reached
        .recv_timeout(HANG)
        .expect("the first query reached the model");
    for n in 0..20 {
        assert_eq!(c.service.embed_query(&format!("{TEXT} {n}")), None);
    }
    assert_eq!(*lock(&c.script.lifts), [true], "one query thread");
    assert_eq!(*lock(&c.script.order), ["text"]);
    gate.release();
    until("the queries finished", || {
        *lock(&c.script.lifts) == [true, false]
    });
    assert_eq!(*lock(&c.script.order), ["text", "text"]);
    assert!(!lock(&c.service.queries).running);
}

/// A query that arrives while another embeds replaces the one waiting: the replaced search answers
/// from the index at once, and the newest gets its vector once the model is free.
#[test]
fn a_newer_query_replaces_the_one_waiting_and_gets_its_vector() {
    let c = case(queries_within(HANG));
    assert!(c.service.load());
    let (gate, reached) = Gate::new();
    lock(&c.script.embeds).push_back(Step::Block(gate.clone()));
    let query = || {
        let service = c.service.clone();
        background(move || service.embed_query(TEXT))
    };

    let first = query();
    reached
        .recv_timeout(HANG)
        .expect("the first query reached the model");
    let replaced = query();
    until("the second query waits", || {
        lock(&c.service.queries).next.is_some()
    });
    let newest = query();
    assert_eq!(replaced.recv_timeout(HANG).expect("answered"), None);
    gate.release();
    let vector = Some(vec![0.5; EMBEDDING_DIMENSION]);
    assert_eq!(first.recv_timeout(HANG).expect("answered"), vector);
    assert_eq!(newest.recv_timeout(HANG).expect("answered"), vector);
    assert_eq!(*lock(&c.script.order), ["text", "text"]);
    assert_eq!(*lock(&c.script.lifts), [true, false]);
}
