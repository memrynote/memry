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
                    ocrPreviewSection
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
                            ocrPreviewSection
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
    var ocrPreviewSection: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            ocrHeader
            switch model.ocrState {
            case .idle:
                EmptyView()
            case let .running(completed, total):
                ocrRunningRow(completed: completed, total: total)
            case let .failed(error):
                ErrorNotice(error: error, code: nil)
                Button("Retry text recognition") { model.retryOCR() }
                    .memrySecondaryAction()
                    .accessibilityIdentifier("lens.review.retryOCR")
            case .ready:
                if model.ocrFoundNoText && !model.hasRecognizedOrEditedText {
                    noTextNotice
                }
                ocrEditorBox
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    var ocrHeader: some View {
        let headerLayout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Tokens.Space.tight))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.small))
        return headerLayout {
            Text("Recognized text")
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            if !dynamicTypeSize.isAccessibilitySize { Spacer(minLength: 0) }
            if case .ready = model.ocrState, model.hasRecognizedOrEditedText {
                Text("Editable before saving")
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.tertiary.color)
            }
        }
    }

    func ocrRunningRow(completed: Int, total: Int) -> some View {
        HStack(spacing: Tokens.Space.small) {
            ProgressView()
                .controlSize(.small)
            Text(total > 1 ? "Recognizing text (\(completed) of \(total))..." : "Recognizing text...")
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Tokens.Space.medium)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("lens.review.ocrProgress")
    }

    var noTextNotice: some View {
        HStack(alignment: .top, spacing: Tokens.Space.small) {
            Image(systemName: "text.magnifyingglass")
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                Text("No text was found on this scan.")
                    .font(Tokens.Typography.supporting.font.weight(.medium))
                    .foregroundStyle(Tokens.Text.primary.color)
                Text(
                    model.outputMode == .ocrText
                        ? "Type text below to save as text, or switch to Searchable PDF or Image."
                        : "Your document will still be saved. You can also type notes below."
                )
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Tokens.Space.medium)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
        .overlay {
            RoundedRectangle(cornerRadius: Tokens.Radius.control)
                .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("lens.review.ocrEmptyNotice")
    }

    var ocrEditorBox: some View {
        TextEditor(text: $model.editableText)
            .focused($isOCREditorFocused)
            .font(Tokens.Typography.body.font)
            .foregroundStyle(Tokens.Text.primary.color)
            .scrollContentBackground(.hidden)
            .padding(Tokens.Space.small)
            .frame(minHeight: 112, maxHeight: 200)
            .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
            .overlay {
                RoundedRectangle(cornerRadius: Tokens.Radius.control)
                    .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
            }
            .accessibilityLabel("Recognized text")
            .accessibilityIdentifier("lens.review.ocrEditor")
    }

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
                    if model.saveState.isBusy {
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
        case .buildingPDF: "Building searchable PDF..."
        case .saving: "Saving..."
        case .idle, .failed: "Save"
        }
    }

    // MARK: - Toolbar & bindings

    @ToolbarContentBuilder
    var toolbarContent: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) {
            Button(LensCopy.cancel) {
                isOCREditorFocused = false
                onCancel()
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
                    model.retakeAll()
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

    var saveFailurePresented: Binding<Bool> {
        Binding(
            get: { model.saveState.failure != nil },
            set: { if !$0 { model.dismissSaveFailure() } }
        )
    }
}
