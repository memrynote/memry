//! The typed embedding calls over a [`Supervisor`], the requests of Electron's embedding utility
//! process (`apps/desktop/src/main/lib/embeddings.ts`). The worker loads the model from its
//! `--model-cache` on the first call of each child, so a call after a restart needs nothing
//! re-sent. A request over its cap fails here, before a frame is built.
//!
//! A recording is embedded window by window ([`AudioRecording`]), Electron's `embedAudio` calling
//! `generateAudioEmbedding` once per window (`apps/desktop/src/main/lib/audio-embedding.ts`): the
//! worker reads and decodes the file, so neither the file (up to 512 MiB) nor its samples cross
//! the pipe, and each window is one op under the supervisor's op timeout. A recording lives in one
//! worker, as a PDF document does: after a restart its calls fail with "not open".

use std::path::Path;

use crate::op::{
    EMBEDDING_DIMENSION, MAX_EMBED_BATCH_ITEMS, MAX_EMBED_IMAGE_BYTES, MAX_EMBED_TEXT_BYTES,
    Manifest, ModelGroup, Request, Response,
};
use crate::supervisor::{Lease, Supervisor, WorkerError};

/// A WAV file decoded in the worker, held there until it is closed or the next one is opened.
/// It borrows no [`Supervisor`], so an engine can keep it between the requests of its windows.
pub struct AudioRecording {
    lease: Lease,
    recording: u32,
    windows: u32,
}

impl Supervisor {
    /// The pinned files of `group`, which the app downloads and hashes before a load.
    pub fn model_manifest(&self, group: ModelGroup) -> Result<Manifest, WorkerError> {
        match self.call(&Request::ModelManifest { group })? {
            Response::Manifest(manifest) => Ok(manifest),
            other => Err(unexpected(&other)),
        }
    }

    /// Loads the text model in the worker, unless it is loaded.
    pub fn embed_load(&self) -> Result<(), WorkerError> {
        match self.call(&Request::EmbedLoad)? {
            Response::Done => Ok(()),
            other => Err(unexpected(&other)),
        }
    }

    pub fn embed_text(&self, text: &str) -> Result<Vec<f32>, WorkerError> {
        if text.len() > MAX_EMBED_TEXT_BYTES {
            return Err(over_cap("text", text.len()));
        }
        self.embedded(self.call(&Request::EmbedText { text: text.into() })?)
    }

    /// Embeds up to [`MAX_EMBED_BATCH_ITEMS`] texts in one IPC round trip.
    pub fn embed_texts(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>, WorkerError> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        if texts.len() > MAX_EMBED_BATCH_ITEMS as usize {
            return Err(WorkerError::Failed(format!(
                "the batch of {} texts is over the {MAX_EMBED_BATCH_ITEMS}-item cap",
                texts.len()
            )));
        }
        for text in texts {
            if text.len() > MAX_EMBED_TEXT_BYTES {
                return Err(over_cap("text", text.len()));
            }
        }
        let owned = texts.iter().map(|t| (*t).to_owned()).collect();
        self.embedded_batch(
            self.call(&Request::EmbedTextBatch { texts: owned })?,
            texts.len(),
        )
    }

    pub fn embed_image(
        &self,
        bytes: &[u8],
        text: Option<&str>,
        soft_tokens: Option<u32>,
    ) -> Result<Vec<f32>, WorkerError> {
        if bytes.len() > MAX_EMBED_IMAGE_BYTES {
            return Err(over_cap("image", bytes.len()));
        }
        if let Some(text) = text.filter(|text| text.len() > MAX_EMBED_TEXT_BYTES) {
            return Err(over_cap("text", text.len()));
        }
        self.embedded(self.call(&Request::EmbedImage {
            bytes: bytes.to_vec(),
            text: text.map(str::to_owned),
            soft_tokens,
        })?)
    }

    /// Decodes the WAV file at `path` in the worker. A file the worker cannot read, one over
    /// [`crate::MAX_AUDIO_BYTES`] and one that is not a WAV it decodes are [`WorkerError::Failed`].
    /// The error names no path: a voice memo's name is the user's.
    pub fn open_audio(&self, path: &Path) -> Result<AudioRecording, WorkerError> {
        let path = path
            .to_str()
            .ok_or_else(|| WorkerError::Failed("the recording's path is not valid UTF-8".into()))?;
        match self.call_leasing(&Request::AudioOpen { path: path.into() })? {
            (Response::AudioOpened { recording, windows }, lease) => Ok(AudioRecording {
                lease,
                recording,
                windows,
            }),
            (other, _) => Err(unexpected(&other)),
        }
    }
}

impl AudioRecording {
    /// The 30 s windows to embed, none for a recording under one second.
    pub fn windows(&self) -> u32 {
        self.windows
    }
}

impl Supervisor {
    pub fn embed_audio_window(
        &self,
        recording: &AudioRecording,
        window: u32,
    ) -> Result<Vec<f32>, WorkerError> {
        self.embedded(self.call_on(
            &recording.lease,
            &Request::EmbedAudioWindow {
                recording: recording.recording,
                window,
            },
        )?)
    }

    /// Frees the decoded samples in the worker.
    pub fn close_audio(&self, recording: AudioRecording) -> Result<(), WorkerError> {
        match self.call_on(
            &recording.lease,
            &Request::AudioClose {
                recording: recording.recording,
            },
        )? {
            Response::Done => Ok(()),
            other => Err(unexpected(&other)),
        }
    }
}

impl Supervisor {
    /// A NaN or infinity would reach the stored vectors and every similarity computed from them.
    /// A worker that answers one, or anything but an embedding, broke the protocol: its child is
    /// stopped, so the next call starts a new one, as Electron's `failProcess` kills the fork
    /// (`apps/desktop/src/main/lib/embeddings.ts:804-818`).
    fn embedded(&self, response: Response) -> Result<Vec<f32>, WorkerError> {
        let error = match response {
            Response::Embedded(values) if values.iter().any(|value| !value.is_finite()) => {
                WorkerError::Protocol("an embedding with a value that is not finite".into())
            }
            Response::Embedded(values) if values.len() == EMBEDDING_DIMENSION => return Ok(values),
            other => unexpected(&other),
        };
        self.stop();
        Err(error)
    }

    fn embedded_batch(
        &self,
        response: Response,
        expected: usize,
    ) -> Result<Vec<Vec<f32>>, WorkerError> {
        let error = match response {
            Response::EmbeddedBatch(vectors) if vectors.len() != expected => WorkerError::Protocol(
                format!("expected {expected} embeddings, got {}", vectors.len()),
            ),
            Response::EmbeddedBatch(vectors)
                if vectors.iter().any(|v| {
                    v.len() != EMBEDDING_DIMENSION || v.iter().any(|x| !x.is_finite())
                }) =>
            {
                WorkerError::Protocol("an embedding in batch is malformed or not finite".into())
            }
            Response::EmbeddedBatch(vectors) => return Ok(vectors),
            other => unexpected(&other),
        };
        self.stop();
        Err(error)
    }
}

fn over_cap(what: &str, len: usize) -> WorkerError {
    WorkerError::Failed(format!(
        "the {what} of {len} bytes is over the embedding cap"
    ))
}

fn unexpected(response: &Response) -> WorkerError {
    WorkerError::Protocol(format!("unexpected answer {}", response.name()))
}
