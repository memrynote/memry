import ActivityKit
import SwiftUI

// #4938. Calendar settings' Live Activity rows: the switch, off by default,
// and while it is on the lead time. Both are this device's
// (`LocalSettings`). When iOS does not allow Memry's Live Activities the
// switch is disabled and one line says why. iPad has no Live Activities:
// Calendar settings leave the section out there.

struct CalendarLiveActivitySection: View {
    @State private var local = LocalSettings.shared
    @State private var allowed = ActivityAuthorizationInfo().areActivitiesEnabled

    var body: some View {
        Section {
            Toggle(CalendarCopy.liveActivity, isOn: $local.calendarLiveActivity)
                .disabled(!allowed)
                .accessibilityIdentifier("calendar.settings.liveActivity")
            if !allowed {
                Text(CalendarCopy.liveActivitiesOff)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            } else if local.calendarLiveActivity {
                Picker(CalendarCopy.liveActivityLead, selection: $local.calendarLiveActivityLead) {
                    ForEach(LocalSettings.leads, id: \.self) { minutes in
                        Text(CalendarCopy.minutesBefore(minutes)).tag(minutes)
                    }
                }
                .tint(Tokens.Text.secondary.color)
                .accessibilityIdentifier("calendar.settings.liveActivityLead")
            }
        } footer: {
            Text(CalendarCopy.liveActivityFooter)
        }
        .task {
            for await enabled in ActivityAuthorizationInfo().activityEnablementUpdates {
                allowed = enabled
            }
        }
    }
}

extension CalendarCopy {
    static let liveActivity = String(localized: "Live Activity for the next event")
    static let liveActivityLead = String(
        localized: "Starts",
        comment: "Picker label: how long before an event the Live Activity starts"
    )
    static let liveActivitiesOff = String(localized: "Live Activities are off for Memry in the Settings app.")
    static let liveActivityFooter = String(localized: """
        Shows your next timed event today on the Lock Screen and in the Dynamic Island, with a countdown. \
        It starts only if Memry was opened earlier that day. Memry usually is not running when the event \
        ends, so it shows \u{201C}Ended\u{201D} until Memry next runs or you remove it.
        """)
    static func minutesBefore(_ minutes: Int) -> String { String(localized: "\(minutes) minutes before") }
}
