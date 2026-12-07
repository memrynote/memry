//! A voice memo through `inbox:capture-voice`'s owner and its transcription job, over a real
//! vault and the local engine on the stub worker (`memry-ml-worker/src/bin/stub.rs`: it answers
//! its pid, rejects language `xx` and never answers `hang`). The memo and its file are written
//! before anything is transcribed and survive a failed run and a quit mid-run.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::inbox::Inbox;
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::domain::inbox::jobs::{InboxJobStatus, InboxJobType};
use memry_core::seams::secure_store::SecureStore;
use memry_core::storage::repositories::sync_items;
use memry_desktop::services::inbox_items::{CaptureVoiceMeta, InboxItems};
use memry_desktop::services::inbox_jobs::{InboxJobs, Transcribe, TranscribeMemo};
use memry_desktop::services::voice::service::VoiceService;
use memry_desktop::services::voice::{MemoNameMode, VoiceProvider};
use memry_desktop::session::OpenVault;
use serde_json::json;

use crate::device_key::{with_device_key, with_peer_device_key};
use crate::inbox_jobs::{World, view, world};
use crate::voice_service::{no_progress, service, settings};

const WAV: &[u8] = b"RIFF\x24\0\0\0WAVEfmt ";

/// The runner's transcriber: the service under the language in `language` (`None` is English).
fn transcriber(voice: &Arc<VoiceService>, language: &Arc<Mutex<Option<String>>>) -> Transcribe {
    let (voice, language) = (voice.clone(), language.clone());
    Arc::new(move |memo: TranscribeMemo| {
        let voice = voice.clone();
        let language = language.lock().unwrap().clone();
        Box::pin(async move {
            let settings = settings(
                VoiceProvider::Local,
                MemoNameMode::Timestamp,
                language.as_deref(),
            );
            voice
                .on_voice_captured(
                    memo.inbox,
                    memo.vault,
                    settings,
                    memo.item_id,
                    no_progress(),
                )
                .await
        })
    })
}

struct Voice {
    w: World,
    _engine_dir: tempfile::TempDir,
    voice: Arc<VoiceService>,
    language: Arc<Mutex<Option<String>>>,
}

fn voice_world() -> Voice {
    let w = world();
    let engine_dir = tempfile::tempdir().unwrap();
    let voice = service(engine_dir.path(), "http://127.0.0.1:9/none", None, None);
    let language = Arc::new(Mutex::new(None));
    w.jobs.set_transcriber(transcriber(&voice, &language));
    Voice {
        w,
        _engine_dir: engine_dir,
        voice,
        language,
    }
}

impl Drop for Voice {
    fn drop(&mut self) {
        self.voice.engine().stop();
    }
}

fn inbox(open: &OpenVault) -> Arc<Inbox> {
    open.vault.inbox(with_device_key()).unwrap()
}

/// `inbox:capture-voice` with the engine ready, then the job the command queues.
fn capture(jobs: &InboxJobs, open: &OpenVault) -> String {
    let id = memo(open, with_device_key());
    jobs.enqueue(open, &id, InboxJobType::Transcription)
        .unwrap();
    id
}

/// A memo `inbox:capture-voice` wrote under the device key in `store`, with no job queued.
fn memo(open: &OpenVault, store: Arc<dyn SecureStore>) -> String {
    let meta: CaptureVoiceMeta = serde_json::from_value(
        json!({ "duration": 2.0, "format": "wav", "tags": ["call"], "source": "quick-capture" }),
    )
    .unwrap();
    let items = InboxItems::open(open, store).unwrap();
    let response = items.capture_voice(meta, WAV, || Ok(()));
    let item = response.item.expect("a captured memo");
    assert_eq!(item.transcription_status.as_deref(), Some("pending"));
    item.id
}

fn item(open: &OpenVault, id: &str) -> InboxItemRecord {
    inbox(open).get(id.to_owned()).unwrap().expect("the memo")
}

fn job(open: &OpenVault, id: &str) -> InboxJobStatus {
    let jobs = inbox(open).jobs(vec![id.to_owned()], Vec::new()).unwrap();
    assert_eq!(jobs.len(), 1, "{jobs:?}");
    assert_eq!(jobs[0].job_type, InboxJobType::Transcription);
    jobs[0].status
}

/// `processingError` as the memo's stored payload holds it (the record carries no such field).
fn processing_error(open: &OpenVault, id: &str) -> String {
    let id = id.to_owned();
    let raw = open
        .vault
        .db_handle()
        .call_blocking(move |conn| {
            Ok(sync_items::push_payload(conn, "inbox", &id)?.expect("payload"))
        })
        .unwrap();
    let payload: serde_json::Value = serde_json::from_str(&raw).unwrap();
    payload["processingError"]
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    for _ in 0..1200 {
        if done() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    panic!("{what}");
}

/// The memo's file, which must still hold the recording.
fn audio(vault: &Path, item: &InboxItemRecord) -> PathBuf {
    let rel = item.attachment_path.clone().expect("an audio file");
    let file = vault.join(&rel);
    assert_eq!(std::fs::read(&file).unwrap(), WAV, "{rel}");
    file
}

/// `captureVoice`: the file under `attachments/inbox/<id>/<prefix>-voice-memo.wav`, a `voice`
/// row naming it with its duration, format and size, then the job transcribes it.
#[test]
fn a_captured_memo_is_stored_then_transcribed_by_its_job() {
    let v = voice_world();
    let open = v.w.open();
    let id = capture(&v.w.jobs, &open);

    until("the memo is transcribed", || {
        item(&open, &id).transcription_status.as_deref() == Some("complete")
    });
    let memo = item(&open, &id);
    let rel = memo.attachment_path.clone().unwrap();
    let name = rel
        .strip_prefix(&format!("attachments/inbox/{id}/"))
        .expect("the memo's folder");
    assert!(
        name.ends_with("-voice-memo.wav") && name.len() == 21,
        "{name}"
    );
    audio(v.w.vault_dir(), &memo);
    assert_eq!(memo.item_type, "voice");
    assert_eq!(memo.capture_source.as_deref(), Some("quick-capture"));
    assert_eq!(memo.content, None);
    let metadata: serde_json::Value =
        serde_json::from_str(memo.metadata_json.as_deref().unwrap()).unwrap();
    assert_eq!(
        metadata,
        json!({ "duration": 2.0, "format": "wav", "fileSize": WAV.len() })
    );
    // The stub answers its pid.
    let text = memo.transcription.clone().unwrap();
    assert!(text.parse::<u32>().is_ok(), "{text}");
    assert_eq!(job(&open, &id), InboxJobStatus::Complete);
    assert_eq!(memo.tags, vec!["call".to_owned()]);
}

/// A failed run marks the memo `failed` with the reason and fails its one-attempt job; the file
/// stays, and a retry transcribes it.
#[test]
fn a_failed_transcription_keeps_the_memo_and_a_retry_transcribes_it() {
    let v = voice_world();
    *v.language.lock().unwrap() = Some("xx".to_owned());
    let open = v.w.open();
    let id = capture(&v.w.jobs, &open);

    until("the job fails", || {
        job(&open, &id) == InboxJobStatus::Failed
    });
    let memo = item(&open, &id);
    assert_eq!(memo.transcription_status.as_deref(), Some("failed"));
    let error = processing_error(&open, &id);
    assert!(
        error.contains("unknown transcription language xx"),
        "{error}"
    );
    assert_eq!(view(&open, &id).processing_error, Some(error));
    audio(v.w.vault_dir(), &memo);

    let retried = v.w.runtime.block_on(v.voice.retry_transcription(
        inbox(&open),
        v.w.vault_dir().to_owned(),
        settings(VoiceProvider::Local, MemoNameMode::Timestamp, None),
        id.clone(),
        no_progress(),
    ));
    assert!(retried.success, "{retried:?}");
    let memo = item(&open, &id);
    assert_eq!(memo.transcription_status.as_deref(), Some("complete"));
    assert_eq!(memo.transcription, retried.transcription);
    assert_eq!(view(&open, &id).processing_error, None);
    audio(v.w.vault_dir(), &memo);
}

/// A quit mid-run (the vault closes and the worker is killed, `stop-schedulers` then
/// `stop-utility-processes`) leaves the job `running` and the memo and file as they were. The
/// next open resumes it however often it was interrupted (Electron `resumeInboxJobs`,
/// jobs.ts:589-601), so a memo quit mid-run twice is transcribed at the third open.
#[test]
fn a_memo_quit_mid_transcription_twice_is_transcribed_at_the_next_open() {
    let v = voice_world();
    *v.language.lock().unwrap() = Some("hang".to_owned());
    let mut id = None;
    for quit in 1..=2 {
        let open = v.w.open();
        let id = &*id.get_or_insert_with(|| capture(&v.w.jobs, &open));
        until("the run starts", || {
            item(&open, id).transcription_status.as_deref() == Some("processing")
                && job(&open, id) == InboxJobStatus::Running
        });

        v.w.close();
        v.voice.engine().stop();
        assert_eq!(job(&open, id), InboxJobStatus::Running, "quit {quit}");
        let memo = item(&open, id);
        assert_eq!(memo.transcription_status.as_deref(), Some("processing"));
        audio(v.w.vault_dir(), &memo);
    }
    let id = id.expect("captured");

    *v.language.lock().unwrap() = None;
    let open = v.w.open();
    until("the resumed job transcribes the memo", || {
        item(&open, &id).transcription_status.as_deref() == Some("complete")
    });
    assert_eq!(job(&open, &id), InboxJobStatus::Complete);
    audio(v.w.vault_dir(), &item(&open, &id));
}

/// At open, a memo left `pending` or `processing` that nothing will finish is marked failed, so
/// it offers Retry instead of spinning forever: one with no job (captured by Electron or by a
/// build that transcribed inline) and one whose job failed without writing it. A memo whose job
/// is still queued, and a peer's memo with no job here, are left to finish.
#[test]
fn an_unfinished_memo_nothing_will_finish_is_failed_at_open() {
    // No transcriber, so the runner never claims a transcription job.
    let w = world();
    let open = w.open();
    let jobless = memo(&open, with_device_key());
    let peer = memo(&open, with_peer_device_key());
    let job_failed = capture(&w.jobs, &open);
    let inbox = inbox(&open);
    let run = inbox
        .claim_next_job_of(&[InboxJobType::Transcription])
        .unwrap()
        .expect("a due job");
    assert_eq!(run.item_id, job_failed);
    inbox
        .start_transcription(job_failed.clone(), "processing".to_owned())
        .unwrap();
    inbox
        .fail_job(run.id, run.run_id.unwrap(), "boom".to_owned(), 0)
        .unwrap();
    assert_eq!(job(&open, &job_failed), InboxJobStatus::Failed);
    let queued = capture(&w.jobs, &open);
    drop(inbox);
    drop(open);
    w.close();

    let open = w.open();
    for id in [&jobless, &job_failed] {
        let memo = item(&open, id);
        assert_eq!(memo.transcription_status.as_deref(), Some("failed"), "{id}");
        assert_eq!(
            processing_error(&open, id),
            "Interrupted before it finished."
        );
        audio(w.vault_dir(), &memo);
    }
    assert_eq!(job(&open, &queued), InboxJobStatus::Pending);
    for id in [&queued, &peer] {
        assert_eq!(
            item(&open, id).transcription_status.as_deref(),
            Some("pending"),
            "{id}"
        );
    }
}

/// A memo another device wrote is that device's to finish, however this device touched it: a
/// peer's memo renamed here, and a memo whose job failed here and a peer then retried, stay
/// `pending` at open (failing them could race the peer's transcript).
#[test]
fn a_memo_a_peer_wrote_is_left_at_open_after_a_local_edit_or_a_local_failure() {
    let w = world();
    let open = w.open();
    let renamed = memo(&open, with_peer_device_key());
    let inbox = inbox(&open);
    inbox
        .rename(renamed.clone(), "Call notes".to_owned())
        .unwrap();
    let retried = capture(&w.jobs, &open);
    let run = inbox
        .claim_next_job_of(&[InboxJobType::Transcription])
        .unwrap()
        .expect("a due job");
    inbox
        .fail_transcription(retried.clone(), "boom".to_owned())
        .unwrap();
    inbox
        .fail_job(run.id, run.run_id.unwrap(), "boom".to_owned(), 0)
        .unwrap();
    open.vault
        .inbox(with_peer_device_key())
        .unwrap()
        .start_transcription(retried.clone(), "pending".to_owned())
        .unwrap();
    drop(inbox);
    drop(open);
    w.close();

    let open = w.open();
    assert_eq!(job(&open, &retried), InboxJobStatus::Failed);
    for id in [&renamed, &retried] {
        assert_eq!(
            item(&open, id).transcription_status.as_deref(),
            Some("pending"),
            "{id}"
        );
    }
}
