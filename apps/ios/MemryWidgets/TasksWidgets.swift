import SwiftUI
import WidgetKit

// #4923. The Tasks and Task Progress widgets. Each provider returns what
// `TasksTimeline` computes from `tasks.json` and `meta.json`; the gallery gets
// the sample page.

struct TasksWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(
            kind: WidgetKind.tasks,
            intent: TasksConfigurationIntent.self,
            provider: TasksProvider()
        ) { entry in
            TasksEntryView(entry: entry)
        }
        .configurationDisplayName(TasksWidgetCopy.tasksName)
        .description(TasksWidgetCopy.tasksDescription)
        .supportedFamilies([
            .systemSmall, .systemMedium, .systemLarge, .systemExtraLarge, .accessoryRectangular, .accessoryInline
        ])
    }
}

struct TaskProgressWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetKind.taskProgress, provider: TaskProgressProvider()) { entry in
            TaskProgressEntryView(entry: entry)
        }
        .configurationDisplayName(TasksWidgetCopy.progressName)
        .description(TasksWidgetCopy.progressDescription)
        .supportedFamilies([.accessoryCircular, .systemSmall])
    }
}

private struct TasksEntryView: View {
    let entry: TasksEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        TasksWidgetView(family: family, entry: entry)
    }
}

private struct TaskProgressEntryView: View {
    let entry: TasksEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        TaskProgressView(family: family, entry: entry)
    }
}

private func sampleEntry(_ key: TaskListKey) -> TasksEntry {
    TasksEntry(date: .now, key: key, state: .content(.sample(key)))
}

private func tasksTimeline(_ key: TaskListKey) -> Timeline<TasksEntry> {
    TasksTimeline.timeline(
        key, file: WidgetSnapshotStore.shared.read(TasksSnapshot.self), meta: WidgetMeta.loadForTimeline(), now: .now
    )
}

struct TasksProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> TasksEntry {
        sampleEntry(.today)
    }

    func snapshot(for configuration: TasksConfigurationIntent, in context: Context) async -> TasksEntry {
        if context.isPreview { return sampleEntry(configuration.listKey) }
        return tasksTimeline(configuration.listKey).entries.first ?? sampleEntry(configuration.listKey)
    }

    func timeline(for configuration: TasksConfigurationIntent, in context: Context) async -> Timeline<TasksEntry> {
        tasksTimeline(configuration.listKey)
    }
}

struct TaskProgressProvider: TimelineProvider {
    func placeholder(in context: Context) -> TasksEntry {
        sampleEntry(.today)
    }

    func getSnapshot(in context: Context, completion: @escaping (TasksEntry) -> Void) {
        completion(context.isPreview ? sampleEntry(.today) : tasksTimeline(.today).entries.first ?? sampleEntry(.today))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TasksEntry>) -> Void) {
        completion(tasksTimeline(.today))
    }
}
