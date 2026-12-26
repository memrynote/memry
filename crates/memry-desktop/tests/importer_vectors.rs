//! The importers against `packages/contracts/test-vectors/importers/`, which the TypeScript
//! importers recorded (`apps/desktop/src/main/import/__vectors__/importer-vectors.test.ts`):
//! the same inputs, copied to a temp folder with every file modified at one instant, give the
//! same sink calls and progress snapshots in the same order, the same summary and the same CSV
//! preview. A difference is a bug in the Rust: fix the Rust, not the vector.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use memry_core::markdown::frontmatter::{YamlValue, json_to_yaml};
use memry_desktop::import::context::MAX_SKIPPED_REASON_GROUPS;
use memry_desktop::import::messages::{
    IMPORTING_ITEM_CODE, ONENOTE_DOWNLOADING_ATTACHMENT_CODE, STATUS, codes, importing_item,
    onenote_downloading_attachment,
};
use memry_desktop::import::notion::NotionImporter;
use memry_desktop::import::onenote::importer::OneNoteImporter;
use memry_desktop::import::ticktick::TickTickImporter;
use memry_desktop::import::todoist::TodoistImporter;
use memry_desktop::import::{ImportContext, ImportInput, Importer, JournalEntry, Registry};
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use crate::caldav_server::{Reply, Seen};
use crate::import_support::{RecordingSink, Timeline, record_progress};
use crate::importer_onenote::signed_in;
use crate::onenote_auth::{Fake, reply, url_of};

const VECTORS: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../packages/contracts/test-vectors/importers"
);
/// `FIXED_TIME`: 2026-01-14T12:00:00.000Z.
const FIXED_TIME_MS: u64 = 1_768_392_000_000;

fn load(rel: &str) -> Value {
    let text = fs::read_to_string(Path::new(VECTORS).join(rel)).unwrap();
    serde_json::from_str(&text).unwrap()
}

/// `fs.cpSync` of the inputs, then `setTimes`.
fn copy_inputs(from: &Path, to: &Path) {
    let fixed = SystemTime::UNIX_EPOCH + Duration::from_millis(FIXED_TIME_MS);
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            fs::create_dir(&target).unwrap();
            copy_inputs(&entry.path(), &target);
        } else {
            fs::copy(entry.path(), &target).unwrap();
            fs::File::options()
                .write(true)
                .open(&target)
                .unwrap()
                .set_times(fs::FileTimes::new().set_accessed(fixed).set_modified(fixed))
                .unwrap();
        }
    }
}

fn unroot(text: &str, roots: &[PathBuf]) -> String {
    let mut text = text.to_owned();
    for root in roots {
        text = text.replace(&*root.to_string_lossy(), "<input>");
    }
    text.replace('\\', "/")
}

/// `runCase`: the record the generator writes for one case, recorded into `timeline`.
/// `state_dir` is the vault's `.memry/import` for an importer that keeps a record there.
fn run_case(
    source: &str,
    importer: &dyn Importer,
    case: &Value,
    timeline: Timeline,
    state_dir: Option<PathBuf>,
) -> Value {
    let work = tempfile::Builder::new()
        .prefix("memry-import-vectors-")
        .tempdir()
        .unwrap();
    copy_inputs(&Path::new(VECTORS).join(source).join("input"), work.path());
    let roots = [
        fs::canonicalize(work.path()).unwrap(),
        work.path().to_path_buf(),
    ];

    let input = ImportInput {
        source_paths: case["sources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|rel| {
                let mut path = work.path().to_path_buf();
                path.extend(rel.as_str().unwrap().split('/'));
                path.to_string_lossy().into_owned()
            })
            .collect(),
        options: case["options"].as_object().cloned(),
    };
    let cancel = CancellationToken::new();
    let preview = case["preview"]
        .as_bool()
        .unwrap_or(false)
        .then(|| serde_json::to_value(importer.preview(&input, &cancel).unwrap()).unwrap());
    let recorder = Arc::clone(&timeline);
    let mut ctx = ImportContext::new(
        "vector",
        cancel,
        Box::new(move |snapshot| record_progress(&recorder, &snapshot)),
    );
    let mut sink = RecordingSink::new(Arc::clone(&timeline));
    configure_tasks(&mut sink, case);
    sink.exact_created = case["exactCreated"].as_bool().unwrap_or(false);
    sink.state_dir = state_dir;
    importer.run(&input, &mut ctx, &sink).unwrap();

    let unroot_summary = |summary: &mut Value| {
        for failed in summary["failed"].as_array_mut().unwrap() {
            failed["item"] = json!(unroot(failed["item"].as_str().unwrap(), &roots));
        }
    };
    let mut summary = serde_json::to_value(ctx.summary()).unwrap();
    unroot_summary(&mut summary);
    let mut entries = timeline.lock().unwrap().clone();
    // A `done` snapshot the importer emits carries the summary too.
    for entry in &mut entries {
        if let Some(summary) = entry.get_mut("summary") {
            unroot_summary(summary);
        }
    }
    let mut record = case.as_object().unwrap().clone();
    if let Some(preview) = preview {
        record.insert("preview".to_owned(), preview);
    }
    record.insert("timeline".to_owned(), Value::Array(entries));
    record.insert("summary".to_owned(), summary);
    Value::Object(record)
}

/// The generator's `recordingTaskDeps` and `readJournalEntry` for one case.
fn configure_tasks(sink: &mut RecordingSink, case: &Value) {
    match &case["inboxProjectId"] {
        Value::Null if case.get("inboxProjectId").is_some() => sink.inbox = None,
        Value::String(id) => sink.inbox = Some(id.clone()),
        _ => {}
    }
    if let Some(nested) = case["nestedSubtasks"].as_bool() {
        sink.nested_subtasks = nested;
    }
    for (date, entry) in case["journals"].as_object().into_iter().flatten() {
        let YamlValue::Map(properties) = json_to_yaml(&entry["properties"]) else {
            panic!("journal properties are an object")
        };
        let entry = JournalEntry {
            content: entry["content"].as_str().unwrap().to_owned(),
            tags: serde_json::from_value(entry["tags"].clone()).unwrap(),
            properties: (*properties).clone(),
        };
        sink.journals.insert(date.clone(), entry);
    }
}

fn assert_source(source: &str) {
    assert_importer(source, Registry::builtin().get(source).unwrap().as_ref());
}

/// Electron's preview warnings repeat their row as `row`, which the renderer never reads; the
/// Rust importers leave it out.
fn drop_warning_rows(preview: &mut Value) {
    for group in preview["groups"].as_array_mut().into_iter().flatten() {
        let warnings = group.get_mut("warnings").and_then(Value::as_array_mut);
        for warning in warnings.into_iter().flatten() {
            if let Some(warning) = warning.as_object_mut() {
                warning.remove("row");
            }
        }
    }
}

fn assert_importer(source: &str, importer: &dyn Importer) {
    assert_cases(source, |inputs| {
        run_case(source, importer, inputs, Timeline::default(), None)
    });
}

/// Each case of `<source>/expected.json` against what `run` records for its inputs.
fn assert_cases(source: &str, mut run: impl FnMut(&Value) -> Value) {
    let mut expected = load(&format!("{source}/expected.json"));
    for case in expected["cases"].as_array_mut().unwrap() {
        if let Some(preview) = case.get_mut("preview") {
            drop_warning_rows(preview);
        }
    }
    for case in expected["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        // The inputs of the case, without what the importer recorded.
        let mut inputs = case.as_object().unwrap().clone();
        for key in ["timeline", "summary"] {
            inputs.remove(key);
        }
        if inputs.remove("preview").is_some() {
            inputs.insert("preview".to_owned(), json!(true));
        }
        let actual = run(&Value::Object(inputs));
        for key in ["timeline", "summary", "preview"] {
            let (want, got) = (&case[key], &actual[key]);
            if key == "timeline" {
                let (want, got) = (want.as_array().unwrap(), got.as_array().unwrap());
                for (at, (w, g)) in want.iter().zip(got).enumerate() {
                    assert_eq!(g, w, "{source}/{name}: timeline entry {at}");
                }
                assert_eq!(got.len(), want.len(), "{source}/{name}: timeline length");
            }
            assert_eq!(got, want, "{source}/{name}: {key}");
        }
    }
}

#[test]
fn bear_importer_matches_the_typescript_importer() {
    assert_source("bear");
}

#[test]
fn markdown_importer_matches_the_typescript_importer() {
    assert_source("markdown");
}

#[test]
fn csv_importer_matches_the_typescript_importer() {
    assert_source("csv");
}

#[test]
fn google_keep_importer_matches_the_typescript_importer() {
    assert_source("google-keep");
}

#[test]
fn noteplan_importer_matches_the_typescript_importer() {
    assert_source("noteplan");
}

#[test]
fn raindrop_importer_matches_the_typescript_importer() {
    assert_source("raindrop");
}

#[test]
fn roam_importer_matches_the_typescript_importer() {
    assert_source("roam");
}

#[test]
fn todoist_importer_matches_the_typescript_importer() {
    // The generator's `TODOIST_NOW`.
    let importer = TodoistImporter {
        today: chrono::NaiveDate::from_ymd_opt(2026, 1, 14),
        ..TodoistImporter::default()
    };
    assert_importer("todoist", &importer);
}

#[test]
fn ticktick_importer_matches_the_typescript_importer() {
    // Every case's `timeZone`, and the generator's `TICKTICK_NOW` (2026-06-15T00:00:00.000Z).
    let zones: Vec<Value> = load("ticktick/expected.json")["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| case["timeZone"].clone())
        .collect();
    assert!(
        zones.iter().all(|zone| zone == "America/New_York"),
        "{zones:?}"
    );
    assert!(Registry::builtin().get("ticktick").is_some());
    let zone = jiff::tz::TimeZoneDatabase::bundled().get("America/New_York");
    let importer = TickTickImporter {
        now: Some(1_781_481_600_000.0),
        local: Some(zone.unwrap()),
        ..TickTickImporter::default()
    };
    assert_importer("ticktick", &importer);
}

/// The importer runs on macOS only; the generator stubs Electron's platform guard.
#[cfg(target_os = "macos")]
#[test]
fn apple_notes_importer_matches_the_typescript_importer() {
    assert_source("apple-notes");
}

#[test]
fn html_importer_matches_the_typescript_importer() {
    assert_source("html");
}

#[test]
fn evernote_importer_matches_the_typescript_importer() {
    assert_source("evernote");
}

#[test]
fn apple_journal_importer_matches_the_typescript_importer() {
    assert_source("apple-journal");
}

#[test]
fn notion_importer_matches_the_typescript_importer() {
    // Every case's `timeZone`: the generator runs the TypeScript importer in it.
    let zones: Vec<Value> = load("notion/expected.json")["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| case["timeZone"].clone())
        .collect();
    assert!(
        zones.iter().all(|zone| zone == "America/New_York"),
        "{zones:?}"
    );
    assert!(Registry::builtin().get("notion").is_some());
    let zone = jiff::tz::TimeZoneDatabase::bundled().get("America/New_York");
    let importer = NotionImporter {
        local: Some(zone.unwrap()),
    };
    assert_importer("notion", &importer);
}

/// Microsoft Graph served from a OneNote fixture (`onenote/input/<fixture>`), each Graph request
/// recorded as the generator's `graphFixture` records it. The sign-in's token request is not.
fn graph_fixture(
    fixture: &str,
    timeline: Timeline,
) -> impl Fn(&Seen) -> Reply + Send + Sync + use<> {
    let dir = Path::new(VECTORS).join("onenote/input");
    let routes: Map<String, Value> =
        serde_json::from_str(&fs::read_to_string(dir.join(fixture)).unwrap()).unwrap();
    move |seen| {
        if url_of(seen).host_str() != Some("graph.microsoft.com") {
            return reply(200, json!({ "access_token": "acc", "expires_in": 3600 }));
        }
        timeline
            .lock()
            .unwrap()
            .push(json!({ "op": "graph", "target": seen.target }));
        let Some(route) = routes.get(&seen.target) else {
            return Reply::Ok {
                status: 404,
                headers: Vec::new(),
                body: b"not in the fixture".to_vec(),
            };
        };
        let body = match (route.get("file"), route.get("text")) {
            (Some(file), _) => fs::read(dir.join(file.as_str().unwrap())).unwrap(),
            (None, Some(text)) => text.as_str().unwrap().as_bytes().to_vec(),
            (None, None) => route["json"].to_string().into_bytes(),
        };
        Reply::Ok {
            status: route["status"].as_u64().unwrap_or(200) as u16,
            headers: vec![("content-type", "application/octet-stream".to_owned())],
            body,
        }
    }
}

/// The generator's `runOneNoteCase`: signed in to a fake Microsoft serving the picked fixture,
/// with the case's import record in a temp vault, and the pages the record holds afterwards.
#[test]
fn onenote_importer_matches_the_typescript_importer() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    // The importer waits on Graph through the runtime of the thread it runs on.
    let _entered = runtime.enter();
    assert_cases("onenote", |case| {
        let timeline = Timeline::default();
        let fixture = case["sources"][0].as_str().unwrap();
        let fake = runtime.block_on(Fake::new(graph_fixture(fixture, Arc::clone(&timeline))));
        fake.seed("refresh-token", "ref");
        let vault = tempfile::tempdir().unwrap();
        let state_dir = vault.path().join(".memry").join("import");
        let record = state_dir.join("onenote.json");
        if let Some(seeded) = case.get("importState") {
            fs::create_dir_all(&state_dir).unwrap();
            let state = json!({ "version": 1, "importedPageIds": seeded });
            fs::write(&record, state.to_string()).unwrap();
        }
        let importer = OneNoteImporter::new(signed_in(&fake));
        let mut actual = run_case("onenote", &importer, case, timeline, Some(state_dir));
        let mut pages: Vec<String> = match fs::read(&record) {
            Ok(bytes) => {
                let state: Value = serde_json::from_slice(&bytes).unwrap();
                state["importedPageIds"]
                    .as_object()
                    .unwrap()
                    .keys()
                    .cloned()
                    .collect()
            }
            Err(_) => Vec::new(),
        };
        pages.sort();
        let entry = json!({ "op": "importState", "importedPageIds": pages });
        actual["timeline"].as_array_mut().unwrap().push(entry);
        actual
    });
}

#[test]
fn messages_match_the_typescript_module() {
    let expected = load("messages.json");
    let codes: Map<String, Value> = codes::ALL
        .iter()
        .map(|(name, code)| ((*name).to_owned(), json!(code)))
        .collect();
    let mut status_codes: Map<String, Value> = STATUS
        .iter()
        .map(|(name, code, _)| ((*name).to_owned(), json!(code)))
        .collect();
    status_codes.insert("importingItem".to_owned(), json!(IMPORTING_ITEM_CODE));
    status_codes.insert(
        "onenoteDownloadingAttachment".to_owned(),
        json!(ONENOTE_DOWNLOADING_ATTACHMENT_CODE),
    );
    let actual = json!({
        "codes": codes,
        "statusCodes": status_codes,
        "status": STATUS.iter().map(|(name, code, line)| json!([name, code, line])).collect::<Vec<_>>(),
        "importingItem": importing_item("T"),
        "onenoteDownloadingAttachment": onenote_downloading_attachment("N"),
        "maxSkippedReasonGroups": MAX_SKIPPED_REASON_GROUPS,
    });
    assert_eq!(actual, expected);
}
