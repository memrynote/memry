//! The vault tests' harness closes what it opened. A vault left open when its test ends stays
//! held by the open's background tasks, which stop only at a close: the note index's task holds
//! the vault, its databases and the tier's watcher for the rest of the process. Hundreds of them
//! pushed the test process past macOS's `OPEN_MAX` descriptors, and every child spawned after
//! that failed with EBADF (#7554).

#[allow(unused_imports)]
use crate::vault_env;

use std::sync::Arc;

use memry_desktop::notes::index::NoteIndex;

#[test]
fn an_env_dropped_with_its_vault_open_frees_the_vault() {
    let mut e = vault_env::env(|_| None);
    let index = NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {});
    index.register(&e.session);
    e.open();
    e.facts_until(vault_env::indexed);
    let vault = Arc::downgrade(&e.core.take().expect("opened"));

    drop(e);

    assert!(vault.upgrade().is_none(), "the vault outlived its test");
}
