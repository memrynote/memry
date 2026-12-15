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

    var label: String {
        switch self {
        case .compact: "Compact"
        case .detailed: "Detailed"
        }
    }
}

/// What a detailed row adds under its icon slot.
struct NoteRowDetail {
    let meta: String
    let tags: [String]
    let preview: AttributedString

    /// The row's two tags at most, and a preview with its links taken out:
    /// the whole row opens the note, and a tap on a word must not open
    /// something else.
    init(note: NoteSummary, detail: NoteListDetail?) {
        meta = Self.date(note.modifiedAt ?? note.createdAt)
        tags = Array((detail?.tags ?? []).prefix(2))
        var preview = AttributedString()
        for run in detail?.preview ?? [] {
            var piece = NoteInline.attributed(run, base: Tokens.Typography.caption.font)
            // The page's code font is body-sized; a preview line stays caption-sized.
            if run.marks.contains("code") {
                piece.font = Tokens.Typography.technicalCaption.font
            } else {
                Self.drawLiteralWikiLinks(in: &piece)
            }
            preview.append(piece)
        }
        preview.link = nil
        self.preview = preview
    }

    /// `[[Note]]` and `[[Note|alias]]` typed as text (#3318) read as the
    /// link they are, drawn like a `wikiLink` node, rather than as brackets.
    static func drawLiteralWikiLinks(in piece: inout AttributedString) {
        let text = String(piece.characters)
        for match in WikiTarget.literals(in: text).reversed() {
            guard let range = Range(match.range, in: piece) else { continue }
            let inner = (text as NSString).substring(with: match.range).dropFirst(2).dropLast(2)
            let label = inner.split(separator: "|", maxSplits: 1).last.map(String.init) ?? match.target
            var link = AttributedString(label)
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

/// The date and tags line of a detailed row.
struct NoteRowMetaLine: View {
    let detail: NoteRowDetail
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At accessibility sizes one line holds neither the date nor a tag,
        // so each takes its own.
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.tight))
        layout {
            if !detail.meta.isEmpty {
                Text(detail.meta)
                    .foregroundStyle(Tokens.Text.tertiary.color)
            }
            // Drawn as the note page draws a tag: its colour as a chip.
            ForEach(detail.tags, id: \.self) { tag in
                let ink = Tokens.Palette.color(nil, tag: tag)
                Text("#" + tag)
                    .foregroundStyle(Tokens.Palette.label(on: ink))
                    .padding(.horizontal, 3)
                    .background(ink.opacity(Tokens.Palette.chipFillAlpha), in: .rect(cornerRadius: 3))
            }
        }
        .font(Tokens.Typography.caption.font.monospacedDigit())
        .lineLimit(1)
    }
}

/// The note-row menu's row style picker, beside the sort.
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
