//! The OneNote importer (`onenote-importer.test.ts`) run by [`ImportRunner`] into a real vault
//! through [`CoreSink`], against a fake Microsoft: the picked sections' pages become notes with
//! their images, files and ink, the vault records them so the next run skips them, five failed
//! pages in a row end the run, and a 429 shows the rate-limited status. No real account is used.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use base64::Engine;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::attachments::MAX_FILE_SIZE;
use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::onenote::importer::{OneNoteImportOptions, OneNoteImporter, SignIn};
use memry_desktop::import::onenote::state::ImportState;
use memry_desktop::import::runner::{ImportRunner, RunRequest, RunTarget};
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::import::{ImportError, ImportInput, ImportProgress, ImportSummary, Registry};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use serde_json::{Map, Value, json};

use crate::caldav_server::{Reply, Seen};
use crate::onenote_auth::{Fake, reply, url_of};
use crate::vault_env::{Env, env, indexed};

const G: &str = "https://graph.microsoft.com/v1.0";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nfake";
/// A 1x1 PNG, inline in the page.
const DATA_PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

fn list(value: Value) -> Reply {
    reply(200, json!({ "value": value }))
}

fn bytes(status: u16, body: &[u8]) -> Reply {
    Reply::Ok {
        status,
        headers: vec![("content-type", "application/octet-stream".to_owned())],
        body: body.to_vec(),
    }
}

/// Page one: a to-do tag, a Graph image, a presentation, an executable, an inline image, and
/// ink in the multipart's second part.
fn page_one() -> String {
    format!(
        "--bnd\r\nContent-Type: text/html\r\n\r\n<html><body>\
         <p data-tag=\"to-do\">Buy milk</p>\
         <p><img src=\"{G}/res/img\" data-src-type=\"image/png\" alt=\"pic\"></p>\
         <object data-attachment=\"slides.pptx\" data=\"{G}/res/pptx\"></object>\
         <object data-attachment=\"run.exe\" data=\"{G}/res/exe\"></object>\
         <p><img src=\"data:image/png;base64,{DATA_PNG}\" alt=\"inline\"></p>\
         </body></html>\r\n--bnd\r\nContent-Type: application/inkml+xml\r\n\r\n\
         <inkml:ink><inkml:trace>0 0, 10 10</inkml:trace></inkml:ink>\r\n--bnd--\r\n"
    )
}

/// One notebook, `Work`, with sections `Plans` (a page and its subpage) and `Other`.
fn microsoft(seen: &Seen) -> Reply {
    let url = url_of(seen);
    match url.path() {
        p if p.ends_with("/token") => {
            reply(200, json!({"access_token": "acc", "expires_in": 3600}))
        }
        "/v1.0/me/onenote/notebooks" => list(json!([{"id": "nb1", "displayName": "Work"}])),
        "/v1.0/me/onenote/notebooks/nb1/sections" => list(json!([
            {"id": "s1", "displayName": "Plans"},
            {"id": "s2", "displayName": "Other"}
        ])),
        "/v1.0/me/onenote/sections/s1/pages" => list(json!([
            {"id": "p1", "title": "Page one", "level": 0, "createdDateTime": "2024-01-02T03:04:05Z"},
            {"id": "p2", "title": "Child", "level": 1}
        ])),
        "/v1.0/me/onenote/pages/p1/content" => bytes(200, page_one().as_bytes()),
        "/v1.0/me/onenote/pages/p2/content" => bytes(200, b"<p>Under page one</p>"),
        "/v1.0/res/img" => bytes(200, PNG),
        "/v1.0/res/pptx" => bytes(200, b"slides"),
        _ => list(json!([])),
    }
}

struct Vault {
    _e: Env,
    open: OpenVault,
    sink: Arc<CoreSink>,
}

impl Vault {
    fn new() -> Self {
        let mut kept: Option<Arc<dyn SecureStore>> = None;
        let mut e = env(|store| {
            kept = Some(store.clone());
            Some(NotesIdentity::new(store))
        });
        e.open();
        e.facts_until(indexed);
        let store = kept.expect("the store");
        let open = e.session.current().expect("an open vault");
        let notes = NotesService::new(e.tier.clone(), store.clone());
        let writes = ImportTaskWrites::new(
            TasksService::open(&open, store.clone()).unwrap(),
            ReminderService::open(&open, store.clone()),
            |_| {},
        );
        let inbox = ImportInbox {
            inbox: open.vault.inbox(store.clone()).unwrap(),
            jobs: None,
        };
        let sink = Arc::new(CoreSink::new(notes, open.clone(), writes, inbox));
        Self { _e: e, open, sink }
    }

    /// One run of the OneNote importer with `options`, and every progress snapshot it sent.
    async fn import(
        &self,
        sign_in: SignIn,
        options: Value,
    ) -> (ImportSummary, Vec<ImportProgress>) {
        self.import_with(&runner(sign_in), options).await
    }

    async fn import_with(
        &self,
        runner: &ImportRunner,
        options: Value,
    ) -> (ImportSummary, Vec<ImportProgress>) {
        self.try_import_with(runner, options).await.unwrap()
    }

    async fn try_import_with(
        &self,
        runner: &ImportRunner,
        options: Value,
    ) -> Result<(ImportSummary, Vec<ImportProgress>), ImportError> {
        let request = RunRequest {
            import_id: "import-1".to_owned(),
            importer_id: "onenote".to_owned(),
            input: ImportInput {
                source_paths: Vec::new(),
                options: options.as_object().cloned(),
            },
        };
        let target = RunTarget {
            vault_root: self.open.path.clone(),
            sink: self.sink.clone(),
            activity: None,
        };
        let progress: Arc<Mutex<Vec<ImportProgress>>> = Arc::default();
        let heard = progress.clone();
        let summary = runner
            .run(request, target, move |p| heard.lock().unwrap().push(p))
            .await?;
        let progress = progress.lock().unwrap().clone();
        Ok((summary, progress))
    }

    /// The Markdown files under the vault's `OneNote` folder, by vault-relative path.
    fn notes(&self) -> Vec<(String, String)> {
        files_under(&self.open.path.join("OneNote"))
            .into_iter()
            .filter(|path| path.extension().is_some_and(|e| e == "md"))
            .map(|path| {
                let rel = path.strip_prefix(&self.open.path).unwrap();
                (
                    rel.to_string_lossy().replace('\\', "/"),
                    std::fs::read_to_string(&path).unwrap(),
                )
            })
            .collect()
    }
}

/// Every file under `dir`, sorted.
fn files_under(dir: &Path) -> Vec<PathBuf> {
    fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, out);
            } else {
                out.push(path);
            }
        }
    }
    let mut files = Vec::new();
    walk(dir, &mut files);
    files.sort();
    files
}

fn runner(sign_in: SignIn) -> ImportRunner {
    let mut registry = Registry::builtin();
    registry
        .register(Arc::new(OneNoteImporter::new(sign_in)))
        .unwrap();
    ImportRunner::new(Arc::new(registry))
}

/// A OneNote sign-in to `fake`'s Microsoft.
pub fn signed_in(fake: &Fake) -> SignIn {
    let auth = fake.auth.clone();
    Arc::new(move || Some(auth.clone()))
}

fn skipped(summary: &ImportSummary) -> Vec<(i64, String)> {
    let groups = summary.skipped_reasons.clone().unwrap_or_default();
    groups
        .iter()
        .map(|g| (g.count as i64, g.reason.text().to_owned()))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn the_picked_sections_import_with_their_attachments_and_a_rerun_skips_them() {
    let fake = Fake::new(microsoft).await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();
    let options = json!({ "sectionIds": ["s1"], "includeIncompatibleAttachments": true });

    let (summary, _) = vault.import(signed_in(&fake), options.clone()).await;

    assert_eq!(summary.failed, Vec::new());
    assert_eq!(summary.imported, 2);
    // The Graph image, the presentation, the inline image and the ink.
    assert_eq!(summary.attachments, 4);
    assert_eq!(
        skipped(&summary),
        vec![(1, "attachment type \".exe\" is not supported".to_owned())]
    );
    let notes = vault.notes();
    let paths: Vec<&str> = notes.iter().map(|(p, _)| p.as_str()).collect();
    assert_eq!(
        paths,
        [
            "OneNote/Work/Plans/Page one/Child.md",
            "OneNote/Work/Plans/Page one/Page one.md"
        ]
    );
    let page = &notes[1].1;
    assert!(page.contains("- [ ] Buy milk"), "{page}");
    assert!(page.contains("![pic](memry-file://"), "{page}");
    assert!(page.contains("![inline](memry-file://"), "{page}");
    assert!(page.contains("slides.pptx"), "{page}");
    assert!(page.contains("Ink.svg"), "{page}");
    assert!(!page.contains("run.exe"), "{page}");
    assert!(notes[0].1.contains("Under page one"));
    let graph: Vec<String> = fake
        .harness
        .seen()
        .iter()
        .map(|s| url_of(s).path().to_owned())
        .collect();
    assert!(
        !graph.iter().any(|p| p.contains("/sections/s2/")),
        "{graph:?}"
    );
    assert!(!graph.iter().any(|p| p == "/v1.0/res/exe"), "{graph:?}");

    let state: Value = serde_json::from_slice(
        &std::fs::read(vault.open.path.join(".memry/import/onenote.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(state["version"], 1);
    let recorded: Vec<&String> = state["importedPageIds"]
        .as_object()
        .unwrap()
        .keys()
        .collect();
    assert_eq!(recorded, ["p1", "p2"]);

    let (again, _) = vault.import(signed_in(&fake), options).await;

    assert_eq!(again.imported, 0);
    assert_eq!(skipped(&again), vec![(2, "previously imported".to_owned())]);
    assert_eq!(fake.seen("/v1.0/me/onenote/pages/p1/content").len(), 1);
    assert_eq!(vault.notes().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_page_cancelled_after_saving_a_file_leaves_no_file_behind() {
    let gate = Arc::new(tokio::sync::Notify::new());
    let held = gate.clone();
    let fake = Fake::new(move |seen: &Seen| match url_of(seen).path() {
        "/v1.0/res/img" => Reply::Gated {
            gate: held.clone(),
            then: Box::new(bytes(200, PNG)),
        },
        _ => microsoft(seen),
    })
    .await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();
    let runner = Arc::new(runner(signed_in(&fake)));
    let options = json!({ "sectionIds": ["s1"], "includeIncompatibleAttachments": true });

    let run = {
        let (vault, runner) = (&vault, runner.clone());
        async move { vault.import_with(&runner, options).await }
    };
    let cancel = async {
        // The presentation is saved before the image is asked for.
        while fake.seen("/v1.0/res/img").is_empty() {
            tokio::task::yield_now().await;
        }
        runner.cancel("import-1");
        gate.notify_one();
    };
    let ((summary, _), ()) = tokio::join!(run, cancel);

    assert_eq!(summary.imported, 0);
    assert_eq!(summary.attachments, 0);
    assert_eq!(
        skipped(&summary),
        vec![(1, "import was cancelled".to_owned())]
    );
    assert_eq!(fake.seen("/v1.0/res/pptx").len(), 1);
    // The vault's own `images` and `files` folders hold nothing either.
    let left = files_under(&vault.open.path.join("attachments"));
    assert_eq!(left, Vec::<PathBuf>::new());
    assert!(vault.notes().is_empty());
}

/// `safeRead` throws on anything but a missing file: an import record that cannot be read
/// fails the run before any page, and is left as it was rather than replaced by this run's pages.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn an_unreadable_import_record_fails_the_run_and_stays_as_it_was() {
    use std::os::unix::fs::PermissionsExt;

    let fake = Fake::new(microsoft).await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();
    let dir = vault.open.path.join(".memry/import");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("onenote.json");
    let before = br#"{"version":1,"importedPageIds":{"p0":"2024-01-01T00:00:00.000Z"}}"#;
    std::fs::write(&file, before).unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&file).is_ok() {
        // Root reads any file; there is no read error to see.
        return;
    }

    let outcome = vault
        .try_import_with(&runner(signed_in(&fake)), json!({ "sectionIds": ["s1"] }))
        .await;

    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    let error = outcome.unwrap_err().to_string();
    assert!(
        error.contains("Could not read the OneNote import record"),
        "{error}"
    );
    assert_eq!(std::fs::read(&file).unwrap(), before);
    assert!(vault.notes().is_empty());
    assert!(fake.seen("/v1.0/me/onenote/pages/p1/content").is_empty());
}

/// `Buffer.from(payload, 'base64')`: an inline image keeps its bytes when its base64 is
/// unpadded and line-wrapped, or URL-safe.
#[tokio::test(flavor = "multi_thread")]
async fn inline_images_decode_as_node_reads_base64() {
    let wrapped = format!(
        "{}\n{}",
        &DATA_PNG[..40],
        DATA_PNG[40..].trim_end_matches('=')
    );
    let page = format!(
        "<p><img src=\"data:image/png;base64,{wrapped}\"></p>\
         <p><img src=\"data:image/gif;base64,-_-_\"></p>"
    );
    let fake = Fake::new(move |seen: &Seen| match url_of(seen).path() {
        "/v1.0/me/onenote/pages/p1/content" => bytes(200, page.as_bytes()),
        _ => microsoft(seen),
    })
    .await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();

    let (summary, _) = vault
        .import(signed_in(&fake), json!({ "sectionIds": ["s1"] }))
        .await;

    assert_eq!(skipped(&summary), Vec::new());
    assert_eq!(summary.attachments, 2);
    let mut saved: Vec<Vec<u8>> = files_under(&vault.open.path.join("attachments"))
        .iter()
        .map(|path| std::fs::read(path).unwrap())
        .collect();
    saved.sort();
    let png = base64::engine::general_purpose::STANDARD
        .decode(DATA_PNG)
        .unwrap();
    let mut expected = vec![png, vec![0xfb, 0xff, 0xbf]];
    expected.sort();
    assert_eq!(saved, expected);
}

/// An attachment that announces more than the vault's limit is refused by its length, before
/// its body is read.
#[tokio::test(flavor = "multi_thread")]
async fn an_attachment_over_the_limit_is_refused_before_it_downloads() {
    let fake = Fake::new(|seen: &Seen| match url_of(seen).path() {
        "/v1.0/res/pptx" => {
            bytes(200, b"short").with_header("content-length", &(MAX_FILE_SIZE + 1).to_string())
        }
        _ => microsoft(seen),
    })
    .await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();
    let options = json!({ "sectionIds": ["s1"], "includeIncompatibleAttachments": true });

    let (summary, _) = vault.import(signed_in(&fake), options).await;

    assert_eq!(summary.imported, 2);
    assert_eq!(
        skipped(&summary),
        vec![
            (1, "attachment is over the 100.0 MB limit".to_owned()),
            (1, "attachment type \".exe\" is not supported".to_owned()),
        ]
    );
    assert!(!vault.notes()[1].1.contains("slides.pptx"));
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_option_an_incompatible_file_is_skipped_with_the_hint() {
    let fake = Fake::new(microsoft).await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();

    let (summary, _) = vault
        .import(signed_in(&fake), json!({ "sectionIds": ["s1"] }))
        .await;

    assert_eq!(summary.imported, 2);
    assert_eq!(
        skipped(&summary),
        vec![
            (
                1,
                "attachment type \".pptx\" needs \"include incompatible attachments\"".to_owned()
            ),
            (
                1,
                "attachment type \".exe\" needs \"include incompatible attachments\"".to_owned()
            ),
        ]
    );
    assert!(fake.seen("/v1.0/res/pptx").is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn five_failed_pages_in_a_row_end_the_run() {
    let fake = Fake::new(|seen: &Seen| match url_of(seen).path() {
        "/v1.0/me/onenote/sections/s1/pages" => list(json!(
            (1..=7)
                .map(|n| json!({"id": format!("p{n}"), "title": format!("P{n}")}))
                .collect::<Vec<_>>()
        )),
        p if p.ends_with("/content") => bytes(404, b"gone"),
        _ => microsoft(seen),
    })
    .await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();

    let (summary, progress) = vault
        .import(signed_in(&fake), json!({ "sectionIds": ["s1"] }))
        .await;

    assert_eq!(summary.failed.len(), 5);
    assert_eq!(summary.failed[0].item, "P1");
    assert!(
        summary.failed[0].error.contains("404"),
        "{}",
        summary.failed[0].error
    );
    assert_eq!(
        skipped(&summary),
        vec![(2, "skipped after repeated failures".to_owned())]
    );
    assert_eq!(fake.seen("/v1.0/me/onenote/pages/p6/content").len(), 0);
    let last = progress.iter().rev().find(|p| p.total > 0).unwrap();
    assert_eq!((last.completed, last.total), (7, 7));
    assert!(vault.notes().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_429_shows_the_rate_limited_status_while_it_waits() {
    let throttled = AtomicBool::new(false);
    let fake = Fake::new(move |seen: &Seen| {
        if url_of(seen).path() == "/v1.0/me/onenote/notebooks"
            && !throttled.swap(true, Ordering::SeqCst)
        {
            return reply(429, json!({})).with_header("retry-after", "0");
        }
        microsoft(seen)
    })
    .await;
    fake.seed("refresh-token", "ref");
    let vault = Vault::new();

    let (summary, progress) = vault
        .import(signed_in(&fake), json!({ "sectionIds": [] }))
        .await;

    assert_eq!(summary.imported, 0);
    let codes: Vec<&str> = progress.iter().filter_map(|p| p.status.code()).collect();
    let limited = codes
        .iter()
        .position(|c| *c == "status.onenote.rateLimited");
    let loading = codes
        .iter()
        .position(|c| *c == "status.onenote.loadingNotebooks");
    assert!(limited.is_some_and(|at| Some(at) > loading), "{codes:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_without_a_sign_in_fails_with_the_configuration_message() {
    let vault = Vault::new();

    let (summary, _) = vault.import(Arc::new(|| None), json!({})).await;

    assert_eq!(summary.failed.len(), 1);
    assert_eq!(summary.failed[0].item, "OneNote");
    assert_eq!(
        summary.failed[0].error,
        "OneNote import is not yet configured (Azure app registration required)."
    );
}

#[test]
fn options_parse_as_electron_reads_them() {
    let parse = |raw: Value| OneNoteImportOptions::parse(raw.as_object());
    let default = OneNoteImportOptions {
        section_ids: None,
        include_incompatible_attachments: false,
        skip_previously_imported: true,
    };
    assert_eq!(OneNoteImportOptions::parse(None), default);
    assert_eq!(parse(json!({ "sectionIds": "s1" })), default);
    assert_eq!(
        parse(json!({
            "sectionIds": ["s1", "", 3, "s2"],
            "includeIncompatibleAttachments": true,
            "skipPreviouslyImported": false,
        })),
        OneNoteImportOptions {
            section_ids: Some(vec!["s1".to_owned(), "s2".to_owned()]),
            include_incompatible_attachments: true,
            skip_previously_imported: false,
        }
    );
    // An empty pick means no sections, never the whole account.
    assert_eq!(
        parse(json!({ "sectionIds": [] })).section_ids,
        Some(Vec::new())
    );
    assert_eq!(
        parse(json!({ "includeIncompatibleAttachments": "yes", "skipPreviouslyImported": 0 })),
        default
    );
}

#[test]
fn the_state_merges_with_the_file_and_reads_a_bad_one_as_empty() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("onenote.json");

    assert!(!ImportState::load(dir.path()).unwrap().was_imported("p1"));
    std::fs::write(&file, b"{not json").unwrap();
    assert!(!ImportState::load(dir.path()).unwrap().was_imported("p1"));

    // Another window recorded `p0` after this run loaded the record.
    let mut mine = ImportState::load(dir.path()).unwrap();
    let mut theirs = ImportState::load(dir.path()).unwrap();
    theirs.record("p0", "2024-01-01T00:00:00.000Z").unwrap();
    mine.record("p1", "2024-01-02T00:00:00.000Z").unwrap();

    let written: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    let mut expected = Map::new();
    expected.insert("p0".into(), json!("2024-01-01T00:00:00.000Z"));
    expected.insert("p1".into(), json!("2024-01-02T00:00:00.000Z"));
    assert_eq!(
        written,
        json!({ "version": 1, "importedPageIds": expected })
    );
    assert!(mine.was_imported("p0") && mine.was_imported("p1"));

    // A newer build's record keeps its entries; an empty value reads as not imported.
    std::fs::write(
        &file,
        br#"{"version":2,"importedPageIds":{"p2":"","p3":true}}"#,
    )
    .unwrap();
    let state = ImportState::load(dir.path()).unwrap();
    assert!(!state.was_imported("p2"));
    assert!(state.was_imported("p3"));
}

/// A record that becomes unreadable after the run loaded it is not overwritten by the next save.
#[cfg(unix)]
#[test]
fn a_save_over_an_unreadable_record_writes_nothing() {
    use std::os::unix::fs::PermissionsExt;

    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("onenote.json");
    let before = br#"{"version":1,"importedPageIds":{"p0":"x"}}"#;
    std::fs::write(&file, before).unwrap();
    let mut state = ImportState::load(dir.path()).unwrap();
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&file).is_ok() {
        return;
    }

    let saved = state.record("p1", "2024-01-02T00:00:00.000Z");

    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(saved.is_err());
    assert_eq!(std::fs::read(&file).unwrap(), before);
}
