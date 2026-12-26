import MemryCore
import PDFKit
import SwiftUI

// Full interactive PDF reader screen (Paper F1, F2, F3b, F3c, F4a, F6, H5).
//
// Adapts strictly by horizontal size class (`LayoutWidth`):
// - Regular width (iPad): top page pill + side-by-side Highlights rail
//   (`Tokens.Size.rail`) that dismisses in one tap without recreating `PDFView`
//   or losing scroll/page position.
// - Compact width (iPhone): full-bleed PDFKit canvas + floating bottom pill
//   (`< page / total > | Find | Night | Highlights`) + Highlights bottom sheet.

struct PdfReaderView: View {
    @State private var model: PdfReaderViewModel
    let resolveLocalURL: () async -> URL?
    let onOpenNote: ((String) -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.vaultBrowse) private var browse
    @Environment(\.vaultSyncPasses) private var vaultSyncPasses
    @Environment(\.requestVaultSync) private var requestVaultSync

    @State private var showsHighlightsRail = false
    @State private var showsHighlightsSheet = false
    @State private var nightModeOverride: Bool?

    init(
        source: PdfHighlightSource,
        store: (any PdfHighlightsStoring)?,
        filler: (any VaultFilling)? = nil,
        initialPage: Int? = nil,
        initialHighlightId: String? = nil,
        requestSync: (@MainActor () -> Void)? = nil,
        resolveLocalURL: @escaping () async -> URL? = { nil },
        onOpenNote: ((String) -> Void)? = nil
    ) {
        _model = State(
            initialValue: PdfReaderViewModel(
                source: source,
                store: store,
                filler: filler,
                initialPage: initialPage,
                initialHighlightId: initialHighlightId,
                requestSync: requestSync
            )
        )
        self.resolveLocalURL = resolveLocalURL
        self.onOpenNote = onOpenNote
    }

    private var isRegular: Bool {
        LayoutWidth(horizontal: horizontalSizeClass, vertical: verticalSizeClass) == .regular
    }

    private var isNightReading: Bool {
        nightModeOverride ?? (colorScheme == .dark)
    }

    var body: some View {
        NavigationStack {
            HStack(spacing: 0) {
                readerColumn
                if isRegular, showsHighlightsRail {
                    Divider().overlay(Tokens.Line.border.color)
                    PdfHighlightsPanel(
                        model: model,
                        isSheet: false,
                        dismiss: { showsHighlightsRail = false },
                        onSelectHighlight: { model.jump(to: $0) }
                    )
                    .frame(width: Tokens.Size.rail)
                }
            }
            .background(
                (isNightReading ? Color(red: 0.07, green: 0.07, blue: 0.07) : Tokens.Canvas.surface.color)
                    .ignoresSafeArea()
            )
            .navigationTitle(model.source.displayTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbarItems }
            .task { await model.load() }
            .task(id: vaultSyncPasses) {
                await model.refreshHighlights()
                await model.refreshSyncBadge()
            }
            .sheet(isPresented: $showsHighlightsSheet) {
                PdfHighlightsPanel(
                    model: model,
                    isSheet: true,
                    dismiss: { showsHighlightsSheet = false },
                    onSelectHighlight: { item in
                        model.jump(to: item)
                        showsHighlightsSheet = false
                    }
                )
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
            }
            .sheet(item: $model.commentSheet) { sheet in
                PdfCommentSheet(model: model, sheet: sheet)
            }
            .sheet(item: $model.addToNoteTarget) { highlight in
                PdfAddToNoteSheet(
                    highlight: highlight,
                    onInserted: { receipt in
                        model.addToNoteTarget = nil
                        model.citationReceipt = receipt
                    },
                    onCancel: { model.addToNoteTarget = nil }
                )
            }
            .alert(
                String(localized: "PDF Highlights"),
                isPresented: Binding(
                    get: { model.actionError != nil },
                    set: { if !$0 { model.actionError = nil } }
                ),
                presenting: model.actionError
            ) { _ in
                Button("OK", role: .cancel) {}
            } message: { error in
                Text(error.text)
            }
        }
        .accessibilityIdentifier("pdf.reader")
    }

    // MARK: - Main Column

    private var readerColumn: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                if model.isFinding {
                    PdfFindBar(model: model)
                }
                if let url = model.source.fileURL {
                    PdfKitCanvasView(
                        url: url,
                        highlights: model.resolved,
                        selectedHighlightId: model.selectedHighlightId,
                        flashedHighlightId: model.flashedHighlightId,
                        nightMode: isNightReading,
                        interactive: true,
                        jumpTarget: model.jumpTarget,
                        findSelection: model.activeFindSelection,
                        onDocumentLoaded: { model.documentLoaded($0) },
                        onPageChanged: { current, total in
                            model.currentPage = current
                            model.totalPages = max(1, total)
                        },
                        onSelectionChanged: { model.activeSelection = $0 },
                        onMenuHighlightColor: { color in
                            guard let draft = model.activeSelection else { return }
                            Task { _ = await model.createHighlight(from: draft, color: color) }
                        },
                        onMenuComment: {
                            guard let draft = model.activeSelection else { return }
                            model.openCommentComposer(for: draft)
                        },
                        onTapHighlight: { highlightId in
                            model.selectedHighlightId = highlightId
                            if isRegular {
                                showsHighlightsRail = true
                            } else {
                                showsHighlightsSheet = true
                            }
                        }
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    PdfMissingBytesView(
                        source: model.source,
                        highlight: model.focusedHighlight,
                        isDownloading: model.isDownloadingPdf,
                        error: model.downloadError,
                        onDownload: {
                            Task { await model.downloadPdf(resolveURL: resolveLocalURL) }
                        }
                    )
                }
            }

            VStack(spacing: Tokens.Space.small) {
                if let draft = model.activeSelection, model.canEdit {
                    PdfSelectionActionBar(
                        onColor: { color in
                            Task { _ = await model.createHighlight(from: draft, color: color) }
                        },
                        onComment: {
                            model.openCommentComposer(for: draft)
                        },
                        onDismiss: { model.activeSelection = nil }
                    )
                }

                if let receipt = model.citationReceipt {
                    PdfActionToast(
                        message: receipt.mode.toastLabel,
                        actionTitle: String(localized: "Undo"),
                        action: {
                            Task {
                                if let editor = browse?.editor {
                                    try? await PdfCitationInserter.undo(receipt: receipt, editor: editor)
                                    requestVaultSync?()
                                }
                                model.citationReceipt = nil
                            }
                        },
                        dismiss: { model.citationReceipt = nil }
                    )
                } else if model.deletedToast != nil {
                    PdfActionToast(
                        message: String(localized: "Highlight deleted"),
                        actionTitle: String(localized: "Undo"),
                        action: { Task { await model.undoDelete() } },
                        dismiss: { model.deletedToast = nil }
                    )
                }

                if !isRegular, model.source.fileURL != nil {
                    PdfCompactBottomPill(
                        currentPage: model.currentPage,
                        totalPages: model.totalPages,
                        highlightCount: model.resolved.count,
                        isNightReading: isNightReading,
                        onStep: { model.stepPage(by: $0) },
                        onToggleFind: { model.isFinding.toggle() },
                        onToggleNight: { nightModeOverride = !isNightReading },
                        onOpenHighlights: { showsHighlightsSheet = true }
                    )
                }
            }
            .padding(.bottom, Tokens.Space.medium)
        }
    }

    // MARK: - Toolbar & Compact Pill

    @ToolbarContentBuilder
    private var toolbarItems: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Button("Close") { dismiss() }
                .accessibilityIdentifier("pdf.reader.close")
        }
        if isRegular, model.source.fileURL != nil {
            ToolbarItem(placement: .principal) {
                PdfPageStepperPill(
                    currentPage: model.currentPage,
                    totalPages: model.totalPages,
                    onStep: { model.stepPage(by: $0) }
                )
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    model.isFinding.toggle()
                } label: {
                    Image(systemName: "magnifyingglass")
                }
                .accessibilityLabel(String(localized: "Find in PDF"))

                Button {
                    nightModeOverride = !isNightReading
                } label: {
                    Image(systemName: isNightReading ? "sun.max" : "moon")
                }
                .accessibilityLabel(
                    isNightReading
                        ? String(localized: "Switch to light reading mode")
                        : String(localized: "Switch to night reading mode")
                )
                .accessibilityIdentifier("pdf.reader.nightToggle")

                Button {
                    showsHighlightsRail.toggle()
                } label: {
                    HStack(spacing: Tokens.Space.tight) {
                        Image(systemName: "highlighter")
                        if !model.resolved.isEmpty {
                            Text("\(model.resolved.count)")
                                .font(Tokens.Typography.caption.font)
                        }
                    }
                    .foregroundStyle(
                        showsHighlightsRail ? Tokens.Text.tint.color : Tokens.Text.primary.color
                    )
                }
                .accessibilityLabel(String(localized: "Highlights"))
                .accessibilityIdentifier("pdf.reader.highlightsToggle")
            }
        } else {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button {
                        nightModeOverride = !isNightReading
                    } label: {
                        Label(
                            isNightReading
                                ? String(localized: "Light reading mode")
                                : String(localized: "Night reading mode"),
                            systemImage: isNightReading ? "sun.max" : "moon"
                        )
                    }
                    Button {
                        showsHighlightsSheet = true
                    } label: {
                        Label(String(localized: "Highlights"), systemImage: "highlighter")
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel(String(localized: "Reader options"))
            }
        }
    }
}
