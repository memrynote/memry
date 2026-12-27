import SwiftUI

// #4919. Routes a parsed `AppLink` through the vault shell's routers and guards.
// Kept out of `AppLink.swift` so `AppLink.swift` imports Foundation only, and
// kept out of `VaultTabsView.swift` so the shell stays under the 400-line cap.

extension AppLink.TasksTabName {
    var tasksTab: TasksTab {
        switch self {
        case .today: .today
        case .tomorrow: .tomorrow
        case .next7: .next7
        case .all: .all
        }
    }
}

extension AppLink.CaptureKindName {
    var captureKind: CaptureKind {
        switch self {
        case .inbox: .inbox
        case .task: .task
        case .note: .note
        case .journal: .journal
        }
    }
}

/// The shell actions an `AppLink` can invoke once guards pass.
@MainActor
struct AppLinkShell {
    let openVault: String
    let isShown: (VaultTab) -> Bool
    let today: () -> String
    let tasks: TasksRouter
    let journal: JournalRouter
    let notes: NotesLinks
    let inbox: InboxRouter
    let calendar: CalendarLinks
    let canCapture: Bool
    let canCreateNote: Bool
    let openSearch: () -> Void
    let openCapture: (CaptureKind?) -> Void
    let newNote: () -> Void
    /// Dismisses transient shell sheets (Menu, Search, Capture) before switching
    /// to another destination. Called only after every guard passes.
    let prepareForNavigation: (AppLink.Destination) -> Void
}

extension AppLink {
    /// Destinations whose availability depends on `VaultSettingsScope` having
    /// built `browse` and `capture` on a cold start.
    var waitsForSettingsScope: Bool {
        switch destination {
        case .search, .capture, .newNote, .pdfHighlight: true
        default: false
        }
    }

    /// Opens the link in `shell`, or returns why it opened nothing.
    /// A refusal (wrong vault, module off, no writer) changes no shell state.
    @MainActor
    func open(in shell: AppLinkShell) -> HandoffMissing? {
        if let vaultId, vaultId != shell.openVault {
            return otherVaultMissing
        }
        if let missing = availabilityMissing(in: shell) {
            return missing
        }
        shell.prepareForNavigation(destination)
        dispatch(in: shell)
        return nil
    }

    private var otherVaultMissing: HandoffMissing {
        switch destination {
        case .task: .otherVault(.task)
        case .note, .pdfHighlight: .otherVault(.note)
        case .journalDay, .journalToday: .otherVault(.journal)
        case .project: .otherVaultDestination(.project)
        case .inboxItem: .otherVaultDestination(.inbox)
        case let .calendar(_, event) where event != nil: .otherVaultDestination(.calendar)
        case .inbox, .calendar, .tasks, .notes, .search, .capture, .newTask, .newNote:
            .otherVaultDestination(.vault)
        }
    }

    @MainActor
    private func availabilityMissing(in shell: AppLinkShell) -> HandoffMissing? {
        switch destination {
        case .task, .project, .tasks, .newTask:
            return shell.isShown(.tasks) ? nil : .pageOff(.tasks)
        case .journalDay, .journalToday:
            return shell.isShown(.journal) ? nil : .pageOff(.journal)
        case .inboxItem, .inbox:
            return shell.isShown(.inbox) ? nil : .pageOff(.inbox)
        case .calendar:
            return shell.isShown(.calendar) ? nil : .pageOff(.calendar)
        case let .capture(kind):
            if let kind, !shell.isShown(kind.captureKind.page) {
                return .pageOff(kind.captureKind.page)
            }
            return shell.canCapture ? nil : .writeUnavailable(.capture)
        case .newNote:
            return shell.canCreateNote ? nil : .writeUnavailable(.newNote)
        case .note, .pdfHighlight, .notes, .search:
            return nil
        }
    }

    @MainActor
    private func dispatch(in shell: AppLinkShell) {
        switch destination {
        case let .task(id): shell.tasks.openTask(id)
        case let .project(id): shell.tasks.openProject(id)
        case let .note(id):
            shell.tasks.selectedTab = .notes
            shell.notes.open(id)
        case let .pdfHighlight(id):
            shell.tasks.selectedTab = .notes
            PdfHighlightJumpRouter.shared.open(highlightId: id)
        case let .journalDay(date):
            shell.journal.tabs = shell.tasks
            shell.journal.openDay(date)
        case .journalToday:
            shell.journal.tabs = shell.tasks
            shell.journal.openDay(shell.today())
        case let .inboxItem(id): shell.inbox.openItem(id, in: shell.tasks)
        case .inbox: shell.inbox.openInbox(in: shell.tasks)
        case .calendar:
            if let calendarLink = CalendarLink(url: url) { shell.calendar.request(calendarLink) }
        case .tasks, .notes, .search, .capture, .newTask, .newNote:
            dispatchSurface(in: shell)
        }
    }

    @MainActor
    private func dispatchSurface(in shell: AppLinkShell) {
        switch destination {
        case let .tasks(target):
            switch target {
            case .current: shell.tasks.openTasks()
            case let .tab(tab): shell.tasks.openTab(tab.tasksTab)
            case let .filter(id): shell.tasks.openSavedFilter(id)
            }
        case .notes:
            shell.tasks.selectedTab = .notes
            shell.notes.openRoot()
        case .search: shell.openSearch()
        case let .capture(kind): shell.openCapture(kind?.captureKind)
        case .newTask: shell.tasks.newTask()
        case .newNote: shell.newNote()
        case .task, .project, .note, .pdfHighlight, .journalDay, .journalToday, .inboxItem, .inbox, .calendar:
            break
        }
    }
}

extension View {
    // swiftlint:disable:next function_parameter_count
    func appLinkRouting(
        tasks: TasksRouter,
        journal: JournalRouter,
        inbox: InboxRouter,
        showsMenu: Binding<Bool>,
        showsSearch: Binding<Bool>,
        capturing: Binding<Bool>,
        handoffMissing: Binding<HandoffMissing?>,
        openSearch: @escaping @MainActor () -> Void,
        newNote: @escaping @MainActor () -> Void
    ) -> some View {
        modifier(AppLinkRoutingModifier(
            tasks: tasks,
            journal: journal,
            inbox: inbox,
            showsMenu: showsMenu,
            showsSearch: showsSearch,
            capturing: capturing,
            handoffMissing: handoffMissing,
            openSearch: openSearch,
            newNote: newNote
        ))
    }
}

private struct AppLinkRoutingModifier: ViewModifier {
    let tasks: TasksRouter
    let journal: JournalRouter
    let inbox: InboxRouter
    @Binding var showsMenu: Bool
    @Binding var showsSearch: Bool
    @Binding var capturing: Bool
    @Binding var handoffMissing: HandoffMissing?
    let openSearch: @MainActor () -> Void
    let newNote: @MainActor () -> Void

    private let appLinks = AppLinks.shared
    private let calendarLinks = CalendarLinks.shared
    @Environment(\.handoffVaultId) private var vaultId
    @Environment(\.vaultSettingsReady) private var settingsReady
    @Environment(\.quickCapture) private var capture
    @Environment(\.vaultBrowse) private var browse

    func body(content: Content) -> some View {
        content
            .onChange(of: appLinks.pending, initial: true) { consume() }
            .onChange(of: settingsReady) { consume() }
    }

    private func consume() {
        guard let vaultId, let pending = appLinks.pending else { return }
        if pending.waitsForSettingsScope, !settingsReady { return }
        guard let link = appLinks.take() else { return }
        let shell = AppLinkShell(
            openVault: vaultId,
            isShown: { $0.isShown },
            today: { JournalClock.debugPin() ?? JournalDates.key(Date()) },
            tasks: tasks,
            journal: journal,
            notes: .shared,
            inbox: inbox,
            calendar: calendarLinks,
            canCapture: capture != nil,
            canCreateNote: browse?.writer != nil,
            openSearch: openSearch,
            openCapture: { kind in
                if let kind { capture?.homeDraft.kind = kind }
                capturing = true
            },
            newNote: newNote,
            prepareForNavigation: { destination in
                showsMenu = false
                if case .search = destination {} else { showsSearch = false }
                if case .capture = destination {} else { capturing = false }
            }
        )
        if let missing = link.open(in: shell) { handoffMissing = missing }
    }
}
