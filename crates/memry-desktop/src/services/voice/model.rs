//! Install only the requested pack and its shared detector files. ModelSource publishes
//! each verified file atomically; legacy Whisper files are neither opened nor removed.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use memry_ml_worker::voice_packs::{Asset, LID, PACKS, REPO, REVISION, VAD};
use serde::Serialize;
use tokio_util::sync::CancellationToken;

use super::engine::LocalEngine;
use crate::embedding::download::{Abort, DownloadError, HUB_HOST, ModelSource, PinnedFile};
use crate::embedding::service::{ModelProgress, Phase};

pub const MODEL_NAME: &str = "TinyASR";
const DOWNLOAD_DEADLINE: Duration = Duration::from_secs(4 * 60 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoicePackStatus {
    pub languages: Vec<String>,
    pub downloaded: bool,
    pub download_bytes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceModelStatus {
    pub name: String,
    pub downloaded: bool,
    pub loaded: bool,
    pub loading: bool,
    pub error: Option<String>,
    pub redownload: bool,
    pub packs: Vec<VoicePackStatus>,
}

pub struct VoiceModel {
    host: String,
    dir: PathBuf,
    shared: [PinnedFile; 2],
    packs: Vec<(&'static [&'static str], PinnedFile)>,
    installing: tokio::sync::Mutex<()>,
    downloading: AtomicUsize,
    cancel: CancellationToken,
    error: Mutex<Option<String>>,
    electron_marker: Option<PathBuf>,
}

impl VoiceModel {
    pub fn new(data_dir: &Path) -> Self {
        Self::from_host(HUB_HOST, model_dir(data_dir), |asset| PinnedFile {
            path: asset.name.to_owned(),
            size: asset.size,
            sha256: asset.sha256.to_owned(),
        })
    }

    pub(super) fn from_host(host: &str, dir: PathBuf, pin: impl Fn(Asset) -> PinnedFile) -> Self {
        Self {
            host: host.into(),
            dir,
            shared: [pin(LID), pin(VAD)],
            packs: PACKS.iter().map(|p| (p.languages, pin(p.file))).collect(),
            installing: tokio::sync::Mutex::new(()),
            downloading: AtomicUsize::new(0),
            cancel: CancellationToken::new(),
            error: Mutex::new(None),
            electron_marker: None,
        }
    }

    pub fn with_electron_profile(mut self, profile_dir: &Path) -> Self {
        self.electron_marker = Some(model_dir(profile_dir).join("whisper-small.json"));
        self
    }

    pub fn model_path(&self) -> PathBuf {
        self.dir.join("tinyasr")
    }

    fn present(&self, file: &PinnedFile) -> bool {
        self.model_path()
            .join(&file.path)
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() == file.size)
    }

    pub fn downloaded(&self) -> bool {
        self.shared.iter().all(|f| self.present(f))
            && self.packs.iter().any(|(_, f)| self.present(f))
    }

    pub fn status(&self, engine: &LocalEngine) -> VoiceModelStatus {
        let missing: u64 = self
            .shared
            .iter()
            .filter(|f| !self.present(f))
            .map(|f| f.size)
            .sum();
        let packs: Vec<_> = self
            .packs
            .iter()
            .map(|(languages, file)| VoicePackStatus {
                languages: languages.iter().map(|s| (*s).to_owned()).collect(),
                downloaded: missing == 0 && self.present(file),
                download_bytes: (file.size + missing) as u32,
            })
            .collect();
        let downloaded = packs.iter().any(|p| p.downloaded);
        VoiceModelStatus {
            packs,
            name: MODEL_NAME.to_owned(),
            downloaded,
            loaded: engine.loaded(),
            loading: self.downloading.load(Ordering::SeqCst) > 0 || engine.loading(),
            error: engine.error().or_else(|| {
                self.error
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .clone()
            }),
            redownload: !downloaded
                && (self.dir.join("ggml-small.json").is_file()
                    || self.electron_marker.as_deref().is_some_and(Path::is_file)),
        }
    }

    pub async fn download(
        &self,
        language: &str,
        engine: &LocalEngine,
        progress: &(dyn Fn(ModelProgress) + Sync),
    ) -> Result<(), DownloadError> {
        let (_, file) = self
            .packs
            .iter()
            .find(|(languages, _)| languages.contains(&language))
            .ok_or_else(|| DownloadError::Io {
                file: MODEL_NAME.into(),
                source: std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "Unsupported transcription language",
                ),
            })?;
        let in_flight = InFlight::enter(&self.downloading);
        let _lock = self.installing.lock().await;
        engine.clear_error();
        *self.error.lock().unwrap_or_else(PoisonError::into_inner) = None;
        let abort = Abort {
            cancel: self.cancel.clone(),
            deadline: Instant::now() + DOWNLOAD_DEADLINE,
        };
        let source = ModelSource::new(
            &self.host,
            REPO,
            &format!("{REVISION}/models"),
            self.model_path(),
            self.shared.iter().chain([file]).cloned().collect(),
        );
        let renamed = |event: ModelProgress| progress(voice_progress(event));
        let outcome = source.ensure(&abort, &renamed).await;
        drop(in_flight);
        let mut last_error = self.error.lock().unwrap_or_else(PoisonError::into_inner);
        match &outcome {
            Ok(()) => {
                *last_error = None;
                engine.clear_error();
                progress(ModelProgress::new(
                    Phase::Ready,
                    100,
                    format!("{MODEL_NAME} ready"),
                ));
            }
            Err(error) => {
                tracing::warn!(scope = "Voice", "the voice model download failed: {error}");
                *last_error = Some(error.to_string());
                progress(ModelProgress::new(Phase::Error, 0, error.to_string()));
            }
        }
        outcome
    }

    /// Cancels a download in flight and every later one (the `.part` stays for the next run).
    pub fn stop(&self) {
        self.cancel.cancel();
    }
}

struct InFlight<'a>(&'a AtomicUsize);

impl<'a> InFlight<'a> {
    fn enter(count: &'a AtomicUsize) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(count)
    }
}

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub fn model_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("models").join("voice-transcription")
}

/// The download's progress in Electron's voice wording (`voice-transcription-worker.ts:107-119`).
fn voice_progress(event: ModelProgress) -> ModelProgress {
    let status = match event.phase {
        Phase::Downloading => format!("Downloading {MODEL_NAME}..."),
        Phase::Loading => format!("Finalizing {MODEL_NAME}..."),
        Phase::Ready | Phase::Error => event.status,
    };
    ModelProgress::new(event.phase, event.progress, status)
}
