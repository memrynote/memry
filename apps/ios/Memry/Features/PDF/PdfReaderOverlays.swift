import MemryCore
import SwiftUI

// Auxiliary views for `PdfReaderView`:
// 1. Floating 5-color + Comment selection bar (Paper A4, F1, F3b)
// 2. Missing-PDF state with synced quote, comment & Download PDF button (Paper H5 State 3)
// 3. In-PDF find bar
// 4. Undo toast for highlight delete or citation insertion (Paper F4c)

/// Floating 5-color swatch bar + Comment button shown while PDF text is selected.
struct PdfSelectionActionBar: View {
    let onColor: (HighlightColor) -> Void
    let onComment: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: Tokens.Space.small) {
            ForEach(HighlightColor.allPalette, id: \.self) { color in
                Button {
                    onColor(color)
                } label: {
                    Circle()
                        .fill(color.swatchColor)
                        .frame(width: 24, height: 24)
                        .overlay(
                            Circle()
                                .stroke(color.borderColor, lineWidth: Tokens.Size.hairline)
                        )
                        .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Highlight \(color.displayName)"))
                .accessibilityIdentifier("pdf.selection.color.\(color)")
            }

            Divider()
                .frame(height: 22)
                .overlay(Tokens.Line.border.color)

            Button(action: onComment) {
                Label("Comment", systemImage: "text.bubble")
                    .font(Tokens.Typography.label.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .padding(.horizontal, Tokens.Space.small)
                    .frame(minHeight: Tokens.Size.minimumHitArea)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pdf.selection.comment")

            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.tertiary.color)
                    .frame(width: 32, height: Tokens.Size.minimumHitArea)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Clear selection"))
        }
        .padding(.horizontal, Tokens.Space.small)
        .background(Tokens.Canvas.background.color, in: Capsule())
        .overlay(Capsule().stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline))
        .shadow(color: Color.black.opacity(0.12), radius: 10, y: 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pdf.selection.bar")
    }
}

/// Paper H5 State 3: synced highlight and comment shown before the PDF bytes
/// are downloaded onto this device, with a Download PDF action.
struct PdfMissingBytesView: View {
    let source: PdfHighlightSource
    let highlight: PdfHighlightRecord?
    let isDownloading: Bool
    let error: UserFacingError?
    let onDownload: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.inset) {
                if let highlight {
                    VStack(alignment: .leading, spacing: Tokens.Space.medium) {
                        HStack(spacing: Tokens.Space.tight) {
                            Image(systemName: "doc.richtext")
                                .font(Tokens.Typography.caption.font)
                            Text(PdfCitationInserter.sourceLabel(
                                filename: source.filename, page: highlight.page
                            ))
                            .font(Tokens.Typography.caption.font)
                        }
                        .foregroundStyle(Tokens.Text.secondary.color)

                        if let quote = highlight.quote, !quote.isEmpty {
                            Text(quote)
                                .font(.system(.body, design: .serif))
                                .foregroundStyle(Tokens.Text.primary.color)
                                .padding(.horizontal, Tokens.Space.small)
                                .padding(.vertical, Tokens.Space.tight)
                                .background(
                                    highlight.color.swatchColor.opacity(0.45),
                                    in: .rect(cornerRadius: Tokens.Radius.small)
                                )
                        }

                        if let comment = highlight.comment,
                           !comment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            HStack(alignment: .top, spacing: Tokens.Space.small) {
                                Image(systemName: "text.bubble")
                                    .font(Tokens.Typography.caption.font)
                                    .foregroundStyle(Tokens.Text.tertiary.color)
                                    .padding(.top, 2)
                                Text(comment)
                                    .font(Tokens.Typography.supporting.font)
                                    .foregroundStyle(Tokens.Text.secondary.color)
                            }
                        }

                        Divider().overlay(Tokens.Line.border.color)

                        HStack(spacing: Tokens.Space.small) {
                            Image(systemName: "cloud")
                                .font(Tokens.Typography.caption.font)
                                .foregroundStyle(Tokens.Text.secondary.color)
                            Text("Comment synced")
                                .font(Tokens.Typography.label.font)
                                .foregroundStyle(Tokens.Text.primary.color)
                        }

                        Text("Download the PDF to open the original passage on this \(ThisDevice.noun).")
                            .font(Tokens.Typography.supporting.font)
                            .foregroundStyle(Tokens.Text.secondary.color)

                        if let error {
                            ErrorNotice(error: error, code: nil)
                        }

                        downloadButton
                    }
                    .padding(Tokens.Space.inset)
                    .background(Tokens.Canvas.background.color, in: .rect(cornerRadius: Tokens.Radius.panel))
                    .overlay(
                        RoundedRectangle(cornerRadius: Tokens.Radius.panel)
                            .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                    )
                } else {
                    ContentUnavailableView {
                        Label("PDF not downloaded yet", systemImage: "icloud.and.arrow.down")
                    } description: {
                        Text("Download the PDF to read and highlight on this \(ThisDevice.noun).")
                    } actions: {
                        downloadButton
                    }
                }
            }
            .padding(Tokens.Space.screenInline)
            .frame(maxWidth: Tokens.Size.form)
            .frame(maxWidth: .infinity)
        }
        .background(Tokens.Canvas.surface.color)
        .accessibilityIdentifier("pdf.missingBytes")
    }

    private var downloadButton: some View {
        Button(action: onDownload) {
            HStack(spacing: Tokens.Space.small) {
                if isDownloading {
                    ProgressView()
                        .tint(Tokens.Interaction.actionForeground.color)
                } else {
                    Image(systemName: "icloud.and.arrow.down")
                }
                Text(downloadTitle)
                    .font(Tokens.Typography.label.font)
            }
            .foregroundStyle(Tokens.Interaction.actionForeground.color)
            .frame(maxWidth: .infinity, minHeight: Tokens.Size.actionHeight)
            .background(Tokens.Interaction.actionFill.color, in: .rect(cornerRadius: Tokens.Radius.card))
        }
        .buttonStyle(.plain)
        .disabled(isDownloading)
        .accessibilityIdentifier("pdf.missingBytes.download")
    }

    private var downloadTitle: String {
        if isDownloading { return String(localized: "Downloading PDF…") }
        if let size = source.formattedSize {
            return String(localized: "Download PDF · \(size)")
        }
        return String(localized: "Download PDF")
    }
}

/// Compact in-PDF find bar.
struct PdfFindBar: View {
    @Bindable var model: PdfReaderViewModel

    var body: some View {
        HStack(spacing: Tokens.Space.small) {
            Image(systemName: "magnifyingglass")
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
            TextField(String(localized: "Find in document"), text: $model.findQuery)
                .font(Tokens.Typography.supporting.font)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .onSubmit { model.runFind() }
                .onChange(of: model.findQuery) { model.runFind() }
                .accessibilityIdentifier("pdf.find.input")

            if !model.findMatches.isEmpty {
                Text("\(model.findIndex + 1) / \(model.findMatches.count)")
                    .font(Tokens.Typography.technicalCaption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                Button { model.stepFind(by: -1) } label: {
                    Image(systemName: "chevron.up")
                        .frame(width: 32, height: Tokens.Size.minimumHitArea)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Previous match"))

                Button { model.stepFind(by: 1) } label: {
                    Image(systemName: "chevron.down")
                        .frame(width: 32, height: Tokens.Size.minimumHitArea)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Next match"))
            }

            Button {
                model.isFinding = false
                model.findQuery = ""
                model.runFind()
            } label: {
                Image(systemName: "xmark")
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .frame(width: 32, height: Tokens.Size.minimumHitArea)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Close find"))
        }
        .padding(.horizontal, Tokens.Space.medium)
        .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))
        .padding(.horizontal, Tokens.Space.inset)
        .padding(.vertical, Tokens.Space.small)
    }
}

/// Bottom dark confirmation toast matching Paper F4c ("Quote added | Undo").
struct PdfActionToast: View {
    let message: String
    let actionTitle: String
    let action: () -> Void
    let dismiss: () -> Void

    var body: some View {
        HStack(spacing: Tokens.Space.medium) {
            Image(systemName: "checkmark")
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Interaction.actionForeground.color)
                .accessibilityHidden(true)
            Text(message)
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Interaction.actionForeground.color)
            Spacer(minLength: 0)
            Button(actionTitle, action: action)
                .font(Tokens.Typography.label.font)
                .foregroundStyle(Tokens.Tint.base.color)
                .frame(minHeight: Tokens.Size.minimumHitArea)
            Button(action: dismiss) {
                Image(systemName: "xmark")
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Interaction.actionForeground.color.opacity(0.7))
                    .frame(width: 32, height: Tokens.Size.minimumHitArea)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Dismiss"))
        }
        .padding(.horizontal, Tokens.Space.inset)
        .background(Tokens.Interaction.actionFill.color, in: .rect(cornerRadius: Tokens.Radius.card))
        .shadow(color: Color.black.opacity(0.18), radius: 10, y: 4)
        .frame(maxWidth: Tokens.Size.form)
        .padding(.horizontal, Tokens.Space.inset)
    }
}
