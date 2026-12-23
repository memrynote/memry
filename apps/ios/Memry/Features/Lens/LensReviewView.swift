import MemryCore
import SwiftUI

// Lens step 05 (#5978). Unified Lens review view: adaptive compact (iPhone /
// split-view / AX) and regular two-column (iPad) layout with page strip,
// 4 output modes, editable OCR preview, `LensDestinationPicker`, and bottom
// Save CTA with honest indeterminate progress and ErrorMapping alerts.

struct LensReviewView: View {
    @Bindable var model: LensViewModel
    let folders: [FolderSummary]
    let notes: [NoteSummary]
    let isDocumentScannerSupported: Bool
    let isCameraAvailable: Bool
    let onAddPages: (LensCaptureSource) -> Void
    let onSaved: (LensReceipt) -> Void
    let onCancel: () -> Void
    var today: String = LensDestination.defaultJournalDate()
    var defaultFolder: String? = LocalSettings.shared.newNotesFolder
    var isFeatureOn: (AppFeature) -> Bool = { LocalSettings.shared.isOn($0) }

    @FocusState private var isOCREditorFocused: Bool
    @State private var pendingDiscard: LensDiscardIntent?
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var layoutWidth: LayoutWidth {
        LayoutWidth(horizontal: horizontalSizeClass, vertical: verticalSizeClass)
    }

    private var useTwoColumnLayout: Bool {
        layoutWidth == .regular && !dynamicTypeSize.isAccessibilitySize
    }

    var body: some View {
        NavigationStack {
            Group {
                if useTwoColumnLayout {
                    regularTwoColumnContent
                } else {
                    compactScrollContent
                }
            }
            .background(Tokens.Canvas.background.color)
            .navigationTitle("Review scan")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbarContent }
        }
        .alert(
            model.saveState.failure?.title ?? "",
            isPresented: saveFailurePresented
        ) {
            Button("OK", role: .cancel) { model.dismissSaveFailure() }
        } message: {
            Text(model.saveState.failure?.guidance ?? "")
        }
        .confirmationDialog(
            pendingDiscard?.title ?? "",
            isPresented: Binding(
                get: { pendingDiscard != nil },
                set: { if !$0 { pendingDiscard = nil } }
            ),
            titleVisibility: .visible,
            presenting: pendingDiscard
        ) { intent in
            Button(intent.confirmTitle, role: .destructive) { discard(intent) }
            Button("Keep editing", role: .cancel) {}
        } message: { _ in
            Text("Your scanned pages and recognized text will be discarded.")
        }
        .calmAnimation(.fast, value: model.outputMode)
        .calmAnimation(.fast, value: model.ocrState.isRunning)
    }

    // MARK: - Compact & Regular Layouts

    private var compactScrollContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.section) {
                pageStrip(previewHeight: 240)
                outputModeSection
                if model.outputMode.includesText {
                    LensOCRPreviewSection(model: model, isEditorFocused: $isOCREditorFocused)
                }
                destinationSection
            }
            .padding(.horizontal, Tokens.Space.inset)
            .padding(.vertical, Tokens.Space.medium)
            .measuredColumn(Tokens.Size.reading)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom) { saveFooter }
    }

    private var regularTwoColumnContent: some View {
        HStack(spacing: 0) {
            ScrollView {
                pageStrip(previewHeight: 420)
                    .padding(Tokens.Space.section)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            Rectangle()
                .fill(Tokens.Line.border.color)
                .frame(width: Tokens.Size.hairline)

            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: Tokens.Space.section) {
                        outputModeSection
                        if model.outputMode.includesText {
                            LensOCRPreviewSection(model: model, isEditorFocused: $isOCREditorFocused)
                        }
                        destinationSection
                    }
                    .padding(Tokens.Space.section)
                }
                .scrollDismissesKeyboard(.interactively)
                saveFooter
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    // MARK: - Sections

    private func pageStrip(previewHeight: CGFloat) -> some View {
        LensPageStripView(
            pages: model.pages,
            selectedPageId: $model.selectedPageId,
            previewHeight: previewHeight,
            isEditingEnabled: !model.saveState.isBusy,
            onRemove: { model.removePage(id: $0) },
            onMove: { model.movePage(fromOffsets: $0, toOffset: $1) },
            onMoveStep: { model.movePage(id: $0, by: $1) }
        )
    }

    private var outputModeSection: some View {
        let columns = dynamicTypeSize.isAccessibilitySize
            ? [GridItem(.flexible())]
            : [GridItem(.flexible(), spacing: Tokens.Space.small), GridItem(.flexible(), spacing: Tokens.Space.small)]
        return VStack(alignment: .leading, spacing: Tokens.Space.medium) {
            Text("Save as")
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            LazyVGrid(columns: columns, alignment: .leading, spacing: Tokens.Space.small) {
                ForEach(LensOutputMode.allCases) { mode in
                    modeButton(for: mode)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("lens.review.outputModes")
    }

    private func modeButton(for mode: LensOutputMode) -> some View {
        let isSelected = model.outputMode == mode
        let label = mode.title(pageCount: model.pages.count)
        return Button {
            model.outputMode = mode
        } label: {
            HStack(spacing: Tokens.Space.small) {
                Image(systemName: mode.systemImage)
                    .font(Tokens.Typography.supporting.font)
                    .accessibilityHidden(true)
                Text(label)
                    .font(Tokens.Typography.supporting.font.weight(.medium))
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .foregroundStyle(isSelected ? Tokens.Canvas.background.color : Tokens.Text.primary.color)
            .padding(.horizontal, Tokens.Space.medium)
            .padding(.vertical, Tokens.Space.small)
            .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea, alignment: .leading)
            .background(
                isSelected ? Tokens.Text.primary.color : Tokens.Canvas.surface.color,
                in: .rect(cornerRadius: Tokens.Radius.control)
            )
            .overlay {
                if !isSelected {
                    RoundedRectangle(cornerRadius: Tokens.Radius.control)
                        .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("lens.mode.\(mode.rawValue)")
    }
}

private extension LensReviewView {
    var destinationSection: some View {
        LensDestinationPicker(
            destination: $model.destination,
            currentNote: model.request.currentNote,
            suggestedTitle: model.suggestedTitle,
            folders: folders,
            notes: notes,
            today: today,
            defaultFolder: defaultFolder,
            isFeatureOn: isFeatureOn
        )
    }

    var saveFooter: some View {
        VStack(spacing: 0) {
            Rectangle()
                .fill(Tokens.Line.border.color)
                .frame(height: Tokens.Size.hairline)
            Button {
                isOCREditorFocused = false
                Task {
                    if let receipt = await model.save() {
                        onSaved(receipt)
                    }
                }
            } label: {
                HStack(spacing: Tokens.Space.small) {
                    if model.saveState == .buildingPDF || model.saveState == .saving {
                        ProgressView()
                            .controlSize(.small)
                            .tint(Tokens.Interaction.actionForeground.color)
                    }
                    Text(saveButtonTitle)
                }
            }
            .memryPrimaryAction()
            .disabled(!model.canSave)
            .accessibilityIdentifier("lens.review.save")
            .padding(.horizontal, Tokens.Space.inset)
            .padding(.vertical, Tokens.Space.medium)
            .measuredColumn(Tokens.Size.reading)
        }
        .background(Tokens.Canvas.background.color)
    }

    var saveButtonTitle: String {
        switch model.saveState {
        case .buildingPDF: String(localized: "Building searchable PDF...")
        case .saving: String(localized: "Saving...")
        case .saved: String(localized: "Saved")
        case .idle, .failed: String(localized: "Save")
        }
    }

    // MARK: - Toolbar & bindings

    @ToolbarContentBuilder
    var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button(LensCopy.cancel) {
                isOCREditorFocused = false
                pendingDiscard = .cancel
            }
            .disabled(model.saveState.isBusy)
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                if isDocumentScannerSupported {
                    Button {
                        onAddPages(.documentScan)
                    } label: {
                        Label("Scan more", systemImage: "doc.viewfinder")
                    }
                }
                if isCameraAvailable {
                    Button {
                        onAddPages(.cameraPhoto)
                    } label: {
                        Label("Take photo", systemImage: "camera")
                    }
                }
                Button {
                    onAddPages(.photoLibrary)
                } label: {
                    Label("Choose photos", systemImage: "photo.on.rectangle")
                }
                Divider()
                Button(role: .destructive) {
                    pendingDiscard = .retakeAll
                } label: {
                    Label("Retake all", systemImage: "arrow.counterclockwise")
                }
            } label: {
                Label("Add page", systemImage: "plus")
            }
            .disabled(model.saveState.isBusy || model.remainingPageCapacity == 0)
            .accessibilityLabel("Add page")
            .accessibilityIdentifier("lens.review.addPage")
        }
        if isOCREditorFocused {
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") { isOCREditorFocused = false }
            }
        }
    }

    func discard(_ intent: LensDiscardIntent) {
        switch intent {
        case .cancel: onCancel()
        case .retakeAll: model.retakeAll()
        }
    }

    var saveFailurePresented: Binding<Bool> {
        Binding(
            get: { model.saveState.failure != nil },
            set: { if !$0 { model.dismissSaveFailure() } }
        )
    }
}

/// Destructive review actions confirmed first. Review only shows with pages,
/// so both always have pages (and possibly edited text) to lose.
enum LensDiscardIntent: Equatable {
    case cancel
    case retakeAll

    var title: String {
        switch self {
        case .cancel: String(localized: "Discard this scan?")
        case .retakeAll: String(localized: "Retake all pages?")
        }
    }

    var confirmTitle: String {
        switch self {
        case .cancel: String(localized: "Discard")
        case .retakeAll: String(localized: "Retake all")
        }
    }
}
