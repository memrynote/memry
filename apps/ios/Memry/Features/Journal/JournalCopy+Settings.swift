import Foundation

// JP048. Settings › Journal copy beyond `JournalCopy`'s settings block, after
// desktop's `settings.json` `journal.*` and Paper J11, J12.

extension JournalCopy {
    /// J11's title, desktop's `journal.header.title`.
    static let settingsTitle = String(localized: "Journal")
    /// Desktop's `journal.header.loading`.
    static let settingsLoading = String(localized: "Loading settings…")

    /// The weekday group's header: "Per-Day Templates · 2 of 7 set".
    static func settingsWeekdayHeader(_ count: Int) -> String {
        let summary = settingsWeekdaySummary(count)
        return String(localized: "\(settingsWeekdayGroup) · \(summary)", comment: "Section header · summary")
    }

    /// J12's rule under the list: the choice is bound to the absolute weekday.
    static func settingsWeekdayRule(_ weekday: Int) -> String {
        String(localized: """
            Every \(weekdayName(weekday)) entry starts from this template. \
            Changing which day your week starts on does not move it.
            """)
    }

    /// D9: the stats footer switch is not a synced setting.
    static let settingsStatsFooterDevice = String(localized: "Kept on this \(ThisDevice.noun) for this vault.")

    /// VoiceOver: a weekday row, "Saturday, Weekend review".
    static func settingsWeekdayAccessibility(_ weekday: Int, value: String) -> String {
        String(localized: "\(weekdayName(weekday)), \(value)", comment: "VoiceOver: weekday, its template")
    }

    // MARK: More tab

    static let settingsMoreRow = String(localized: "Journal")
    static let settingsMoreDetail = String(localized: "Default template, a template per day, stats footer")
}
