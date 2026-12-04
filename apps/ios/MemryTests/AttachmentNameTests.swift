import Foundation
import Testing
@testable import Memry

/// #6669: a block shows the name before `AttachmentFilename.unique`, and a
/// Lens scan is named for its new note or its time.
struct AttachmentNameTests {
    /// The card's name keeps spaces and any script but nothing that ends the
    /// body's file marker or an image's alt text early; an empty one reads as
    /// the stored file without its prefix.
    @Test func theShownNameKeepsTheOriginalButNothingThatBreaksAMarker() {
        let shown = { (name: String) in
            AttachmentBlock.make(
                noteId: "n1", filename: "ab12cd-x.pdf", name: name, mimeType: "application/pdf", size: 1
            ).props.first { $0.name == "name" }?.value
        }
        #expect(shown("Fiş  2026 — ödeme.pdf") == "Fiş 2026 — ödeme.pdf")
        #expect(shown("a}{b [c] <d>\\e\u{7}.pdf") == "ab c de.pdf")
        #expect(shown("{}") == "x.pdf")
        #expect(shown(".env") == "x.pdf")
    }

    @Test func aScanIsNamedForItsNewNoteOrItsTime() {
        let date = Date(timeIntervalSince1970: 0)
        let utc = TimeZone(identifier: "UTC") ?? .current
        #expect(LensDestination.newNote(title: " Receipt ", folderPath: nil).scanFilename(at: date) == "Receipt.pdf")
        #expect(LensDestination.newNote(title: "a.PDF", folderPath: nil).scanFilename(at: date) == "a.PDF")
        let scan = "Scan 1970-01-01 at 00.00.00.pdf"
        #expect(LensDestination.newNote(title: "  ", folderPath: nil).scanFilename(at: date, timeZone: utc) == scan)
        #expect(LensDestination.existingNote(id: "n", title: "Receipt").scanFilename(at: date, timeZone: utc) == scan)
        #expect(LensDestination.currentNote(id: "n", title: "Receipt").scanFilename(at: date, timeZone: utc) == scan)
        #expect(LensDestination.journal(date: "1970-01-01").scanFilename(at: date, timeZone: utc) == scan)
        #expect(LensDestination.inbox.scanFilename(at: date, timeZone: utc) == scan)
        let tokyo = TimeZone(identifier: "Asia/Tokyo") ?? .current
        #expect(LensDestination.inbox.scanFilename(at: date, timeZone: tokyo) == "Scan 1970-01-01 at 09.00.00.pdf")
    }
}
