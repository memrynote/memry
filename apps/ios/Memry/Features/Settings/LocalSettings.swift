import Foundation
import Observation

// Spec 006 ST22 / §5.2. The settings desktop keeps on each device, kept on
// this iPhone in `UserDefaults` and never in the sync payload.

enum ClockFormat: String, CaseIterable, Identifiable, Sendable {
    case system, h12 = "12h", h24 = "24h"
    var id: String { rawValue }
}

/// Desktop's `dateFormat` options, plus System.
enum DateFormatChoice: String, CaseIterable, Identifiable, Sendable {
    case system, us = "MM/DD/YYYY", eu = "DD/MM/YYYY", iso = "YYYY-MM-DD", dotted = "DD.MM.YYYY"
    var id: String { rawValue }
}

enum WeekStart: String, CaseIterable, Identifiable, Sendable {
    case sunday, monday
    var id: String { rawValue }
}

enum AttachmentDownload: String, CaseIterable, Identifiable, Sendable {
    case always, wifi, never
    var id: String { rawValue }
}

enum ImageFiling: String, CaseIterable, Identifiable, Sendable {
    case embed, link
    var id: String { rawValue }
}

/// Desktop's `EditorSettings.width`: Normal holds a note or journal day to
/// the reading measure, Full runs it across the pane.
enum EditorWidth: String, CaseIterable, Identifiable, Sendable {
    case normal, full
    var id: String { rawValue }

    /// Whether a page runs full width: its own override wins, then this
    /// device's setting, as desktop's `note.tsx` and `journal.tsx` decide it.
    func isFull(override: Bool?) -> Bool { override ?? (self == .full) }
}

/// A module that can be turned off (Features, 14).
enum AppFeature: String, CaseIterable, Identifiable, Sendable {
    case home, inbox, journal, tasks, calendar
    var id: String { rawValue }
}

/// F9: Journal (#2427) and Inbox (#2422) have shipped with their own tabs and
/// settings pages, so every module but Home has a Features toggle.
enum SettingsFeatureGates {
    /// Whether the feature has a tab on this phone, so its Features toggle
    /// does something. Home has no tab since the Inbox replaced it.
    static func isShipped(_ feature: AppFeature) -> Bool {
        switch feature {
        case .inbox, .tasks, .journal, .calendar: true
        case .home: false
        }
    }
}

@MainActor
@Observable
final class LocalSettings {
    static let shared = LocalSettings()

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        clockFormat = ClockFormat(rawValue: defaults.string(forKey: Key.clock) ?? "") ?? .system
        dateFormat = DateFormatChoice(rawValue: defaults.string(forKey: Key.date) ?? "") ?? .system
        weekStart = WeekStart(rawValue: defaults.string(forKey: Key.week) ?? "")
            ?? (Calendar.current.firstWeekday == 1 ? .sunday : .monday)
        newNotesFolder = defaults.string(forKey: Key.folder)
        spellCheck = defaults.object(forKey: Key.spell) as? Bool ?? true
        // Absent means on, as on desktop: only an explicit opt-out turns it off.
        usageMetrics = defaults.object(forKey: Key.metrics) as? Bool ?? true
        attachmentDownload = AttachmentDownload(rawValue: defaults.string(forKey: Key.download) ?? "") ?? .wifi
        imageFiling = ImageFiling(rawValue: defaults.string(forKey: Key.filing) ?? "") ?? .embed
        askEveryTime = defaults.object(forKey: Key.ask) as? Bool ?? true
        journalShowTasks = defaults.object(forKey: Key.journalTasks) as? Bool ?? true
        widgetContent = defaults.object(forKey: Key.widgetContent) as? Bool ?? true
        calendarLiveActivity = defaults.object(forKey: Key.liveActivity) as? Bool ?? false
        calendarLiveActivityLead = Self.leads.contains(defaults.integer(forKey: Key.liveActivityLead))
            ? defaults.integer(forKey: Key.liveActivityLead) : 15
        journalShowStats = defaults.object(forKey: Key.journalStats) as? Bool ?? false
        journalFolder = defaults.string(forKey: Key.journalFolder) ?? "journal"
        journalDateFormat = defaults.string(forKey: Key.journalDate) ?? "YYYY-MM-DD"
        perDayTemplates = defaults.object(forKey: Key.perDay) as? Bool ?? false
        editorWidth = EditorWidth(rawValue: defaults.string(forKey: Key.editorWidth) ?? "") ?? .normal
        journalFullWidth = defaults.object(forKey: Key.journalFullWidth) as? Bool
        var features: Set<AppFeature> = []
        for feature in AppFeature.allCases where defaults.object(forKey: Key.feature(feature)) as? Bool ?? true {
            features.insert(feature)
        }
        enabledFeatures = features
        lastSyncedAt = defaults.object(forKey: Key.lastSynced) as? Date
    }

    var clockFormat: ClockFormat { didSet { defaults.set(clockFormat.rawValue, forKey: Key.clock); Self.trackChanged("clockFormat") } }
    var dateFormat: DateFormatChoice { didSet { defaults.set(dateFormat.rawValue, forKey: Key.date); Self.trackChanged("dateFormat") } }
    var weekStart: WeekStart { didSet { defaults.set(weekStart.rawValue, forKey: Key.week); Self.trackChanged("weekStart") } }
    /// `nil` is the vault root.
    var newNotesFolder: String? { didSet { defaults.set(newNotesFolder, forKey: Key.folder); Self.trackChanged("newNotesFolder") } }
    var spellCheck: Bool { didSet { defaults.set(spellCheck, forKey: Key.spell); Self.trackChanged("spellCheck") } }
    var usageMetrics: Bool {
        didSet {
            defaults.set(usageMetrics, forKey: Key.metrics)
            let on = usageMetrics
            Task { await Telemetry.shared.setEnabled(on) }
        }
    }
    var attachmentDownload: AttachmentDownload { didSet { defaults.set(attachmentDownload.rawValue, forKey: Key.download); Self.trackChanged("attachmentDownload") } }
    var imageFiling: ImageFiling { didSet { defaults.set(imageFiling.rawValue, forKey: Key.filing); Self.trackChanged("inbox.imageFiling") } }
    var askEveryTime: Bool { didSet { defaults.set(askEveryTime, forKey: Key.ask); Self.trackChanged("inbox.askEveryTime") } }
    var journalShowTasks: Bool { didSet { defaults.set(journalShowTasks, forKey: Key.journalTasks); Self.trackChanged("journal.showTasks") } }
    /// "Show Content in Widgets". Off: the widget snapshot holds no title and
    /// no excerpt, and widgets show counts only.
    var widgetContent: Bool {
        didSet { defaults.set(widgetContent, forKey: Key.widgetContent); Self.trackChanged("widgets.showContent") }
    }
    /// "Live Activity for the next event" (#4938), off until the user turns
    /// it on.
    var calendarLiveActivity: Bool {
        didSet {
            defaults.set(calendarLiveActivity, forKey: Key.liveActivity)
            Self.trackChanged("calendar.liveActivity")
        }
    }
    /// Minutes before the event its Live Activity starts: one of `leads`.
    var calendarLiveActivityLead: Int {
        didSet {
            defaults.set(calendarLiveActivityLead, forKey: Key.liveActivityLead)
            Self.trackChanged("calendar.liveActivityLead")
        }
    }
    static let leads = [5, 15, 30]
    var journalShowStats: Bool { didSet { defaults.set(journalShowStats, forKey: Key.journalStats); Self.trackChanged("journal.showStatsFooter") } }
    var journalFolder: String { didSet { defaults.set(journalFolder, forKey: Key.journalFolder); Self.trackChanged("journal.folder") } }
    var journalDateFormat: String { didSet { defaults.set(journalDateFormat, forKey: Key.journalDate); Self.trackChanged("journal.dateFormat") } }
    /// The journal page's "Different template per day" switch.
    var perDayTemplates: Bool { didSet { defaults.set(perDayTemplates, forKey: Key.perDay); Self.trackChanged("journal.perDay") } }
    /// Desktop's per-install editor width (Settings › Editor).
    var editorWidth: EditorWidth { didSet { defaults.set(editorWidth.rawValue, forKey: Key.editorWidth); Self.trackChanged("editor.width") } }
    /// The Journal's own width on this device, desktop's
    /// `memry_journal_full_width`; `nil` follows `editorWidth`.
    var journalFullWidth: Bool? { didSet { defaults.set(journalFullWidth, forKey: Key.journalFullWidth) } }
    var journalIsFullWidth: Bool { editorWidth.isFull(override: journalFullWidth) }
    private(set) var enabledFeatures: Set<AppFeature>
    /// The last sync pass that finished on this iPhone (spec 006 ST15).
    var lastSyncedAt: Date? { didSet { defaults.set(lastSyncedAt, forKey: Key.lastSynced) } }

    func isOn(_ feature: AppFeature) -> Bool { enabledFeatures.contains(feature) }

    /// The shipped features that are on. The last one refuses to turn off.
    var shippedOn: [AppFeature] {
        AppFeature.allCases.filter { SettingsFeatureGates.isShipped($0) && isOn($0) }
    }

    /// - Returns: `false` when the change was refused (the last tab on).
    /// Calendar sits under More, not in the tab bar, so it never keeps a tab
    /// alive and does not count here (spec 007 CL022).
    @discardableResult
    func set(_ feature: AppFeature, on: Bool) -> Bool {
        if !on, feature != .calendar, shippedOn.filter({ $0 != .calendar }) == [feature] { return false }
        if on { enabledFeatures.insert(feature) } else { enabledFeatures.remove(feature) }
        defaults.set(on, forKey: Key.feature(feature))
        Self.trackChanged("features.\(feature.rawValue)")
        return true
    }

    private static var lastTracked: [String: ContinuousClock.Instant] = [:]

    /// Desktop's `setting_changed`: the setting's name, never its value. Once
    /// per key per 5 s, so a colour picker drag is one change, not hundreds.
    static func trackChanged(_ setting: String) {
        let now = ContinuousClock.now
        if let last = lastTracked[setting], now - last < .seconds(5) { return }
        lastTracked[setting] = now
        Telemetry.shared.track(.settingChanged, surface: .settings, action: "changed", dimension: (.setting, setting))
    }

    private enum Key {
        static let clock = "settings.clockFormat"
        static let date = "settings.dateFormat"
        static let week = "settings.weekStart"
        static let folder = "settings.newNotesFolder"
        static let spell = "settings.spellCheck"
        static let metrics = "settings.usageMetrics"
        static let download = "settings.attachmentDownload"
        static let filing = "settings.inbox.imageFiling"
        static let ask = "settings.inbox.askEveryTime"
        static let journalTasks = "settings.journal.showTasks"
        static let widgetContent = "settings.widgets.showContent"
        static let liveActivity = "settings.calendar.liveActivity"
        static let liveActivityLead = "settings.calendar.liveActivityLead"
        static let journalStats = "settings.journal.showStatsFooter"
        static let journalFolder = "settings.journal.folder"
        static let journalDate = "settings.journal.dateFormat"
        static let perDay = "settings.journal.perDay"
        static let editorWidth = "settings.editor.width"
        static let journalFullWidth = "settings.journal.fullWidth"
        static let lastSynced = "settings.lastSyncedAt"
        static func feature(_ feature: AppFeature) -> String { "settings.features.\(feature.rawValue)" }
    }
}
