//! The root folder follows an in-app folder rename (`followFolderRenameInReadwise`,
//! `readwise/settings.ts:188-198`), so the next run writes into the renamed folder.
//!
//! | Test                                                               | Electron                     |
//! | ------------------------------------------------------------------ | ---------------------------- |
//! | a run after the root is renamed writes there and makes no old root | `renameFolderCommand`, D3    |

use super::*;

#[test]
fn a_run_after_the_root_is_renamed_writes_there_and_makes_no_old_root() {
    let v = vault(&[], two_highlights());
    assert_eq!(v.run().counts.added, 1);
    let open = &v.library.open;
    v.library
        .notes
        .rename_folder(open, "Readwise", "Highlights", |_| {})
        .unwrap();

    let later = "2026-10-22T18:10:00.000Z";
    let mut books = v.books.lock().unwrap();
    books[0]["highlights"]
        .as_array_mut()
        .unwrap()
        .push(highlight(13, "Third idea", later));
    books.push(book(2, vec![highlight(21, "Other idea", later)]));
    drop(books);
    let second = v.run();

    assert_eq!((second.counts.added, changed(&second.counts)), (1, 2));
    for id in [1, 2] {
        let note = v.note(id);
        assert!(note.path.starts_with("Highlights/"), "{}", note.path);
    }
    assert!(v.note(1).content.contains("Third idea"));
    assert!(!v.e.vault.join("Readwise").exists());
    assert_eq!(v.markdown_files(), 2);
}
