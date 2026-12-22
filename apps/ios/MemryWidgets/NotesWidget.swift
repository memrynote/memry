import SwiftUI
import WidgetKit

// #4928. The Notes widget. The provider returns what `NotesTimeline` computes
// from `notes.json` and `meta.json`; the gallery gets the sample page.

struct NotesWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: WidgetKind.notes,
            intent: NotesConfigurationIntent.self,
            provider: NotesProvider()
        ) { entry in
            NotesEntryView(entry: entry)
        }
        .configurationDisplayName(NotesWidgetCopy.name)
        .description(NotesWidgetCopy.description)
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

private struct NotesEntryView: View {
    let entry: NotesEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        NotesWidgetView(family: family, entry: entry)
    }
}

private func sampleEntry(_ source: NoteSource) -> NotesEntry {
    NotesEntry(date: .now, source: source, state: .content(.sample(source)))
}

private func notesTimeline(_ source: NoteSource) -> Timeline<NotesEntry> {
    NotesTimeline.timeline(
        source, file: WidgetSnapshotStore.shared.read(NotesSnapshot.self), meta: WidgetMeta.loadForTimeline(), now: .now
    )
}

struct NotesProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> NotesEntry {
        sampleEntry(.recent)
    }

    func snapshot(for configuration: NotesConfigurationIntent, in context: Context) async -> NotesEntry {
        if context.isPreview { return sampleEntry(configuration.selection) }
        return notesTimeline(configuration.selection).entries.first ?? sampleEntry(configuration.selection)
    }

    func timeline(for configuration: NotesConfigurationIntent, in context: Context) async -> Timeline<NotesEntry> {
        notesTimeline(configuration.selection)
    }
}
