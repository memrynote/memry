use std::sync::mpsc::{Sender, channel};
use std::thread;

use tracing_subscriber::layer::SubscriberExt;

use super::*;

struct ReleaseOnContention(Sender<()>);

impl<S: tracing::Subscriber> tracing_subscriber::Layer<S> for ReleaseOnContention {
    fn on_event(&self, event: &tracing::Event<'_>, _: tracing_subscriber::layer::Context<'_, S>) {
        if event.metadata().target() == "memry_desktop_kernel::tasks::project_turn" {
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
    until("both notes linked to Garden", || {
        f.e.rows().iter().any(|(_, path)| path == "Second.md") && f.links(&garden) == 2
    });
    let ids = f.e.rows();

    overlap(&f, (&garden, "Orchard"), (&garden, "Grove"));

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

fn overlap(f: &Fixture, earlier: (&str, &str), later: (&str, &str)) {
    let tasks = &f.tasks;
    let notes = &f.notes;
    let open = &f.open;
    let rename =
        |(id, name): (&str, &str)| tasks.update_project(input(json!({ "id": id, "name": name })));
    thread::scope(|scope| {
        let (announced, at_announce) = channel();
        let (release, proceed) = channel();
        let first = scope.spawn(move || {
            rename(earlier).unwrap().finish(notes, open, |_| {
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
                rename(later).unwrap().finish(notes, open, |_| {})
            });
            resume.send(()).ok();
            result
        });
        wait.recv().unwrap();
        release.send(()).unwrap();
        assert!(first.join().unwrap().success);
        assert!(second.join().unwrap().success);
    });
}

#[test]
fn overlapping_renames_keep_both_project_link_ids_and_pins() {
    let f = opened("Plan.md", PLAN);
    let garden = f.project("Garden");
    let shed = f.project("Shed");
    for project in [&garden, &shed] {
        assert!(f.link(project).0.success);
    }
    assert!(
        f.tasks
            .set_project_link_pinned(input(json!({
                "projectId": garden, "itemId": f.id, "pinned": true
            })))
            .unwrap()
            .mutation
            .success
    );
    let garden_links = f.tasks.project_links(&garden).unwrap();
    let shed_links = f.tasks.project_links(&shed).unwrap();

    overlap(&f, (&garden, "Orchard"), (&shed, "Barn"));

    let Fixture { e, id, .. } = f;
    let (e, open, tasks, store) = restarted(e);
    let text = e.read("Plan.md");
    assert!(
        text.contains("Orchard")
            && text.contains("Barn")
            && !text.contains("Garden")
            && !text.contains("Shed"),
        "{text}"
    );
    let saved = listed(&e, &id);
    assert_eq!(saved.get("project"), Some(&json!(["Orchard", "Barn"])));
    let check_links = || {
        for (project, name, links, pinned) in [
            (&garden, "Orchard", &garden_links, true),
            (&shed, "Barn", &shed_links, false),
        ] {
            assert_eq!(tasks.project(project).unwrap().unwrap().project.name, name);
            assert_eq!(
                &tasks.project_links(project).unwrap(),
                links,
                "{name} link identity"
            );
            let contents = tasks
                .project_contents(project, &open.vault, &open.path)
                .unwrap();
            let linked: Vec<_> = contents
                .notes
                .iter()
                .map(|note| (note.id.as_str(), note.pinned))
                .collect();
            assert_eq!(linked, [(id.as_str(), pinned)], "{name} pin");
        }
    };
    check_links();
    NotesService::new(e.tier.clone(), store)
        .set_properties(
            &open,
            &id,
            Map::from_iter([("project".into(), json!(["Orchard", "Barn", "Other"]))]),
            saved,
        )
        .unwrap();
    check_links();
}

#[test]
fn close_finishes_an_admitted_rename_and_refuses_a_stale_one() {
    let f = opened("Plan.md", PLAN);
    let garden = f.project("Garden");
    assert!(f.link(&garden).0.success);
    let session = &f.e.session;
    let tasks = &f.tasks;
    let notes = &f.notes;
    let open = &f.open;
    let rename = |name, announce: &mut dyn FnMut()| {
        session.with_open(open, || {
            tasks
                .update_project(input(json!({ "id": garden, "name": name })))
                .unwrap()
                .finish(notes, open, |_| announce())
        })
    };

    let (closed_file, at_close) = channel();
    session.on_close(
        "project-rename-test",
        Arc::new(move |open| {
            closed_file
                .send(std::fs::read_to_string(open.path.join("Plan.md")).unwrap())
                .unwrap();
        }),
    );

    thread::scope(|scope| {
        let (announced, at_announce) = channel();
        let (release, proceed) = channel();
        let first = scope.spawn(move || {
            rename("Orchard", &mut || {
                announced.send(()).unwrap();
                proceed.recv().unwrap();
            })
        });
        at_announce.recv().unwrap();

        let (closed, after_close) = channel();
        let waiting = scope.spawn(move || {
            after_close.recv().unwrap();
            rename("Grove", &mut || {})
        });
        let (closing, at_closing) = channel();
        let close = scope.spawn(move || {
            closing.send(()).unwrap();
            session.close();
            closed.send(()).unwrap();
        });
        at_closing.recv().unwrap();
        release.send(()).unwrap();
        assert!(first.join().unwrap().unwrap().success);
        close.join().unwrap();
        assert!(
            waiting.join().unwrap().is_none(),
            "the stale rename must not commit"
        );
        assert!(
            at_close.recv().unwrap().contains("Orchard"),
            "close must see the first rename on disk"
        );
    });

    let Fixture { e, id, .. } = f;
    let (e, _, tasks, _) = restarted(e);
    assert_eq!(
        tasks.project(&garden).unwrap().unwrap().project.name,
        "Orchard"
    );
    assert_eq!(listed(&e, &id).get("project"), Some(&json!(["Orchard"])));
    assert_eq!(tasks.project_links(&garden).unwrap().len(), 1);
}
