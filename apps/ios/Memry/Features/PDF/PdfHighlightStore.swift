import Foundation
import MemryCore
import SwiftUI

// Thin async seam over `MemryCore.PdfHighlights` on the shell's serial
// `CoreExecutor`, mirroring `CoreNotesWriter` and `CoreBlockEditor`.

/// One vault's canonical PDF highlight store.
extension PdfHighlightRecord: @retroactive Identifiable {}

protocol PdfHighlightsStoring: Sendable {
    func create(input: CreatePdfHighlightInput) async throws -> PdfHighlightRecord
    func get(id: String) async throws -> PdfHighlightRecord?
    func resolveReference(id: String) async throws -> PdfHighlightReference
    func listForSource(sourceKind: SourceKind, sourceId: String) async throws -> [PdfHighlightRecord]
    func recolor(id: String, color: HighlightColor) async throws -> PdfHighlightRecord
    func setComment(id: String, comment: String?) async throws -> PdfHighlightRecord
    func softDelete(id: String) async throws -> PdfHighlightRecord
    func undoDelete(id: String) async throws -> PdfHighlightRecord
    func usedIn(highlightId: String) async throws -> PdfHighlightUsage
    func search(query: String, limit: UInt32) async throws -> [PdfHighlightSearchHit]
    func sourcePrivacy(
        sourceKind: SourceKind, sourceId: String, ownerNoteId: String?
    ) async throws -> PdfSourcePrivacy
}

extension PdfHighlightsStoring {
    func sourcePrivacy(
        sourceKind: SourceKind, sourceId: String, ownerNoteId: String?
    ) async throws -> PdfSourcePrivacy { .syncable }
}

/// Production store backed by `Vault.pdfHighlights(store:)`.
struct CorePdfHighlightsStore: PdfHighlightsStoring {
    private let vault: Vault
    private let store: any SecureStore
    private let executor: CoreExecutor

    init(vault: Vault, store: any SecureStore, executor: CoreExecutor) {
        self.vault = vault
        self.store = store
        self.executor = executor
    }

    private func highlights() throws -> PdfHighlights {
        try vault.pdfHighlights(store: store)
    }

    func create(input: CreatePdfHighlightInput) async throws -> PdfHighlightRecord {
        try await executor.run { try highlights().create(input: input) }
    }

    func get(id: String) async throws -> PdfHighlightRecord? {
        try await executor.run { try highlights().get(id: id) }
    }

    func resolveReference(id: String) async throws -> PdfHighlightReference {
        try await executor.run { try highlights().resolveReference(id: id) }
    }

    func listForSource(sourceKind: SourceKind, sourceId: String) async throws -> [PdfHighlightRecord] {
        try await executor.run {
            try highlights().listForSource(sourceKind: sourceKind, sourceId: sourceId)
        }
    }

    func recolor(id: String, color: HighlightColor) async throws -> PdfHighlightRecord {
        try await executor.run { try highlights().recolor(id: id, color: color) }
    }

    func setComment(id: String, comment: String?) async throws -> PdfHighlightRecord {
        try await executor.run { try highlights().setComment(id: id, comment: comment) }
    }

    func softDelete(id: String) async throws -> PdfHighlightRecord {
        try await executor.run { try highlights().softDelete(id: id) }
    }

    func undoDelete(id: String) async throws -> PdfHighlightRecord {
        try await executor.run { try highlights().undoDelete(id: id) }
    }

    func usedIn(highlightId: String) async throws -> PdfHighlightUsage {
        try await executor.run { try highlights().usedIn(highlightId: highlightId) }
    }

    func search(query: String, limit: UInt32) async throws -> [PdfHighlightSearchHit] {
        try await executor.run { try highlights().search(query: query, limit: limit) }
    }

    func sourcePrivacy(
        sourceKind: SourceKind, sourceId: String, ownerNoteId: String?
    ) async throws -> PdfSourcePrivacy {
        try await executor.run {
            try highlights().sourcePrivacy(
                sourceKind: sourceKind, sourceId: sourceId, ownerNoteId: ownerNoteId
            )
        }
    }
}

/// Identifies a PDF source (vault file-note or embedded `/pdf` attachment).
struct PdfHighlightSource: Equatable, Hashable, Sendable, Identifiable {
    let kind: SourceKind
    let sourceId: String
    let ownerNoteId: String?
    let attachmentId: String?
    let filename: String
    var fileURL: URL?
    var remoteSize: Int64?

    var id: String { "\(kind == .fileNote ? "file" : "att"):\(sourceId)" }

    /// Short title without `.pdf` suffix, matching Paper F1/F3a headers.
    var displayTitle: String {
        let stripped = filename.lowercased().hasSuffix(".pdf")
            ? String(filename.dropLast(4))
            : filename
        return stripped.isEmpty ? String(localized: "PDF") : stripped
    }

    var formattedSize: String? {
        guard let remoteSize, remoteSize > 0 else { return nil }
        return ByteCountFormatter.string(fromByteCount: remoteSize, countStyle: .file)
    }
}

/// Explicit sync status state machine for Paper F2, F3c, F4a, H5.
enum PdfHighlightSyncBadge: Equatable, Sendable {
    case synced
    case savedPending(Int)
    case offlinePending(Int)
    case localOnly

    var symbol: String {
        switch self {
        case .synced: "cloud"
        case .savedPending: "icloud.and.arrow.up"
        case .offlinePending: "icloud.slash"
        case .localOnly: "lock.fill"
        }
    }

    var label: String {
        switch self {
        case .synced:
            String(localized: "Synced", comment: "PDF highlight sync status")
        case .savedPending:
            String(localized: "Saved here · Sync pending", comment: "PDF highlight saved locally waiting to sync")
        case .offlinePending:
            String(localized: "Offline · Will sync when connected", comment: "PDF highlight saved offline")
        case .localOnly:
            String(localized: "Local only", comment: "PDF highlight not synced")
        }
    }

    static func resolve(privacy: PdfSourcePrivacy, pending: UInt32, isOffline: Bool) -> Self {
        if privacy == .localOnly || privacy == .excluded { return .localOnly }
        if isOffline { return .offlinePending(Int(pending)) }
        if pending > 0 { return .savedPending(Int(pending)) }
        return .synced
    }
}

extension EnvironmentValues {
    /// The open vault's PDF highlight store, or `nil` when read-only/unavailable.
    @Entry var pdfHighlights: (any PdfHighlightsStoring)?
    /// The note currently hosting embedded PDF blocks, so highlights bind `ownerNoteId`.
    @Entry var pdfOwnerNoteId: String?
}
