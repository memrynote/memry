import Foundation
import MemryCore
import Observation
import SwiftUI

// Coordinates jumping from any note citation (`memry://pdf-highlight/<id>`) or
// deep link directly to the exact PDF page with highlight flash (Paper F4c),
// and gracefully falls back to H5 State 3 when PDF bytes have not downloaded.

@MainActor
@Observable
final class PdfHighlightJumpRouter {
    static let shared = PdfHighlightJumpRouter()

    private(set) var pendingHighlightId: String?

    func open(highlightId: String) {
        pendingHighlightId = highlightId
    }

    func take() -> String? {
        defer { pendingHighlightId = nil }
        return pendingHighlightId
    }
}

/// Active jump destination presented by `PdfHighlightJumpPresenter`.
struct PdfJumpPresentation: Identifiable {
    let id = UUID()
    let source: PdfHighlightSource
    let page: Int
    let highlightId: String
}

/// Renders a PDF highlight citation inside a note body (Paper F4c):
/// vertical bar in the highlight's color, quoted text, and tappable
/// `source · p. N ↗` link that jumps straight to the exact PDF page.
struct PdfHighlightCitationCard: View {
    let citation: PdfCitationBlock

    @Environment(\.vaultBrowse) private var browse
    @Environment(\.pdfHighlights) private var envHighlights

    @State private var resolvedReference: PdfHighlightReference?

    private var highlightStore: (any PdfHighlightsStoring)? {
        envHighlights ?? browse?.pdfHighlights
    }

    private var barColor: Color {
        if case let .active(record, _) = resolvedReference {
            return record.color.borderColor
        }
        return HighlightColor.yellow.borderColor
    }

    private var displayQuote: String? {
        if let quote = citation.quote, !quote.isEmpty { return quote }
        if case let .active(record, _) = resolvedReference { return record.quote }
        return nil
    }

    private var isDeleted: Bool {
        if case .deleted = resolvedReference { return true }
        return false
    }

    var body: some View {
        Button {
            PdfHighlightJumpRouter.shared.open(highlightId: citation.highlightId)
        } label: {
            HStack(alignment: .top, spacing: Tokens.Space.medium) {
                if citation.isQuoteStyle {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(isDeleted ? Tokens.Line.border.color : barColor)
                        .frame(width: 3)
                }
                VStack(alignment: .leading, spacing: Tokens.Space.small) {
                    if let quote = displayQuote, citation.isQuoteStyle {
                        Text(quote)
                            .font(.system(.body, design: .serif))
                            .foregroundStyle(
                                isDeleted ? Tokens.Text.secondary.color : Tokens.Text.primary.color
                            )
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    HStack(spacing: Tokens.Space.tight) {
                        Image(systemName: "doc.richtext")
                            .font(Tokens.Typography.caption.font)
                        Text(citation.sourceLabel)
                            .font(Tokens.Typography.caption.font)
                        if isDeleted {
                            Text("·")
                                .font(Tokens.Typography.caption.font)
                            Text("Deleted")
                                .font(Tokens.Typography.caption.font)
                        }
                    }
                    .foregroundStyle(isDeleted ? Tokens.Text.tertiary.color : Tokens.Text.tint.color)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.vertical, Tokens.Space.tight)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .task(id: citation.highlightId) {
            guard let store = highlightStore else { return }
            resolvedReference = try? await store.resolveReference(id: citation.highlightId)
        }
        .accessibilityElement(children: .combine)
        .accessibilityHint(String(localized: "Opens the PDF at this highlight"))
        .accessibilityIdentifier("note.pdfCitation.\(citation.highlightId)")
    }
}

/// Shell-level presenter that resolves `PdfHighlightJumpRouter.shared` requests
/// and opens `PdfReaderView` on the exact page with highlight flash.
struct PdfHighlightJumpPresenter: ViewModifier {
    private let jumpRouter = PdfHighlightJumpRouter.shared

    @Environment(\.vaultBrowse) private var browse
    @Environment(\.pdfHighlights) private var envHighlights
    @Environment(\.requestVaultSync) private var requestVaultSync

    @State private var presentation: PdfJumpPresentation?
    @State private var missingMessage: String?

    private var highlightStore: (any PdfHighlightsStoring)? {
        envHighlights ?? browse?.pdfHighlights
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: jumpRouter.pendingHighlightId, initial: true) {
                guard let id = jumpRouter.take() else { return }
                Task { await openHighlight(id: id) }
            }
            .fullScreenCover(item: $presentation) { target in
                PdfReaderView(
                    source: target.source,
                    store: highlightStore,
                    filler: browse?.filler,
                    initialPage: target.page,
                    initialHighlightId: target.highlightId,
                    requestSync: requestVaultSync,
                    resolveLocalURL: { await resolveLocalFileURL(for: target.source) }
                )
            }
            .alert(
                String(localized: "Highlight unavailable"),
                isPresented: Binding(
                    get: { missingMessage != nil },
                    set: { if !$0 { missingMessage = nil } }
                ),
                presenting: missingMessage
            ) { _ in
                Button("OK", role: .cancel) {}
            } message: { message in
                Text(message)
            }
    }

    private func openHighlight(id: String) async {
        guard let store = highlightStore else {
            missingMessage = String(localized: "Unlock this vault to open PDF highlights.")
            return
        }
        do {
            let reference = try await store.resolveReference(id: id)
            switch reference {
            case let .active(highlight, _):
                let resolvedSource = await resolveSource(for: highlight)
                presentation = PdfJumpPresentation(
                    source: resolvedSource,
                    page: Int(highlight.page),
                    highlightId: highlight.id
                )
            case let .deleted(page):
                missingMessage = String(
                    localized: "This highlight on page \(Int(page)) was deleted."
                )
            case .excluded:
                missingMessage = String(
                    localized: "This highlight belongs to an excluded source."
                )
            case .notFound:
                missingMessage = String(
                    localized: "This highlight could not be found in this vault."
                )
            }
        } catch {
            missingMessage = ErrorMapping.userFacing(error).text
        }
    }

    private func resolveSource(for highlight: PdfHighlightRecord) async -> PdfHighlightSource {
        var fileURL: URL?
        var attachmentId: String? = highlight.sourceKind == .attachment ? highlight.sourceId : nil
        var remoteSize: Int64?

        if let reader = browse?.reader {
            switch highlight.sourceKind {
            case .fileNote:
                if let file = try? await reader.file(id: highlight.sourceId) {
                    attachmentId = file.attachmentId
                    remoteSize = file.attachment?.remoteSize
                    if let path = file.attachment?.intactPath {
                        fileURL = AttachmentPaths.url(for: path)
                    }
                }
            case .attachment:
                if let ownerId = highlight.ownerNoteId,
                   let list = try? await reader.attachments(id: ownerId),
                   let match = list.first(where: { $0.attachmentId == highlight.sourceId }) {
                    remoteSize = match.remoteSize
                    if let path = match.intactPath {
                        fileURL = AttachmentPaths.url(for: path)
                    }
                }
            }
        }

        return PdfHighlightSource(
            kind: highlight.sourceKind,
            sourceId: highlight.sourceId,
            ownerNoteId: highlight.ownerNoteId,
            attachmentId: attachmentId,
            filename: highlight.sourceFilename,
            fileURL: fileURL,
            remoteSize: remoteSize
        )
    }

    private func resolveLocalFileURL(for source: PdfHighlightSource) async -> URL? {
        guard let reader = browse?.reader else { return nil }
        return await PdfHighlightSource.resolveLocalURL(for: source, reader: reader)
    }
}

extension PdfHighlightSource {
    /// Resolves the intact on-disk URL for a PDF file-note or attachment from
    /// the vault reader after a download completes (Paper H5 State 3).
    static func resolveLocalURL(
        for source: PdfHighlightSource,
        reader: any NotesReading
    ) async -> URL? {
        switch source.kind {
        case .fileNote:
            if let file = try? await reader.file(id: source.sourceId),
               let path = file.attachment?.intactPath {
                return AttachmentPaths.url(for: path)
            }
        case .attachment:
            if let ownerId = source.ownerNoteId,
               let list = try? await reader.attachments(id: ownerId),
               let match = list.first(where: { $0.attachmentId == source.sourceId }),
               let path = match.intactPath {
                return AttachmentPaths.url(for: path)
            }
        }
        return nil
    }
}

extension View {
    func pdfHighlightJumpPresenter() -> some View {
        modifier(PdfHighlightJumpPresenter())
    }
}
