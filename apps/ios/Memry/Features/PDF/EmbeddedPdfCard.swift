import MemryCore
import PDFKit
import SwiftUI

// Embedded PDF card rendered inside a note (Paper F3a) and for binary PDF
// file-notes. Renders persisted/synced highlights directly over PDFKit pages,
// shows `page / total` and `N highlights`, and opens the full interactive
// `PdfReaderView` on expand or highlights tap.

struct EmbeddedPdfCard: View {
    let source: PdfHighlightSource
    let previewWidth: CGFloat

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.vaultBrowse) private var browse
    @Environment(\.pdfHighlights) private var envHighlights
    @Environment(\.vaultSyncPasses) private var vaultSyncPasses
    @Environment(\.requestVaultSync) private var requestVaultSync

    @State private var highlights: [ResolvedPdfHighlight] = []
    @State private var loadedDocument: PDFDocument?
    @State private var pageInputs: [PdfPageTextInput] = []
    @State private var currentPage = 1
    @State private var totalPages = 1
    @State private var openingReader = false

    private var highlightStore: (any PdfHighlightsStoring)? {
        envHighlights ?? browse?.pdfHighlights
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            headerBar
            if let url = source.fileURL {
                PdfKitCanvasView(
                    url: url,
                    highlights: highlights,
                    selectedHighlightId: nil,
                    flashedHighlightId: nil,
                    nightMode: colorScheme == .dark,
                    interactive: false,
                    jumpTarget: nil,
                    onDocumentLoaded: { document in
                        loadedDocument = document
                        totalPages = max(1, document.pageCount)
                        pageInputs = PdfAnchorBridge.extractPageInputs(from: document)
                        Task { await loadHighlights() }
                    },
                    onPageChanged: { current, total in
                        currentPage = current
                        totalPages = max(1, total)
                    }
                )
                .frame(height: PreviewMeasure.height(forWidth: previewWidth))
                .background(
                    colorScheme == .dark
                        ? Color(red: 0.09, green: 0.09, blue: 0.09)
                        : Tokens.Canvas.background.color
                )
            }
            footerBar
        }
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.panel))
        .clipShape(.rect(cornerRadius: Tokens.Radius.panel))
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.panel)
                .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
        )
        .frame(maxWidth: Tokens.Size.reading)
        .task(id: source.id) { await loadHighlights() }
        .task(id: vaultSyncPasses) { await loadHighlights() }
        .fullScreenCover(isPresented: $openingReader, onDismiss: {
            Task { await loadHighlights() }
        }) {
            PdfReaderView(
                source: source,
                store: highlightStore,
                filler: browse?.filler,
                initialPage: currentPage,
                requestSync: requestVaultSync
            )
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pdf.embedded.\(source.sourceId)")
    }

    private var headerBar: some View {
        HStack(spacing: Tokens.Space.small) {
            Image(systemName: "doc.richtext")
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityHidden(true)
            Text(source.displayTitle)
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(1)
            Spacer(minLength: 0)
            Button {
                openingReader = true
            } label: {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Open \(source.displayTitle)"))
            .accessibilityIdentifier("pdf.embedded.open")
        }
        .padding(.leading, Tokens.Space.inset)
        .padding(.trailing, Tokens.Space.tight)
        .padding(.vertical, Tokens.Space.tight)
    }

    private var footerBar: some View {
        HStack(spacing: Tokens.Space.small) {
            Text("\(currentPage) / \(totalPages)")
                .font(Tokens.Typography.technicalCaption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            Spacer(minLength: 0)
            Button {
                openingReader = true
            } label: {
                HStack(spacing: Tokens.Space.tight) {
                    Image(systemName: "highlighter")
                        .font(Tokens.Typography.caption.font)
                    Text(highlightsCountLabel)
                        .font(Tokens.Typography.caption.font)
                }
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pdf.embedded.highlightsButton")
        }
        .padding(.horizontal, Tokens.Space.inset)
    }

    private var highlightsCountLabel: String {
        let count = highlights.count
        if count == 0 { return String(localized: "Highlight") }
        if count == 1 { return String(localized: "1 highlight") }
        return String(localized: "\(count) highlights")
    }

    private func loadHighlights() async {
        guard let store = highlightStore else { return }
        guard let records = try? await store.listForSource(
            sourceKind: source.kind, sourceId: source.sourceId
        ) else { return }
        highlights = PdfAnchorBridge.resolveHighlights(
            records,
            document: loadedDocument,
            pageInputs: pageInputs
        )
    }
}

/// Paper H5 State 3 inline card for a PDF whose synced highlights arrived
/// before the PDF bytes were downloaded onto this device.
struct WaitingPdfAttachmentCard: View {
    let source: PdfHighlightSource
    let label: String
    let detail: String
    var onDownload: (() -> Void)? = nil

    @Environment(\.vaultBrowse) private var browse
    @Environment(\.pdfHighlights) private var envHighlights
    @Environment(\.attachmentDownloads) private var downloads
    @Environment(\.requestVaultSync) private var requestVaultSync

    @State private var highlights: [PdfHighlightRecord] = []
    @State private var openingReader = false

    private var highlightStore: (any PdfHighlightsStoring)? {
        envHighlights ?? browse?.pdfHighlights
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            if let first = highlights.first {
                VStack(alignment: .leading, spacing: Tokens.Space.small) {
                    HStack(spacing: Tokens.Space.tight) {
                        Image(systemName: "doc.richtext")
                            .font(Tokens.Typography.caption.font)
                        Text(PdfCitationInserter.sourceLabel(filename: source.filename, page: first.page))
                            .font(Tokens.Typography.caption.font)
                        Spacer(minLength: 0)
                        if highlights.count > 1 {
                            Text(String(localized: "\(highlights.count) highlights"))
                                .font(Tokens.Typography.caption.font)
                        }
                    }
                    .foregroundStyle(Tokens.Text.secondary.color)

                    if let quote = first.quote, !quote.isEmpty {
                        Text(quote)
                            .font(.system(.subheadline, design: .serif))
                            .foregroundStyle(Tokens.Text.primary.color)
                            .padding(.horizontal, Tokens.Space.small)
                            .padding(.vertical, Tokens.Space.tight)
                            .background(
                                first.color.swatchColor.opacity(0.45),
                                in: .rect(cornerRadius: Tokens.Radius.small)
                            )
                    }

                    if let comment = first.comment,
                       !comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        HStack(alignment: .top, spacing: Tokens.Space.small) {
                            Image(systemName: "text.bubble")
                                .font(Tokens.Typography.caption.font)
                                .foregroundStyle(Tokens.Text.tertiary.color)
                                .padding(.top, 2)
                            Text(comment)
                                .font(Tokens.Typography.caption.font)
                                .foregroundStyle(Tokens.Text.secondary.color)
                        }
                    }

                    HStack(spacing: Tokens.Space.small) {
                        Button {
                            if let onDownload {
                                onDownload()
                            } else if let downloads {
                                Task { await downloads.fetchWaitingAttachments(tryAgain: true) }
                            } else {
                                openingReader = true
                            }
                        } label: {
                            Label(
                                source.formattedSize.map { String(localized: "Download PDF · \($0)") }
                                    ?? String(localized: "Download PDF"),
                                systemImage: "icloud.and.arrow.down"
                            )
                            .font(Tokens.Typography.label.font)
                            .foregroundStyle(Tokens.Interaction.actionForeground.color)
                            .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea)
                            .background(
                                Tokens.Interaction.actionFill.color,
                                in: .rect(cornerRadius: Tokens.Radius.control)
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("pdf.waiting.download")

                        Button {
                            openingReader = true
                        } label: {
                            Image(systemName: "highlighter")
                                .font(Tokens.Typography.body.font)
                                .foregroundStyle(Tokens.Text.primary.color)
                                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                                .background(
                                    Tokens.Canvas.surfaceActive.color,
                                    in: .rect(cornerRadius: Tokens.Radius.control)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(String(localized: "View synced highlights"))
                    }
                }
                .padding(Tokens.Space.inset)
                .background(Tokens.Canvas.background.color, in: .rect(cornerRadius: Tokens.Radius.card))
                .overlay(
                    RoundedRectangle(cornerRadius: Tokens.Radius.card)
                        .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                )
            } else {
                WaitingAttachment(
                    id: source.attachmentId,
                    symbol: "doc",
                    label: label,
                    detail: detail
                )
            }
        }
        .task(id: source.id) {
            guard let store = highlightStore else { return }
            highlights = (try? await store.listForSource(
                sourceKind: source.kind, sourceId: source.sourceId
            ))?.filter { $0.deletedAt == nil } ?? []
        }
        .fullScreenCover(isPresented: $openingReader, onDismiss: {
            Task { await refreshParentAfterDownload() }
        }) {
            PdfReaderView(
                source: source,
                store: highlightStore,
                filler: browse?.filler,
                initialPage: highlights.first.map { Int($0.page) },
                initialHighlightId: highlights.first?.id,
                requestSync: requestVaultSync,
                resolveLocalURL: { await resolveDownloadedURL() }
            )
        }
    }

    private func resolveDownloadedURL() async -> URL? {
        guard let reader = browse?.reader else { return nil }
        let url = await PdfHighlightSource.resolveLocalURL(for: source, reader: reader)
        if url != nil {
            await refreshParentAfterDownload()
        }
        return url
    }

    private func refreshParentAfterDownload() async {
        guard let downloads else { return }
        if source.kind == .fileNote {
            await downloads.loadFile()
        } else {
            await downloads.refreshAttachments()
        }
    }
}
