import MemryCore
import SwiftUI

// Spec 007 CL042/CL051. The read-only event metadata desktop shows
// (`calendar-event-metadata.tsx`, `calendar-subscribed-event-popover.tsx`):
// attendees with responses, reminders, visibility, the conference link and
// phone PIN, and `describeRecurrence`.

enum CalendarEventMetadata {
    struct Attendee: Identifiable, Equatable {
        var id: String { email ?? name ?? UUID().uuidString }
        let name: String?
        let email: String?
        let response: String?
        let isOrganizer: Bool
        let isOptional: Bool
    }

    private static func object(_ json: String?) -> Any? {
        guard let data = json?.data(using: .utf8) else { return nil }
        return try? JSONSerialization.jsonObject(with: data)
    }

    static func attendees(_ json: String?) -> [Attendee] {
        (object(json) as? [[String: Any]] ?? []).map { raw in
            Attendee(
                name: raw["displayName"] as? String ?? raw["name"] as? String,
                email: raw["email"] as? String,
                response: raw["responseStatus"] as? String,
                isOrganizer: raw["organizer"] as? Bool ?? false,
                isOptional: raw["optional"] as? Bool ?? false
            )
        }
    }

    /// `{ useDefault, overrides: [{ method, minutes }] }`.
    static func reminders(_ json: String?) -> (useDefault: Bool, minutes: [Int])? {
        guard let raw = object(json) as? [String: Any] else { return nil }
        let overrides = (raw["overrides"] as? [[String: Any]] ?? []).compactMap { ($0["minutes"] as? NSNumber)?.intValue }
        return (raw["useDefault"] as? Bool ?? false, overrides)
    }

    /// The first video entry point (Google `conferenceData.entryPoints`).
    static func joinURL(_ json: String?) -> URL? {
        let points = (object(json) as? [String: Any])?["entryPoints"] as? [[String: Any]] ?? []
        let video = points.first { ($0["entryPointType"] as? String ?? "video") == "video" } ?? points.first
        return (video?["uri"] as? String).flatMap(URL.init(string:))
    }

    /// "Google Meet", "Zoom": `conferenceSolution.name`.
    static func conferenceName(_ json: String?) -> String? {
        ((object(json) as? [String: Any])?["conferenceSolution"] as? [String: Any])?["name"] as? String
    }

    /// `phoneEntry`: `tel:+1-204-555-0100;714957213#` as number and PIN.
    static func phone(_ json: String?) -> (uri: URL, number: String, pin: String?)? {
        let points = (object(json) as? [String: Any])?["entryPoints"] as? [[String: Any]] ?? []
        guard let entry = points.first(where: { $0["entryPointType"] as? String == "phone" }),
              let raw = entry["uri"] as? String, let uri = URL(string: raw) else { return nil }
        let parts = raw.replacingOccurrences(of: "^tel:", with: "", options: [.regularExpression, .caseInsensitive])
            .split(separator: ";", maxSplits: 1).map(String.init)
        guard let number = parts.first, !number.isEmpty else { return nil }
        return (uri, number, parts.count > 1 ? parts[1] : entry["pin"] as? String)
    }

    /// The join link as desktop prints it: no scheme, no query.
    static func joinLabel(_ url: URL) -> String {
        url.absoluteString
            .replacingOccurrences(of: "^https://", with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\?.*$"#, with: "", options: .regularExpression)
    }

    /// `describeRecurrence` over the stored rule (`{ rrule: ["RRULE:…"] }`,
    /// EventKit's `{ rrule: "FREQ=…" }`, or `{ freq, interval, byDay }`).
    static func recurrence(_ json: String?) -> String? {
        guard let raw = object(json) as? [String: Any] else { return nil }
        var parts: [String: String] = [:]
        let single = (raw["rrule"] as? String).map { [$0] }
        if let rules = raw["rrule"] as? [String] ?? single ?? raw["recurrence"] as? [String],
           let line = rules.first(where: { $0.uppercased().hasPrefix("RRULE:") }) ?? rules.first {
            for pair in line.replacingOccurrences(of: "RRULE:", with: "").split(separator: ";") {
                let kv = pair.split(separator: "=", maxSplits: 1)
                if kv.count == 2 { parts[String(kv[0]).uppercased()] = String(kv[1]) }
            }
        } else {
            for (key, value) in raw { parts[key.uppercased()] = "\(value)" }
        }
        let count = Int(parts["INTERVAL"] ?? "1") ?? 1
        switch (parts["FREQ"] ?? "").uppercased() {
        case "DAILY":
            return count == 1
                ? String(localized: "Repeats every day") : String(localized: "Repeats every \(count) days")
        case "WEEKLY":
            guard let days = parts["BYDAY"], !days.isEmpty else {
                return count == 1
                    ? String(localized: "Repeats every week") : String(localized: "Repeats every \(count) weeks")
            }
            let names = weekdayNames(days)
            return count == 1
                ? String(localized: "Repeats every week on \(names)")
                : String(localized: "Repeats every \(count) weeks on \(names)")
        case "MONTHLY":
            return count == 1
                ? String(localized: "Repeats every month") : String(localized: "Repeats every \(count) months")
        case "YEARLY":
            return count == 1
                ? String(localized: "Repeats every year") : String(localized: "Repeats every \(count) years")
        default: return String(localized: "Repeats")
        }
    }

    private static func weekdayNames(_ byDay: String) -> String {
        let order = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]
        let symbols = Calendar.current.shortWeekdaySymbols
        return byDay.split(separator: ",").compactMap { code in
            order.firstIndex(of: String(code.suffix(2))).map { symbols[$0] }
        }.joined(separator: ", ")
    }
}

/// Attendees (six, then Show more), reminders, visibility, description.
struct CalendarEventMetadataSections: View {
    let attendeesJson: String?
    let remindersJson: String?
    let visibility: String?
    let description: String?
    @State private var showAll = false

    var body: some View {
        let attendees = CalendarEventMetadata.attendees(attendeesJson)
        if !attendees.isEmpty {
            Section("\(CalendarCopy.attendees) (\(attendees.count))") {
                ForEach(showAll ? attendees : Array(attendees.prefix(6))) { attendee in
                    HStack {
                        VStack(alignment: .leading) {
                            Text(attendee.name ?? attendee.email ?? "")
                            if attendee.isOrganizer {
                                Text(CalendarCopy.organizer).font(Tokens.Typography.caption.font).foregroundStyle(Tokens.Text.tertiary.color)
                            }
                        }
                        Spacer()
                        Text(CalendarCopy.response(attendee.response ?? ""))
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.secondary.color)
                    }
                }
                if attendees.count > 6 {
                    Button(showAll ? CalendarCopy.showLess : CalendarCopy.showMore) { showAll.toggle() }
                }
            }
        }
        if let reminders = CalendarEventMetadata.reminders(remindersJson) {
            Section(CalendarCopy.reminders) {
                if reminders.useDefault { Text(CalendarCopy.defaultReminders) }
                ForEach(reminders.minutes, id: \.self) { Text(CalendarCopy.alert(minutes: $0)) }
            }
        }
        if let visibility, visibility != "default" {
            Section { LabeledContent(CalendarCopy.visibility, value: CalendarCopy.visibilityValue(visibility)) }
        }
        if let description, !description.isEmpty {
            Section(CalendarCopy.notes) {
                Text(LocalizedStringKey(description))
                    .textSelection(.enabled)
                    .tint(Tokens.Text.tint.color)
            }
        }
    }
}

/// Artboard 19: subscribed, read-only CalDAV and This iPhone events. One
/// column of icon rows (repeat, alerts, call with Join, place, attendees with
/// Show more), the description with links, and where to change it.
struct CalendarReadOnlySheet: View {
    @Bindable var store: CalendarStore
    let item: CalendarItem
    @State private var record: CalendarExternalEventRecord?
    @State private var failed = false
    @State private var showAllAttendees = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.medium) {
                HStack(spacing: Tokens.Space.small) {
                    Circle().fill(CalendarItemStyle.hue(item).rail.color).frame(width: 7, height: 7)
                    Text([kind, record?.sourceTitle ?? item.source.title].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .lineLimit(1)
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark")
                            .foregroundStyle(Tokens.Text.primary.color)
                            .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                    }
                    .glassEffect(.regular.interactive(), in: .circle)
                    .accessibilityLabel(CalendarCopy.close)
                }
                VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                    Text(item.title)
                        .font(Tokens.Typography.sectionTitle.font)
                        .foregroundStyle(Tokens.Text.primary.color)
                        .accessibilityAddTraits(.isHeader)
                    Text(CalendarSheetText.when(item))
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    Text(CalendarCopy.readOnly)
                        .font(Tokens.Typography.caption.font.weight(.medium))
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .padding(.horizontal, Tokens.Space.small + 2)
                        .padding(.vertical, 3)
                        .background(Tokens.Canvas.surfaceActive.color, in: .capsule)
                        .padding(.top, Tokens.Space.tight)
                        .accessibilityIdentifier("calendar.sheet.readOnly")
                }
                CalendarPrivateTags(store: store, item: item)
                if failed {
                    Text(CalendarCopy.detailsFailed)
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                }
                if let record { details(record) }
            }
            .padding(.horizontal, Tokens.Space.inset + Tokens.Space.tight)
            .padding(.top, Tokens.Space.inset)
            .padding(.bottom, Tokens.Space.inset)
        }
        .presentationDetents([.medium, .large])
        .task {
            let core = store.core
            let id = item.sourceId
            if let local = CalendarEventKitStore.shared.record(id) {
                record = local
            } else {
                record = await store.read { try core.externalEvent(id: id) } ?? nil
            }
            failed = record == nil
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("calendar.sheet.readonly")
    }

    @ViewBuilder
    private func details(_ record: CalendarExternalEventRecord) -> some View {
        if let text = CalendarEventMetadata.recurrence(record.recurrenceRuleJson) {
            row("repeat") { Text(text) }
        }
        if let reminders = CalendarEventMetadata.reminders(record.remindersJson), !reminders.minutes.isEmpty || reminders.useDefault {
            row("bell") {
                Text(reminders.minutes.isEmpty ? CalendarCopy.defaultReminders : CalendarCopy.alerts(reminders.minutes))
            }
        }
        if let join = CalendarEventMetadata.joinURL(record.conferenceDataJson) {
            row("video") {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(CalendarEventMetadata.conferenceName(record.conferenceDataJson) ?? CalendarCopy.videoCall)
                        Text(CalendarEventMetadata.joinLabel(join))
                            .lineLimit(1)
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.secondary.color)
                    }
                    Spacer()
                    Button(CalendarCopy.join) { openURL(join) }
                        .buttonStyle(.glassProminent)
                        .tint(Tokens.Calendar.indigo.rail.color)
                        .accessibilityLabel(CalendarCopy.joinMeeting)
                        .accessibilityIdentifier("calendar.readonly.join")
                }
            }
        }
        if let phone = CalendarEventMetadata.phone(record.conferenceDataJson) {
            row("phone") {
                Button { openURL(phone.uri) } label: {
                    let pinned = phone.pin.map { String(localized: "\(phone.number) · PIN \($0)") }
                    let number = Text(pinned ?? phone.number)
                        .foregroundStyle(Tokens.Text.primary.color)
                    Text("Join by phone \(number)", comment: "Event: dial-in row; the number is styled separately")
                        .foregroundStyle(Tokens.Text.secondary.color)
                }
                .accessibilityIdentifier("calendar.readonly.phone")
            }
        }
        if let location = record.location, !location.isEmpty {
            row("mappin.and.ellipse") { Text(location) }
        }
        let attendees = CalendarEventMetadata.attendees(record.attendeesJson)
        if !attendees.isEmpty {
            row("person.2") {
                VStack(alignment: .leading, spacing: 2) {
                    Text(CalendarCopy.attendeeCount(attendees.count))
                    let shown = showAllAttendees ? attendees : Array(attendees.prefix(6))
                    Text(shown.map { attendee in
                        let name = attendee.name ?? attendee.email ?? ""
                        return attendee.isOrganizer ? "\(name) (\(CalendarCopy.organizer))" : name
                    }.joined(separator: ", ") + (attendees.count > shown.count ? ", +\(attendees.count - shown.count)" : ""))
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    if attendees.count > 6 {
                        Button(showAllAttendees ? CalendarCopy.showLess : CalendarCopy.showMore) { showAllAttendees.toggle() }
                            .font(Tokens.Typography.caption.font.weight(.semibold))
                            .foregroundStyle(Tokens.Text.tint.color)
                    }
                }
            }
        }
        if let description = record.description, !description.isEmpty {
            Text(LocalizedStringKey(description))
                .font(Tokens.Typography.supporting.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .textSelection(.enabled)
                .tint(Tokens.Text.tint.color)
        }
        Text(CalendarCopy.changeItIn(record.sourceTitle ?? item.source.title))
            .font(Tokens.Typography.caption.font)
            .foregroundStyle(Tokens.Text.tertiary.color)
    }

    private func row<Content: View>(_ symbol: String, @ViewBuilder content: () -> Content) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.medium) {
            Image(systemName: symbol)
                .foregroundStyle(Tokens.Text.secondary.color)
                .frame(width: Tokens.Space.inset)
                .accessibilityHidden(true)
            content()
                .font(Tokens.Typography.body.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var kind: String {
        switch item.source.provider {
        case "apple-eventkit": CalendarCopy.thisDevice
        case "ics": CalendarCopy.subscribedKind
        default: CalendarCopy.visualType(item.visualType)
        }
    }
}
