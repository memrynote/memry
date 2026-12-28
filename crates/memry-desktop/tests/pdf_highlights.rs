use std::fs;
use std::sync::Barrier;

use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::pdf_highlights::{
    self, PdfHighlightColorView, PdfHighlightCreateInput, PdfHighlightKindView,
    PdfHighlightRectView, PdfHighlightReferenceView, PdfHighlightSourceKindView,
};
use sha2::{Digest, Sha256};

use crate::{device_key, vault_env};

#[test]
fn overlapping_get_and_resolve_reference_return_the_rebound_pdf() {
    let mut e = vault_env::env(|store| Some(NotesIdentity::new(store)));
    let filename = "paper-note-taking-gestures.pdf";
    let bytes = fs::read(format!("tests/fixtures/sandbox-assets/{filename}")).unwrap();
    fs::write(e.vault.join(filename), &bytes).unwrap();
    e.open();
    e.facts_until(vault_env::indexed);
    let open = e.session.current().unwrap();
    let pdf = open.vault.note_files().by_path(filename).unwrap().unwrap();
    let store = device_key::with_device_key();
    let highlight = pdf_highlights::create(
        &open,
        store.clone(),
        PdfHighlightCreateInput {
            id: None,
            kind: PdfHighlightKindView::Text,
            color: PdfHighlightColorView::Yellow,
            source_kind: PdfHighlightSourceKindView::FileNote,
            source_id: "previous-device-pdf".into(),
            owner_note_id: None,
            source_hash: Some(format!("sha256:{}", hex::encode(Sha256::digest(&bytes)))),
            source_filename: filename.into(),
            page: 1,
            quote: Some("Note taking".into()),
            prefix: None,
            suffix: None,
            rects: vec![PdfHighlightRectView {
                x: 0.1,
                y: 0.2,
                width: 0.5,
                height: 0.04,
            }],
            anchor_state: None,
            comment: None,
        },
    )
    .unwrap();

    let start = Barrier::new(2);
    std::thread::scope(|scope| {
        let get = scope.spawn(|| {
            start.wait();
            pdf_highlights::get(&open, store.clone(), highlight.id.clone())
                .unwrap()
                .unwrap()
        });
        start.wait();
        let reference =
            pdf_highlights::resolve_reference(&open, store.clone(), highlight.id.clone()).unwrap();
        let PdfHighlightReferenceView::Active { highlight, .. } = reference else {
            panic!("expected an active PDF highlight");
        };
        assert_eq!(get.join().unwrap().source_id, pdf.note_id);
        assert_eq!(highlight.source_id, pdf.note_id);
    });
}
