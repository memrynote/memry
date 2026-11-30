import Foundation
import WidgetKit

// #4920. The quick action widgets' content is their configuration, so each
// timeline is one entry that never expires. Editing the widget asks the
// provider again. #4922: they also follow `meta.json`'s module switches, and
// the app reloads them when that file changes. With no readable meta every
// action draws on.

struct QuickActionsEntry: TimelineEntry, Equatable {
    let date: Date
    let actions: [QuickAction]
    var features = WidgetMeta.Features.allOn
}

struct QuickActionEntry: TimelineEntry, Equatable {
    let date: Date
    let action: QuickAction
    var features = WidgetMeta.Features.allOn
}

enum QuickActionTimeline {
    static func quickActions(
        _ configuration: QuickActionsConfigurationIntent,
        meta: SnapshotRead<WidgetMeta>,
        now: Date
    ) -> Timeline<QuickActionsEntry> {
        Timeline(entries: [quickActionsEntry(configuration, meta: meta, now: now)], policy: .never)
    }

    static func quickAction(
        _ configuration: QuickActionConfigurationIntent,
        meta: SnapshotRead<WidgetMeta>,
        now: Date
    ) -> Timeline<QuickActionEntry> {
        Timeline(entries: [quickActionEntry(configuration, meta: meta, now: now)], policy: .never)
    }

    static func quickActionsEntry(
        _ configuration: QuickActionsConfigurationIntent,
        meta: SnapshotRead<WidgetMeta>,
        now: Date
    ) -> QuickActionsEntry {
        QuickActionsEntry(date: now, actions: configuration.actions, features: features(meta))
    }

    static func quickActionEntry(
        _ configuration: QuickActionConfigurationIntent,
        meta: SnapshotRead<WidgetMeta>,
        now: Date
    ) -> QuickActionEntry {
        QuickActionEntry(date: now, action: configuration.quickAction, features: features(meta))
    }

    private static func features(_ meta: SnapshotRead<WidgetMeta>) -> WidgetMeta.Features {
        meta.value?.features ?? .allOn
    }
}
