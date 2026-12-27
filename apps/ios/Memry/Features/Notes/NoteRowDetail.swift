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
        case .compact: String(localized: "Compact", comment: "Notes list row style")
        case .detailed: String(localized: "Detailed", comment: "Notes list row style")
        }
    }
}

/// A note's tags and rendered preview, lazily built on demand for visible rows
/// by `NoteRowDetailCache` rather than eagerly for every note on reindex.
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
            if NoteInline.isPlainText(run), run.text.contains("[[") {
                Self.drawLiteralWikiLinks(in: &piece)
            }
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
        .padding(.vertical, Tokens.Space.small)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    /// At accessibility sizes one line holds neither the date nor a tag, so
    /// each takes its own.
    private var metaLine: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.tight))
        return layout {
            if !date.isEmpty {
                Text(date).foregroundStyle(Tokens.Text.tertiary.color)
            }
            // Drawn as the note page draws a tag: its colour as a chip.
            ForEach(detail?.tags ?? [], id: \.self) { tag in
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

/// Bounded lazy cache that keeps raw `NoteListDetail` snapshots and formats
/// `NoteRowDetail` (`AttributedString` + tag/wiki highlighting) only when a
/// visible row asks for it. Cache hits verify exact `NoteListDetail` equality
/// so any preview or tag edit invalidates immediately with zero stale rows.
@MainActor
final class NoteRowDetailCache {
    private final class Entry {
        let source: NoteListDetail
        let accent: AccentColor.Palette
        let rendered: NoteRowDetail

        init(source: NoteListDetail, accent: AccentColor.Palette, rendered: NoteRowDetail) {
            self.source = source
            self.accent = accent
            self.rendered = rendered
        }
    }

    private var rawById: [String: NoteListDetail] = [:]
    private let cache: NSCache<NSString, Entry>

    private(set) var hits = 0
    private(set) var misses = 0

    init(countLimit: Int = 256) {
        let cache = NSCache<NSString, Entry>()
        cache.countLimit = countLimit
        self.cache = cache
    }

    var rawSnapshot: [String: NoteListDetail] { rawById }

    nonisolated static func index(_ rows: [NoteListDetail]) -> [String: NoteListDetail] {
        var indexed: [String: NoteListDetail] = [:]
        indexed.reserveCapacity(rows.count)
        for row in rows where indexed[row.noteId] == nil {
            indexed[row.noteId] = row
        }
        return indexed
    }

    struct Diff: Sendable {
        let indexed: [String: NoteListDetail]
        let removedIds: [String]
        let changed: Bool
    }

    nonisolated static func diff(rows: [NoteListDetail], against previous: [String: NoteListDetail]) -> Diff {
        let indexed = index(rows)
        guard indexed != previous else {
            return Diff(indexed: indexed, removedIds: [], changed: false)
        }
        var removedIds: [String] = []
        for oldId in previous.keys where indexed[oldId] == nil {
            removedIds.append(oldId)
        }
        return Diff(indexed: indexed, removedIds: removedIds, changed: true)
    }

    func replace(with next: [String: NoteListDetail], removedIds: [String]? = nil) {
        if let removedIds {
            for oldId in removedIds {
                cache.removeObject(forKey: oldId as NSString)
            }
        } else if !rawById.isEmpty {
            // Evict deleted entries so removed previews do not linger in memory.
            for oldId in rawById.keys where next[oldId] == nil {
                cache.removeObject(forKey: oldId as NSString)
            }
        }
        rawById = next
    }

    func detail(for noteId: String) -> NoteRowDetail? {
        let key = noteId as NSString
        guard let raw = rawById[noteId] else {
            cache.removeObject(forKey: key)
            return nil
        }
        let accent = AccentRuntime.palette
        if let entry = cache.object(forKey: key), entry.source == raw, entry.accent == accent {
            hits += 1
            return entry.rendered
        }
        let rendered = NoteRowDetail(raw)
        cache.setObject(Entry(source: raw, accent: accent, rendered: rendered), forKey: key)
        misses += 1
        return rendered
    }

    func removeAll() {
        rawById.removeAll()
        cache.removeAllObjects()
    }
}
