import Foundation
import MemryCore
import Synchronization
import UIKit

@testable import Memry

// Shared fakes and harness for `LensSavePipelineTests`.

struct LensUploadedCall: Equatable, Sendable {
    let noteId, filename, mimeType: String
    let byteCount: Int
}

struct LensRecordedBlock: Equatable, Sendable {
    let kind, detail: String
    let after: String?
}

struct LensCreatedNote: Equatable, Sendable {
    let id, title: String
    let folder: String?
}

struct LensInboxFileCall: Equatable, Sendable {
    let filename, mimeType, source: String
    let byteCount: Int
}

struct LensInboxTextCall: Equatable, Sendable {
    let text, source: String
    let force: Bool
}

@MainActor
final class FakeLiveEditor: LensNoteAttaching {
    let noteId: String
    var uploads: [LensUploadedCall] = []
    var detached: [String] = []
    var inserted: [LensRecordedBlock] = []
    var failUploadAt: Int?
    var failInsertAt: Int?

    init(noteId: String) { self.noteId = noteId }

    func upload(_ payload: AttachmentPayload) async -> Result<LensUploadedAttachment, UserFacingError> {
        let index = uploads.count
        if failUploadAt == index { return .failure(ErrorMapping.locked) }
        uploads.append(LensUploadedCall(
            noteId: noteId, filename: payload.filename, mimeType: payload.mimeType, byteCount: payload.bytes.count
        ))
        let block = AttachmentBlock.make(
            noteId: noteId, filename: payload.filename, name: payload.filename,
            mimeType: payload.mimeType, size: payload.bytes.count
        )
        return .success(LensUploadedAttachment(attachmentId: "live-att-\(index + 1)", block: block))
    }

    func detach(attachmentId: String) async { detached.append(attachmentId) }

    func insertAttachment(_ block: AttachmentBlock, after blockId: String?) async -> Result<String, UserFacingError> {
        let index = inserted.count
        if failInsertAt == index { return .failure(ErrorMapping.lensEditorInsertFailed) }
        let url = block.props.first { $0.name == "url" }?.value ?? ""
        inserted.append(LensRecordedBlock(kind: block.kind, detail: url, after: blockId))
        return .success("live-blk-\(index + 1)")
    }

    func insertParagraph(_ text: String, after blockId: String?) async -> Result<String, UserFacingError> {
        inserted.append(LensRecordedBlock(kind: "paragraph", detail: text, after: blockId))
        return .success("live-blk-\(inserted.count)")
    }
}

final class FakeNoteWriter: LensNoteWriting, @unchecked Sendable {
    struct State {
        var created: [LensCreatedNote] = []
        var deleted: [String] = []
        var uploads: [LensUploadedCall] = []
        var detached: [String] = []
        var edits: [(noteId: String, edit: BlockEdit)] = []
        var failUploadAt, failEditAt: Int?
        var editAttempts = 0
    }

    let state = Mutex(State())

    func createNote(title: String, folderPath: String?) async throws -> String {
        state.withLock { box in
            let id = "new-note-\(box.created.count + 1)"
            box.created.append(LensCreatedNote(id: id, title: title, folder: folderPath))
            return id
        }
    }

    func deleteNote(id: String) async throws { state.withLock { $0.deleted.append(id) } }

    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        try state.withLock { box in
            if box.failUploadAt == box.uploads.count { throw SyncError.Locked }
            box.uploads.append(LensUploadedCall(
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
            let attempt = box.editAttempts
            box.editAttempts += 1
            if box.failEditAt == attempt { throw SyncError.Locked }
            box.edits.append((noteId, edit))
            return true
        }
    }
}

final class FakeJournalWriter: LensJournalWriting, @unchecked Sendable {
    struct State {
        var existingId: String?
        var concurrentlyCreatedId: String?
        var edits: [(date: String, edit: BlockEdit)] = []
        var deletedDates: [String] = []
        var uploads: [LensUploadedCall] = []
        var detached: [String] = []
        var finishedDates: [String] = []
        var failUploadAt, failEditAt: Int?
        var editAttempts = 0
    }

    let state: Mutex<State>
    init(existingId: String? = "legacy-desktop-day-42") { state = Mutex(State(existingId: existingId)) }
    func entryId(date: String) async throws -> String? { state.withLock { $0.existingId } }

    func editDay(date: String, edit: BlockEdit) async throws -> JournalEditResult {
        try state.withLock { box in
            let attempt = box.editAttempts
            box.editAttempts += 1
            if box.failEditAt == attempt { throw SyncError.Locked }
            let created: Bool
            let dayId: String
            if let existing = box.existingId {
                created = false
                dayId = existing
            } else if let concurrent = box.concurrentlyCreatedId {
                created = false
                dayId = concurrent
                box.existingId = concurrent
            } else {
                created = true
                dayId = "core-day-new"
                box.existingId = dayId
            }
            box.edits.append((date, edit))
            return JournalEditResult(id: dayId, created: created, revived: false, changed: true)
        }
    }

    func deleteDay(date: String) async throws { state.withLock { $0.deletedDates.append(date) } }

    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        try state.withLock { box in
            if box.failUploadAt == box.uploads.count { throw SyncError.Locked }
            box.uploads.append(LensUploadedCall(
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
final class FakeInboxCapturer: LensInboxCapturing {
    var files: [LensInboxFileCall] = []
    var texts: [LensInboxTextCall] = []
    var contents: [(itemId: String, content: String)] = []
    var deletedIds: [String] = []
    var failFileAt: Int?
    var failSetContent = false

    func captureFile(
        data: Data, filename: String, mimeType: String, source: String
    ) async -> Result<String, UserFacingError> {
        if failFileAt == files.count { return .failure(ErrorMapping.lensInboxCaptureFailed) }
        files.append(LensInboxFileCall(filename: filename, mimeType: mimeType, source: source, byteCount: data.count))
        return .success("inbox-file-\(files.count)")
    }

    func captureText(_ text: String, force: Bool, source: String) async -> Result<String, UserFacingError> {
        texts.append(LensInboxTextCall(text: text, source: source, force: force))
        return .success("inbox-text-\(texts.count)")
    }

    func setContent(itemId: String, content: String) async -> Result<Void, UserFacingError> {
        if failSetContent { return .failure(ErrorMapping.lensInboxCaptureFailed) }
        contents.append((itemId, content))
        return .success(())
    }

    func deleteItem(id: String) async { deletedIds.append(id) }
}

final class LensRecordingFiller: VaultFilling, @unchecked Sendable {
    let uploads = Mutex<[LensUploadedCall]>([])
    func isFirstSyncComplete() async throws -> Bool { true }
    func firstSync(
        progress: @escaping @MainActor @Sendable (SyncProgress) -> Void
    ) async throws -> FirstSyncSummary { .none }
    func pullNoteBody(noteId: String) async throws -> BodyFetchSummary {
        BodyFetchSummary(updates: 0, baselines: 0, stopped: false)
    }
    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        uploads.withLock { box in
            box.append(LensUploadedCall(noteId: noteId, filename: filename, mimeType: mimeType, byteCount: bytes.count))
            return "real-att-\(box.count)"
        }
    }
}

@MainActor
final class LensHarness {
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

func lensBlockKindsAndOrder(_ edits: [BlockEdit]) -> [LensRecordedBlock] {
    edits.compactMap { edit in
        switch edit {
        case let .insertBlock(kind, afterBlockId, text, _):
            LensRecordedBlock(kind: kind, detail: text, after: afterBlockId)
        case let .insertParagraph(afterBlockId, text, _):
            LensRecordedBlock(kind: "paragraph", detail: text, after: afterBlockId)
        default: nil
        }
    }
}

func lensFirstInsertedBlockId(_ edits: [BlockEdit]) -> String? {
    for edit in edits {
        switch edit {
        case let .insertBlock(_, _, _, newBlockId): return newBlockId
        case let .insertParagraph(_, _, newBlockId): return newBlockId
        default: continue
        }
    }
    return nil
}

@MainActor
func lensFindTextField(in view: UIView) -> UITextField? {
    if let field = view as? UITextField { return field }
    for subview in view.subviews {
        if let found = lensFindTextField(in: subview) { return found }
    }
    return nil
}
