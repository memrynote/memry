import MemryCore
import SwiftUI
import UIKit

// Shared Highlights panel (Paper F2 on iPad regular width, Paper F4a in iPhone
// sheet): search, color filter, jump to passage, `+ Add to note`, copy link,
// comment/recolor/delete actions, and honest sync status footer (Paper H5).

struct PdfHighlightsPanel: View {
    @Bindable var model: PdfReaderViewModel
    let isSheet: Bool
    let dismiss: () -> Void
    let onSelectHighlight: (ResolvedPdfHighlight) -> Void

    @State private var copiedHighlightId: String?

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider().overlay(Tokens.Line.border.color)
            searchAndFilterBar
            contentList
            Divider().overlay(Tokens.Line.border.color)
            syncFooter
        }
        .background(Tokens.Canvas.background.color)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pdf.highlights.panel")
    }

    private var header: some View {
        HStack(spacing: Tokens.Space.small) {
            Text("Highlights")
                .font(Tokens.Typography.sectionTitle.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            colorFilterMenu
            if isSheet {
                Button("Done", action: dismiss)
                    .font(Tokens.Typography.label.font)
                    .foregroundStyle(Tokens.Text.tint.color)
                    .frame(minWidth: Tokens.Size.minimumHitArea, minHeight: Tokens.Size.minimumHitArea)
                    .accessibilityIdentifier("pdf.highlights.done")
            } else {
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .font(Tokens.Typography.label.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Close highlights"))
                .accessibilityIdentifier("pdf.highlights.close")
            }
        }
        .padding(.horizontal, Tokens.Space.inset)
        .padding(.vertical, Tokens.Space.small)
    }

    private var colorFilterMenu: some View {
        Menu {
            Button {
                model.colorFilter = nil
            } label: {
                if model.colorFilter == nil {
                    Label("All colors", systemImage: "checkmark")
                } else {
                    Text("All colors")
                }
            }
            ForEach(HighlightColor.allPalette, id: \.self) { color in
                Button {
                    model.colorFilter = color
                } label: {
                    if model.colorFilter == color {
                        Label(color.displayName, systemImage: "checkmark")
                    } else {
                        Text(color.displayName)
                    }
                }
            }
        } label: {
            Image(systemName: model.colorFilter == nil
                  ? "line.3.horizontal.decrease"
                  : "line.3.horizontal.decrease.circle.fill")
                .font(Tokens.Typography.body.font)
                .foregroundStyle(
                    model.colorFilter == nil ? Tokens.Text.secondary.color : Tokens.Text.tint.color
                )
                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .accessibilityLabel(String(localized: "Filter highlights by color"))
        .accessibilityIdentifier("pdf.highlights.filter")
    }

    private var searchAndFilterBar: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.small) {
            HStack(spacing: Tokens.Space.small) {
                Image(systemName: "magnifyingglass")
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.tertiary.color)
                    .accessibilityHidden(true)
                TextField(
                    String(localized: "Find in highlights"),
                    text: $model.searchQuery
                )
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityIdentifier("pdf.highlights.search")
                if !model.searchQuery.isEmpty {
                    Button {
                        model.searchQuery = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(Tokens.Text.tertiary.color)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "Clear search"))
                }
            }
            .padding(.horizontal, Tokens.Space.medium)
            .padding(.vertical, Tokens.Space.small)
            .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.control))

            if let activeColor = model.colorFilter {
                HStack(spacing: Tokens.Space.tight) {
                    Circle()
                        .fill(activeColor.swatchColor)
                        .frame(width: 8, height: 8)
                    Text(activeColor.displayName)
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    Button {
                        model.colorFilter = nil
                    } label: {
                        Image(systemName: "xmark")
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.tertiary.color)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "Clear color filter"))
                }
                .padding(.horizontal, Tokens.Space.small)
                .padding(.vertical, Tokens.Space.tight)
                .background(Tokens.Canvas.surfaceActive.color, in: Capsule())
            }
        }
        .padding(.horizontal, Tokens.Space.inset)
        .padding(.vertical, Tokens.Space.small)
    }

    @ViewBuilder
    private var contentList: some View {
        let items = model.filteredHighlights
        if items.isEmpty {
            VStack(spacing: Tokens.Space.small) {
                Image(systemName: "highlighter")
                    .font(Tokens.Typography.sectionTitle.font)
                    .foregroundStyle(Tokens.Text.tertiary.color)
                Text(model.resolved.isEmpty
                     ? String(localized: "No highlights yet")
                     : String(localized: "No matching highlights"))
                    .font(Tokens.Typography.heading.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                Text(model.resolved.isEmpty
                     ? String(localized: "Select text in the PDF to highlight or add a comment.")
                     : String(localized: "Try another search term or color filter."))
                    .font(Tokens.Typography.supporting.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .multilineTextAlignment(.center)
            }
            .padding(Tokens.Space.section)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: Tokens.Space.medium) {
                    ForEach(items) { item in
                        highlightRow(item)
                    }
                }
                .padding(Tokens.Space.inset)
            }
        }
    }

    private func highlightRow(_ item: ResolvedPdfHighlight) -> some View {
        let isSelected = model.selectedHighlightId == item.id
        let record = item.record
        let comment = record.comment?.trimmingCharacters(in: .whitespacesAndNewlines)

        return VStack(alignment: .leading, spacing: Tokens.Space.small) {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                HStack(spacing: Tokens.Space.small) {
                    Circle()
                        .fill(record.color.swatchColor)
                        .frame(width: 10, height: 10)
                        .accessibilityHidden(true)
                    Text(String(localized: "Page \(Int(item.page))"))
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    if record.kind == .area {
                        Text(String(localized: "Area"))
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.secondary.color)
                            .padding(.horizontal, Tokens.Space.tight)
                            .padding(.vertical, 2)
                            .background(Tokens.Canvas.surfaceActive.color, in: Capsule())
                    }
                    Spacer(minLength: 0)
                    overflowMenu(for: record)
                }

                if let quote = record.quote, !quote.isEmpty {
                    Text(quote)
                        .font(.system(.subheadline, design: .serif))
                        .foregroundStyle(Tokens.Text.primary.color)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(String(localized: "Area highlight on page \(Int(item.page))"))
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                }

                if let comment, !comment.isEmpty {
                    HStack(alignment: .top, spacing: Tokens.Space.small) {
                        Image(systemName: "text.bubble")
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.tertiary.color)
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        Text(comment)
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.secondary.color)
                            .multilineTextAlignment(.leading)
                    }
                    .padding(.top, Tokens.Space.tight)
                }
            }
            .padding(Tokens.Space.medium)
            .background(
                isSelected ? Tokens.Canvas.surface.color : Color.clear,
                in: .rect(cornerRadius: Tokens.Radius.card)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Tokens.Radius.card)
                    .stroke(
                        isSelected ? Tokens.Line.border.color : Color.clear,
                        lineWidth: Tokens.Size.hairline
                    )
            )
            .contentShape(.rect)
            .onTapGesture {
                onSelectHighlight(item)
            }
            .accessibilityElement(children: .combine)
            .accessibilityHint(String(localized: "Jumps to page \(Int(item.page))"))
            .accessibilityIdentifier("pdf.highlight.row.\(record.id)")

            if isSelected {
                selectedActionsRow(for: record)
            }
        }
    }

    private func selectedActionsRow(for record: PdfHighlightRecord) -> some View {
        HStack(spacing: Tokens.Space.small) {
            Button {
                model.addToNoteTarget = record
            } label: {
                Label("Add to note", systemImage: "plus")
                    .font(Tokens.Typography.label.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .padding(.horizontal, Tokens.Space.medium)
                    .frame(minHeight: Tokens.Size.minimumHitArea)
                    .background(Tokens.Canvas.background.color, in: .rect(cornerRadius: Tokens.Radius.control))
                    .overlay(
                        RoundedRectangle(cornerRadius: Tokens.Radius.control)
                            .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                    )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pdf.highlight.addToNote")

            Spacer(minLength: 0)

            Button {
                UIPasteboard.general.string = PdfAnchorBridge.uri(for: record.id)
                copiedHighlightId = record.id
            } label: {
                Image(systemName: copiedHighlightId == record.id ? "checkmark" : "link")
                    .font(Tokens.Typography.body.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Copy highlight link"))
            .accessibilityIdentifier("pdf.highlight.copyLink")

            overflowMenu(for: record)
        }
        .padding(.horizontal, Tokens.Space.tight)
    }

    private func overflowMenu(for record: PdfHighlightRecord) -> some View {
        Menu {
            if model.canEdit {
                Button(
                    (record.comment ?? "").isEmpty
                        ? String(localized: "Add comment")
                        : String(localized: "Edit comment"),
                    systemImage: "text.bubble"
                ) {
                    model.openCommentEditor(for: record)
                }
                Menu("Color", systemImage: "paintpalette") {
                    ForEach(HighlightColor.allPalette, id: \.self) { color in
                        Button {
                            Task { await model.recolor(highlightId: record.id, color: color) }
                        } label: {
                            if record.color == color {
                                Label(color.displayName, systemImage: "checkmark")
                            } else {
                                Text(color.displayName)
                            }
                        }
                    }
                }
            }
            Button("Add to note", systemImage: "doc.badge.plus") {
                model.addToNoteTarget = record
            }
            Button("Copy link", systemImage: "link") {
                UIPasteboard.general.string = PdfAnchorBridge.uri(for: record.id)
                copiedHighlightId = record.id
            }
            if model.canEdit {
                Divider()
                Button("Delete highlight", systemImage: "trash", role: .destructive) {
                    Task { await model.softDelete(highlightId: record.id) }
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                .contentShape(.rect)
        }
        .accessibilityLabel(String(localized: "Highlight options"))
    }

    private var syncFooter: some View {
        HStack(spacing: Tokens.Space.small) {
            Image(systemName: model.syncBadge.symbol)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.tertiary.color)
                .accessibilityHidden(true)
            Text(model.syncBadge.label)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Tokens.Space.inset)
        .padding(.vertical, Tokens.Space.medium)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("pdf.highlights.syncStatus")
    }
}
