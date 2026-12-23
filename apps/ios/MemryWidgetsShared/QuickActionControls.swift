import AppIntents
import Foundation
import os

// #4937. Controls for Control Center, the Lock Screen and the Action button.
// iOS stores each placed control's kind, its intent's type name, the intent's
// `action` parameter and that parameter's `QuickAction` raw value, so none of
// them change once shipped.

/// One control per action. The inbox has no control.
enum ControlKind: String, CaseIterable, Sendable {
    case newTask = "memry.control.new-task"
    case newNote = "memry.control.new-note"
    case capture = "memry.control.capture"
    case journalToday = "memry.control.journal-today"
    case search = "memry.control.search"

    var action: QuickAction {
        switch self {
        case .newTask: .newTask
        case .newNote: .newNote
        case .capture: .capture
        case .journalToday: .journalToday
        case .search: .search
        }
    }

    /// The controls gallery's line under the control's name.
    var description: String {
        switch self {
        case .newTask: String(localized: "Open Memry on a new task.")
        case .newNote: String(localized: "Open Memry on a new note.")
        case .capture: String(localized: "Capture a thought to your Inbox.")
        case .journalToday: String(localized: "Open today's journal page.")
        case .search: String(localized: "Search your vault.")
        }
    }
}

/// Opens Memry on an action. The system brings the app to the foreground and
/// runs `perform()` there, which hands the action's link to `openURL`: the
/// function `onOpenURL` calls, so the pending slot, the vault and module
/// guards and the telemetry are the link path's.
///
/// Not an `OpenIntent`: its `target` must be an `AppEnum` or `AppEntity`, and
/// on iOS 26.5 the app fails to resolve a `QuickAction` target a control
/// stored ("Unable to disambiguate parameter", `LNActionExecutorErrorDomain`
/// 2010), so the tap does nothing. iOS 27.2 resolves it. The parameter is a
/// `QuickAction` raw value for the reason `QuickActionIntents.swift` gives.
struct OpenQuickActionIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Quick Action"
    static let isDiscoverable = false
    static let supportedModes: IntentModes = .foreground

    /// Set by the app at launch. The extension never runs `perform()`, so the
    /// default only runs when the app forgot to wire it: it logs and, in Debug,
    /// asserts, because a silent no-op leaves a control tap that does nothing.
    @MainActor static var openURL: (URL) -> Void = { url in
        Logger(subsystem: "com.memrynote.app.widgets", category: "controls")
            .fault("openURL not wired, dropped \(url.absoluteString, privacy: .public)")
        assertionFailure("OpenQuickActionIntent.openURL was not set before perform()")
    }

    @Parameter(title: "Action", optionsProvider: QuickActionOptions())
    var action: String?

    init() {}

    init(action: QuickAction) {
        self.action = action.rawValue
    }

    /// A value no case matches opens Quick Capture.
    var quickAction: QuickAction { action.flatMap(QuickAction.init(rawValue:)) ?? .capture }

    @MainActor
    func perform() async throws -> some IntentResult {
        Self.openURL(quickAction.link.url)
        return .result()
    }
}
