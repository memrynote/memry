import MemryCore
import SwiftUI
import UIKit

// Offline comment authoring & editing sheet (Paper F3c, H5 State 1 & 2).
// Persists locally first; on write failure keeps the sheet and draft intact
// with Copy text and Try again recovery actions.

/// State for the offline comment composer/editor sheet.
struct PdfCommentSheetState: Identifiable, Equatable {
    enum Mode: Equatable {
        case existing(PdfHighlightRecord)
        case newSelection(PdfSelectionDraft, HighlightColor)
    }

    let id = UUID()
    let mode: Mode
    var draftText: String
    var saveError: UserFacingError?
    var isSaving = false

    var quote: String? {
        switch mode {
        case let .existing(record): record.quote
        case let .newSelection(draft, _): draft.quote
        }
    }

    var color: HighlightColor {
        switch mode {
        case let .existing(record): record.color
        case let .newSelection(_, color): color
        }
    }

    var page: UInt32 {
        switch mode {
        case let .existing(record): record.page
        case let .newSelection(draft, _): draft.page
        }
    }

    var hasExistingComment: Bool {
        if case let .existing(record) = mode {
            return !(record.comment ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return false
    }
}

struct PdfCommentSheet: View {
    @Bindable var model: PdfReaderViewModel
    let sheet: PdfCommentSheetState
    @FocusState private var isFocused: Bool
    @State private var copiedDraft = false

    private var draftBinding: Binding<String> {
        Binding(
            get: { model.commentSheet?.draftText ?? sheet.draftText },
            set: { model.commentSheet?.draftText = $0 }
        )
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.Space.inset) {
                    quoteHeader
                    commentEditor
                    if let error = sheet.saveError {
                        saveFailureCard(error)
                    }
                    syncStatusLine
                    if sheet.hasExistingComment, case let .existing(record) = sheet.mode {
                        Button(role: .destructive) {
                            Task { await model.deleteComment(highlightId: record.id) }
                        } label: {
                            Label("Delete comment", systemImage: "trash")
                                .font(Tokens.Typography.supporting.font)
                        }
                        .frame(minHeight: Tokens.Size.minimumHitArea)
                        .accessibilityIdentifier("pdf.comment.delete")
                    }
                }
                .padding(Tokens.Space.inset)
            }
            .background(Tokens.Canvas.background.color)
            .navigationTitle("Comment")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { model.commentSheet = nil }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        Task { await model.saveCommentSheet() }
                    }
                    .fontWeight(.semibold)
                    .foregroundStyle(Tokens.Text.tint.color)
                    .disabled(sheet.isSaving)
                    .accessibilityIdentifier("pdf.comment.save")
                }
            }
            .onAppear { isFocused = true }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var quoteHeader: some View {
        HStack(alignment: .top, spacing: Tokens.Space.medium) {
            RoundedRectangle(cornerRadius: 2)
                .fill(sheet.color.borderColor)
                .frame(width: 3)
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                if let quote = sheet.quote, !quote.isEmpty {
                    Text(quote)
                        .font(.system(.body, design: .serif))
                        .foregroundStyle(Tokens.Text.primary.color)
                        .lineLimit(4)
                }
                HStack(spacing: Tokens.Space.tight) {
                    Image(systemName: "doc.richtext")
                        .font(Tokens.Typography.caption.font)
                    Text(PdfCitationInserter.sourceLabel(
                        filename: model.source.filename, page: sheet.page
                    ))
                    .font(Tokens.Typography.caption.font)
                }
                .foregroundStyle(Tokens.Text.tint.color)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var commentEditor: some View {
        ZStack(alignment: .topLeading) {
            if draftBinding.wrappedValue.isEmpty {
                Text("Add a comment…")
                    .font(Tokens.Typography.body.font)
                    .foregroundStyle(Tokens.Text.tertiary.color)
                    .padding(.horizontal, Tokens.Space.medium)
                    .padding(.vertical, Tokens.Space.medium)
                    .allowsHitTesting(false)
            }
            TextEditor(text: draftBinding)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .scrollContentBackground(.hidden)
                .focused($isFocused)
                .frame(minHeight: 120)
                .padding(Tokens.Space.small)
                .accessibilityLabel(String(localized: "Highlight comment"))
                .accessibilityIdentifier("pdf.comment.editor")
        }
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.card))
        .overlay(
            RoundedRectangle(cornerRadius: Tokens.Radius.card)
                .stroke(
                    sheet.saveError != nil
                        ? Tokens.Interaction.destructive.color
                        : Tokens.Line.border.color,
                    lineWidth: Tokens.Size.hairline
                )
        )
    }

    /// Paper H5 State 1: keep draft open, offer Copy text + Try again.
    private func saveFailureCard(_ error: UserFacingError) -> some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            Label("Couldn't save this comment", systemImage: "exclamationmark.circle")
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Interaction.destructive.color)
            Text(error.guidance ?? String(localized: "Try again or copy your text before leaving."))
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            HStack(spacing: Tokens.Space.small) {
                Button {
                    UIPasteboard.general.string = draftBinding.wrappedValue
                    copiedDraft = true
                } label: {
                    Label(
                        copiedDraft ? String(localized: "Copied") : String(localized: "Copy text"),
                        systemImage: copiedDraft ? "checkmark" : "doc.on.doc"
                    )
                    .font(Tokens.Typography.label.font)
                }
                .memrySecondaryAction()
                Spacer(minLength: 0)
                Button("Try again") {
                    Task { await model.saveCommentSheet() }
                }
                .memryPrimaryAction()
            }
        }
        .padding(Tokens.Space.medium)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.card))
    }

    private var syncStatusLine: some View {
        HStack(spacing: Tokens.Space.small) {
            Image(systemName: model.syncBadge.symbol)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
                .accessibilityHidden(true)
            Text(model.syncBadge.label)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pdf.comment.syncStatus")
    }
}
