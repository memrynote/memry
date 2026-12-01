import SwiftUI
import WidgetKit

// #4920. Everything WidgetKit must find in the extension: the bundle, each
// widget's configuration and its provider. Each provider returns what a
// function in `MemryWidgetsShared` computes, where `MemryTests` reaches it.

@main
struct MemryWidgetsBundle: WidgetBundle {
    var body: some Widget {
        QuickActionsWidget()
        QuickActionWidget()
        TasksWidget()
        TaskProgressWidget()
        UpNextWidget()
        MonthWidget()
        InboxWidget()
        JournalWidget()
        TodayWidget()
        EventLiveActivity()
        NotesWidget()
        NoteWidget()
        MemryControls().body
    }
}

struct QuickActionsWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: WidgetKind.quickActions,
            intent: QuickActionsConfigurationIntent.self,
            provider: QuickActionsProvider()
        ) { entry in
            QuickActionsEntryView(entry: entry)
        }
        .configurationDisplayName(QuickActionCopy.quickActionsName)
        .description(QuickActionCopy.quickActionsDescription)
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct QuickActionWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: WidgetKind.quickAction,
            intent: QuickActionConfigurationIntent.self,
            provider: QuickActionProvider()
        ) { entry in
            QuickActionCircularView(action: entry.action, features: entry.features)
        }
        .configurationDisplayName(QuickActionCopy.quickActionName)
        .description(QuickActionCopy.quickActionDescription)
        .supportedFamilies([.accessoryCircular])
    }
}

private struct QuickActionsEntryView: View {
    let entry: QuickActionsEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        QuickActionsView(family: family, actions: entry.actions, features: entry.features)
    }
}

struct QuickActionsProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> QuickActionsEntry {
        QuickActionsEntry(date: .now, actions: QuickActionsConfigurationIntent().actions)
    }

    func snapshot(for configuration: QuickActionsConfigurationIntent, in context: Context) async -> QuickActionsEntry {
        QuickActionTimeline.quickActionsEntry(configuration, meta: WidgetMeta.loadForTimeline(), now: .now)
    }

    func timeline(
        for configuration: QuickActionsConfigurationIntent,
        in context: Context
    ) async -> Timeline<QuickActionsEntry> {
        QuickActionTimeline.quickActions(configuration, meta: WidgetMeta.loadForTimeline(), now: .now)
    }
}

struct QuickActionProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> QuickActionEntry {
        QuickActionEntry(date: .now, action: QuickActionConfigurationIntent().quickAction)
    }

    func snapshot(for configuration: QuickActionConfigurationIntent, in context: Context) async -> QuickActionEntry {
        QuickActionTimeline.quickActionEntry(configuration, meta: WidgetMeta.loadForTimeline(), now: .now)
    }

    func timeline(
        for configuration: QuickActionConfigurationIntent,
        in context: Context
    ) async -> Timeline<QuickActionEntry> {
        QuickActionTimeline.quickAction(configuration, meta: WidgetMeta.loadForTimeline(), now: .now)
    }
}
