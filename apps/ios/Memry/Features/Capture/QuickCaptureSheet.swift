import SwiftUI

// The capture sheet (Paper "Quick capture", flow A): write first, choose where
// it goes after. The text field has the focus the moment the sheet opens; the
// destination chips sit above the keyboard with Inbox picked, so saving
// something not yet sorted is one tap. A page's own "+" shows one kind and no
// chips.

struct QuickCaptureSheet: View {
    let kinds: [CaptureKind]
    let capture: QuickCapture
    /// Owned by the presenter's `QuickCapture`, so it outlives this sheet.
    @Bindable var draft: CaptureDraft
    let captured: (CaptureReceipt) -> Void
    /// Lens (#5981): the presenter closes this sheet and opens Scan document
    /// with the picked chip. `nil` hides its button.
    var scan: ((CaptureKind) -> Void)?

    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    /// The picked chip, or the first one offered.
    private var kind: CaptureKind {
        draft.kind.flatMap { kinds.contains($0) ? $0 : nil } ?? kinds.first ?? .note
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            TextField(
                kinds == [.journal] ? QuickCaptureCopy.journalPlaceholder : QuickCaptureCopy.placeholder,
                text: $draft.text,
                axis: .vertical
            )
            .font(Tokens.Typography.body.font)
            .foregroundStyle(Tokens.Text.primary.color)
            .lineLimit(3 ... 8)
            .focused($focused)
            .padding(.horizontal, Tokens.Space.screenInline)
            .padding(.top, Tokens.Space.section)
            .accessibilityIdentifier("capture.field")
            if draft.failed {
                Text(QuickCaptureCopy.failed)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .padding(.horizontal, Tokens.Space.screenInline)
                    .padding(.top, Tokens.Space.small)
            }
            Spacer(minLength: Tokens.Space.medium)
            HStack(spacing: Tokens.Space.small) {
                if kinds.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: Tokens.Space.small) {
                            ForEach(kinds) { option in chip(option) }
                        }
                    }
                } else {
                    Spacer()
                }
                if let scan {
                    scanButton(LensEntryCopy.scanDocument, LensEntryCopy.scanDocumentSymbol, id: "document") {
                        scan(kind)
                    }
                }
                // The system's camera input types into the draft, unsent (#6120).
                if CameraTextCapture.isAvailable {
                    scanButton(LensEntryCopy.scanText, LensEntryCopy.scanTextSymbol, id: "text") {
                        let wasFocused = focused
                        focused = true
                        Task { await CameraTextCapture.startInFirstResponder(wasFocused: wasFocused) }
                    }
                }
                SheetConfirmButton(label: QuickCaptureCopy.send, isEnabled: draft.canSave) { save() }
                    .accessibilityIdentifier("capture.send")
            }
            .padding(.horizontal, Tokens.Space.inset)
            .padding(.vertical, Tokens.Space.small)
        }
        .background(Tokens.Canvas.background.color)
        .presentationDetents([.height(240), .medium])
        .presentationDragIndicator(.visible)
        // A swipe-down mid-save would close the sheet before its receipt arrives.
        .interactiveDismissDisabled(draft.saving)
        .onAppear { focused = true }
    }

    private func chip(_ option: CaptureKind) -> some View {
        let isOn = option == kind
        return Button { draft.kind = option } label: {
            Text(option.title)
                .font(Tokens.Typography.supporting.font.weight(.medium))
                .foregroundStyle(isOn ? Tokens.Canvas.background.color : Tokens.Text.primary.color)
                .padding(.horizontal, Tokens.Space.medium)
                .frame(minHeight: Tokens.Size.minimumHitArea)
                .background(isOn ? Tokens.Text.primary.color : Tokens.Canvas.surface.color, in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? [.isButton, .isSelected] : .isButton)
        .accessibilityIdentifier("capture.kind.\(option.rawValue)")
    }

    private func scanButton(_ label: String, _ symbol: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(minWidth: Tokens.Size.minimumHitArea, minHeight: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(draft.saving)
        .accessibilityLabel(label)
        .accessibilityIdentifier("capture.scan.\(id)")
    }

    private func save() {
        guard draft.canSave else { return }
        let kind = kind
        Task {
            let receipt = await draft.save(as: kind) { await capture.capture($0, as: $1) }
            guard let receipt else { return }
            dismiss()
            captured(receipt)
        }
    }
}

/// The confirmation a capture leaves on the page it started from: what was
/// filed where, and a way to go there.
struct CaptureToast: View {
    let receipt: CaptureReceipt
    let view: () -> Void

    var body: some View {
        HStack(spacing: Tokens.Space.medium) {
            Text(receipt.message)
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(QuickCaptureCopy.view, action: view)
                .font(Tokens.Typography.supporting.font.weight(.semibold))
                .foregroundStyle(Tokens.Text.primary.color)
                .accessibilityIdentifier("capture.toast.view")
        }
        .padding(.horizontal, Tokens.Space.medium)
        .frame(minHeight: Tokens.Size.minimumHitArea)
        .chromeGlass(in: .capsule)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("capture.toast")
    }
}
