use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use super::folder_records::{resolves, within};
use crate::vault::path_key::folded_key;

#[derive(Default)]
pub(super) struct ObservedDirs(Mutex<HashMap<PathBuf, HashMap<String, HashSet<String>>>>);

#[derive(Clone, Copy)]
pub(super) struct DirObservation {
    pub(super) inserted: bool,
    pub(super) pruned_folded_twin: bool,
}

impl ObservedDirs {
    pub(super) fn replace(&self, root: &Path, dirs: &[String]) {
        let mut by_key: HashMap<String, HashSet<String>> = HashMap::new();
        for dir in dirs {
            by_key
                .entry(folded_key(dir))
                .or_default()
                .insert(dir.clone());
        }
        let mut guard = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        guard.insert(root.to_path_buf(), by_key);
    }

    pub(super) fn replace_diff(&self, root: &Path, dirs: &[String]) -> Vec<String> {
        let mut next: HashMap<String, HashSet<String>> = HashMap::new();
        let mut next_flat: HashSet<&str> = HashSet::with_capacity(dirs.len());
        for dir in dirs {
            next.entry(folded_key(dir)).or_default().insert(dir.clone());
            next_flat.insert(dir.as_str());
        }
        let mut guard = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let prev = guard.insert(root.to_path_buf(), next);
        let Some(prev) = prev else {
            return Vec::new();
        };
        let mut prev_flat: HashSet<String> = HashSet::new();
        for bucket in prev.into_values() {
            prev_flat.extend(bucket);
        }
        let mut changed: Vec<String> = next_flat
            .iter()
            .filter(|dir| !prev_flat.contains(**dir))
            .map(|dir| (*dir).to_owned())
            .collect();
        changed.extend(
            prev_flat
                .into_iter()
                .filter(|dir| !next_flat.contains(dir.as_str())),
        );
        changed.sort();
        changed
    }

    pub(super) fn needs_record(&self, root: &Path, path: &str) -> bool {
        let key = folded_key(path);
        let guard = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(bucket) = guard.get(root).and_then(|by_key| by_key.get(&key)) else {
            return true;
        };
        if !bucket.contains(path) {
            return true;
        }
        bucket.iter().any(|existing| {
            existing.as_str() != path && matches!(exact_spelling_on_disk(root, existing), Ok(false))
        })
    }

    pub(super) fn record(&self, root: &Path, path: &str) -> DirObservation {
        let key = folded_key(path);
        let mut guard = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let bucket = guard
            .entry(root.to_path_buf())
            .or_default()
            .entry(key)
            .or_default();
        let stale: Vec<String> = bucket
            .iter()
            .filter(|existing| {
                existing.as_str() != path
                    && matches!(exact_spelling_on_disk(root, existing), Ok(false))
            })
            .cloned()
            .collect();
        let pruned_folded_twin = !stale.is_empty();
        for twin in stale {
            bucket.remove(&twin);
        }
        let inserted = bucket.insert(path.to_owned());
        DirObservation {
            inserted,
            pruned_folded_twin,
        }
    }

    pub(super) fn remove_tree(&self, root: &Path, path: &str) -> bool {
        let key = folded_key(path);
        let mut guard = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(by_key) = guard.get_mut(root) else {
            return false;
        };
        let mut removed = false;
        by_key.retain(|bucket_key, bucket| {
            if !within(bucket_key, &key) {
                return true;
            }
            let before = bucket.len();
            bucket.retain(|existing| !within(existing, path) && resolves(root, existing));
            removed |= bucket.len() != before;
            !bucket.is_empty()
        });
        removed
    }
}

fn exact_spelling_on_disk(root: &Path, folder: &str) -> io::Result<bool> {
    let mut dir = root.to_path_buf();
    for segment in folder.split('/') {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error),
        };
        let mut found = false;
        for entry in entries {
            if entry?.file_name() == segment {
                found = true;
                break;
            }
        }
        if !found {
            return Ok(false);
        }
        dir.push(segment);
    }
    Ok(true)
}
