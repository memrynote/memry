import AppIntents

// The shortcuts beside the app's top hit in Spotlight, in this order, and the
// ones Siri and the Shortcuts app offer. A user's saved shortcut stores the
// intent's type name, so the names never change. The App Intents build step
// reads titles, phrases and symbols as literals, so they cannot come from
// `QuickAction`: `AppShortcutsTests` holds them equal to its titles and symbols.
//
// One intent per action, with no parameter: a phrase can only name an
// `AppEnum` or `AppEntity` parameter, and those do not resolve on iOS 26.5
// (see `OpenQuickActionIntent`).

struct MemryAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: QuickCaptureIntent(),
            phrases: ["Capture in \(.applicationName)", "Quick capture in \(.applicationName)"],
            shortTitle: "Quick Capture",
            systemImageName: "tray.and.arrow.down"
        )
        AppShortcut(
            intent: NewNoteIntent(),
            phrases: ["New note in \(.applicationName)", "Create a note in \(.applicationName)"],
            shortTitle: "New Note",
            systemImageName: "square.and.pencil"
        )
        AppShortcut(
            intent: TodayJournalIntent(),
            phrases: ["Open today's journal in \(.applicationName)", "Journal in \(.applicationName)"],
            shortTitle: "Today's Journal",
            systemImageName: "book"
        )
        AppShortcut(
            intent: NewTaskIntent(),
            phrases: ["New task in \(.applicationName)", "Add a task in \(.applicationName)"],
            shortTitle: "New Task",
            systemImageName: "checkmark.circle.badge.plus"
        )
        AppShortcut(
            intent: SearchVaultIntent(),
            phrases: ["Search \(.applicationName)", "Search in \(.applicationName)"],
            shortTitle: "Search",
            systemImageName: "magnifyingglass"
        )
        AppShortcut(
            intent: OpenInboxIntent(),
            phrases: ["Open \(.applicationName) inbox", "Show my \(.applicationName) inbox"],
            shortTitle: "Inbox",
            systemImageName: "tray"
        )
    }
}

/// Opens the app on `action` through the link path `onOpenURL` takes, so the
/// pending slot, the vault and module guards and the telemetry are the same.
protocol QuickActionShortcut: AppIntent {
    static var action: QuickAction { get }
}

extension QuickActionShortcut {
    @MainActor
    func perform() async throws -> some IntentResult {
        AppLinks.open(Self.action.link.url)
        return .result()
    }
}

struct QuickCaptureIntent: QuickActionShortcut {
    static let action = QuickAction.capture
    static let title: LocalizedStringResource = "Quick Capture"
    static let description = IntentDescription("Capture a thought to your Inbox.")
    static let supportedModes: IntentModes = .foreground
}

struct NewNoteIntent: QuickActionShortcut {
    static let action = QuickAction.newNote
    static let title: LocalizedStringResource = "New Note"
    static let description = IntentDescription("Open MemryNote on a new note.")
    static let supportedModes: IntentModes = .foreground
}

struct TodayJournalIntent: QuickActionShortcut {
    static let action = QuickAction.journalToday
    static let title: LocalizedStringResource = "Today's Journal"
    static let description = IntentDescription("Open today's journal page.")
    static let supportedModes: IntentModes = .foreground
}

struct NewTaskIntent: QuickActionShortcut {
    static let action = QuickAction.newTask
    static let title: LocalizedStringResource = "New Task"
    static let description = IntentDescription("Open MemryNote on a new task.")
    static let supportedModes: IntentModes = .foreground
}

struct SearchVaultIntent: QuickActionShortcut {
    static let action = QuickAction.search
    static let title: LocalizedStringResource = "Search"
    static let description = IntentDescription("Search your vault.")
    static let supportedModes: IntentModes = .foreground
}

struct OpenInboxIntent: QuickActionShortcut {
    static let action = QuickAction.inbox
    static let title: LocalizedStringResource = "Inbox"
    static let description = IntentDescription("Open your Inbox.")
    static let supportedModes: IntentModes = .foreground
}
