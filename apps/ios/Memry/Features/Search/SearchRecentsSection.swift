import MemryCore
import SwiftUI

struct QuickOpenRecent: Identifiable {
    let result: SearchResult
    let query: String?
    let stamp: Int64

    var id: String { SearchRowKey.of(result) }
    var date: Date { Date(timeIntervalSince1970: Double(stamp) / 1000) }

    static func merge(opened: [NoteOpen], searched: [SearchRecent]) -> [Self] {
        var newest: [String: Self] = [:]
        for entry in opened {
            let item = Self(result: entry.result, query: nil, stamp: entry.openedAt)
            newest[item.id] = item
        }
        for entry in searched {
            let item = Self(result: entry.result, query: entry.query, stamp: entry.visitedAt)
            if let kept = newest[item.id], kept.stamp > item.stamp { continue }
            newest[item.id] = item
        }
        return newest.values.sorted {
            $0.stamp != $1.stamp ? $0.stamp > $1.stamp : $0.id < $1.id
        }
    }
}

/// The empty palette lists local opens and search reasons together.
struct SearchRecentsSection: View {
    let items: [QuickOpenRecent]
    let clear: () async -> Void
    let hasSearchHistory: Bool
    let open: (QuickOpenRecent) -> Void

    var body: some View {
        if !items.isEmpty {
            Section {
                ForEach(items) { item in
                    Button { open(item) } label: {
                        SearchRecentLabel(recent: item)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("search.recent.\(item.result.kind)")
                    .searchRow(item.id)
                }
            } header: {
                HStack {
                    Text("Recent")
                        .accessibilityAddTraits(.isHeader)
                    if hasSearchHistory {
                        Spacer()
                        Button("Clear") { Task { await clear() } }
                            .accessibilityLabel("Clear recent searches")
                            .accessibilityIdentifier("search.recent.clear")
                    }
                }
            }
        }
    }
}

struct SearchRecentLabel: View {
    let recent: QuickOpenRecent

    var title: String { SearchRowText(hit: recent.result).title }

    var body: some View {
        VStack(alignment: .leading, spacing: Tokens.Space.tight) {
            Text(title)
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.primary.color)
            Group {
                if let query = recent.query {
                    Text(query).lineLimit(1)
                } else if recent.stamp > 0 {
                    Text(recent.date, format: .relative(presentation: .named))
                }
            }
            .font(Tokens.Typography.caption.font)
            .foregroundStyle(Tokens.Text.secondary.color)
        }
        .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea, alignment: .leading)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}
