use std::io::Read;
use std::path::{Path, PathBuf};

use flate2::read::GzDecoder;
use memry_ml::MlError;
use memry_ml_worker::voice_packs::{Asset, LID, PACKS, VAD};
use memry_ml_worker::{Request, Response};
use sha2::{Digest, Sha256};
use tinyasr::{Files, Models, Transcription, lid};

#[derive(Default)]
pub struct Transcriber {
    loaded: Option<Engine>,
}

impl Transcriber {
    pub fn handle(&mut self, request: Request) -> Response {
        let outcome = match request {
            Request::TranscribeLoad { model } => {
                self.engine(Path::new(&model)).map(|_| Response::Done)
            }
            Request::Transcribe {
                model,
                language,
                wav,
            } => {
                if language != "auto"
                    && !PACKS
                        .iter()
                        .any(|pack| pack.languages.contains(&language.as_str()))
                {
                    return Response::Rejected(format!(
                        "unknown transcription language {language}"
                    ));
                }
                memry_ml::decode_wav(&wav).and_then(|samples| {
                    drop(wav);
                    self.engine(Path::new(&model))?
                        .transcribe(&samples, &language)
                        .map(Response::Text)
                })
            }
            other => {
                return Response::Failed(format!("{} is not a transcription op", other.name()));
            }
        };
        outcome.unwrap_or_else(|error| match error {
            MlError::Input(message) => Response::Rejected(message),
            error => Response::Failed(error.to_string()),
        })
    }

    fn engine(&mut self, dir: &Path) -> Result<&mut Engine, MlError> {
        if self.loaded.as_ref().is_none_or(|engine| engine.dir != dir) {
            self.loaded = None;
            self.loaded = Some(Engine::load(dir)?);
        }
        Ok(self.loaded.as_mut().expect("loaded above"))
    }
}

fn unpack(dir: &Path, file: Asset) -> Result<Vec<u8>, MlError> {
    let failed = |err| MlError::Load(format!("{}: {err}", file.name));
    let mut bytes = Vec::new();
    std::fs::File::open(dir.join(file.name))
        .map_err(failed)?
        .take(file.size + 1)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    if bytes.len() as u64 != file.size || hex::encode(Sha256::digest(&bytes)) != file.sha256 {
        return Err(MlError::Load(format!(
            "{} failed verification. Download it again in Settings.",
            file.name
        )));
    }
    let mut data = Vec::new();
    GzDecoder::new(bytes.as_slice())
        .read_to_end(&mut data)
        .map_err(failed)?;
    Ok(data)
}

struct Engine {
    dir: PathBuf,
    detector: lid::Model,
    vad: Vec<u8>,
    active: Option<(&'static str, Models)>,
}

impl Engine {
    fn load(dir: &Path) -> Result<Self, MlError> {
        let vad = unpack(dir, VAD)?;
        let mut detector =
            lid::Model::from_bytes(&unpack(dir, LID)?).map_err(|e| MlError::Load(e.into()))?;
        detector
            .set_vad(&vad)
            .map_err(|e| MlError::Load(e.into()))?;
        detector.set_threads(4);
        Ok(Self {
            dir: dir.into(),
            detector,
            vad,
            active: None,
        })
    }

    fn transcribe(&mut self, samples: &[f32], language: &str) -> Result<String, MlError> {
        if samples.is_empty() {
            return Err(MlError::Input("the recording holds no audio".into()));
        }
        // Discover new downloads even while this worker is warm. Only one recognizer stays resident.
        let installed: Vec<_> = PACKS
            .iter()
            .filter(|pack| pack.file.present(&self.dir))
            .collect();
        let missing = || MlError::Load("Download a transcription language in Settings.".into());
        if installed.is_empty() {
            return Err(missing());
        }
        let language = if language == "auto" {
            let speech = self
                .detector
                .speech(samples)
                .ok_or_else(|| MlError::Inference("Speech detection unavailable".into()))?;
            if speech.is_empty() {
                return Ok(String::new());
            }
            let allowed: Vec<_> = installed
                .iter()
                .flat_map(|p| p.languages.iter().copied())
                .collect();
            let scores = self.detector.predict_parallel(&speech, lid::Mode::Fast);
            let scores = self.detector.restrict(&scores, &allowed);
            self.detector
                .top(&scores, scores.len())
                .into_iter()
                .find(|(code, _)| allowed.contains(code))
                .ok_or_else(missing)?
                .0
        } else {
            language
        };
        let file = installed
            .iter()
            .find(|p| p.languages.contains(&language))
            .ok_or_else(missing)?
            .file;
        if self
            .active
            .as_ref()
            .is_none_or(|(name, _)| *name != file.name)
        {
            self.active = None;
            let mut models = Models::load(Files {
                asr: &unpack(&self.dir, file)?,
                vad: &self.vad,
            })
            .map_err(|e| MlError::Load(e.into()))?;
            models.set_threads(4);
            self.active = Some((file.name, models));
        }
        let models = &self.active.as_ref().expect("loaded above").1;
        let decoder = match language {
            "zh" => "zh-Hans",
            "uz" => "uz-Latn",
            "no" => "no-Bokmål",
            "kmr" => "ku-Kurmanji",
            "ckb" => "ku-Sorani",
            code => code,
        };
        if !models.langs().contains(&decoder) {
            return Err(MlError::Load(format!(
                "Missing {decoder} decoder in {}",
                file.name
            )));
        }
        let mut text = String::new();
        for word in Transcription::new(models, samples, &[decoder], tinyasr::DEFAULT_BEAM).flatten()
        {
            if !word.join && !text.is_empty() {
                text.push(' ');
            }
            text.push_str(&word.text);
        }
        Ok(text.trim().to_owned())
    }
}
