import Foundation
import MemryCore

// Lens step 04 (#5977). Single authoritative save pipeline routing all 4 output
// modes to all 5 destinations exclusively through Memry's canonical writers.
//
// Partial-failure invariant: every attachment in a batch is uploaded before any
// attachment block is inserted into a note or journal day. If an upload fails,
// earlier uploads from the same batch are detached (and a freshly created note
// or journal day is discarded best-effort), leaving zero dangling blocks.
//
// Privacy (Constitution II): never log OCR text, titles, filenames, or note IDs.
// Only log error codes and counts.

@MainActor
struct LensSavePipeline {
    let currentEditor: (any LensNoteAttaching)?
    let notes: any LensNoteWriting
    let journal: any LensJournalWriting
    let inbox: any LensInboxCapturing
    let defaultNewNotesFolder: @MainActor () -> String?
    let notifyJournalWrite: @MainActor () -> Void
    let sync: @MainActor () -> Void
    let reindex: @MainActor () -> Void

    init(
        currentEditor: (any LensNoteAttaching)? = nil,
        notes: any LensNoteWriting,
        journal: any LensJournalWriting,
        inbox: any LensInboxCapturing,
        defaultNewNotesFolder: @escaping @MainActor () -> String? = { LocalSettings.shared.newNotesFolder },
        notifyJournalWrite: @escaping @MainActor () -> Void = {},
        sync: @escaping @MainActor () -> Void,
        reindex: @escaping @MainActor () -> Void
    ) {
        self.currentEditor = currentEditor
        self.notes = notes
        self.journal = journal
        self.inbox = inbox
        self.defaultNewNotesFolder = defaultNewNotesFolder
        self.notifyJournalWrite = notifyJournalWrite
        self.sync = sync
        self.reindex = reindex
    }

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

    func save(
        _ payload: LensPreparedPayload,
        to destination: LensDestination
    ) async -> Result<LensReceipt, UserFacingError> {
        if let invalid = validate(payload, for: destination) { return .failure(invalid) }
        let result: Result<LensReceipt, UserFacingError> = switch destination {
        case let .currentNote(id, title):
            await saveToCurrentNote(id: id, title: title, payload: payload)
        case let .existingNote(id, _):
            await saveToExistingNote(id: id, destination: destination, payload: payload)
        case let .newNote(title, folderPath):
            await saveToNewNote(title: title, folderPath: folderPath, payload: payload)
        case let .journal(date):
            await saveToJournal(date: date, payload: payload)
        case .inbox:
            await saveToInbox(payload: payload)
        }
        switch result {
        case .success:
            sync()
            reindex()
        case let .failure(error):
            Log.storage.error("a lens save did not land", .code(error.code))
        }
        return result
    }

    private func validate(_ payload: LensPreparedPayload, for destination: LensDestination) -> UserFacingError? {
        if payload.mode.includesAttachments, payload.attachments.isEmpty { return ErrorMapping.lensEmptyPayload }
        if payload.mode == .ocrText, payload.nonEmptyParagraphs.isEmpty { return ErrorMapping.lensEmptyPayload }
        switch destination {
        case let .currentNote(id, _), let .existingNote(id, _):
            return id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? ErrorMapping.lensInvalidDestination : nil
        case let .journal(date):
            return JournalDates.date(date) == nil ? ErrorMapping.lensInvalidDestination : nil
        case .newNote, .inbox:
            return nil
        }
    }

    private func saveToCurrentNote(
        id: String, title: String, payload: LensPreparedPayload
    ) async -> Result<LensReceipt, UserFacingError> {
        let destination = LensDestination.currentNote(id: id, title: title)
        guard let editor = currentEditor, editor.noteId == id else {
            return await saveToExistingNote(id: id, destination: destination, payload: payload)
        }
        let uploaded: [LensUploadedAttachment]
        switch await uploadAllToLiveEditor(editor, payload: payload) {
        case let .success(items): uploaded = items
        case let .failure(error): return .failure(error)
        }
        let paragraphs = payload.mode.includesText ? payload.nonEmptyParagraphs : []
        if case let .failure(error) = await insertIntoLiveEditor(editor, uploaded: uploaded, paragraphs: paragraphs) {
            return .failure(error)
        }
        return .success(LensReceipt(
            destination: destination, targetId: id,
            attachmentIds: uploaded.map(\.attachmentId),
            message: LensCopy.savedMessage(for: destination)
        ))
    }

    private func uploadAllToLiveEditor(
        _ editor: any LensNoteAttaching, payload: LensPreparedPayload
    ) async -> Result<[LensUploadedAttachment], UserFacingError> {
        guard payload.mode.includesAttachments else { return .success([]) }
        var uploaded: [LensUploadedAttachment] = []
        for item in payload.attachments {
            switch await editor.upload(item) {
            case let .success(done): uploaded.append(done)
            case let .failure(error):
                for prev in uploaded { await editor.detach(attachmentId: prev.attachmentId) }
                return .failure(error)
            }
        }
        return .success(uploaded)
    }

    private func insertIntoLiveEditor(
        _ editor: any LensNoteAttaching, uploaded: [LensUploadedAttachment], paragraphs: [String]
    ) async -> Result<Void, UserFacingError> {
        var lastBlockId: String?
        for item in uploaded {
            switch await editor.insertAttachment(item.block, after: lastBlockId) {
            case let .success(blockId): lastBlockId = blockId
            case let .failure(error): return .failure(error)
            }
        }
        for paragraph in paragraphs {
            switch await editor.insertParagraph(paragraph, after: lastBlockId) {
            case let .success(blockId): lastBlockId = blockId
            case let .failure(error): return .failure(error)
            }
        }
        return .success(())
    }

    private func saveToExistingNote(
        id: String, destination: LensDestination, payload: LensPreparedPayload
    ) async -> Result<LensReceipt, UserFacingError> {
        let uploaded: [LensUploadedAttachment]
        do {
            uploaded = try await uploadAllToNote(id: id, payload: payload)
        } catch {
            return .failure(ErrorMapping.userFacing(error))
        }
        do {
            guard try await appendToNote(id: id, uploaded: uploaded, payload: payload) else {
                await detachNoteAttachments(noteId: id, ids: uploaded.map(\.attachmentId))
                return .failure(ErrorMapping.unknownNote)
            }
            return .success(LensReceipt(
                destination: destination, targetId: id,
                attachmentIds: uploaded.map(\.attachmentId),
                message: LensCopy.savedMessage(for: destination)
            ))
        } catch {
            await detachNoteAttachments(noteId: id, ids: uploaded.map(\.attachmentId))
            return .failure(ErrorMapping.userFacing(error))
        }
    }

    private func saveToNewNote(
        title: String, folderPath: String?, payload: LensPreparedPayload
    ) async -> Result<LensReceipt, UserFacingError> {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedTitle = trimmed.isEmpty ? payload.resolvedTitle : trimmed
        let resolvedFolder: String? = switch folderPath {
        case let .some(path) where path.isEmpty: nil
        case let .some(path): path
        case .none: defaultNewNotesFolder()
        }
        let noteId: String
        do {
            noteId = try await notes.createNote(title: resolvedTitle, folderPath: resolvedFolder)
        } catch {
            return .failure(ErrorMapping.userFacing(error))
        }
        let destination = LensDestination.newNote(title: resolvedTitle, folderPath: resolvedFolder)
        let saved = await saveToExistingNote(id: noteId, destination: destination, payload: payload)
        if case .failure = saved { try? await notes.deleteNote(id: noteId) }
        return saved
    }
}

private struct OpenedJournalDay {
    let dayId: String
    let created: Bool
    let seedBlockId: String?
}

private extension LensSavePipeline {
    func saveToJournal(
        date: String, payload: LensPreparedPayload
    ) async -> Result<LensReceipt, UserFacingError> {
        let attachments = payload.mode.includesAttachments ? payload.attachments : []
        let paragraphs = payload.mode.includesText ? payload.nonEmptyParagraphs : []
        var opened: OpenedJournalDay?
        var uploaded: [LensUploadedAttachment] = []
        do {
            if !attachments.isEmpty {
                let target = try await resolveJournalDay(date: date)
                opened = target
                uploaded = try await uploadAllToJournal(dayId: target.dayId, attachments: attachments)
            }
            try await appendToJournal(
                date: date, after: opened?.seedBlockId, uploaded: uploaded, paragraphs: paragraphs
            )
            if let seedBlockId = opened?.seedBlockId {
                _ = try? await journal.editDay(date: date, edit: .delete(blockId: seedBlockId))
            }
            await journal.finishWrite(date: date)
            notifyJournalWrite()
            let destination = LensDestination.journal(date: date)
            return .success(LensReceipt(
                destination: destination, targetId: date,
                attachmentIds: uploaded.map(\.attachmentId),
                message: LensCopy.savedMessage(for: destination)
            ))
        } catch {
            await rollbackJournal(date: date, opened: opened, uploaded: uploaded)
            return .failure(ErrorMapping.userFacing(error))
        }
    }

    func rollbackJournal(
        date: String, opened: OpenedJournalDay?, uploaded: [LensUploadedAttachment]
    ) async {
        if let dayId = opened?.dayId {
            for item in uploaded {
                try? await journal.detachAttachment(noteId: dayId, attachmentId: item.attachmentId)
            }
        }
        if opened?.created == true { try? await journal.deleteDay(date: date) }
    }

    func resolveJournalDay(date: String) async throws -> OpenedJournalDay {
        if let existing = try await journal.entryId(date: date) {
            return OpenedJournalDay(dayId: existing, created: false, seedBlockId: nil)
        }
        let seed = UUID().uuidString.lowercased()
        let result = try await journal.editDay(
            date: date, edit: .insertParagraph(afterBlockId: nil, text: "", newBlockId: seed)
        )
        return OpenedJournalDay(dayId: result.id, created: result.created || result.revived, seedBlockId: seed)
    }

    func uploadAllToJournal(
        dayId: String, attachments: [AttachmentPayload]
    ) async throws -> [LensUploadedAttachment] {
        var uploaded: [LensUploadedAttachment] = []
        for item in attachments {
            let filename = AttachmentFilename.unique(item.filename)
            do {
                let attachmentId = try await journal.uploadAttachment(
                    noteId: dayId, filename: filename, mimeType: item.mimeType, bytes: item.bytes
                )
                let block = AttachmentBlock.make(
                    noteId: dayId, filename: filename, mimeType: item.mimeType, size: item.bytes.count
                )
                uploaded.append(LensUploadedAttachment(attachmentId: attachmentId, block: block))
            } catch {
                for prev in uploaded {
                    try? await journal.detachAttachment(noteId: dayId, attachmentId: prev.attachmentId)
                }
                throw error
            }
        }
        return uploaded
    }

    func appendToJournal(
        date: String, after initial: String?, uploaded: [LensUploadedAttachment], paragraphs: [String]
    ) async throws {
        var lastBlockId = initial
        for item in uploaded {
            let (blockId, edits) = Self.blockEdits(for: item.block, after: lastBlockId)
            for edit in edits { _ = try await journal.editDay(date: date, edit: edit) }
            lastBlockId = blockId
        }
        for paragraph in paragraphs {
            let blockId = UUID().uuidString.lowercased()
            _ = try await journal.editDay(
                date: date, edit: .insertParagraph(afterBlockId: lastBlockId, text: paragraph, newBlockId: blockId)
            )
            lastBlockId = blockId
        }
    }

    func saveToInbox(payload: LensPreparedPayload) async -> Result<LensReceipt, UserFacingError> {
        let source = "lens"
        if payload.mode == .ocrText {
            return await inbox.captureText(payload.joinedText, force: true, source: source).map { itemId in
                LensReceipt(
                    destination: .inbox, targetId: itemId, attachmentIds: [],
                    message: LensCopy.savedMessage(for: .inbox)
                )
            }
        }
        var capturedIds: [String] = []
        for item in payload.attachments {
            let result = await inbox.captureFile(
                data: item.bytes, filename: item.filename, mimeType: item.mimeType, source: source
            )
            switch result {
            case let .success(itemId): capturedIds.append(itemId)
            case let .failure(error): return .failure(error)
            }
        }
        guard let primaryId = capturedIds.first else { return .failure(ErrorMapping.lensEmptyPayload) }
        if payload.mode == .documentAndText, !payload.joinedText.isEmpty {
            if case let .failure(error) = await inbox.setContent(itemId: primaryId, content: payload.joinedText) {
                return .failure(error)
            }
        }
        return .success(LensReceipt(
            destination: .inbox, targetId: primaryId, attachmentIds: capturedIds,
            message: LensCopy.savedMessage(for: .inbox, itemCount: capturedIds.count)
        ))
    }

    func uploadAllToNote(
        id noteId: String, payload: LensPreparedPayload
    ) async throws -> [LensUploadedAttachment] {
        guard payload.mode.includesAttachments else { return [] }
        var uploaded: [LensUploadedAttachment] = []
        for item in payload.attachments {
            let filename = AttachmentFilename.unique(item.filename)
            do {
                let attachmentId = try await notes.uploadAttachment(
                    noteId: noteId, filename: filename, mimeType: item.mimeType, bytes: item.bytes
                )
                let block = AttachmentBlock.make(
                    noteId: noteId, filename: filename, mimeType: item.mimeType, size: item.bytes.count
                )
                uploaded.append(LensUploadedAttachment(attachmentId: attachmentId, block: block))
            } catch {
                await detachNoteAttachments(noteId: noteId, ids: uploaded.map(\.attachmentId))
                throw error
            }
        }
        return uploaded
    }

    func appendToNote(
        id noteId: String, uploaded: [LensUploadedAttachment], payload: LensPreparedPayload
    ) async throws -> Bool {
        var lastBlockId: String?
        for item in uploaded {
            let (blockId, edits) = Self.blockEdits(for: item.block, after: lastBlockId)
            for edit in edits {
                guard try await notes.editBlock(noteId: noteId, edit) else { return false }
            }
            lastBlockId = blockId
        }
        guard payload.mode.includesText else { return true }
        for paragraph in payload.nonEmptyParagraphs {
            let blockId = UUID().uuidString.lowercased()
            let edit = BlockEdit.insertParagraph(afterBlockId: lastBlockId, text: paragraph, newBlockId: blockId)
            guard try await notes.editBlock(noteId: noteId, edit) else { return false }
            lastBlockId = blockId
        }
        return true
    }

    func detachNoteAttachments(noteId: String, ids: [String]) async {
        for attachmentId in ids { try? await notes.detachAttachment(noteId: noteId, attachmentId: attachmentId) }
    }

    static func blockEdits(for block: AttachmentBlock, after blockId: String?) -> (String, [BlockEdit]) {
        let newId = UUID().uuidString.lowercased()
        let insert = BlockEdit.insertBlock(kind: block.kind, afterBlockId: blockId, text: "", newBlockId: newId)
        let props = block.props.map { BlockEdit.setProp(blockId: newId, name: $0.name, value: $0.value) }
        return (newId, [insert] + props)
    }
}
