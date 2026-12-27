import Foundation
import MemryCore

// Inserts a PDF highlight citation (Link or Quote) into any chosen note via
// `BlockEditing` using standard CRDT blocks (`quote` / `paragraph` + `link`
// mark pointing at `memry://pdf-highlight/<id>`), and parses those citation
// blocks back out for Paper F4c rendering on iOS.

enum PdfCitationMode: String, CaseIterable, Equatable, Sendable {
    case link
    case quote

    var label: String {
        switch self {
        case .link: String(localized: "Link", comment: "Insert highlight citation mode: link")
        case .quote: String(localized: "Quote", comment: "Insert highlight citation mode: quote")
        }
    }

    var actionLabel: String {
        switch self {
        case .link: String(localized: "Add link", comment: "Primary button to insert a PDF highlight link")
        case .quote: String(localized: "Add quote", comment: "Primary button to insert a PDF highlight quote")
        }
    }

    var toastLabel: String {
        switch self {
        case .link: String(localized: "Link added", comment: "Confirmation toast after inserting a highlight link")
        case .quote: String(localized: "Quote added", comment: "Confirmation toast after inserting a highlight quote")
        }
    }
}

/// Receipt of an inserted citation block, supporting one-tap Undo (Paper F4c).
struct PdfCitationReceipt: Equatable, Sendable {
    let noteId: String
    let noteTitle: String
    let blockId: String
    let mode: PdfCitationMode
}

/// A parsed PDF highlight citation block inside a note body (Paper F4c).
struct PdfCitationBlock: Equatable, Hashable, Sendable {
    let highlightId: String
    let quote: String?
    let sourceLabel: String
    let isQuoteStyle: Bool

    /// Detects a `quote` or `paragraph` block that represents a PDF highlight
    /// citation (`memry://pdf-highlight/<id>`).
    static func of(_ block: Block) -> PdfCitationBlock? {
        guard block.kind == "quote" || block.kind == "paragraph" else { return nil }
        guard let linkRun = block.inline.first(where: { run in
            guard let target = run.target ?? run.markAttrs["link.href"] ?? run.markAttrs["href"] else {
                return false
            }
            return PdfAnchorBridge.parseHighlightId(from: target) != nil
        }) else {
            return nil
        }
        let target = linkRun.target ?? linkRun.markAttrs["link.href"] ?? linkRun.markAttrs["href"] ?? ""
        guard let highlightId = PdfAnchorBridge.parseHighlightId(from: target) else { return nil }

        let fullText = block.inline.map(\.text).joined()
        let linkText = linkRun.text.trimmingCharacters(in: .whitespacesAndNewlines)

        if block.kind == "quote" {
            let trimmedFull = fullText.trimmingCharacters(in: .whitespacesAndNewlines)
            var quoteBody = trimmedFull
            if !linkText.isEmpty, quoteBody.hasSuffix(linkText) {
                quoteBody = String(quoteBody.dropLast(linkText.count))
                    .trimmingCharacters(in: .whitespacesAndNewlines)
            }
            return PdfCitationBlock(
                highlightId: highlightId,
                quote: quoteBody.isEmpty ? nil : quoteBody,
                sourceLabel: linkText.isEmpty ? String(localized: "Open highlight") : linkText,
                isQuoteStyle: true
            )
        }

        // For a paragraph block, only promote to a standalone citation card
        // when the entire non-whitespace paragraph is the highlight link itself.
        let nonEmptyRuns = block.inline.filter {
            !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        guard nonEmptyRuns.count == 1 else { return nil }
        return PdfCitationBlock(
            highlightId: highlightId,
            quote: nil,
            sourceLabel: linkText.isEmpty ? String(localized: "Open highlight") : linkText,
            isQuoteStyle: false
        )
    }
}

enum PdfCitationInserter {
    /// Formats the citation link label shown beneath a quote or inline:
    /// `<Document title> · p. <page> ↗` (Paper F3c / F4b / F4c).
    static func sourceLabel(filename: String, page: UInt32) -> String {
        let title = filename.lowercased().hasSuffix(".pdf")
            ? String(filename.dropLast(4))
            : filename
        let cleanTitle = title.isEmpty ? String(localized: "PDF") : title
        return "\(cleanTitle) · p. \(page) \u{2197}"
    }

    /// Inserts a link or quote citation for `highlight` at the end of `noteId`.
    static func insert(
        highlight: PdfHighlightRecord,
        mode: PdfCitationMode,
        intoNote noteId: String,
        noteTitle: String,
        reader: any NotesReading,
        editor: any BlockEditing
    ) async throws -> PdfCitationReceipt {
        let existingBlocks = try await reader.blocks(id: noteId) ?? []
        let afterBlockId = existingBlocks.last?.id
        let newBlockId = UUID().uuidString.lowercased()
        let uri = PdfAnchorBridge.uri(for: highlight.id)
        let label = sourceLabel(filename: highlight.sourceFilename, page: highlight.page)

        let blockKind: String
        let blockText: String
        let linkStartBytes: UInt32
        let linkEndBytes: UInt32

        switch mode {
        case .quote:
            blockKind = "quote"
            let quoteText = highlight.quote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if quoteText.isEmpty {
                blockText = label
                linkStartBytes = 0
                linkEndBytes = UInt32(label.utf8.count)
            } else {
                let prefix = "\(quoteText)\n"
                blockText = "\(prefix)\(label)"
                linkStartBytes = UInt32(prefix.utf8.count)
                linkEndBytes = UInt32(blockText.utf8.count)
            }
        case .link:
            blockKind = "paragraph"
            blockText = label
            linkStartBytes = 0
            linkEndBytes = UInt32(label.utf8.count)
        }

        let inserted = try await editor.edit(
            noteId: noteId,
            .insertBlock(
                kind: blockKind,
                afterBlockId: afterBlockId,
                text: blockText,
                newBlockId: newBlockId
            )
        )
        guard inserted else {
            throw PdfCitationInsertError.noteMissing
        }
        _ = try await editor.edit(
            noteId: noteId,
            .setMark(
                blockId: newBlockId,
                start: linkStartBytes,
                end: linkEndBytes,
                mark: "link",
                value: uri
            )
        )
        return PdfCitationReceipt(
            noteId: noteId,
            noteTitle: noteTitle,
            blockId: newBlockId,
            mode: mode
        )
    }

    static func undo(receipt: PdfCitationReceipt, editor: any BlockEditing) async throws {
        _ = try await editor.edit(noteId: receipt.noteId, .delete(blockId: receipt.blockId))
    }
}

enum PdfCitationInsertError: LocalizedError {
    case noteMissing

    var errorDescription: String? {
        switch self {
        case .noteMissing:
            String(localized: "That note is no longer available.")
        }
    }
}
