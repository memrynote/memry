import Foundation

// TP055. Settings > Tasks copy, mirroring desktop's
// `packages/i18n/src/locales/en/settings.json` `tasks.*`.

extension TasksCopy {
    // MARK: Screen (`tasks.header.*`, `tasks.groups.*`)

    static let settingsTitle = String(localized: "Task Settings")
    static let settingsLoading = String(localized: "Loading settings…")
    static let settingsDefaultsGroup = String(localized: "Defaults")
    static let settingsInboxGroup = String(localized: "Inbox")

    /// Desktop writes its task settings to its local table only (§6 TP023),
    /// so nothing set here reaches a computer and the other way round.
    static let settingsDeviceFootnote = String(localized: """
        Other devices keep their own task settings, so changes here do not appear there. \
        Default View applies to this device only.
        """)

    // MARK: Default project (`tasks.defaultProject.*`)

    static let settingsDefaultProject = String(localized: "Default Project")
    static let settingsDefaultProjectHelp = String(localized: "Assigned when no project is selected")
    static let settingsMissingProject = String(localized: "Project not found")

    /// The "no default" choice, naming the project new tasks fall back to.
    /// Desktop says "No default (use Personal)"; here the vault's own inbox
    /// project is named.
    static func settingsNoDefaultProject(inbox: String?) -> String {
        guard let inbox, !inbox.isEmpty else { return String(localized: "No default") }
        return String(localized: "No default (use \(inbox))")
    }

    static func settingsArchivedProject(_ name: String) -> String { String(localized: "\(name) (archived)") }

    // MARK: Default sort (`tasks.sortOrder.*`)

    static let settingsSortOrder = String(localized: "Default Sort Order")
    static let settingsSortOrderHelp = String(localized: "How tasks are ordered in list view")

    static func settingsSortOrderLabel(_ order: TaskSettingsSortOrder) -> String {
        switch order {
        case .manual: String(localized: "Manual (drag & drop)")
        case .dueDate: String(localized: "Due Date")
        case .priority: String(localized: "Priority")
        case .createdAt: String(localized: "Date Created")
        }
    }

    // MARK: Default view (`tasks.defaultView.*`)

    static let settingsDefaultView = String(localized: "Default View")
    static let settingsDefaultViewHelp = String(localized: "Which scope the Tasks page opens on")

    // MARK: Stale inbox (`tasks.staleInbox.*`)

    static let settingsStaleInbox = String(localized: "Stale Inbox Threshold")
    static let settingsStaleInboxHelp = String(localized: "Tasks older than this are highlighted as stale")

    static func settingsStaleInboxValue(_ days: Int) -> String {
        days == 1 ? String(localized: "1 day") : String(localized: "\(days) days")
    }
}
