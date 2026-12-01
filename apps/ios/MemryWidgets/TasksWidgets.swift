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

private func sampleEntry(_ list: TaskListSelection) -> TasksEntry {
    TasksEntry(date: .now, list: list, state: .content(.sample(list.key)))
}

private func tasksTimeline(
    _ list: TaskListSelection, showCompleted: Bool = false, checkboxes: Bool = false
) -> Timeline<TasksEntry> {
    TasksTimeline.timeline(
        list,
        showCompleted: showCompleted,
        checkboxes: checkboxes,
        file: WidgetSnapshotStore.shared.read(TasksSnapshot.self),
        meta: WidgetMeta.loadForTimeline(),
        now: .now
    )
}

private func tasksTimeline(
    _ list: TaskListSelection, _ configuration: TasksConfigurationIntent
) -> Timeline<TasksEntry> {
    tasksTimeline(list, showCompleted: configuration.showCompleted, checkboxes: configuration.checkboxes)
}

struct TasksProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> TasksEntry {
        sampleEntry(.tab(.today))
    }

    func snapshot(for configuration: TasksConfigurationIntent, in context: Context) async -> TasksEntry {
        if context.isPreview { return sampleEntry(configuration.selection) }
        return tasksTimeline(configuration.selection, configuration).entries.first
            ?? sampleEntry(configuration.selection)
    }

    func timeline(for configuration: TasksConfigurationIntent, in context: Context) async -> Timeline<TasksEntry> {
        tasksTimeline(configuration.selection, configuration)
    }
}

struct TaskProgressProvider: TimelineProvider {
    func placeholder(in context: Context) -> TasksEntry {
        sampleEntry(.tab(.today))
    }

    func getSnapshot(in context: Context, completion: @escaping (TasksEntry) -> Void) {
        let today = TaskListSelection.tab(.today)
        completion(context.isPreview ? sampleEntry(today) : tasksTimeline(today).entries.first ?? sampleEntry(today))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TasksEntry>) -> Void) {
        completion(tasksTimeline(.tab(.today)))
    }
}
