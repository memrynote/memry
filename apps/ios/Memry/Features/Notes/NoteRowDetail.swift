import Foundation
import MemryCore
import SwiftUI

// The detailed note row (#6317): the modified date and up to two tags above
// the title, and the body's first lines under it, drawn with their marks.

/// How the browse list draws a note. Stored under `notes.rowStyle`; an
/// unknown stored value reads as compact.
enum NoteRowStyle: String, CaseIterable, Identifiable {
    case compact
    case detailed

    static let storageKey = "notes.rowStyle"

    var id: String { rawValue }

    var label: LocalizedStringKey {
        switch self {
        case .compact: "Compact"
        case .detailed: "Detailed"
        }
    }
}

/// A note's tags and rendered preview, built once per reindex by
/// `VaultBrowseViewModel.loadDetails` rather than on every row draw.
struct NoteRowDetail {
    let tags: [String]
    let preview: AttributedString

    /// The note's two tags at most, and its preview runs drawn as the page
    /// draws them, with the links taken out: the whole row opens the note,
    /// and a tap on a word must not open something else.
    init(_ detail: NoteListDetail) {
        tags = Array(detail.tags.prefix(2))
        var preview = AttributedString()
        for run in detail.preview {
            var piece = NoteInline.attributed(run, base: Tokens.Typography.caption.font)
            if NoteInline.isPlainText(run) { Self.drawLiteralWikiLinks(in: &piece) }
            preview.append(piece)
        }
        preview.link = nil
        self.preview = preview
    }

    /// `[[Note]]` and `[[Note|alias]]` typed as text (#3318) show their words
    /// in the link ink. The editor keeps the brackets because the user edits
    /// those characters; a read-only preview shows what the link says.
    private static func drawLiteralWikiLinks(in piece: inout AttributedString) {
        for match in WikiTarget.literals(in: String(piece.characters)).reversed() {
            guard let range = Range(match.range, in: piece) else { continue }
            var link = AttributedString(match.label)
            link.font = Tokens.Typography.caption.font.weight(.semibold)
            link.foregroundColor = Tokens.Text.tint.color
            piece.replaceSubrange(range, with: link)
        }
    }

    /// Today's time, else the day, with the year only when it is not this one.
    static func date(_ epochMs: Int64?, now: Date = .now) -> String {
        guard let epochMs else { return "" }
        let date = Date(timeIntervalSince1970: TimeInterval(epochMs) / 1000)
        let calendar = Calendar.current
        if calendar.isDate(date, inSameDayAs: now) {
            return date.formatted(date: .omitted, time: .shortened)
        }
        if calendar.isDate(date, equalTo: now, toGranularity: .year) {
            return date.formatted(.dateTime.day().month(.abbreviated))
        }
        return date.formatted(.dateTime.day().month(.abbreviated).year())
    }
}

struct BrowseNoteRowLabel: View {
    let row: BrowseRow
    let note: NoteSummary
    let model: VaultBrowseViewModel
    @AppStorage(NoteRowStyle.storageKey) private var style: NoteRowStyle = .compact

    var body: some View {
        NoteRowLabel(row: row, note: note, detailStack: style == .detailed ? NoteRowDetailStack(
            title: row.title,
            isPlaceholderTitle: row.isPlaceholderTitle,
            date: NoteRowDetail.date(note.modifiedAt ?? note.createdAt),
            detail: model.details[note.id]
        ) : nil)
    }
}

/// A detailed row's text column: the date and tags, the title, the preview.
/// One VoiceOver label, title first, then the date, tags and preview.
struct NoteRowDetailStack: View {
    let title: String
    let isPlaceholderTitle: Bool
    let date: String
    /// `nil` while the details are not read yet: the row shows its date and
    /// title only.
    let detail: NoteRowDetail?
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            metaLine
            Text(title)
                .font(Tokens.Typography.supporting.font.weight(.medium))
                .foregroundStyle(isPlaceholderTitle ? Tokens.Text.secondary.color : Tokens.Text.primary.color)
                .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
            if let preview = detail?.preview, !preview.characters.isEmpty {
                Text(preview)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .lineLimit(2)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    /// At accessibility sizes one line holds neither the date nor a tag, so
    /// each takes its own.
    private var metaLine: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.tight))
        let tags = detail?.tags ?? []
        return layout {
            if !date.isEmpty {
                Text(date).foregroundStyle(Tokens.Text.tertiary.color)
            }
            // Drawn as the note page draws a tag: its colour as a chip.
            ForEach(tags, id: \.self) { (tag: String) in
                let ink = Tokens.Palette.color(nil, tag: tag)
                Text("#" + tag)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .padding(.horizontal, 3)
                    .background(ink.opacity(Tokens.Palette.chipFillAlpha), in: .rect(cornerRadius: 3))
            }
        }
        .font(Tokens.Typography.caption.font.monospacedDigit())
        .lineLimit(1)
    }

    private var accessibilityText: String {
        let tags = (detail?.tags ?? []).map { "#" + $0 }
        let preview = detail.map { String($0.preview.characters).replacingOccurrences(of: "\n", with: ", ") } ?? ""
        return ([title, date] + tags + [preview]).filter { !$0.isEmpty }.joined(separator: ", ")
    }
}

/// The view options menu's row style picker, beside the sort.
struct NoteRowStylePicker: View {
    @AppStorage(NoteRowStyle.storageKey) private var style: NoteRowStyle = .compact

    var body: some View {
        Picker("Show notes as", selection: $style) {
            ForEach(NoteRowStyle.allCases) { option in
                Text(option.label).tag(option)
            }
        }
    }
}

/// Reads the detailed rows' previews and tags for `model` while that style
/// is on, and again after each finished reindex: the core fills them in the
/// reindex, so an edit or a sync shows in its row once its reindex lands.
/// Attached once per browse model, where its list is shown.
struct NoteRowDetailsLoader: ViewModifier {
    let model: VaultBrowseViewModel
    @Environment(\.vaultSearchIndex) private var searchIndex
    @AppStorage(NoteRowStyle.storageKey) private var style: NoteRowStyle = .compact

    func body(content: Content) -> some View {
        content.task(id: Trigger(style: style, reindexes: searchIndex?.completed)) {
            guard style == .detailed else { return }
            await model.loadDetails()
        }
    }

    private struct Trigger: Equatable {
        let style: NoteRowStyle
        let reindexes: Int?
    }
}
