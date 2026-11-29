import AppIntents

// #4920. A shortcut the Quick Actions and Quick Action widgets open. iOS stores
// the raw value of every placed widget's choice, so the raw values never change.

enum QuickAction: String, AppEnum, CaseIterable, Sendable {
    case newTask, newNote, capture, journalToday, search, inbox

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Action"

    // App Intents reads these at build time, so they are literals.
    // `QuickActionTests` holds them to `QuickActionCopy`.
    static let caseDisplayRepresentations: [QuickAction: DisplayRepresentation] = [
        .newTask: DisplayRepresentation(title: "New Task", image: .init(systemName: "checkmark.circle.badge.plus")),
        .newNote: DisplayRepresentation(title: "New Note", image: .init(systemName: "square.and.pencil")),
        .capture: DisplayRepresentation(title: "Quick Capture", image: .init(systemName: "tray.and.arrow.down")),
        .journalToday: DisplayRepresentation(title: "Today's Journal", image: .init(systemName: "book")),
        .search: DisplayRepresentation(title: "Search", image: .init(systemName: "magnifyingglass")),
        .inbox: DisplayRepresentation(title: "Inbox", image: .init(systemName: "tray")),
    ]

    var title: String {
        switch self {
        case .newTask: QuickActionCopy.newTask
        case .newNote: QuickActionCopy.newNote
        case .capture: QuickActionCopy.capture
        case .journalToday: QuickActionCopy.journalToday
        case .search: QuickActionCopy.search
        case .inbox: QuickActionCopy.inbox
        }
    }

    var symbol: String {
        switch self {
        case .newTask: "checkmark.circle.badge.plus"
        case .newNote: "square.and.pencil"
        case .capture: "tray.and.arrow.down"
        case .journalToday: "book"
        case .search: "magnifyingglass"
        case .inbox: "tray"
        }
    }

    var link: AppLink {
        switch self {
        case .newTask: AppLink(destination: .newTask)
        case .newNote: AppLink(destination: .newNote)
        case .capture: AppLink(destination: .capture(kind: nil))
        case .journalToday: AppLink(destination: .journalToday)
        case .search: AppLink(destination: .search)
        case .inbox: AppLink(destination: .inbox)
        }
    }
}

/// The app's names for these actions: `CommandCopy`, `QuickCaptureCopy` and
/// `InboxCopy`, which the extension cannot compile. `QuickActionTests` holds
/// them equal.
enum QuickActionCopy {
    static let newTask = "New Task"
    static let newNote = "New Note"
    static let capture = "Quick Capture"
    static let journalToday = "Today's Journal"
    static let search = "Search"
    static let inbox = "Inbox"

    static let quickActionsName = "Quick Actions"
    static let quickActionsDescription = "Start a task, a note, a capture or a search."
    static let quickActionName = "Quick Action"
    static let quickActionDescription = "Open Memry on one shortcut."
}
