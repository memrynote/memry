import SwiftUI
import WidgetKit

// #4930. The Inbox widget. The provider returns what `InboxTimeline` computes
// from `inbox.json` and `meta.json`; the gallery gets the sample page.

struct InboxWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: WidgetKind.inbox,
            intent: InboxConfigurationIntent.self,
            provider: InboxProvider()
        ) { entry in
            InboxEntryView(entry: entry)
        }
        .configurationDisplayName(InboxWidgetCopy.name)
        .description(InboxWidgetCopy.description)
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryInline])
    }
}

private struct InboxEntryView: View {
    let entry: InboxEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        InboxWidgetView(family: family, entry: entry)
    }
}

private func sampleEntry(_ filter: InboxTypeFilter) -> InboxEntry {
    InboxEntry(date: .now, filter: filter, state: .content(.sample(filter)))
}

private func inboxTimeline(_ filter: InboxTypeFilter) -> Timeline<InboxEntry> {
    InboxTimeline.timeline(
        filter, file: WidgetSnapshotStore.shared.read(InboxSnapshot.self), meta: WidgetMeta.loadForTimeline(), now: .now
    )
}

struct InboxProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> InboxEntry {
        sampleEntry(.all)
    }

    func snapshot(for configuration: InboxConfigurationIntent, in context: Context) async -> InboxEntry {
        if context.isPreview { return sampleEntry(configuration.filter) }
        return inboxTimeline(configuration.filter).entries.first ?? sampleEntry(configuration.filter)
    }

    func timeline(for configuration: InboxConfigurationIntent, in context: Context) async -> Timeline<InboxEntry> {
        inboxTimeline(configuration.filter)
    }
}
