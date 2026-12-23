import SwiftUI

/// One reminder override on a calendar event (`CalendarEventReminderOverrideSchema`).
struct CalendarEventReminderOverride: Equatable, Hashable, Sendable {
    let method: String
    let minutes: Int
}

/// Pure value model for a calendar event's `reminders` JSON payload.
/// Preserves non-popup overrides (such as `email`), deduplicates popup lead times,
/// sorts popup entries ascending, and caps total overrides at 5.
struct CalendarEventRemindersValue: Equatable, Sendable {
    static let maxOverrides = 5
    static let maxMinutes = 40_320
    static let presetMinutes = [0, 5, 10, 15, 30, 60, 1440]

    var useDefault: Bool
    var overrides: [CalendarEventReminderOverride]

    init(useDefault: Bool, overrides: [CalendarEventReminderOverride]) {
        self.useDefault = useDefault
        self.overrides = Self.normalize(overrides)
    }

    init?(json: String?) {
        guard let json, let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let useDefault = object["useDefault"] as? Bool
        else { return nil }
        let rawOverrides = object["overrides"] as? [[String: Any]] ?? []
        var parsed: [CalendarEventReminderOverride] = []
        for entry in rawOverrides {
            let method = (entry["method"] as? String) ?? "popup"
            guard method == "popup" || method == "email" else { continue }
            guard let minutes = entry["minutes"] as? Int,
                  minutes >= 0, minutes <= Self.maxMinutes
            else { continue }
            parsed.append(CalendarEventReminderOverride(method: method, minutes: minutes))
        }
        let normalized = Self.normalize(parsed)
        if !useDefault, normalized.isEmpty { return nil }
        self.useDefault = useDefault
        self.overrides = normalized
    }

    static func singlePopup(minutes: Int) -> CalendarEventRemindersValue {
        let clamped = min(max(minutes, 0), maxMinutes)
        return CalendarEventRemindersValue(
            useDefault: false,
            overrides: [CalendarEventReminderOverride(method: "popup", minutes: clamped)]
        )
    }

    var popupMinutes: [Int] {
        overrides.filter { $0.method == "popup" }.map(\.minutes).sorted()
    }

    var emailOverrides: [CalendarEventReminderOverride] {
        overrides.filter { $0.method == "email" }
    }

    var canAddMore: Bool {
        overrides.count < Self.maxOverrides
    }

    func addingPopup(_ minutes: Int) -> CalendarEventRemindersValue {
        guard minutes >= 0, minutes <= Self.maxMinutes else { return self }
        guard !popupMinutes.contains(minutes), overrides.count < Self.maxOverrides else { return self }
        var next = overrides
        next.append(CalendarEventReminderOverride(method: "popup", minutes: minutes))
        return CalendarEventRemindersValue(useDefault: false, overrides: next)
    }

    func removingPopup(_ minutes: Int) -> CalendarEventRemindersValue? {
        let remaining = overrides.filter { !($0.method == "popup" && $0.minutes == minutes) }
        if remaining.isEmpty { return nil }
        return CalendarEventRemindersValue(useDefault: false, overrides: remaining)
    }

    var encodedJson: String? {
        if !useDefault && overrides.isEmpty { return nil }
        let payload: [String: Any] = [
            "useDefault": useDefault,
            "overrides": overrides.map { ["method": $0.method, "minutes": $0.minutes] }
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]) else {
            return nil
        }
        return String(decoding: data, as: UTF8.self)
    }

    private static func normalize(_ items: [CalendarEventReminderOverride]) -> [CalendarEventReminderOverride] {
        var seenPopup = Set<Int>()
        var popups: [CalendarEventReminderOverride] = []
        var emails: [CalendarEventReminderOverride] = []
        for item in items where item.minutes >= 0 && item.minutes <= maxMinutes {
            if item.method == "popup" {
                if seenPopup.insert(item.minutes).inserted { popups.append(item) }
            } else if item.method == "email" {
                emails.append(item)
            }
        }
        popups.sort { $0.minutes < $1.minutes }
        let combined = popups + emails
        return Array(combined.prefix(maxOverrides))
    }

    static func presetLabel(minutes: Int) -> String {
        switch minutes {
        case 0: return String(localized: "At time of event")
        case 5: return String(localized: "5 min before")
        case 10: return String(localized: "10 min before")
        case 15: return String(localized: "15 min before")
        case 30: return String(localized: "30 min before")
        case 60: return String(localized: "1 hour before")
        case 1440: return String(localized: "1 day before")
        default:
            if minutes >= 1440, minutes % 1440 == 0 {
                let days = minutes / 1440
                return days == 1 ? String(localized: "1 day before") : String(localized: "\(days) days before")
            }
            if minutes >= 60, minutes % 60 == 0 {
                let hours = minutes / 60
                return hours == 1 ? String(localized: "1 hour before") : String(localized: "\(hours) hours before")
            }
            return String(localized: "\(minutes) min before")
        }
    }
}

/// Form section rows for adding and removing per-event popup reminders.
struct CalendarRemindersField: View {
    @Binding var reminders: CalendarEventRemindersValue?

    var body: some View {
        let currentMinutes = reminders?.popupMinutes ?? []
        ForEach(currentMinutes, id: \.self) { minutes in
            let label = CalendarEventRemindersValue.presetLabel(minutes: minutes)
            HStack(spacing: Tokens.Space.small) {
                Label(label, systemImage: "bell")
                    .font(Tokens.Typography.body.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                Spacer()
                Button {
                    reminders = reminders?.removingPopup(minutes)
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Tokens.Text.tertiary.color)
                        .frame(minWidth: Tokens.Size.minimumHitArea, minHeight: Tokens.Size.minimumHitArea)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(CalendarRemindersFieldCopy.remove(label))
                .accessibilityIdentifier("calendar.editor.reminder.remove.\(minutes)")
            }
        }

        let available = CalendarEventRemindersValue.presetMinutes.filter { !currentMinutes.contains($0) }
        if (reminders?.canAddMore ?? true), !available.isEmpty {
            Menu {
                ForEach(available, id: \.self) { minutes in
                    Button(CalendarEventRemindersValue.presetLabel(minutes: minutes)) {
                        add(minutes)
                    }
                }
            } label: {
                HStack(spacing: Tokens.Space.small) {
                    Image(systemName: "bell.badge.plus")
                    Text(CalendarRemindersFieldCopy.addReminder)
                    Spacer()
                }
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.tint.color)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .accessibilityIdentifier("calendar.editor.reminder.add")
        }
    }

    private func add(_ minutes: Int) {
        if let existing = reminders {
            reminders = existing.addingPopup(minutes)
        } else {
            reminders = CalendarEventRemindersValue.singlePopup(minutes: minutes)
        }
        Task { await ReminderScheduler.shared.requestPermissionIfNeeded() }
    }
}

enum CalendarRemindersFieldCopy {
    static let addReminder = String(localized: "Add reminder")
    static func remove(_ label: String) -> String {
        String(localized: "Remove \(label) reminder")
    }
}
