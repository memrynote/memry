use std::sync::mpsc::{Sender, channel};
use std::thread;

use tracing_subscriber::layer::SubscriberExt;

use super::*;

struct ReleaseOnContention(Sender<()>);

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for ReleaseOnContention {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        if event.metadata().target() == "memry_desktop::tasks::project_turn" {
            self.0.send(()).ok();
        }
    }
}

#[test]
fn concurrent_renames_keep_the_last_project_name_and_links_after_reopen() {
    let mut f = opened("Plan.md", PLAN);
    let garden = f.project("Garden");
    assert!(f.link(&garden).0.success);
    f.e.after_reconcile();
    f.e.write("Second.md", &f.e.read("Plan.md"));
    until("both notes linked to Garden", || f.links(&garden) == 2);
    let ids = f.e.rows();

    let tasks = &f.tasks;
    let notes = &f.notes;
    let open = &f.open;
    let rename = |name: &str| tasks.update_project(input(json!({ "id": garden, "name": name })));
    thread::scope(|scope| {
        let (announced, at_announce) = channel();
        let (release, proceed) = channel();
        let first = scope.spawn(move || {
            rename("Orchard").unwrap().finish(notes, open, |_| {
                announced.send(()).unwrap();
                proceed.recv().unwrap();
            })
        });
        at_announce.recv().unwrap();

        let (resume, wait) = channel();
        let second = scope.spawn(move || {
            // Let the first command continue when the second has to wait. On the old path
            // there is no wait, so let the second command finish before the first writes.
            let subscriber =
                tracing_subscriber::registry().with(ReleaseOnContention(resume.clone()));
            let result = tracing::subscriber::with_default(subscriber, || {
                rename("Grove").unwrap().finish(notes, open, |_| {})
            });
            resume.send(()).ok();
            result
        });
        wait.recv().unwrap();
        release.send(()).unwrap();
        assert!(first.join().unwrap().success);
        assert!(second.join().unwrap().success);
    });

    let Fixture { e, .. } = f;
    let (e, open, tasks, store) = restarted(e);
    assert_eq!(
        tasks.project(&garden).unwrap().unwrap().project.name,
        "Grove"
    );
    let notes = NotesService::new(e.tier.clone(), store);
    assert_eq!(ids.len(), 2);
    for (id, path) in ids {
        let text = e.read(&path);
        assert!(
            text.contains("Grove") && !text.contains("Orchard"),
            "{path}: {text}"
        );
        assert_eq!(listed(&e, &id).get("project"), Some(&json!(["Grove"])));
        let names = Map::from_iter([("project".into(), json!(["Grove", "Other"]))]);
        notes
            .set_properties(&open, &id, names, listed(&e, &id))
            .unwrap();
    }
    assert_eq!(tasks.project_links(&garden).unwrap().len(), 2);
}
