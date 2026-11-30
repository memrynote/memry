import SwiftUI
import WidgetKit

// #4927. The Journal widget. The provider returns what `JournalTimeline`
// computes from `journal.json` and `meta.json`; the gallery gets the sample
// page.

struct JournalWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetKind.journal, provider: JournalProvider()) { entry in
            JournalEntryView(entry: entry)
        }
        .configurationDisplayName(JournalWidgetCopy.name)
        .description(JournalWidgetCopy.description)
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryInline])
    }
}

private struct JournalEntryView: View {
    let entry: JournalWidgetEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        JournalWidgetView(family: family, entry: entry)
    }
}

private func sampleEntry() -> JournalWidgetEntry {
    JournalWidgetEntry(date: .now, state: .content(.sample()))
}

private func journalTimeline() -> Timeline<JournalWidgetEntry> {
    JournalTimeline.timeline(
        file: WidgetSnapshotStore.shared.read(JournalSnapshot.self), meta: WidgetMeta.loadForTimeline(), now: .now
    )
}

struct JournalProvider: TimelineProvider {
    func placeholder(in context: Context) -> JournalWidgetEntry {
        sampleEntry()
    }

    func getSnapshot(in context: Context, completion: @escaping (JournalWidgetEntry) -> Void) {
        completion(context.isPreview ? sampleEntry() : journalTimeline().entries.first ?? sampleEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<JournalWidgetEntry>) -> Void) {
        completion(journalTimeline())
    }
}
