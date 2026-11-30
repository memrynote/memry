import Foundation
import WidgetKit

// #4920. The quick action widgets read no snapshot: their content is their
// configuration, so each timeline is one entry that never expires. Editing the
// widget asks the provider again.

struct QuickActionsEntry: TimelineEntry, Equatable {
    let date: Date
    let actions: [QuickAction]
}

struct QuickActionEntry: TimelineEntry, Equatable {
    let date: Date
    let action: QuickAction
}

enum QuickActionTimeline {
    static func quickActions(
        _ configuration: QuickActionsConfigurationIntent,
        now: Date
    ) -> Timeline<QuickActionsEntry> {
        Timeline(entries: [QuickActionsEntry(date: now, actions: configuration.actions)], policy: .never)
    }

    static func quickAction(
        _ configuration: QuickActionConfigurationIntent,
        now: Date
    ) -> Timeline<QuickActionEntry> {
        Timeline(entries: [QuickActionEntry(date: now, action: configuration.quickAction)], policy: .never)
    }
}
