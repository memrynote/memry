import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// Lens step 04 (#5977). Verifies the 4-mode x 5-destination save matrix,
// partial-failure rollback, validation refusals, disabled-module visibility,
// note-picker filtering, and real-vault journal-by-date addressing.

private struct UploadedCall: Equatable, Sendable {
    let noteId, filename, mimeType: String
    let byteCount: Int
}

private struct RecordedBlock: Equatable, Sendable {
    let kind, detail: String
    let after: String?
}

private struct CreatedNote: Equatable, Sendable {
    let id, title: String
    let folder: String?
}

private struct InboxFileCall: Equatable, Sendable {
    let filename, mimeType, source: String
    let byteCount: Int
}

private struct InboxTextCall: Equatable, Sendable {
    let text, source: String
    let force: Bool
}

@MainActor
private final class FakeLiveEditor: LensNoteAttaching {
    let noteId: String
    var uploads: [UploadedCall] = []
    var detached: [String] = []
    var inserted: [RecordedBlock] = []
    var failUploadAt: Int?
    var failInsertAt: Int?

    init(noteId: String) { self.noteId = noteId }

    func upload(_ payload: AttachmentPayload) async -> Result<LensUploadedAttachment, UserFacingError> {
        let index = uploads.count
        if failUploadAt == index { return .failure(ErrorMapping.locked) }
        uploads.append(UploadedCall(
            noteId: noteId, filename: payload.filename, mimeType: payload.mimeType, byteCount: payload.bytes.count
        ))
        let block = AttachmentBlock.make(
            noteId: noteId, filename: payload.filename, mimeType: payload.mimeType, size: payload.bytes.count
        )
        return .success(LensUploadedAttachment(attachmentId: "live-att-\(index + 1)", block: block))
    }

    func detach(attachmentId: String) async { detached.append(attachmentId) }

    func insertAttachment(_ block: AttachmentBlock, after blockId: String?) async -> Result<String, UserFacingError> {
        let index = inserted.count
        if failInsertAt == index { return .failure(ErrorMapping.lensEditorInsertFailed) }
        let url = block.props.first { $0.name == "url" }?.value ?? ""
        inserted.append(RecordedBlock(kind: block.kind, detail: url, after: blockId))
        return .success("live-blk-\(index + 1)")
    }

    func insertParagraph(_ text: String, after blockId: String?) async -> Result<String, UserFacingError> {
        inserted.append(RecordedBlock(kind: "paragraph", detail: text, after: blockId))
        return .success("live-blk-\(inserted.count)")
    }
}

private final class FakeNoteWriter: LensNoteWriting, @unchecked Sendable {
    struct State {
        var created: [CreatedNote] = []
        var deleted: [String] = []
        var uploads: [UploadedCall] = []
        var detached: [String] = []
        var edits: [(noteId: String, edit: BlockEdit)] = []
        var failUploadAt, failEditAt: Int?
    }

    let state = Mutex(State())

    func createNote(title: String, folderPath: String?) async throws -> String {
        state.withLock { box in
            let id = "new-note-\(box.created.count + 1)"
            box.created.append(CreatedNote(id: id, title: title, folder: folderPath))
            return id
        }
    }

    func deleteNote(id: String) async throws { state.withLock { $0.deleted.append(id) } }

    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        try state.withLock { box in
            if box.failUploadAt == box.uploads.count { throw SyncError.Locked }
            box.uploads.append(UploadedCall(
                noteId: noteId, filename: filename, mimeType: mimeType, byteCount: bytes.count
            ))
            return "note-att-\(box.uploads.count)"
        }
    }

    func detachAttachment(noteId: String, attachmentId: String) async throws {
        state.withLock { $0.detached.append(attachmentId) }
    }

    func editBlock(noteId: String, _ edit: BlockEdit) async throws -> Bool {
        try state.withLock { box in
            if box.failEditAt == box.edits.count { throw SyncError.Locked }
            box.edits.append((noteId, edit))
            return true
        }
    }
}

private final class FakeJournalWriter: LensJournalWriting, @unchecked Sendable {
    struct State {
        var existingId: String?
        var edits: [(date: String, edit: BlockEdit)] = []
        var deletedDates: [String] = []
        var uploads: [UploadedCall] = []
        var detached: [String] = []
        var finishedDates: [String] = []
        var failUploadAt: Int?
    }

    let state: Mutex<State>
    init(existingId: String? = "legacy-desktop-day-42") { state = Mutex(State(existingId: existingId)) }
    func entryId(date: String) async throws -> String? { state.withLock { $0.existingId } }

    func editDay(date: String, edit: BlockEdit) async throws -> JournalEditResult {
        state.withLock { box in
            let created = box.existingId == nil
            let dayId = box.existingId ?? "core-day-new"
            box.existingId = dayId
            box.edits.append((date, edit))
            return JournalEditResult(id: dayId, created: created, revived: false, changed: true)
        }
    }

    func deleteDay(date: String) async throws { state.withLock { $0.deletedDates.append(date) } }

    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        try state.withLock { box in
            if box.failUploadAt == box.uploads.count { throw SyncError.Locked }
            box.uploads.append(UploadedCall(
                noteId: noteId, filename: filename, mimeType: mimeType, byteCount: bytes.count
            ))
            return "jrnl-att-\(box.uploads.count)"
        }
    }

    func detachAttachment(noteId: String, attachmentId: String) async throws {
        state.withLock { $0.detached.append(attachmentId) }
    }

    func finishWrite(date: String) async { state.withLock { $0.finishedDates.append(date) } }
}

@MainActor
private final class FakeInboxCapturer: LensInboxCapturing {
    var files: [InboxFileCall] = []
    var texts: [InboxTextCall] = []
    var contents: [(itemId: String, content: String)] = []

    func captureFile(
        data: Data, filename: String, mimeType: String, source: String
    ) async -> Result<String, UserFacingError> {
        files.append(InboxFileCall(filename: filename, mimeType: mimeType, source: source, byteCount: data.count))
        return .success("inbox-file-\(files.count)")
    }

    func captureText(_ text: String, force: Bool, source: String) async -> Result<String, UserFacingError> {
        texts.append(InboxTextCall(text: text, source: source, force: force))
        return .success("inbox-text-\(texts.count)")
    }

    func setContent(itemId: String, content: String) async -> Result<Void, UserFacingError> {
        contents.append((itemId, content))
        return .success(())
    }
}

private final class RecordingFiller: VaultFilling, @unchecked Sendable {
    let uploads = Mutex<[UploadedCall]>([])
    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        uploads.withLock { box in
            box.append(UploadedCall(noteId: noteId, filename: filename, mimeType: mimeType, byteCount: bytes.count))
            return "real-att-\(box.count)"
        }
    }
}

@MainActor
private final class LensHarness {
    let live: FakeLiveEditor?
    let notes = FakeNoteWriter()
    let journal: FakeJournalWriter
    let inbox = FakeInboxCapturer()
    var defaultFolder: String? = "Scans"
    var journalNotifies = 0, syncs = 0, reindexes = 0

    init(liveNoteId: String? = "cur-1", journalDayId: String? = "legacy-desktop-day-42") {
        live = liveNoteId.map(FakeLiveEditor.init)
        journal = FakeJournalWriter(existingId: journalDayId)
    }

    var pipeline: LensSavePipeline {
        LensSavePipeline(
            currentEditor: live, notes: notes, journal: journal, inbox: inbox,
            defaultNewNotesFolder: { [weak self] in self?.defaultFolder },
            notifyJournalWrite: { [weak self] in self?.journalNotifies += 1 },
            sync: { [weak self] in self?.syncs += 1 }, reindex: { [weak self] in self?.reindexes += 1 }
        )
    }

    static func payload(for mode: LensOutputMode) -> LensPreparedPayload {
        let pdf = AttachmentPayload(filename: "scan.pdf", mimeType: "application/pdf", bytes: Data([1, 2, 3, 4]))
        let imgs = [
            AttachmentPayload(filename: "p1.jpg", mimeType: "image/jpeg", bytes: Data([5, 6])),
            AttachmentPayload(filename: "p2.jpg", mimeType: "image/jpeg", bytes: Data([7, 8, 9]))
        ]
        return switch mode {
        case .searchablePDF: LensPreparedPayload(mode: mode, attachments: [pdf], paragraphs: [], suggestedTitle: "Doc")
        case .images: LensPreparedPayload(mode: mode, attachments: imgs, paragraphs: [], suggestedTitle: "Pages")
        case .ocrText:
            LensPreparedPayload(mode: mode, attachments: [], paragraphs: ["First", "Second"], suggestedTitle: "OCR")
        case .documentAndText:
            LensPreparedPayload(mode: mode, attachments: [pdf], paragraphs: ["First", "Second"], suggestedTitle: "Doc")
        }
    }

    static func destination(for kind: LensDestination.Kind) -> LensDestination {
        switch kind {
        case .currentNote: .currentNote(id: "cur-1", title: "Current")
        case .existingNote: .existingNote(id: "ext-9", title: "Existing")
        case .newNote: .newNote(title: "Invoice", folderPath: "Finance")
        case .journal: .journal(date: "2099-06-15")
        case .inbox: .inbox
        }
    }
}

private func blockKindsAndOrder(_ edits: [BlockEdit]) -> [RecordedBlock] {
    edits.compactMap { edit in
        switch edit {
        case let .insertBlock(kind, afterBlockId, text, _): RecordedBlock(kind: kind, detail: text, after: afterBlockId)
        case let .insertParagraph(afterBlockId, text, _):
            RecordedBlock(kind: "paragraph", detail: text, after: afterBlockId)
        default: nil
        }
    }
}

@MainActor
@Suite("Lens save pipeline", .serialized)
struct LensSavePipelineTests {
    nonisolated static let allCells: [(LensOutputMode, LensDestination.Kind)] = LensOutputMode.allCases
        .flatMap { mode in LensDestination.Kind.allCases.map { (mode, $0) } }

    @Test("4 output modes x 5 destinations upload, order blocks, sync, and route receipts", arguments: allCells)
    func matrixCell(mode: LensOutputMode, kind: LensDestination.Kind) async throws {
        let harness = LensHarness()
        let payload = LensHarness.payload(for: mode)
        let receipt = try await harness.pipeline.save(payload, to: LensHarness.destination(for: kind)).get()
        let attCount = mode.includesAttachments ? payload.attachments.count : 0
        let paraCount = mode.includesText ? payload.nonEmptyParagraphs.count : 0
        let attKind = mode == .images ? "image" : "file"
        let expectedTexts = mode.includesText ? ["First", "Second"] : []

        #expect(harness.syncs == 1 && harness.reindexes == 1 && receipt.attachmentIds.count == attCount)
        switch kind {
        case .currentNote:
            let live = try #require(harness.live)
            #expect(live.uploads.count == attCount && live.inserted.count == attCount + paraCount)
            #expect(live.inserted.prefix(attCount).allSatisfy { $0.kind == attKind })
            #expect(live.inserted.dropFirst(attCount).map(\.detail) == expectedTexts)
            #expect(live.inserted.dropFirst().allSatisfy { $0.after != nil })
            #expect(receipt.captureReceipt == CaptureReceipt(kind: .note, id: "cur-1", message: receipt.message))
        case .existingNote, .newNote:
            let state = harness.notes.state.withLock { $0 }
            let targetId = kind == .newNote ? "new-note-1" : "ext-9"
            if kind == .newNote {
                #expect(state.created.first == CreatedNote(id: "new-note-1", title: "Invoice", folder: "Finance"))
            }
            #expect(state.uploads.count == attCount && state.uploads.allSatisfy { $0.noteId == targetId })
            let blocks = blockKindsAndOrder(state.edits.map(\.edit))
            #expect(blocks.count == attCount + paraCount)
            #expect(blocks.prefix(attCount).allSatisfy { $0.kind == attKind })
            #expect(blocks.dropFirst(attCount).map(\.detail) == expectedTexts)
            #expect(blocks.dropFirst().allSatisfy { $0.after != nil })
            #expect(receipt.captureReceipt == CaptureReceipt(kind: .note, id: targetId, message: receipt.message))
        case .journal:
            let state = harness.journal.state.withLock { $0 }
            let dayMatches = state.uploads.allSatisfy { $0.noteId == "legacy-desktop-day-42" }
            #expect(state.uploads.count == attCount && dayMatches)
            #expect(state.edits.allSatisfy { $0.date == "2099-06-15" })
            let blocks = blockKindsAndOrder(state.edits.map(\.edit))
            #expect(blocks.count == attCount + paraCount && blocks.prefix(attCount).allSatisfy { $0.kind == attKind })
            #expect(state.finishedDates == ["2099-06-15"] && harness.journalNotifies == 1)
            let expectedReceipt = CaptureReceipt(kind: .journal, id: "2099-06-15", message: receipt.message)
            #expect(receipt.captureReceipt == expectedReceipt)
        case .inbox:
            #expect(harness.inbox.files.count == attCount && harness.inbox.files.allSatisfy { $0.source == "lens" })
            #expect(harness.inbox.texts.count == (mode == .ocrText ? 1 : 0))
            if mode == .ocrText {
                #expect(harness.inbox.texts[0] == InboxTextCall(text: "First\n\nSecond", source: "lens", force: true))
            }
            if mode == .documentAndText { #expect(harness.inbox.contents.first?.content == "First\n\nSecond") }
            if mode == .images { #expect(receipt.message == "Added 2 items to Inbox") }
            #expect(receipt.captureReceipt.kind == .inbox && receipt.captureReceipt.id == receipt.targetId)
        }
    }

    @Test("currentNote falls back to note-id append when no matching live editor is bound")
    func currentNoteFallbackWithoutLiveEditor() async throws {
        let harness = LensHarness(liveNoteId: "other-note")
        let receipt = try await harness.pipeline.save(
            LensHarness.payload(for: .searchablePDF), to: .currentNote(id: "cur-1", title: "Current")
        ).get()
        let state = harness.notes.state.withLock { $0 }
        #expect(state.uploads.count == 1 && state.uploads[0].noteId == "cur-1")
        #expect(harness.live?.uploads.isEmpty == true && receipt.targetId == "cur-1")
    }

    @Test("newNote resolves blank title, default folder, and explicit vault-root folder")
    func newNoteTitleAndFolderResolution() async throws {
        let harness = LensHarness()
        let blank = LensPreparedPayload(mode: .ocrText, attachments: [], paragraphs: ["Hi"], suggestedTitle: "  ")
        _ = try await harness.pipeline.save(blank, to: .newNote(title: "  ", folderPath: nil)).get()
        _ = try await harness.pipeline.save(blank, to: .newNote(title: "Root", folderPath: "")).get()
        let created = harness.notes.state.withLock(\.created)
        #expect(created[0].title == "Untitled Scan" && created[0].folder == "Scans")
        #expect(created[1].title == "Root" && created[1].folder == nil)
    }

    @Test("upload refusal detaches earlier uploads, removes fresh targets, and inserts zero blocks")
    func uploadFailureRollsBackAcrossDestinations() async {
        let images = LensHarness.payload(for: .images)
        let liveHarness = LensHarness()
        liveHarness.live?.failUploadAt = 1
        let liveRes = await liveHarness.pipeline.save(images, to: .currentNote(id: "cur-1", title: "C"))
        guard case let .failure(liveErr) = liveRes else { Issue.record("expected live failure"); return }
        #expect(liveErr.code == ErrorMapping.locked.code && liveHarness.live?.detached == ["live-att-1"])
        #expect(liveHarness.live?.inserted.isEmpty == true && liveHarness.syncs == 0 && liveHarness.reindexes == 0)

        let newHarness = LensHarness()
        newHarness.notes.state.withLock { $0.failUploadAt = 1 }
        let newRes = await newHarness.pipeline.save(images, to: .newNote(title: "T", folderPath: nil))
        guard case .failure = newRes else { Issue.record("expected new-note failure"); return }
        let noteState = newHarness.notes.state.withLock { $0 }
        #expect(noteState.detached == ["note-att-1"] && noteState.deleted == ["new-note-1"])
        #expect(noteState.edits.isEmpty && newHarness.syncs == 0 && newHarness.reindexes == 0)

        let jrnlHarness = LensHarness(journalDayId: nil)
        jrnlHarness.journal.state.withLock { $0.failUploadAt = 1 }
        let jrnlRes = await jrnlHarness.pipeline.save(images, to: .journal(date: "2099-06-16"))
        guard case .failure = jrnlRes else { Issue.record("expected journal failure"); return }
        let jState = jrnlHarness.journal.state.withLock { $0 }
        #expect(jState.detached == ["jrnl-att-1"] && jState.deletedDates == ["2099-06-16"])
        #expect(jState.finishedDates.isEmpty && jrnlHarness.journalNotifies == 0 && jrnlHarness.syncs == 0)
    }

    @Test("mid-batch block insert failure detaches only uninserted uploads")
    func midBatchInsertFailurePreservesInsertedAttachment() async {
        let images = LensHarness.payload(for: .images)
        let liveHarness = LensHarness()
        liveHarness.live?.failInsertAt = 1
        let liveRes = await liveHarness.pipeline.save(images, to: .currentNote(id: "cur-1", title: "C"))
        guard case .failure = liveRes else { Issue.record("expected live insert failure"); return }
        #expect(liveHarness.live?.detached == ["live-att-2"] && liveHarness.syncs == 0)

        let noteHarness = LensHarness()
        // Image 1 uses 1 insertBlock + 3 setProps (indices 0..3); index 4 is image 2's insertBlock.
        noteHarness.notes.state.withLock { $0.failEditAt = 4 }
        let noteRes = await noteHarness.pipeline.save(images, to: .existingNote(id: "ext-9", title: "E"))
        guard case .failure = noteRes else { Issue.record("expected note edit failure"); return }
        #expect(noteHarness.notes.state.withLock(\.detached) == ["note-att-2"] && noteHarness.syncs == 0)
    }

    @Test("validation rejects empty payloads, blank note ids, and invalid journal dates")
    func validationRefusals() async {
        let harness = LensHarness()
        let emptyPdf = LensPreparedPayload(mode: .searchablePDF, attachments: [], paragraphs: [], suggestedTitle: "")
        let emptyOcr = LensPreparedPayload(mode: .ocrText, attachments: [], paragraphs: ["  "], suggestedTitle: "")
        let validOcr = LensHarness.payload(for: .ocrText)

        #expect(await harness.pipeline.save(emptyPdf, to: .inbox) == .failure(ErrorMapping.lensEmptyPayload))
        #expect(await harness.pipeline.save(emptyOcr, to: .inbox) == .failure(ErrorMapping.lensEmptyPayload))
        let blankNote = await harness.pipeline.save(validOcr, to: .existingNote(id: "  ", title: ""))
        #expect(blankNote == .failure(ErrorMapping.lensInvalidDestination))
        let badDate = await harness.pipeline.save(validOcr, to: .journal(date: "2099-02-30"))
        #expect(badDate == .failure(ErrorMapping.lensInvalidDestination))
        #expect(harness.syncs == 0 && harness.reindexes == 0)
    }

    @Test("disabled Inbox/Journal modules hide their chips and note picker filters by title and folder")
    func visibilityAndNoteFilter() {
        let allOn = LensDestination.Kind.available(hasCurrentNote: true, isFeatureOn: { _ in true })
        #expect(allOn == [.currentNote, .newNote, .existingNote, .journal, .inbox])
        let restricted = LensDestination.Kind.available(hasCurrentNote: false, isFeatureOn: { $0 == .journal })
        #expect(restricted == [.newNote, .existingNote, .journal])
        let notesOnly = LensDestination.Kind.available(hasCurrentNote: false, isFeatureOn: { _ in false })
        #expect(notesOnly == [.newNote, .existingNote])

        let tax = NoteSummary(
            id: "1", title: "Tax Receipt", folderPath: "Finance",
            emoji: nil, createdAt: nil, modifiedAt: nil, aliases: []
        )
        let meeting = NoteSummary(
            id: "2", title: "Meeting Notes", folderPath: "Work/Q4",
            emoji: nil, createdAt: nil, modifiedAt: nil, aliases: []
        )
        #expect(LensExistingNoteSheet.filtered([tax, meeting], query: "  ").map(\.id) == ["1", "2"])
        #expect(LensExistingNoteSheet.filtered([tax, meeting], query: "receipt").map(\.id) == ["1"])
        #expect(LensExistingNoteSheet.filtered([tax, meeting], query: "q4").map(\.id) == ["2"])
    }

    @Test("real JournalStore adapter opens a new day by date, writes file + OCR blocks, and removes seed block")
    func realVaultJournalByDateSave() async throws {
        let vault = try JournalTestVault(today: "2099-06-18")
        let filler = RecordingFiller()
        var syncs = 0, reindexes = 0
        let pipeline = LensSavePipeline(
            notes: FakeNoteWriter(), journal: LensJournalStoreAdapter(store: vault.store, filler: filler),
            inbox: FakeInboxCapturer(), sync: { syncs += 1 }, reindex: { reindexes += 1 }
        )
        let receipt = try await pipeline.save(
            LensHarness.payload(for: .documentAndText), to: .journal(date: "2099-06-18")
        ).get()
        let dayId = try #require(try vault.journal.entryId(date: "2099-06-18"))
        #expect(filler.uploads.withLock { $0 }.map(\.noteId) == [dayId])
        let blocks = try #require(try vault.vault.notes().blocks(id: dayId))
        #expect(blocks.map(\.kind) == ["file", "paragraph", "paragraph"])
        #expect(blocks[0].props.first { $0.name == "url" }?.value.hasPrefix("attachments/\(dayId)/") == true)
        #expect(vault.store.cachedDay("2099-06-18")?.id == dayId)
        #expect(receipt.targetId == "2099-06-18" && syncs == 1 && reindexes == 1)
    }
}
