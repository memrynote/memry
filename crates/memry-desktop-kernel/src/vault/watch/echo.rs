//! The app's own writes must not come back as outside edits.
//!
//! A writer (12e's write-back, a rename, a delete) records what it is about to put on disk
//! before it does, and a writer that knows when its bytes are in the file says so
//! ([`EchoGuard::writing`]). When the watcher sees that path it takes a step
//! ([`EchoGuard::reading`]) before it hashes the file, and drops the event when the file held
//! bytes of the app's at some moment of the read: a write in flight, the last write that
//! landed, or a write that a later one superseded after the read began (Electron's
//! `app-writes.ts`, #5707). A path keeps every write recorded and not yet seen (up to
//! [`PENDING_PER_PATH`]): a second save recorded before the watcher looked at the first one's
//! file must not turn that file into an outside edit (#4222). A landed write supersedes every
//! write recorded before it at its path, since writes of one note are serialized: those bytes,
//! put back from outside right after the next save (a `git checkout`, an editor saving the
//! buffer it loaded), are an edit. Seeing one write's bytes ends the writes recorded before it,
//! which it replaced; any other bytes are an outside edit and end every write but one that
//! landed after the read began. There is no time window: a recorded entry stays until then or
//! until it is evicted, oldest first, past [`CAPACITY`]. An evicted entry costs one redundant
//! event, which the consumer's own hash check settles.
//!
//! A folder the app moves away whole is one record for the folder and everything below it
//! ([`EchoGuard::will_remove_tree`]): an entry-wise move (#2206) reports each entry's going, and
//! one record per note would crowd out the oldest entries past [`CAPACITY`]. Until the mover says
//! the folder is gone ([`EchoGuard::removed_tree`]) no sighting ends it, since the folder is
//! still there while its entries leave; after that, it ends as a folder's record does.
//!
//! A removal's record (a file or a folder the app removes or moves away) lives while the app's
//! removal is all the watcher could see of that path: it ends once the path is seen present
//! again, or a folder that holds it is seen back with it, or a rescan, which stands in for
//! events the OS lost, finds it on disk. The watcher looks at the disk once more when it ends one,
//! under the record's lock, and [`EchoGuard::removing`] records and removes under that lock,
//! so a removal the app makes after the watcher's own look keeps its record.

use std::collections::{HashMap, VecDeque};
use std::io;
use std::sync::Mutex;

pub const CAPACITY: usize = 4096;
/// The writes of one path recorded and not yet seen; past it the oldest goes. Writes of one note
/// are serialized, so more than a couple pending means the watcher fell far behind. A dropped
/// write's bytes, seen later, are an outside edit to [`EchoGuard::sighting`], which ends the
/// path's record: that event and the echo of every write still pending there reach the
/// consumer, whose hash check settles each one the row names.
pub const PENDING_PER_PATH: usize = 16;

/// What the bytes a read found at a path are to the app ([`EchoGuard::sighting`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sighting {
    /// The echo of a write of the app's.
    Own,
    /// An outside edit made after a write of other bytes landed: a change even when the bytes
    /// are what the watcher saw before that write, which it never saw.
    AfterOwn,
    /// Bytes of no write of the app's recorded there.
    Other,
}

/// When the watcher began to read a file ([`EchoGuard::reading`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reading(u64);

/// One write of the app's at a path. Steps order landings and reads, which often fall in one
/// clock tick.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Write {
    hash: String,
    /// The step its bytes landed at, when its writer said so.
    landed: Option<u64>,
    /// The step a later write of the path landed at: a read begun after it no longer finds
    /// these bytes in the file.
    superseded: Option<u64>,
}

impl Write {
    fn new(hash: &str) -> Self {
        Self {
            hash: hash.to_owned(),
            landed: None,
            superseded: None,
        }
    }

    /// `observed` is these bytes, and they were in the file at some moment of `read`.
    fn owns(&self, observed: &str, read: Reading) -> bool {
        self.hash == observed && self.superseded.is_none_or(|at| at > read.0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Expected {
    /// The app's writes not yet seen, oldest first; never empty.
    Writes(VecDeque<Write>),
    Gone,
    /// The path and everything below it; `settled` once the mover saw it go.
    GoneTree {
        settled: bool,
    },
}

impl Expected {
    /// A removal record that a sighting of its path, back on disk, ends.
    fn ends_when_seen(&self) -> bool {
        matches!(self, Self::Gone | Self::GoneTree { settled: true })
    }

    fn is_removal(&self) -> bool {
        matches!(self, Self::Gone | Self::GoneTree { .. })
    }
}

#[derive(Default)]
struct State {
    order: VecDeque<String>,
    by_path: HashMap<String, Expected>,
    step: u64,
}

impl State {
    fn next_step(&mut self) -> u64 {
        self.step += 1;
        self.step
    }

    fn put(&mut self, path: &str, what: Expected) {
        if self.by_path.insert(path.to_owned(), what).is_none() {
            self.order.push_back(path.to_owned());
            while self.order.len() > CAPACITY {
                if let Some(oldest) = self.order.pop_front() {
                    self.by_path.remove(&oldest);
                }
            }
        }
    }

    fn forget(&mut self, path: &str) {
        if self.by_path.remove(path).is_some() {
            self.order.retain(|p| p != path);
        }
    }
}

fn push_bounded(writes: &mut VecDeque<Write>, write: Write) {
    writes.push_back(write);
    while writes.len() > PENDING_PER_PATH {
        writes.pop_front();
    }
}

#[derive(Default)]
pub struct EchoGuard {
    state: Mutex<State>,
}

impl EchoGuard {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The app is about to write `path` with bytes whose hash is `hash`. The writes recorded
    /// before it and not yet seen stay recorded.
    pub fn will_write(&self, path: &str, hash: &str) {
        let mut state = self.lock();
        if let Some(Expected::Writes(writes)) = state.by_path.get_mut(path) {
            writes.retain(|pending| pending.hash != hash);
            push_bounded(writes, Write::new(hash));
            return;
        }
        state.put(path, Expected::Writes(VecDeque::from([Write::new(hash)])));
    }

    /// The app writes bytes hashed `hash` to `path` with `write`: recorded before it as
    /// [`Self::will_write`] does; landed once it succeeded, which supersedes the writes
    /// recorded at `path` before it; ended when it failed and wrote nothing, leaving a write
    /// another writer recorded at `path` meanwhile. The lock is not held across `write`.
    pub fn writing<T, E>(
        &self,
        path: &str,
        hash: &str,
        write: impl FnOnce() -> Result<T, E>,
    ) -> Result<T, E> {
        self.will_write(path, hash);
        let written = write();
        match &written {
            Ok(_) => self.landed(path, hash),
            Err(_) => self.failed(path, hash),
        }
        written
    }

    /// The write of `hash` at `path` told by [`Self::writing`] did not happen: its record
    /// goes, by hash, since the back record may be another writer's told during it.
    fn failed(&self, path: &str, hash: &str) {
        let mut state = self.lock();
        let Some(Expected::Writes(writes)) = state.by_path.get_mut(path) else {
            return;
        };
        if let Some(at) = (writes.iter()).rposition(|w| w.hash == hash && w.landed.is_none()) {
            writes.remove(at);
        }
        if writes.is_empty() {
            state.forget(path);
        }
    }

    /// The write of `hash` at `path` is in the file. A record the watcher ended meanwhile comes
    /// back: the bytes are the app's again. A removal recorded since keeps its record.
    fn landed(&self, path: &str, hash: &str) {
        let mut state = self.lock();
        let step = state.next_step();
        if !state.by_path.contains_key(path) {
            let mut landed = Write::new(hash);
            landed.landed = Some(step);
            state.put(path, Expected::Writes(VecDeque::from([landed])));
            return;
        }
        let Some(Expected::Writes(writes)) = state.by_path.get_mut(path) else {
            return;
        };
        let at = match (writes.iter()).rposition(|w| w.hash == hash && w.landed.is_none()) {
            Some(at) => at,
            None => {
                push_bounded(writes, Write::new(hash));
                writes.len() - 1
            }
        };
        for earlier in writes.range_mut(..at) {
            earlier.superseded.get_or_insert(step);
        }
        writes[at].landed = Some(step);
    }

    /// The watcher is about to read a file it then gives [`Self::sighting`]: taken before
    /// the read, so a write that lands during it still counts as the app's.
    pub fn reading(&self) -> Reading {
        Reading(self.lock().next_step())
    }

    /// The write told last with [`Self::will_write`] did not happen (a file was there first):
    /// its bytes seen at `path` from now on are not the app's. Writes recorded before it stay.
    /// Only right after that `will_write`: a write told for no record is [`Self::disown`]'s.
    pub fn cancel_write(&self, path: &str) {
        let mut state = self.lock();
        if let Some(Expected::Writes(writes)) = state.by_path.get_mut(path) {
            writes.pop_back();
            if writes.is_empty() {
                state.forget(path);
            }
        }
    }

    /// The app is about to write bytes hashed `hash` to `path` that the watcher must report:
    /// that hash is no longer the app's there. The other writes recorded stay.
    pub fn disown(&self, path: &str, hash: &str) {
        let mut state = self.lock();
        if let Some(Expected::Writes(writes)) = state.by_path.get_mut(path) {
            writes.retain(|pending| pending.hash != hash);
            if writes.is_empty() {
                state.forget(path);
            }
        }
    }

    /// The app is about to remove `path`.
    pub fn will_remove(&self, path: &str) {
        self.lock().put(path, Expected::Gone);
    }

    /// The app is about to move the folder `path` away with everything below it (module doc).
    pub fn will_remove_tree(&self, path: &str) {
        self.lock().put(path, Expected::GoneTree { settled: false });
    }

    /// The folder told with [`Self::will_remove_tree`] is gone: a sighting of it from now on is
    /// the folder back, which ends the record.
    pub fn removed_tree(&self, path: &str) {
        if let Some(Expected::GoneTree { settled }) = self.lock().by_path.get_mut(path) {
            *settled = true;
        }
    }

    /// The move told with [`Self::will_remove_tree`] did not happen, or only in part: `still_gone`
    /// keeps a record each, and the folder's record ends, as one step, so no absence below the
    /// folder goes unrecorded in between.
    pub fn narrow_tree(&self, path: &str, still_gone: impl IntoIterator<Item = String>) {
        let mut state = self.lock();
        for gone in still_gone {
            state.put(&gone, Expected::Gone);
        }
        if matches!(state.by_path.get(path), Some(Expected::GoneTree { .. })) {
            state.forget(path);
        }
    }

    /// The app removes or moves away `path` with `remove`, recorded as one step with it: the
    /// watcher, ending records in [`Self::seen_file`] and [`Self::seen_folder`], sees the path
    /// before both or after both. A failed `remove` puts back the record it replaced (an own
    /// write the file still holds), or none. The lock is held for the one call, so `remove` is a
    /// single file system call, and for a journal rename that row's write before it and after a
    /// failed try (`FileMove::run_each`): never a wait on anything that takes this lock. Lock
    /// order: the rows' lane, then this, then the core's database writer.
    pub fn removing<T>(&self, path: &str, remove: impl FnOnce() -> io::Result<T>) -> io::Result<T> {
        let mut state = self.lock();
        let before = state.by_path.get(path).cloned();
        state.put(path, Expected::Gone);
        remove().inspect_err(|_| match before {
            Some(before) => state.put(path, before),
            None => state.forget(path),
        })
    }

    /// The hash the app last recorded a write of at `path`, when one is recorded.
    pub fn expected_hash(&self, path: &str) -> Option<String> {
        match self.lock().by_path.get(path) {
            Some(Expected::Writes(writes)) => writes.back().map(|write| write.hash.clone()),
            _ => None,
        }
    }

    /// `path` was seen with `observed` by the read begun at `read`. [`Sighting::Own`] when those
    /// were bytes of the app's in the file at some moment of the read: that write stays
    /// recorded, with the writes after it, and those before it end, since it replaced them. Any
    /// other content is an outside edit and ends every write but one that landed after the read
    /// began, which the file may hold now. A removal's record is [`Self::seen_file`]'s to end.
    pub fn sighting(&self, path: &str, observed: &str, read: Reading) -> Sighting {
        let mut state = self.lock();
        let Some(Expected::Writes(writes)) = state.by_path.get_mut(path) else {
            return Sighting::Other;
        };
        if let Some(at) = writes.iter().position(|write| write.owns(observed, read)) {
            writes.drain(..at);
            return Sighting::Own;
        }
        let after_own =
            (writes.iter()).any(|write| write.landed.is_some() && write.hash != observed);
        writes.retain(|write| write.landed.is_some_and(|at| at > read.0));
        if writes.is_empty() {
            state.forget(path);
        }
        match after_own {
            true => Sighting::AfterOwn,
            false => Sighting::Other,
        }
    }

    /// The file at `path` was seen present. The app's removal of it is over if `there` (a look
    /// at the disk, under the lock) still finds it: a later delete of it is not the app's.
    pub fn seen_file(&self, path: &str, there: impl Fn(&str) -> bool) {
        let mut state = self.lock();
        if state
            .by_path
            .get(path)
            .is_some_and(Expected::ends_when_seen)
            && there(path)
        {
            state.forget(path);
        }
    }

    /// [`Self::seen_file`] for a folder, and for every path below it with a removal recorded:
    /// a folder moved in brings what it holds, and the OS may report only the folder. A folder
    /// above it that came back is ended by its own report, or, when the OS lost that, by the
    /// rescan that stands in for it ([`Self::seen_all`]).
    pub fn seen_folder(&self, path: &str, there: impl Fn(&str) -> bool) {
        let below = format!("{path}/");
        self.end_removals(|at| at == path || at.starts_with(&below), there);
    }

    /// Every path with a removal recorded, looked at as [`Self::seen_file`] does: for a rescan,
    /// whose walk sees only files and only those it reports.
    pub fn seen_all(&self, there: impl Fn(&str) -> bool) {
        self.end_removals(|_| true, there);
    }

    fn end_removals(&self, of: impl Fn(&str) -> bool, there: impl Fn(&str) -> bool) {
        let mut state = self.lock();
        let ended: Vec<String> = state
            .by_path
            .iter()
            .filter(|(at, what)| what.ends_when_seen() && of(at))
            .map(|(at, _)| at.clone())
            .filter(|at| there(at))
            .collect();
        for path in ended {
            state.forget(&path);
        }
    }

    /// The removal of `path` told with [`Self::will_remove`] did not happen, or is to be
    /// reported after all: an absence seen from now on is not the app's.
    pub fn cancel_removal(&self, path: &str) {
        let mut state = self.lock();
        if state.by_path.get(path).is_some_and(Expected::is_removal) {
            state.forget(path);
        }
    }

    /// `path` was seen missing. True when the app removed it, or a folder above it.
    pub fn absorbs_removal(&self, path: &str) -> bool {
        let mut state = self.lock();
        if state.by_path.get(path).is_some_and(Expected::is_removal) {
            return true;
        }
        let in_a_tree = path
            .match_indices('/')
            .map(|(at, _)| &path[..at])
            .any(|folder| matches!(state.by_path.get(folder), Some(Expected::GoneTree { .. })));
        if in_a_tree {
            return true;
        }
        state.forget(path);
        false
    }
}

#[cfg(test)]
#[path = "echo_tests.rs"]
mod tests;
