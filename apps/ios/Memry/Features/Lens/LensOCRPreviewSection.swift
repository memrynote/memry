import SwiftUI

// Lens step 05 (#5978). Recognized-text section of `LensReviewView`: OCR
// progress, failure retry, empty-text notice, the stale-edit notice, and the
// editable text box.

struct LensOCRPreviewSection: View {
    @Bindable var model: LensViewModel
    var isEditorFocused: FocusState<Bool>.Binding

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            header
            switch model.ocrState {
            case .idle:
                EmptyView()
            case let .running(completed, total):
                runningRow(completed: completed, total: total)
            case let .failed(error):
                ErrorNotice(error: error, code: nil)
                Button("Retry text recognition") { model.retryOCR() }
                    .memrySecondaryAction()
                    .accessibilityIdentifier("lens.review.retryOCR")
            case .ready:
                if model.ocrFoundNoText && !model.hasRecognizedOrEditedText {
                    noTextNotice
                }
                if model.isEditedTextStale {
                    staleTextNotice
                }
                editorBox
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var header: some View {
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

    private func runningRow(completed: Int, total: Int) -> some View {
        HStack(spacing: Tokens.Space.small) {
            ProgressView()
                .controlSize(.small)
            Text(
                total > 1
                    ? String(localized: "Recognizing text (\(completed) of \(total))...")
                    : String(localized: "Recognizing text...")
            )
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Tokens.Space.medium)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("lens.review.ocrProgress")
    }

    private var noTextNotice: some View {
        notice(
            symbol: "text.magnifyingglass",
            title: String(localized: "No text was found on this scan."),
            detail: model.outputMode == .ocrText
                ? String(localized: "Type text below to save as text, or switch to Searchable PDF or Image.")
                : String(localized: "Your document will still be saved. You can also type notes below.")
        )
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("lens.review.ocrEmptyNotice")
    }

    private var staleTextNotice: some View {
        notice(
            symbol: "arrow.triangle.2.circlepath",
            title: String(localized: "Text was edited"),
            detail: String(localized: """
                The pages changed after your edits. Save keeps your edits, \
                or update to use the text from the current pages.
                """)
        ) {
            Button("Update from pages") { model.applyAssembledOCRText() }
                .memrySecondaryAction()
                .accessibilityIdentifier("lens.review.updateTextFromPages")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("lens.review.staleTextNotice")
    }

    private func notice(
        symbol: String,
        title: String,
        detail: String,
        @ViewBuilder action: () -> some View = { EmptyView() }
    ) -> some View {
        HStack(alignment: .top, spacing: Tokens.Space.small) {
            Image(systemName: symbol)
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                Text(title)
                    .font(Tokens.Typography.supporting.font.weight(.medium))
                    .foregroundStyle(Tokens.Text.primary.color)
                Text(detail)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                action()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Tokens.Space.medium)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
        .overlay {
            RoundedRectangle(cornerRadius: Tokens.Radius.control)
                .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
        }
    }

    private var editorBox: some View {
        TextEditor(text: $model.editableText)
            .focused(isEditorFocused)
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
}
