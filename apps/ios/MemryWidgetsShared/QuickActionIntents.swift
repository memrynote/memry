import AppIntents
import WidgetKit

// #4920. iOS stores each placed widget's kind, its intent's type name and the
// intent's parameter names. All three never change once shipped.

enum WidgetKind {
    static let quickActions = "memry.quick-actions"
    static let quickAction = "memry.quick-action"
}

/// The four shortcuts of a Quick Actions widget, in reading order.
struct QuickActionsConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Quick Actions"
    static let description = IntentDescription("Choose the four shortcuts.")

    @Parameter(title: "First", default: .newTask)
    var first: QuickAction

    @Parameter(title: "Second", default: .newNote)
    var second: QuickAction

    @Parameter(title: "Third", default: .capture)
    var third: QuickAction

    @Parameter(title: "Fourth", default: .search)
    var fourth: QuickAction

    var actions: [QuickAction] { [first, second, third, fourth] }
}

/// The one shortcut of a Quick Action widget on the Lock Screen.
struct QuickActionConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Quick Action"
    static let description = IntentDescription("Choose the shortcut.")

    @Parameter(title: "Action", default: .capture)
    var action: QuickAction
}
