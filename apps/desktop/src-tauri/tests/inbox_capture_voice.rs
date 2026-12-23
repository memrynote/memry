//! `inbox_capture_voice` through the IPC a renderer calls (Electron's `inbox:capture-voice`), a
//! binary command over a real vault: the recording lands under `attachments/inbox/<id>/` and the
//! memo row names it, with transcription `failed` and the reason when no engine is ready (this
//! app manages no voice service), or no status when it is off. A refusal writes nothing.

use std::sync::Arc;

use memry_core::domain::inbox::jobs::InboxJobType;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::services::inbox_jobs::InboxJobs;
use memry_desktop::services::web_fetch::{Limits, WebFetch};
use memry_tauri::binary;
use serde_json::{Value, json};
use tauri::Manager;
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{INVOKE_KEY, get_ipc_response};
use tauri::webview::InvokeRequest;

use crate::inbox::{Fixture, opened};
use crate::support::LOCAL_ORIGIN;

pub(crate) const WAV: &[u8] = b"RIFF\x24\0\0\0WAVEfmt ";

/// The fixture with the job queue's entry point and no runner, so a queued job stays queued.
pub(crate) fn with_jobs() -> Fixture {
    let f = opened();
    let app = f.mocked.webview.app_handle().clone();
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    let web = WebFetch::for_tests(Limits::default(), &[]).unwrap();
    let runtime = tauri::async_runtime::handle().inner().clone();
    app.manage(InboxJobs::new(web, runtime, store, Box::new(|_| {})));
    f
}

/// `inboxService.captureVoice`: the recording as the raw body, the rest as the metadata header.
pub(crate) fn capture(f: &Fixture, audio: &[u8], meta: Value) -> Result<Value, Value> {
    let mut headers = tauri::http::HeaderMap::new();
    headers.insert(binary::META_HEADER, meta.to_string().parse().unwrap());
    get_ipc_response(
        &f.mocked.webview,
        InvokeRequest {
            cmd: "inbox_capture_voice".into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: LOCAL_ORIGIN.parse().unwrap(),
            body: InvokeBody::Raw(audio.to_vec()),
            headers,
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(|body| match body {
        InvokeResponseBody::Json(json) => serde_json::from_str(&json).unwrap(),
        InvokeResponseBody::Raw(_) => panic!("inbox_capture_voice answered raw bytes"),
    })
}

fn transcription_jobs(f: &Fixture, id: &str) -> usize {
    let open = f.mocked.session().current().unwrap();
    let store = f
        .mocked
        .webview
        .state::<Arc<DeviceIdentityStore>>()
        .inner()
        .clone();
    open.vault
        .inbox(store)
        .unwrap()
        .jobs(vec![id.to_owned()], Vec::new())
        .unwrap()
        .into_iter()
        .filter(|job| job.job_type == InboxJobType::Transcription)
        .count()
}

#[test]
fn a_voice_memo_lands_with_its_file_and_the_reason_it_is_not_transcribed() {
    let f = with_jobs();
    let response = capture(
        &f,
        WAV,
        json!({ "duration": 65.4, "format": "wav", "tags": ["call"], "source": "inline" }),
    )
    .unwrap();

    assert_eq!(response["success"], true, "{response}");
    let item = &response["item"];
    let id = item["id"].as_str().unwrap();
    assert_eq!(item["type"], "voice");
    assert_eq!(item["title"], "Voice memo (1:05)");
    assert_eq!(item["content"], Value::Null);
    assert_eq!(item["transcription"], Value::Null);
    assert_eq!(item["transcriptionStatus"], "failed");
    assert_eq!(item["captureSource"], "inline");
    assert_eq!(item["tags"], json!(["call"]));
    assert_eq!(
        item["metadata"],
        json!({ "duration": 65.4, "format": "wav", "fileSize": WAV.len() })
    );
    let rel = item["attachmentPath"].as_str().unwrap();
    assert!(
        rel.starts_with(&format!("attachments/inbox/{id}/")) && rel.ends_with("-voice-memo.wav"),
        "{rel}"
    );
    assert_eq!(std::fs::read(f.mocked.vault.join(rel)).unwrap(), WAV);
    // Not ready: nothing is queued, and the memo waits for a retry.
    assert_eq!(transcription_jobs(&f, id), 0);
    let heard = f.heard();
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0]["item"]["id"], id);

    let off = capture(
        &f,
        WAV,
        json!({ "duration": 1, "format": "webm", "transcribe": false }),
    )
    .unwrap();
    assert_eq!(off["item"]["transcriptionStatus"], Value::Null);
    let rel = off["item"]["attachmentPath"].as_str().unwrap();
    assert!(rel.ends_with("-voice-memo.webm"), "{rel}");
    assert!(f.mocked.vault.join(rel).is_file());
}

#[test]
fn a_refused_voice_capture_writes_nothing() {
    let f = with_jobs();
    for meta in [
        json!({ "duration": 1, "format": "flac" }),
        json!({ "duration": 301, "format": "wav" }),
        json!({ "duration": 1, "format": "wav", "source": "elsewhere" }),
        json!({ "duration": 1, "format": "wav", "waveform": [1.5] }),
    ] {
        let error = capture(&f, WAV, meta.clone()).unwrap_err();
        assert_eq!(error["kind"], "invalid", "{meta}: {error}");
    }
    let empty = capture(&f, &[], json!({ "duration": 1, "format": "wav" })).unwrap();
    assert_eq!(
        empty,
        json!({ "success": false, "item": null, "error": "Empty audio data" })
    );
    assert!(!f.mocked.vault.join("attachments/inbox").exists());
    assert!(f.heard().is_empty());
}

/// `storeInboxAttachment`'s size limit, checked on the borrowed body before it is copied, so it
/// answers before the vault is even asked for: with no vault open the refusal is the same.
#[test]
fn an_oversized_recording_is_refused_and_writes_nothing() {
    let f = with_jobs();
    let oversize = vec![0u8; 51 * 1024 * 1024];
    let too_large = json!({
        "success": false,
        "item": null,
        "error": "File too large: 51MB exceeds limit of 50MB"
    });
    let meta = json!({ "duration": 1, "format": "wav" });
    assert_eq!(capture(&f, &oversize, meta.clone()).unwrap(), too_large);
    assert!(!f.mocked.vault.join("attachments/inbox").exists());
    assert!(f.heard().is_empty());
    assert_eq!(f.list(json!({}))["total"], 0);

    f.mocked.session().close();
    assert_eq!(capture(&f, &oversize, meta).unwrap(), too_large);
    assert!(!f.mocked.vault.join("attachments/inbox").exists());
}
