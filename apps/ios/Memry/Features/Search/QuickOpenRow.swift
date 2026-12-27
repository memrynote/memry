import MemryCore
import SwiftUI

struct QuickOpenRow: View {
    let hit: SearchResult
    let query: String
    var queryTerms: [String]? = nil
    let stamp: Int64?

    static func queryTerms(for query: String) -> [String] {
        query.split(whereSeparator: \.isWhitespace).map(String.init)
    }

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let text = SearchRowText(hit: hit)
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.medium) {
            StoredIconView(
                value: hit.kind == "note" ? hit.emoji : nil,
                fallback: symbol,
                badge: hit.kind == "note",
                iconColor: hit.iconColor,
                badgeSize: 24
            )
            .font(.body)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .foregroundStyle(Tokens.Text.secondary.color)
            .frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(matchingTitle(text.plainTitle))
                    .font(.body)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                Text(metadata(text))
                    .lineLimit(1)
                if stamp == nil, let snippet = SearchSnippetText.attributed(hit.snippet, font: .footnote) {
                    Text(snippet).lineLimit(1)
                }
                if typeSize.isAccessibilitySize, let stamp { timestamp(stamp) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !typeSize.isAccessibilitySize, let stamp { timestamp(stamp) }
        }
        .font(.footnote)
        .foregroundStyle(Tokens.Text.secondary.color)
        .padding(.horizontal, 14)
        .padding(.vertical, Tokens.Space.small)
        .frame(minHeight: 62)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text.accessibilityLabel)
        .accessibilityValue(stamp.map { date($0).formatted(.relative(presentation: .named)) } ?? "")
    }

    private func date(_ stamp: Int64) -> Date {
        Date(timeIntervalSince1970: Double(stamp) / 1000)
    }

    private func timestamp(_ stamp: Int64) -> some View {
        let opened = date(stamp)
        let calendar = Calendar.autoupdatingCurrent
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: opened),
                                           to: calendar.startOfDay(for: .now)).day ?? 0
        return Group {
            switch days {
            case ...0:
                let elapsed = max(0, -opened.timeIntervalSinceNow)
                if elapsed < 60 {
                    Text("Now")
                } else {
                    Text(Duration.seconds(elapsed), format: .units(allowed: [.hours, .minutes],
                                                                   width: .narrow, maximumUnitCount: 1))
                }
            case 1: Text("Yesterday")
            case 2...6: Text(opened, format: .dateTime.weekday(.abbreviated))
            default: Text(opened, format: .dateTime.month(.abbreviated).day())
            }
        }
        .lineLimit(1)
        .fixedSize()
    }

    private func matchingTitle(_ title: String) -> AttributedString {
        var result = AttributedString(title)
        let terms = queryTerms ?? Self.queryTerms(for: query)
        guard !terms.isEmpty else { return result }
        for word in terms {
            var start = title.startIndex
            while let match = title.range(of: word, options: [.caseInsensitive, .diacriticInsensitive],
                                          range: start..<title.endIndex),
                  let range = Range(match, in: result), match.upperBound > start {
                result[range].inlinePresentationIntent = .stronglyEmphasized
                start = match.upperBound
            }
        }
        return result
    }

    private func metadata(_ text: SearchRowText) -> String {
        if let alias = text.also { return alias }
        switch text.caption {
        case .journal: return String(localized: "Journal")
        case .folder(let path): return path.replacingOccurrences(of: "/", with: " / ")
        case nil:
            switch hit.kind {
            case "task": return TasksCopy.searchTasksSection
            case "inbox": return InboxCopy.title
            default: return String(localized: "Notes")
            }
        }
    }

    private var symbol: String {
        switch hit.kind {
        case "journal": "book.closed"
        case "task": "circle"
        case "inbox": "tray"
        default: "doc.text"
        }
    }
}
