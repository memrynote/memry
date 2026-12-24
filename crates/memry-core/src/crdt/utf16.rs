use yrs::updates::decoder::Decode as _;
use yrs::{Doc, OffsetKind, Options, ReadTxn, StateVector, Transact, Update};

/// A detached copy that counts text in UTF-16 code units, the unit of a Yjs
/// item's clock and of every JavaScript index. Only [`detach`] makes one, so
/// code that resolves a `StickyIndex` takes this type and can never be handed
/// a registry document, which counts bytes ([`crate::crdt::registry::OFFSET_KIND`]):
/// `StickyIndex::get_offset` mixes the two kinds on a non-ASCII run.
pub struct Utf16Copy(Doc);

impl std::ops::Deref for Utf16Copy {
    type Target = Doc;

    fn deref(&self) -> &Doc {
        &self.0
    }
}

/// `new Y.Doc()` plus `Y.applyUpdate(snapshot, Y.encodeStateAsUpdate(doc))`: a
/// detached copy a serialization may read and mutate without touching the live
/// document. It has no replica-local undo history.
pub fn detach<T: ReadTxn>(txn: &T) -> Option<Utf16Copy> {
    let snapshot = Doc::with_options(Options {
        offset_kind: OffsetKind::Utf16,
        ..Options::default()
    });
    let update = Update::decode_v1(&txn.encode_state_as_update_v1(&StateVector::default())).ok()?;
    snapshot.transact_mut().apply_update(update).ok()?;
    Some(Utf16Copy(snapshot))
}
