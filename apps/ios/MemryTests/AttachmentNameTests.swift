import Foundation
import MemryCore
import Synchronization
import Testing
@testable import Memry

private final class RecordingEditor: BlockEditing, @unchecked Sendable {
    let edits = Mutex<[BlockEdit]>([])
    func edit(noteId: String, _ edit: BlockEdit) async throws -> Bool {
        edits.withLock { $0.append(edit) }
        return true
    }
    func prop(_ name: String) -> String? {
        edits.withLock { edits in
            edits.lazy.compactMap { edit -> String? in
                if case let .setProp(_, prop, value) = edit, prop == name { return value }
                return nil
            }.first
        }
    }
}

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
        #expect(LensDestination.newNote(title: " Receipt ", folderPath: nil).scanName(at: date) == "Receipt.pdf")
        #expect(LensDestination.newNote(title: "a.PDF", folderPath: nil).scanName(at: date) == "a.PDF")
        let scan = "Scan 1970-01-01 at 00.00.00.pdf"
        #expect(LensDestination.newNote(title: "  ", folderPath: nil).scanName(at: date, timeZone: utc) == scan)
        #expect(LensDestination.existingNote(id: "n", title: "Receipt").scanName(at: date, timeZone: utc) == scan)
        #expect(LensDestination.currentNote(id: "n", title: "Receipt").scanName(at: date, timeZone: utc) == scan)
        #expect(LensDestination.journal(date: "1970-01-01").scanName(at: date, timeZone: utc) == scan)
        #expect(LensDestination.inbox.scanName(at: date, timeZone: utc) == scan)
        let tokyo = TimeZone(identifier: "Asia/Tokyo") ?? .current
        #expect(LensDestination.inbox.scanName(at: date, timeZone: tokyo) == "Scan 1970-01-01 at 09.00.00.pdf")
    }

    @Test func aStoredNameOutsideAsciiIsPercentEncodedInTheUrl() {
        #expect(AttachmentBlock.url(noteId: "n1", filename: "ab12cd-領収書.pdf")
            == "attachments/n1/ab12cd-%E9%A0%98%E5%8F%8E%E6%9B%B8.pdf")
    }

    /// A long CJK title names only the card: the stored file stays
    /// `<prefix>-scan-<stamp>.pdf`, short and ASCII.
    @MainActor
    @Test func aScanTitledInFullKeepsAShortStoredName() async throws {
        let title = String(repeating: "領", count: 100)
        let destination = LensDestination.newNote(title: title, folderPath: nil)
        let payload = destination.scanPayload(Data([1, 2, 3]), at: Date(timeIntervalSince1970: 0))
        let notes = FakeNoteWriter()
        let pipeline = LensSavePipeline(
            notes: notes, journal: FakeJournalWriter(), inbox: FakeInboxCapturer(), sync: {}, reindex: {}
        )
        _ = try await pipeline.save(
            LensPreparedPayload(mode: .searchablePDF, attachments: [payload], paragraphs: [], suggestedTitle: ""),
            to: destination
        ).get()
        let props = notes.state.withLock { $0.edits }.compactMap { _, edit -> (String, String)? in
            if case let .setProp(_, name, value) = edit { return (name, value) }
            return nil
        }
        let url = try #require(props.first { $0.0 == "url" }?.1)
        #expect(url.wholeMatch(of: /attachments\/new-note-1\/[0-9a-z]{6}-scan-\d{8}T\d{6}\.pdf/) != nil)
        #expect(props.first { $0.0 == "name" }?.1 == "\(title).pdf")
    }

    /// The paperclip and drag and drop (`attach`) and Lens into the open note
    /// (`LensLiveEditorAdapter`) store a prefixed file and show its own name.
    @MainActor
    @Test func anAttachedFileShowsItsOwnNameOverItsPrefixedFile() async throws {
        let editor = RecordingEditor()
        let model = NoteEditorViewModel(noteId: "n1", editor: editor)
        model.session.model = model
        let filler = LensRecordingFiller()
        let composer = NoteAttachmentComposer(noteId: "n1", filler: filler)
        let report = AttachmentPayload(filename: "report.pdf", mimeType: "application/pdf", bytes: Data([1]))
        await composer.attach(report, in: model.session, after: nil)
        let stored = try #require(filler.uploads.withLock { $0 }.first?.filename)
        #expect(stored.wholeMatch(of: /[0-9a-z]{6}-report\.pdf/) != nil)
        #expect(editor.prop("url") == "attachments/n1/\(stored)")
        #expect(editor.prop("name") == "report.pdf")

        let scan = LensDestination.currentNote(id: "n1", title: "Receipt")
            .scanPayload(Data([2]), at: Date(timeIntervalSince1970: 0))
        let lens = try await LensLiveEditorAdapter(session: model.session, composer: composer).upload(scan).get()
        let url = try #require(lens.block.props.first { $0.name == "url" }?.value)
        #expect(url.wholeMatch(of: /attachments\/n1\/[0-9a-z]{6}-scan-\d{8}T\d{6}\.pdf/) != nil)
        #expect(lens.block.props.first { $0.name == "name" }?.value == scan.name)
        #expect(scan.name.hasPrefix("Scan "))
    }

    /// The Inbox titles a captured file from its name, and the journal day's
    /// block shows it: both get `Scan <date>`, never `scan-<stamp>`.
    @MainActor
    @Test func aScanToTheInboxOrTheJournalIsNamedScanAndItsTime() async throws {
        let shown = /Scan \d{4}-\d{2}-\d{2} at \d{2}\.\d{2}\.\d{2}\.pdf/
        let date = Date(timeIntervalSince1970: 0)
        let inbox = FakeInboxCapturer()
        let journal = FakeJournalWriter()
        let pipeline = LensSavePipeline(
            notes: FakeNoteWriter(), journal: journal, inbox: inbox, sync: {}, reindex: {}
        )
        for destination in [LensDestination.inbox, .journal(date: "2099-06-18")] {
            _ = try await pipeline.save(LensPreparedPayload(
                mode: .searchablePDF, attachments: [destination.scanPayload(Data([1]), at: date)],
                paragraphs: [], suggestedTitle: ""
            ), to: destination).get()
        }
        let captured = try #require(inbox.files.first?.filename)
        #expect(captured.wholeMatch(of: shown) != nil)
        let name = journal.state.withLock { $0.edits }.lazy.compactMap { _, edit -> String? in
            if case let .setProp(_, prop, value) = edit, prop == "name" { return value }
            return nil
        }.first
        #expect(try #require(name).wholeMatch(of: shown) != nil)
        #expect(journal.state.withLock { $0.uploads }.first?.filename.contains("-scan-") == true)
    }
}
