import Foundation

// #4919. The one parser and builder for every `memry://` deep link in the app
// and its extensions. Imports Foundation only so Step 02 (#4920) can compile
// this file directly into `MemryWidgets`.

struct AppLink: Equatable, Hashable, Sendable {
    enum TasksTabName: String, CaseIterable, Equatable, Hashable, Sendable {
        case today, tomorrow, next7, all
    }

    enum TasksTarget: Equatable, Hashable, Sendable {
        case current
        case tab(TasksTabName)
        case filter(id: String)
    }

    enum CaptureKindName: String, CaseIterable, Equatable, Hashable, Sendable {
        case inbox, task, note, journal
    }

    enum Destination: Equatable, Hashable, Sendable {
        case task(id: String)
        case project(id: String)
        case note(id: String)
        case pdfHighlight(id: String)
        case journalDay(date: String)
        case journalToday
        case inboxItem(id: String)
        case inbox
        case calendar(date: String?, event: String?)
        case tasks(TasksTarget)
        case notes
        case search
        case capture(kind: CaptureKindName?)
        case newTask
        case newNote
    }

    let destination: Destination
    let vaultId: String?

    init(destination: Destination, vaultId: String? = nil) {
        self.destination = destination
        self.vaultId = vaultId.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Caps untrusted external URLs before allocating `URLComponents` or decoding.
    static let maxURLLength = 4096

    init?(url: URL) {
        guard url.absoluteString.utf8.count <= Self.maxURLLength,
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "memry",
              let host = components.host?.lowercased(),
              let segments = Self.decodedSegments(from: components.percentEncodedPath)
        else { return nil }

        let items = components.queryItems ?? []
        // A `vault` item that is empty or does not decode names no vault, and
        // reading it as absent would open the link in the current vault.
        let vaultItem = items.first { $0.name == "vault" }
        if let vaultItem, vaultItem.value?.isEmpty != false { return nil }

        guard let destination = Self.parseDestination(host: host, segments: segments, items: items) else {
            return nil
        }
        self.destination = destination
        vaultId = vaultItem?.value
    }

    var url: URL {
        var components = URLComponents()
        components.scheme = "memry"
        var queryItems: [URLQueryItem] = []

        switch destination {
        case let .task(id):
            components.host = "task"
            components.percentEncodedPath = "/" + Self.encodeSegment(id)
        case let .project(id):
            components.host = "project"
            components.percentEncodedPath = "/" + Self.encodeSegment(id)
        case let .note(id):
            components.host = "note"
            components.percentEncodedPath = "/" + Self.encodeSegment(id)
        case let .pdfHighlight(id):
            components.host = "pdf-highlight"
            components.percentEncodedPath = "/" + Self.encodeSegment(id)
        case let .journalDay(date):
            components.host = "journal"
            components.percentEncodedPath = "/" + Self.encodeSegment(date)
        case .journalToday:
            components.host = "journal"
            components.percentEncodedPath = "/today"
        case let .inboxItem(id):
            components.host = "inbox"
            components.percentEncodedPath = "/" + Self.encodeSegment(id)
        case .inbox:
            components.host = "inbox"
        case let .calendar(date, event):
            components.host = "calendar"
            if let date, Self.isValidDateKey(date) {
                queryItems.append(URLQueryItem(name: "date", value: date))
            }
            if let event, !event.isEmpty {
                queryItems.append(URLQueryItem(name: "event", value: event))
            }
        case let .tasks(target):
            components.host = "tasks"
            switch target {
            case .current: break
            case let .tab(tab): queryItems.append(URLQueryItem(name: "tab", value: tab.rawValue))
            case let .filter(id): queryItems.append(URLQueryItem(name: "filter", value: id))
            }
        case .notes:
            components.host = "notes"
        case .search:
            components.host = "search"
        case let .capture(kind):
            components.host = "capture"
            if let kind { queryItems.append(URLQueryItem(name: "kind", value: kind.rawValue)) }
        case .newTask:
            components.host = "new"
            components.percentEncodedPath = "/task"
        case .newNote:
            components.host = "new"
            components.percentEncodedPath = "/note"
        }

        if let vaultId, !vaultId.isEmpty {
            queryItems.append(URLQueryItem(name: "vault", value: vaultId))
        }
        if !queryItems.isEmpty {
            components.queryItems = queryItems
        }

        guard let built = components.url else {
            preconditionFailure("AppLink could not serialize a valid memry:// URL")
        }
        return built
    }

    // MARK: Parsing

    private static func parseDestination(
        host: String,
        segments: [String],
        items: [URLQueryItem]
    ) -> Destination? {
        if let item = parseSingleItem(host: host, segments: segments) { return item }
        switch host {
        case "journal": return parseJournal(segments: segments)
        case "inbox": return parseInbox(segments: segments)
        case "calendar": return parseCalendar(segments: segments, items: items)
        case "tasks": return parseTasks(segments: segments, items: items)
        case "notes": return segments.isEmpty ? .notes : nil
        case "search": return segments.isEmpty ? .search : nil
        case "capture": return parseCapture(segments: segments, items: items)
        case "new": return parseNew(segments: segments)
        default: return nil
        }
    }

    private static func parseSingleItem(host: String, segments: [String]) -> Destination? {
        guard segments.count == 1 else { return nil }
        switch host {
        case "task": return .task(id: segments[0])
        case "project": return .project(id: segments[0])
        case "note": return .note(id: segments[0])
        case "pdf-highlight": return .pdfHighlight(id: segments[0])
        default: return nil
        }
    }

    private static func parseInbox(segments: [String]) -> Destination? {
        if segments.isEmpty { return .inbox }
        guard segments.count == 1 else { return nil }
        return .inboxItem(id: segments[0])
    }

    private static func parseJournal(segments: [String]) -> Destination? {
        if segments.isEmpty { return .journalToday }
        guard segments.count == 1 else { return nil }
        let segment = segments[0]
        if segment.lowercased() == "today" { return .journalToday }
        guard isValidDateKey(segment) else { return nil }
        return .journalDay(date: segment)
    }

    private static func parseCalendar(segments: [String], items: [URLQueryItem]) -> Destination? {
        let rawDate = items.first { $0.name == "date" }?.value
        let date = rawDate.flatMap { isValidDateKey($0) ? $0 : nil }
        if segments.isEmpty {
            let event = items.first { $0.name == "event" }?.value.flatMap { $0.isEmpty ? nil : $0 }
            return .calendar(date: date, event: event)
        }
        guard segments.count == 2, segments[0].lowercased() == "event", !segments[1].isEmpty else {
            return nil
        }
        return .calendar(date: date, event: segments[1])
    }

    private static func parseTasks(segments: [String], items: [URLQueryItem]) -> Destination? {
        guard segments.isEmpty else { return nil }
        let tabItem = items.first { $0.name == "tab" }
        let filterItem = items.first { $0.name == "filter" }
        if tabItem != nil, filterItem != nil { return nil }
        if let tabItem {
            guard let raw = tabItem.value?.lowercased(), let tab = TasksTabName(rawValue: raw) else {
                return nil
            }
            return .tasks(.tab(tab))
        }
        if let filterItem {
            guard let id = filterItem.value, !id.isEmpty else { return nil }
            return .tasks(.filter(id: id))
        }
        return .tasks(.current)
    }

    private static func parseCapture(segments: [String], items: [URLQueryItem]) -> Destination? {
        guard segments.isEmpty else { return nil }
        guard let kindItem = items.first(where: { $0.name == "kind" }) else {
            return .capture(kind: nil)
        }
        guard let raw = kindItem.value?.lowercased(), let kind = CaptureKindName(rawValue: raw) else {
            return nil
        }
        return .capture(kind: kind)
    }

    private static func parseNew(segments: [String]) -> Destination? {
        guard segments.count == 1 else { return nil }
        switch segments[0].lowercased() {
        case "task": return .newTask
        case "note": return .newNote
        default: return nil
        }
    }

    // MARK: Encoding & validation

    private static let pathSegmentAllowed: CharacterSet = {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: "/")
        return allowed
    }()

    private static func encodeSegment(_ segment: String) -> String {
        segment.addingPercentEncoding(withAllowedCharacters: pathSegmentAllowed) ?? segment
    }

    /// Splits the percent-encoded path on `/` before decoding each segment,
    /// so an id containing `%2F` stays a single segment. Returns `nil` when
    /// any segment carries a malformed percent escape or decodes to empty.
    private static func decodedSegments(from percentEncodedPath: String) -> [String]? {
        let rawParts = percentEncodedPath.split(separator: "/", omittingEmptySubsequences: true)
        var decoded: [String] = []
        decoded.reserveCapacity(rawParts.count)
        for part in rawParts {
            guard let value = String(part).removingPercentEncoding, !value.isEmpty else {
                return nil
            }
            decoded.append(value)
        }
        return decoded
    }

    /// Validates an exact `YYYY-MM-DD` Gregorian calendar date.
    static func isValidDateKey(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        guard bytes.count == 10, bytes[4] == 45, bytes[7] == 45 else { return false }
        for index in [0, 1, 2, 3, 5, 6, 8, 9] where bytes[index] < 48 || bytes[index] > 57 {
            return false
        }
        guard let year = Int(value.prefix(4)),
              let month = Int(value.dropFirst(5).prefix(2)),
              let day = Int(value.suffix(2))
        else { return false }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        let components = DateComponents(calendar: calendar, year: year, month: month, day: day)
        return components.isValidDate(in: calendar)
    }
}
