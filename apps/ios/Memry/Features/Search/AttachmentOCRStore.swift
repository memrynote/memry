import Foundation
import MemryCore

/// The core's attachment-text surface the background indexer writes through
/// (#5980). Every call reads `data.db` at most and writes `index.db` only:
/// extracted text is device-local and derived, never synced, so no call here
/// touches the outbox or schedules a sync.
protocol AttachmentOCRStoring: Sendable {
    /// Locally cached PDF and image attachments of live notes, journal days
    /// and inbox captures. Prunes text whose owner is gone.
    func indexableAttachments() async throws -> [IndexableAttachmentRecord]
    func job(owner: FileTextOwner, source: String) async throws -> FileTextJobRecord?
    /// Parts already saved, so an interrupted job resumes at the next page.
    func storedParts(owner: FileTextOwner, source: String) async throws -> [UInt32]
    /// Whether any saved part was unreadable.
    func hasUnreadableParts(owner: FileTextOwner, source: String) async throws -> Bool
    /// Drops the old parts and queues a pending job for `signature`.
    func reset(owner: FileTextOwner, source: String, signature: String, appVersion: String) async throws
    /// Drops the unreadable parts and queues the job again under its
    /// signature. The text it read stays.
    func retry(owner: FileTextOwner, source: String, appVersion: String) async throws
    func savePart(
        owner: FileTextOwner, source: String, part: UInt32, method: ExtractedTextMethod, text: String
    ) async throws
    func finish(
        owner: FileTextOwner, source: String, status: FileTextJobStatus, pageCount: UInt32?, error: String?
    ) async throws
    /// Rewrites `owner`'s one FTS row with its saved text, without a reindex.
    func refresh(owner: FileTextOwner) async throws
}

/// The same `Search` handle `VaultSearchIndex` reindexes through, so the two
/// never meet as separate SQLite writers.
extension CoreVaultSearch: AttachmentOCRStoring {
    func indexableAttachments() async throws -> [IndexableAttachmentRecord] {
        let search = search
        return try await executor.run { try search.listIndexableAttachments() }
    }

    func job(owner: FileTextOwner, source: String) async throws -> FileTextJobRecord? {
        let search = search
        return try await executor.run { try search.fileTextJob(owner: owner, source: source) }
    }

    func storedParts(owner: FileTextOwner, source: String) async throws -> [UInt32] {
        let search = search
        return try await executor.run { try search.storedFileTextParts(owner: owner, source: source) }
    }

    func hasUnreadableParts(owner: FileTextOwner, source: String) async throws -> Bool {
        let search = search
        return try await executor.run {
            try search.hasFileTextPartsReadAs(owner: owner, source: source, method: .unreadable)
        }
    }

    func reset(owner: FileTextOwner, source: String, signature: String, appVersion: String) async throws {
        let search = search
        try await executor.run {
            try search.resetFileText(owner: owner, source: source, signature: signature, appVersion: appVersion)
        }
    }

    func retry(owner: FileTextOwner, source: String, appVersion: String) async throws {
        let search = search
        try await executor.run { try search.retryFileText(owner: owner, source: source, appVersion: appVersion) }
    }

    func savePart(
        owner: FileTextOwner, source: String, part: UInt32, method: ExtractedTextMethod, text: String
    ) async throws {
        let search = search
        try await executor.run {
            try search.saveExtractedTextPart(owner: owner, source: source, part: part, method: method, text: text)
        }
    }

    func finish(
        owner: FileTextOwner, source: String, status: FileTextJobStatus, pageCount: UInt32?, error: String?
    ) async throws {
        let search = search
        try await executor.run {
            try search.finishFileTextJob(
                owner: owner, source: source, status: status, pageCount: pageCount, error: error, ocrLanguages: nil
            )
        }
    }

    func refresh(owner: FileTextOwner) async throws {
        let search = search
        try await executor.run { try search.refreshOwnerFts(owner: owner) }
    }
}
