import SwiftUI
import WidgetKit

// #4925. The Up Next widget. The provider returns what `UpNextTimeline`
// computes from `calendar.json` and `meta.json`; the gallery gets the sample
// page.

struct UpNextWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetKind.upNext, provider: UpNextProvider()) { entry in
            UpNextEntryView(entry: entry)
        }
        .configurationDisplayName(UpNextCopy.name)
        .description(UpNextCopy.description)
        .supportedFamilies([
            .systemSmall, .systemMedium, .systemLarge, .systemExtraLarge, .accessoryRectangular, .accessoryInline
        ])
    }
}

private struct UpNextEntryView: View {
    let entry: UpNextEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        UpNextWidgetView(family: family, entry: entry)
    }
}

private func sampleEntry() -> UpNextEntry {
    UpNextEntry(date: .now, state: .content(.sample()))
}

private func upNextTimeline() -> Timeline<UpNextEntry> {
    UpNextTimeline.timeline(
        file: WidgetSnapshotStore.shared.read(CalendarSnapshot.self), meta: WidgetMeta.loadForTimeline(), now: .now
    )
}

struct UpNextProvider: TimelineProvider {
    func placeholder(in context: Context) -> UpNextEntry {
        sampleEntry()
    }

    func getSnapshot(in context: Context, completion: @escaping (UpNextEntry) -> Void) {
        completion(context.isPreview ? sampleEntry() : upNextTimeline().entries.first ?? sampleEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<UpNextEntry>) -> Void) {
        completion(upNextTimeline())
    }
}
