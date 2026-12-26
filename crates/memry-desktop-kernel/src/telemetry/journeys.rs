//! Device-only matches. Neither the keys nor their timestamps belong in an event.
use std::path::Path;
use std::sync::PoisonError;

use sha2::{Digest, Sha256};

use super::Service;
use super::journal::Journal;
use super::time::now_ms;

const DAY: u64 = 86_400_000;
type Key = [u8; 32];

pub(super) struct Journeys {
    journal: Journal,
    saved: Vec<(Key, u64)>,
    selection: Option<(Key, u64)>,
}

impl Journeys {
    pub(super) fn restore(dir: &Path, enabled: bool) -> Self {
        let mut journal = Journal::new(dir.join("telemetry-saved-notes.json"));
        let saved = if enabled {
            journal.load()
        } else {
            journal.clear();
            Vec::new()
        };
        Self {
            journal,
            saved,
            selection: None,
        }
    }

    pub(super) fn clear(&mut self) {
        self.saved.clear();
        self.selection = None;
        self.journal.clear();
    }
}

impl Service {
    fn journey_key(&self, vault: &str, note: &str) -> Key {
        Sha256::new()
            .chain_update(&self.salt)
            .chain_update(vault.len().to_le_bytes())
            .chain_update(vault)
            .chain_update(note)
            .finalize()
            .into()
    }

    pub fn note_saved(&self, vault: &str, note: &str) {
        let mut state = self.journeys.lock().unwrap_or_else(PoisonError::into_inner);
        if !self.enabled() {
            return;
        }
        let key = self.journey_key(vault, note);
        let now = now_ms();
        let Journeys { journal, saved, .. } = &mut *state;
        saved.retain(|(other, at)| *other != key && now.saturating_sub(*at) < 7 * DAY);
        saved.push((key, now));
        saved.drain(..saved.len().saturating_sub(100));
        journal.save(saved);
    }

    pub fn search_selection(&self, vault: &str, note: Option<&str>) {
        let mut state = self.journeys.lock().unwrap_or_else(PoisonError::into_inner);
        if self.enabled() {
            state.selection = note.map(|id| (self.journey_key(vault, id), now_ms()));
        }
    }

    pub fn note_visible(&self, vault: &str, note: &str, activated_at: u64) {
        let mut state = self.journeys.lock().unwrap_or_else(PoisonError::into_inner);
        if !self.enabled() || activated_at > now_ms() {
            return;
        }
        let key = self.journey_key(vault, note);
        if let Some(&(_, saved)) = state.saved.iter().find(|(id, _)| *id == key)
            && saved < activated_at
            && activated_at - saved < 7 * DAY
        {
            let mut event = Service::event("note_opened", "notes", "returned_to_saved");
            event.source = Some(
                if saved / DAY < activated_at / DAY {
                    "later_day"
                } else {
                    "same_day"
                }
                .into(),
            );
            event.result = Some("success".into());
            self.track_main_event(event);
        }
        // The palette dispatches navigation and records its selection concurrently.
        if let Some((id, selected)) = state.selection.take()
            && id == key
            && selected.abs_diff(activated_at) <= 1000
        {
            let mut event = Service::event("search_result_opened", "search", "confirmed");
            event.object_type = Some("note".into());
            event.result = Some("success".into());
            self.track_main_event(event);
        }
    }
}
