import SwiftUI
import WidgetKit

// #4929. The Note widget. The provider returns what `NoteTimeline` computes
// from `notes.json` and `meta.json`; the gallery gets the sample card.

struct NoteWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: WidgetKind.note,
            intent: NoteConfigurationIntent.self,
            provider: NoteProvider()
        ) { entry in
            NoteEntryView(entry: entry)
        }
        .configurationDisplayName(NoteWidgetCopy.name)
        .description(NoteWidgetCopy.description)
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

private struct NoteEntryView: View {
    let entry: NoteEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        NoteWidgetView(family: family, entry: entry)
    }
}

private func sampleEntry() -> NoteEntry {
    NoteEntry(date: .now, noteId: nil, state: .content(.sample))
}

private func noteTimeline(_ noteId: String?) -> Timeline<NoteEntry> {
    NoteTimeline.timeline(
        noteId, file: WidgetSnapshotStore.shared.read(NotesSnapshot.self), meta: WidgetMeta.loadForTimeline(), now: .now
    )
}

struct NoteProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> NoteEntry {
        sampleEntry()
    }

    func snapshot(for configuration: NoteConfigurationIntent, in context: Context) async -> NoteEntry {
        if context.isPreview { return sampleEntry() }
        return noteTimeline(configuration.noteId).entries.first ?? sampleEntry()
    }

    func timeline(for configuration: NoteConfigurationIntent, in context: Context) async -> Timeline<NoteEntry> {
        noteTimeline(configuration.noteId)
    }
}
