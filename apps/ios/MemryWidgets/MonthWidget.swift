import SwiftUI
import WidgetKit

// #4926. The Month widget. The provider returns what `MonthTimeline` computes
// from `calendar.json` and `meta.json`; the gallery gets the sample page.

struct MonthWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetKind.month, provider: MonthProvider()) { entry in
            MonthEntryView(entry: entry)
        }
        .configurationDisplayName(MonthCopy.name)
        .description(MonthCopy.description)
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

private struct MonthEntryView: View {
    let entry: MonthEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        MonthWidgetView(family: family, entry: entry)
    }
}

private func sampleEntry() -> MonthEntry {
    MonthEntry(date: .now, state: .content(.sample()))
}

private func monthTimeline() -> Timeline<MonthEntry> {
    MonthTimeline.timeline(
        file: WidgetSnapshotStore.shared.read(CalendarSnapshot.self), meta: WidgetMeta.loadForTimeline(), now: .now
    )
}

struct MonthProvider: TimelineProvider {
    func placeholder(in context: Context) -> MonthEntry {
        sampleEntry()
    }

    func getSnapshot(in context: Context, completion: @escaping (MonthEntry) -> Void) {
        completion(context.isPreview ? sampleEntry() : monthTimeline().entries.first ?? sampleEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<MonthEntry>) -> Void) {
        completion(monthTimeline())
    }
}
