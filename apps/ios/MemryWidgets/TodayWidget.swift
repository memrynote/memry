import os
import SwiftUI
import WidgetKit

// #4931. The Today widget. The provider reads each snapshot file once and
// returns what `TodayTimeline` computes from them; the gallery gets the
// sample page.

struct TodayWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetKind.today, provider: TodayProvider()) { entry in
            TodayEntryView(entry: entry)
        }
        .configurationDisplayName(TodayWidgetCopy.name)
        .description(TodayWidgetCopy.description)
        .supportedFamilies([.systemMedium, .systemLarge, .systemExtraLarge])
    }
}

private struct TodayEntryView: View {
    let entry: TodayEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        TodayWidgetView(family: family, entry: entry)
    }
}

private func sampleEntry() -> TodayEntry {
    TodayEntry(date: .now, page: .sample(), relevance: nil)
}

private func todayTimeline() -> Timeline<TodayEntry> {
    TodayTimeline.timeline(.read(), meta: WidgetMeta.loadForTimeline(), now: .now)
}

struct TodayProvider: TimelineProvider {
    func placeholder(in context: Context) -> TodayEntry {
        sampleEntry()
    }

    func getSnapshot(in context: Context, completion: @escaping (TodayEntry) -> Void) {
        completion(context.isPreview ? sampleEntry() : todayTimeline().entries.first ?? sampleEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TodayEntry>) -> Void) {
        let start = ContinuousClock.now
        let timeline = todayTimeline()
        let elapsed = ContinuousClock.now - start
        Logger(subsystem: "com.memrynote.app.widgets", category: "today").info(
            "getTimeline \(timeline.entries.count, privacy: .public) entries in \(elapsed, privacy: .public)"
        )
        completion(timeline)
    }
}
