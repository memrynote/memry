import AppIntents
import WidgetKit

// #4920. iOS stores each placed widget's kind, its intent's type name, the
// intent's parameter names and their values. All four never change once
// shipped.
//
// Parameters are `QuickAction` raw values, not the enum. Built with the
// Xcode 27 SDK, the iOS 26 AppIntents runtime cannot find a custom parameter
// type (`AppEnum` or `AppEntity`) when it reads a stored value back, so every
// edit came back as the default. Strings resolve on every runtime.

enum WidgetKind {
    static let quickActions = "memry.quick-actions"
    static let quickAction = "memry.quick-action"
}

/// The four shortcuts of a Quick Actions widget, in reading order.
struct QuickActionsConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Quick Actions"
    static let description = IntentDescription("Choose the four shortcuts.")

    @Parameter(title: "First", default: "newTask", optionsProvider: QuickActionOptions())
    var first: String

    @Parameter(title: "Second", default: "newNote", optionsProvider: QuickActionOptions())
    var second: String

    @Parameter(title: "Third", default: "capture", optionsProvider: QuickActionOptions())
    var third: String

    @Parameter(title: "Fourth", default: "search", optionsProvider: QuickActionOptions())
    var fourth: String

    /// A value no case matches falls back to that slot's default.
    var actions: [QuickAction] {
        [
            QuickAction(rawValue: first) ?? .newTask,
            QuickAction(rawValue: second) ?? .newNote,
            QuickAction(rawValue: third) ?? .capture,
            QuickAction(rawValue: fourth) ?? .search
        ]
    }
}

/// The one shortcut of a Quick Action widget on the Lock Screen.
struct QuickActionConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Quick Action"
    static let description = IntentDescription("Choose the shortcut.")

    @Parameter(title: "Action", default: "capture", optionsProvider: QuickActionOptions())
    var action: String

    var quickAction: QuickAction { QuickAction(rawValue: action) ?? .capture }
}

/// The edit sheet's picker: every action by raw value, shown by title and symbol.
struct QuickActionOptions: DynamicOptionsProvider {
    func results() async throws -> ItemCollection<String> {
        ItemCollection {
            ItemSection(items: QuickAction.allCases.map { action in
                IntentItem(
                    action.rawValue,
                    title: LocalizedStringResource(stringLiteral: action.title),
                    image: .init(systemName: action.symbol)
                )
            })
        }
    }
}
