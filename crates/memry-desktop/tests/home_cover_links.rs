//! A board cover picked from a link (the `url` source of `home_pages_set_cover`), fetched from
//! `unsplash_server`, a local TLS server the real `reqwest` client resolves `other.example` to,
//! and written to a real vault. Ports Electron's `vault/remote-attachment.test.ts` and
//! `home/cover-service.test.ts` cases onto the board path; the byte sync of a cover
//! (`attachmentId`, upload and download) is Step 30f's.
//!
//! | Test                                                           | Electron case                      |
//! | -------------------------------------------------------------- | ---------------------------------- |
//! | a linked image becomes the board's cover file                  | stores the bytes under a name ...  |
//! | a refused link keeps the current cover                         | refuses a page / a body over cap   |
//! | an unreachable host is offline and sets nothing                | an unreachable host as offline     |
//! | a failed write after a fetch keeps the current cover           | `write-failed`                     |
//! | reconcile prunes a link cover replaced on another device       | `reconcileHomeCovers` prune        |
//! | reconcile never reaches outside the board's folder             | never downloads a ref outside ...  |

use crate::home_boards::{Env, create, env, folder, names, png, saved, set_ref};
use crate::unsplash_server::{self, Reply, serve};

use std::fs;

use memry_desktop::attachments::{MAX_REMOTE_BYTES, RemoteImages};
use memry_desktop::home::covers::{CoverFailure, CoverImage, SetCoverOutcome};
use serde_json::json;

/// `home_pages_set_cover`'s `url` arm (`commands/home_pages.rs:205-216`): the fetched image
/// becomes the board's cover, a fetch failure its `CoverFailure`.
async fn set_from_link(
    env: &Env,
    board: &str,
    remote: &RemoteImages,
    url: &str,
) -> SetCoverOutcome {
    match remote.fetch(url).await {
        Ok(fetched) => env
            .boards
            .set_image(
                board,
                CoverImage {
                    filename: fetched.filename,
                    bytes: fetched.bytes,
                    credit: None,
                },
            )
            .unwrap(),
        Err(failure) => SetCoverOutcome::Failed {
            reason: CoverFailure::from(failure),
        },
    }
}

fn cover_ref(env: &Env, board: &str) -> Option<String> {
    env.boards
        .get(board.to_owned())
        .unwrap()
        .expect("live")
        .cover
        .map(|cover| cover.reference)
}

fn failed(reason: CoverFailure) -> SetCoverOutcome {
    SetCoverOutcome::Failed { reason }
}

#[tokio::test]
async fn a_linked_image_becomes_the_boards_cover_file() {
    let env = env();
    let board = create(&env, "Work");
    let server = serve(|_| Reply::image("image/png", b"\x89PNG-linked")).await;
    let remote = RemoteImages::new(server.builder()).unwrap();

    let page = saved(
        set_from_link(
            &env,
            &board.id,
            &remote,
            "https://other.example/photos/Sunset%20Beach.webp?w=1",
        )
        .await,
    );

    let reference = page.cover.expect("a cover").reference;
    let prefix = format!(".memry/home-covers/{}/", board.id);
    let name = reference
        .strip_prefix(&prefix)
        .expect("in the board's folder");
    // The stem from the URL, the extension from the declared type.
    assert!(name.ends_with("-Sunset-Beach.png"), "{name}");
    assert_eq!(names(&folder(&env, &board.id)), vec![name.to_owned()]);
    assert_eq!(
        fs::read(folder(&env, &board.id).join(name)).unwrap(),
        b"\x89PNG-linked"
    );
    assert_eq!(server.seen()[0].target, "/photos/Sunset%20Beach.webp?w=1");
}

#[tokio::test]
async fn a_refused_link_keeps_the_current_cover() {
    const OVER: usize = MAX_REMOTE_BYTES + 1;
    let env = env();
    let board = create(&env, "Work");
    let current = saved(env.boards.set_image(&board.id, png("a.png")).unwrap())
        .cover
        .unwrap()
        .reference;
    let before = names(&folder(&env, &board.id));
    let server = serve(|seen| match seen.target.as_str() {
        "/page" => Reply::image("text/html", b"<html>"),
        "/untyped" => Reply::status(200),
        "/svg" => Reply::image("image/svg+xml", b"<svg/>"),
        // Fetched, as in Electron, then refused by the type check of every cover.
        "/avif" => Reply::image("image/avif", b"avif"),
        "/missing" => Reply::status(404),
        "/hangup" => Reply::Hangup,
        "/declared" => Reply::image("image/jpeg", &vec![b'x'; OVER]),
        "/undeclared" => Reply::Undeclared {
            head: "",
            bytes: OVER,
            tail: "",
        },
        other => panic!("unexpected {other}"),
    })
    .await;
    let remote = RemoteImages::new(server.builder()).unwrap();

    for (url, reason) in [
        ("https://other.example/page", CoverFailure::NotAnImage),
        ("https://other.example/untyped", CoverFailure::NotAnImage),
        ("https://other.example/svg", CoverFailure::NotAnImage),
        ("https://other.example/avif", CoverFailure::NotAnImage),
        ("https://other.example/missing", CoverFailure::Failed),
        ("https://other.example/hangup", CoverFailure::Offline),
        ("https://other.example/declared", CoverFailure::TooLarge),
        ("https://other.example/undeclared", CoverFailure::TooLarge),
        ("file:///etc/hosts", CoverFailure::Failed),
    ] {
        assert_eq!(
            set_from_link(&env, &board.id, &remote, url).await,
            failed(reason),
            "{url}"
        );
        assert_eq!(
            cover_ref(&env, &board.id).as_deref(),
            Some(current.as_str()),
            "{url}"
        );
        assert_eq!(names(&folder(&env, &board.id)), before, "{url}");
    }
}

#[tokio::test]
async fn an_unreachable_host_is_offline_and_sets_nothing() {
    let env = env();
    let board = create(&env, "Work");
    // A port nothing listens on: the connection is refused.
    let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = closed.local_addr().unwrap();
    drop(closed);
    unsplash_server::install_provider();
    let remote = RemoteImages::new(memry_desktop::http::builder().no_proxy()).unwrap();

    let outcome = set_from_link(&env, &board.id, &remote, &format!("http://{addr}/a.png")).await;

    assert_eq!(outcome, failed(CoverFailure::Offline));
    assert_eq!(cover_ref(&env, &board.id), None);
    assert!(!folder(&env, &board.id).exists());
}

/// The board's folder made read-only: the fetch succeeds, the write fails, and the cover the
/// board had stays, row and file.
#[cfg(unix)]
#[tokio::test]
async fn a_failed_write_after_a_fetch_keeps_the_current_cover() {
    use std::os::unix::fs::PermissionsExt;

    let env = env();
    let board = create(&env, "Work");
    let current = saved(env.boards.set_image(&board.id, png("a.png")).unwrap())
        .cover
        .unwrap()
        .reference;
    let dir = folder(&env, &board.id);
    let before = names(&dir);
    let server = serve(|_| Reply::image("image/png", b"png")).await;
    let remote = RemoteImages::new(server.builder()).unwrap();

    fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
    let outcome = set_from_link(&env, &board.id, &remote, "https://other.example/b.png").await;
    fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();

    assert_eq!(outcome, failed(CoverFailure::WriteFailed));
    assert_eq!(server.seen().len(), 1, "the image was fetched");
    assert_eq!(cover_ref(&env, &board.id), Some(current));
    assert_eq!(names(&dir), before);
}

#[tokio::test]
async fn reconcile_prunes_a_link_cover_replaced_on_another_device() {
    let env = env();
    let board = create(&env, "Work");
    let dir = folder(&env, &board.id);
    let server = serve(|_| Reply::image("image/jpeg", b"jpg")).await;
    let remote = RemoteImages::new(server.builder()).unwrap();
    let link = "https://other.example/harbour.jpg";

    saved(set_from_link(&env, &board.id, &remote, link).await);
    // Another device set a wash: the linked file is this device's alone now.
    set_ref(&env, &board.id, json!({ "ref": "wash:sage" }));
    env.boards.reconcile(None).unwrap();
    assert!(names(&dir).is_empty());

    // Another device set an image this device also has: only the old linked file goes.
    let linked = saved(set_from_link(&env, &board.id, &remote, link).await)
        .cover
        .unwrap()
        .reference;
    fs::write(dir.join("peer-sky.png"), b"peer").unwrap();
    assert_eq!(names(&dir).len(), 2, "{linked}");
    let peer = format!(".memry/home-covers/{}/peer-sky.png", board.id);
    set_ref(&env, &board.id, json!({ "ref": peer }));
    env.boards.reconcile(Some(&board.id)).unwrap();
    assert_eq!(names(&dir), vec!["peer-sky.png".to_owned()]);
}

/// Electron's "never downloads a synced ref that points outside its own board folder", for what
/// this build does with such a ref today: reconcile deletes nothing in the board's folder, and
/// nothing the ref names outside it.
#[tokio::test]
async fn reconcile_never_reaches_outside_the_boards_folder() {
    let env = env();
    let board = create(&env, "Work");
    let server = serve(|_| Reply::image("image/png", b"png")).await;
    let remote = RemoteImages::new(server.builder()).unwrap();
    saved(set_from_link(&env, &board.id, &remote, "https://other.example/sky.png").await);
    let dir = folder(&env, &board.id);
    let ours = names(&dir);
    let escape = env.vault.join("notes").join("escape.png");
    let note_image = env.vault.join("attachments").join("note-1").join("sky.png");
    let other_board = folder(&env, "other-board").join("sky.png");
    for file in [&escape, &note_image, &other_board] {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, b"not the board's").unwrap();
    }

    for reference in [
        format!(".memry/home-covers/{}/../../../notes/escape.png", board.id),
        ".memry/home-covers/other-board/sky.png".to_owned(),
        "attachments/note-1/sky.png".to_owned(),
    ] {
        set_ref(
            &env,
            &board.id,
            json!({ "ref": reference, "attachmentId": "0123456789abcdef0123456789abcdef" }),
        );
        env.boards.reconcile(None).unwrap();
        assert_eq!(names(&dir), ours, "{reference}");
        for file in [&escape, &note_image, &other_board] {
            assert_eq!(fs::read(file).unwrap(), b"not the board's", "{reference}");
        }
    }
}
