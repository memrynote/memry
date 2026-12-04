import Foundation
import MemryCore

// Lens step 04 (#5977). Production adapters bridging `LensSavePipeline` seams
// to Memry's canonical writers (`EditorSession`, `NoteAttachmentComposer`,
// `NotesWriting`, `BlockEditing`, `VaultFilling`, `JournalStore`, `InboxStore`).

extension LensSavePipeline {
    static func live(_ deps: LensLiveDependencies) -> LensSavePipeline {
        let liveEditor = deps.session.flatMap { session in
            deps.composer.map { LensLiveEditorAdapter(session: session, composer: $0) }
        }
        return LensSavePipeline(
            currentEditor: liveEditor,
            notes: LensVaultNoteWriter(writer: deps.writer, editor: deps.editor, filler: deps.filler),
            journal: LensJournalStoreAdapter(store: deps.journalStore, filler: deps.filler),
            inbox: LensInboxStoreAdapter(store: deps.inboxStore),
            notifyJournalWrite: deps.notifyJournalWrite,
            sync: { deps.requestSync?() },
            reindex: { deps.searchIndex?.schedule() }
        )
    }
}

@MainActor
final class LensLiveEditorAdapter: LensNoteAttaching {
    private let session: EditorSession
    private let composer: NoteAttachmentComposer

    init(session: EditorSession, composer: NoteAttachmentComposer) {
        self.session = session
        self.composer = composer
    }

    var noteId: String { composer.noteId }

    func upload(_ payload: AttachmentPayload) async -> Result<LensUploadedAttachment, UserFacingError> {
        let filename = AttachmentFilename.unique(payload.filename)
        return await composer.send(filename: filename, mimeType: payload.mimeType, bytes: payload.bytes).map { id in
            let block = AttachmentBlock.make(
                noteId: composer.noteId, filename: filename, name: payload.filename,
                mimeType: payload.mimeType, size: payload.bytes.count
            )
            return LensUploadedAttachment(attachmentId: id, block: block)
        }
    }

    func detach(attachmentId: String) async { _ = await composer.detach(attachmentId: attachmentId) }

    func insertAttachment(_ block: AttachmentBlock, after blockId: String?) async -> Result<String, UserFacingError> {
        guard let newId = await session.insertAttachment(block, after: blockId) else {
            return .failure(Self.editorFailure(from: session))
        }
        return .success(newId)
    }

    func insertParagraph(_ text: String, after blockId: String?) async -> Result<String, UserFacingError> {
        let after = blockId ?? session.field?.blockId
        if let field = session.field { session.commit(field) }
        return await withCheckedContinuation { done in
            session.enqueue { [weak session] in
                guard let session, let model = session.model else {
                    return done.resume(returning: .failure(ErrorMapping.lensEditorInsertFailed))
                }
                guard let newId = await model.insert("paragraph", after: after, text: text) else {
                    return done.resume(returning: .failure(Self.editorFailure(from: session)))
                }
                session.history.record(
                    EditorUndoStep.insert(blockId: newId, after: after, kind: "paragraph", text: text)
                )
                await session.didChange()
                done.resume(returning: .success(newId))
            }
        }
    }

    private static func editorFailure(from session: EditorSession) -> UserFacingError {
        if case let .failed(error) = session.model?.status { return error }
        return ErrorMapping.lensEditorInsertFailed
    }
}

struct LensVaultNoteWriter: LensNoteWriting {
    private let writer: (any NotesWriting)?
    private let editor: (any BlockEditing)?
    private let filler: (any VaultFilling)?

    init(writer: (any NotesWriting)?, editor: (any BlockEditing)?, filler: (any VaultFilling)?) {
        self.writer = writer
        self.editor = editor
        self.filler = filler
    }

    func createNote(title: String, folderPath: String?) async throws -> String {
        guard let writer else { throw SyncError.Locked }
        return try await writer.create(title: title, folderPath: folderPath)
    }

    func deleteNote(id: String) async throws { try await writer?.delete(id: id) }

    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        guard let filler else { throw SyncError.Locked }
        return try await filler.uploadAttachment(noteId: noteId, filename: filename, mimeType: mimeType, bytes: bytes)
    }

    func detachAttachment(noteId: String, attachmentId: String) async throws {
        try await filler?.detachAttachment(noteId: noteId, attachmentId: attachmentId)
    }

    func editBlock(noteId: String, _ edit: BlockEdit) async throws -> Bool {
        guard let editor else { throw SyncError.Locked }
        return try await editor.edit(noteId: noteId, edit)
    }
}

struct LensJournalStoreAdapter: LensJournalWriting {
    private let store: JournalStore?
    private let filler: (any VaultFilling)?

    init(store: JournalStore?, filler: (any VaultFilling)?) {
        self.store = store
        self.filler = filler
    }

    func entryId(date: String) async throws -> String? {
        guard let store else { throw SyncError.Locked }
        return try await store.attempt { try $0.entryId(date: date) }
    }

    func editDay(date: String, edit: BlockEdit) async throws -> JournalEditResult {
        guard let store else { throw SyncError.Locked }
        return try await store.attempt { try $0.editDay(date: date, edit: edit) }
    }

    func deleteDay(date: String) async throws {
        guard let store else { throw SyncError.Locked }
        _ = try await store.attempt { try $0.deleteDay(date: date) }
    }

    func uploadAttachment(noteId: String, filename: String, mimeType: String, bytes: Data) async throws -> String {
        guard let filler else { throw SyncError.Locked }
        return try await filler.uploadAttachment(noteId: noteId, filename: filename, mimeType: mimeType, bytes: bytes)
    }

    func detachAttachment(noteId: String, attachmentId: String) async throws {
        try await filler?.detachAttachment(noteId: noteId, attachmentId: attachmentId)
    }

    func finishWrite(date: String) async {
        guard let store else { return }
        await store.loadDay(date)
        await store.refresh()
    }
}

@MainActor
final class LensInboxStoreAdapter: LensInboxCapturing {
    private let store: InboxStore?
    init(store: InboxStore?) { self.store = store }

    func captureFile(
        data: Data, filename: String, mimeType: String, source: String
    ) async -> Result<String, UserFacingError> {
        guard let store else { return .failure(ErrorMapping.locked) }
        store.clearFailure()
        switch await store.captureFile(data: data, filename: filename, mimeType: mimeType, source: source) {
        case let .captured(id): return .success(id)
        case let .duplicate(item): return .success(item.id)
        case .failed: return .failure(store.failure ?? ErrorMapping.lensInboxCaptureFailed)
        }
    }

    func captureText(_ text: String, force: Bool, source: String) async -> Result<String, UserFacingError> {
        guard let store else { return .failure(ErrorMapping.locked) }
        store.clearFailure()
        switch await store.capture(text, force: force, source: source) {
        case let .captured(id): return .success(id)
        case let .duplicate(item): return .success(item.id)
        case .failed: return .failure(store.failure ?? ErrorMapping.lensInboxCaptureFailed)
        }
    }

    func setContent(itemId: String, content: String) async -> Result<Void, UserFacingError> {
        guard let store else { return .failure(ErrorMapping.locked) }
        store.clearFailure()
        let updated = await store.write { try $0.setContent(id: itemId, content: content.isEmpty ? nil : content) }
        guard updated != nil else { return .failure(store.failure ?? ErrorMapping.lensInboxCaptureFailed) }
        return .success(())
    }

    func deleteItem(id: String) async {
        guard let store else { return }
        if let item = store.item(id) {
            await store.deletePermanently(item)
            return
        }
        if let fetched = await store.fetch(id) {
            await store.deletePermanently(fetched)
            return
        }
        guard await store.writeRemoving([id], { try $0.deletePermanently(id: id) }) != nil else { return }
        if let directory = store.vaultDirectory?.appendingPathComponent("attachments/inbox/\(id)", isDirectory: true) {
            try? FileManager.default.removeItem(at: directory)
        }
    }
}
