import AppIntents
import WidgetKit

// #4920. iOS stores each placed widget's kind, its intent's type name, the
// intent's parameter names and their values. All four never change once
// shipped.
//
// Parameters are `QuickAction` raw values, not the enum. Built with the
// Xcode 27 SDK, the iOS 26 AppIntents runtime cannot find a custom parameter
// type (`AppEnum` or `AppEntity`) when it reads a stored value back, so every
// edit came back as the default. Strings resolve on every runtime. They carry
// no default: a default string shows as its raw id in the edit sheet, while an
// unset slot shows the parameter's title and opens the slot's default action.

enum WidgetKind {
    static let quickActions = "memry.quick-actions"
    static let quickAction = "memry.quick-action"
}

/// The four shortcuts of a Quick Actions widget, in reading order.
struct QuickActionsConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Quick Actions"
    static let description = IntentDescription("Choose the four shortcuts.")

    @Parameter(title: "First", optionsProvider: QuickActionOptions())
    var first: String?

    @Parameter(title: "Second", optionsProvider: QuickActionOptions())
    var second: String?

    @Parameter(title: "Third", optionsProvider: QuickActionOptions())
    var third: String?

    @Parameter(title: "Fourth", optionsProvider: QuickActionOptions())
    var fourth: String?

    /// An unset slot, or a value no case matches, is that slot's default.
    var actions: [QuickAction] {
        [
            first.flatMap(QuickAction.init(rawValue:)) ?? .newTask,
            second.flatMap(QuickAction.init(rawValue:)) ?? .newNote,
            third.flatMap(QuickAction.init(rawValue:)) ?? .capture,
            fourth.flatMap(QuickAction.init(rawValue:)) ?? .search
        ]
    }
}

/// The one shortcut of a Quick Action widget on the Lock Screen.
struct QuickActionConfigurationIntent: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Quick Action"
    static let description = IntentDescription("Choose the shortcut.")

    @Parameter(title: "Action", optionsProvider: QuickActionOptions())
    var action: String?

    var quickAction: QuickAction { action.flatMap(QuickAction.init(rawValue:)) ?? .capture }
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
