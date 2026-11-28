import Foundation
import MemryCore

// Lens step 04 (#5977). Rollback and cleanup helpers for `LensSavePipeline`
// across notes, journal days, and Inbox batches.

struct OpenedJournalDay {
    let dayId: String
    let created: Bool
    let seedBlockId: String?
}

struct JournalRollbackState {
    var opened: OpenedJournalDay?
    var createdDay = false
    var uploaded: [LensUploadedAttachment] = []
    var inserted = 0
    var insertedParagraphs = 0
}

extension LensSavePipeline {
    func rollbackJournal(date: String, state: JournalRollbackState) async {
        let toDetach = state.createdDay ? state.uploaded[...] : state.uploaded.dropFirst(state.inserted)
        if let dayId = state.opened?.dayId {
            for item in toDetach {
                try? await journal.detachAttachment(noteId: dayId, attachmentId: item.attachmentId)
            }
        }
        if state.createdDay {
            try? await journal.deleteDay(date: date)
            return
        }
        if let seedBlockId = state.opened?.seedBlockId {
            _ = try? await journal.editDay(date: date, edit: .delete(blockId: seedBlockId))
        }
        if state.inserted > 0 || state.insertedParagraphs > 0 {
            await journal.finishWrite(date: date)
            notifyJournalWrite()
            sync()
            reindex()
        }
    }

    func rollbackInboxItems(_ ids: [String]) async {
        for itemId in ids.reversed() {
            await inbox.deleteItem(id: itemId)
        }
    }

    func detachNoteAttachments(noteId: String, ids: [String]) async {
        for attachmentId in ids {
            try? await notes.detachAttachment(noteId: noteId, attachmentId: attachmentId)
        }
    }
}
