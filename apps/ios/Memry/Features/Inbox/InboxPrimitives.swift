import MemryCore
import SwiftUI

// IB032. The pieces every inbox row and detail builds with (Paper "Inbox iOS"
// 01, 00 audit row "List"): the type glyph, the one meta line, the age, the
// Today / Yesterday / Older grouping. The formatting is plain functions over
// `InboxItemRecord` so a unit test can assert what a row says.

/// The row's leading glyph: bare, coloured per type, in a 24pt lane.
struct InboxTypeIcon: View {
    let type: String
    @ScaledMetric(relativeTo: .body) private var lane: CGFloat = Tokens.Space.section

    var body: some View {
        Image(systemName: InboxTypeGlyph.symbol(type))
            .font(Tokens.Typography.body.font)
            .foregroundStyle(Tokens.Inbox.type(type).color)
            .frame(width: lane, height: Tokens.Size.minimumHitArea)
            .accessibilityHidden(true)
    }
}

/// One piece of a meta line and whether it is drawn in the amber accent
/// (voice duration, a reminder's kind, a stale age).
struct InboxMetaPart: Equatable {
    let text: String
    var accented = false
}

/// What a row says under its title (00 rule 3: one meta line, source or kind
/// then age; voice rows add the transcript).
struct InboxRowText: Equatable {
    let title: String
    /// The quoted transcript, or its state, for a voice memo.
    let preview: String?
    let meta: [InboxMetaPart]

    /// `archived`: desktop's archived list ages a row by `archivedAt` and
    /// never marks it stale (`inbox-archived-view.tsx`).
    static func make(_ item: InboxItemRecord, now: Date, staleDays: Int = 7, archived: Bool = false) -> InboxRowText {
        let meta = InboxMeta.metadata(item)
        var parts: [InboxMetaPart] = []
        switch item.itemType {
        case "link", "clip", "social":
            if let url = item.sourceUrl, let domain = InboxMeta.domain(url) {
                parts.append(InboxMetaPart(text: domain))
            }
        case "voice":
            if let duration = meta["duration"] as? Double {
                parts.append(InboxMetaPart(text: InboxMeta.duration(duration), accented: true))
            }
        case "image":
            parts.append(InboxMetaPart(text: InboxMeta.photoLine(meta)))
        case "pdf":
            if let pages = (meta["pageCount"] as? NSNumber)?.intValue {
                parts.append(InboxMetaPart(text: InboxCopy.pageCount(pages)))
            }
        case "video":
            if let size = (meta["fileSize"] as? NSNumber)?.doubleValue {
                parts.append(InboxMetaPart(text: InboxMeta.byteString(size)))
            }
        case "reminder":
            let target = (meta["targetType"] as? String).map(InboxMeta.targetName) ?? ""
            let reminder = InboxCopy.typeName("reminder")
            let kind = target.isEmpty ? reminder : String(localized: "\(reminder) · \(target)")
            parts.append(InboxMetaPart(text: kind, accented: true))
        default:
            break
        }
        let created = Date(timeIntervalSince1970: TimeInterval(item.createdAtMs) / 1000)
        if archived {
            let archivedAt = Date(timeIntervalSince1970: TimeInterval(item.archivedAtMs ?? item.createdAtMs) / 1000)
            parts.append(InboxMetaPart(text: InboxMeta.age(archivedAt, now: now)))
        } else {
            let stale = now.timeIntervalSince(created) > Double(staleDays) * 86_400
            parts.append(InboxMetaPart(text: InboxMeta.age(created, now: now), accented: stale))
        }
        return InboxRowText(title: InboxMeta.displayTitle(item), preview: InboxMeta.voicePreview(item), meta: parts)
    }

    /// VoiceOver's sentence for the row.
    var accessibility: String {
        ([title, preview].compactMap { $0 } + meta.map(\.text)).joined(separator: ", ")
    }
}

enum InboxMeta {
    /// `metadata` as a dictionary (`nil` keys when absent or not JSON).
    static func metadata(_ item: InboxItemRecord) -> [String: Any] {
        guard let text = item.metadataJson, let data = text.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return [:] }
        return object
    }

    /// Reminder rows show the target's title (desktop `rawDisplayTitle`).
    static func displayTitle(_ item: InboxItemRecord) -> String {
        if item.itemType == "reminder", let target = metadata(item)["targetTitle"] as? String, !target.isEmpty {
            return target
        }
        return item.title.isEmpty ? InboxCopy.untitled : item.title
    }

    static func voicePreview(_ item: InboxItemRecord) -> String? {
        guard item.itemType == "voice" else { return nil }
        if let text = item.transcription?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty {
            return String(localized: "“\(text)”", comment: "A voice memo transcript in quotes")
        }
        switch item.transcriptionStatus {
        case "pending", "processing": return InboxCopy.transcribing
        case "failed": return InboxCopy.transcriptionFailed
        default: return nil
        }
    }

    /// `extractDomain`: the host without `www.`.
    static func domain(_ url: String) -> String? {
        guard let host = URL(string: url)?.host(), !host.isEmpty else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    /// `formatDuration`: `m:ss`.
    static func duration(_ seconds: Double) -> String {
        let total = Int(max(0, seconds))
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    /// `formatCompactRelativeTime`: now, 12m, 3h, 5d, then "Sep 3".
    static func age(_ date: Date, now: Date) -> String {
        let minutes = Int(now.timeIntervalSince(date) / 60)
        if minutes < 1 { return String(localized: "now", comment: "Compact age: just now") }
        if minutes < 60 { return String(localized: "\(minutes)m", comment: "Compact age in minutes") }
        let hours = minutes / 60
        if hours < 24 { return String(localized: "\(hours)h", comment: "Compact age in hours") }
        let days = hours / 24
        if days < 30 { return String(localized: "\(days)d", comment: "Compact age in days") }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }

    /// "Photo · 2.1 MB" (Paper 01).
    static func photoLine(_ meta: [String: Any]) -> String {
        guard let size = (meta["fileSize"] as? NSNumber)?.doubleValue else { return InboxCopy.photo }
        return String(localized: "Photo · \(byteString(size))", comment: "Inbox photo meta: type, then file size")
    }

    static func byteString(_ bytes: Double) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }

    static func targetName(_ type: String) -> String {
        switch type {
        case "task": String(localized: "Task", comment: "Reminder target kind: a task")
        case "journal": String(localized: "Journal", comment: "Reminder target kind: a journal day")
        default: String(localized: "Note", comment: "Reminder target kind: a note")
        }
    }
}

/// Today / Yesterday / Older, by local calendar day (`groupItemsByTimePeriod`).
enum InboxPeriod: String, CaseIterable, Identifiable {
    case today, yesterday, older

    var id: String { rawValue }

    var label: String {
        switch self {
        case .today: InboxCopy.sectionToday
        case .yesterday: InboxCopy.sectionYesterday
        case .older: InboxCopy.sectionOlder
        }
    }

    /// Precomputed local-calendar half-open millisecond ranges for Today and
    /// Yesterday. Computes calendar/timezone/DST boundaries once per pass so
    /// classifying each item reduces to integer comparisons.
    struct DayBoundaries: Equatable, Sendable {
        let todayStartMs: Int64
        let tomorrowStartMs: Int64
        let yesterdayStartMs: Int64
        let yesterdayEndMs: Int64
        let hasYesterday: Bool

        init(now: Date, calendar: Calendar = .current) {
            let todayInterval = calendar.dateInterval(of: .day, for: now)
            let todayStart = todayInterval?.start ?? calendar.startOfDay(for: now)
            let tomorrowStart = todayInterval?.end
                ?? calendar.date(byAdding: .day, value: 1, to: todayStart)
                ?? todayStart.addingTimeInterval(86_400)
            todayStartMs = Self.epochMs(todayStart)
            tomorrowStartMs = Self.epochMs(tomorrowStart)

            if let yesterdayRef = calendar.date(byAdding: .day, value: -1, to: now),
               let yesterdayInterval = calendar.dateInterval(of: .day, for: yesterdayRef) {
                yesterdayStartMs = Self.epochMs(yesterdayInterval.start)
                yesterdayEndMs = Self.epochMs(yesterdayInterval.end)
                hasYesterday = true
            } else {
                yesterdayStartMs = 0
                yesterdayEndMs = 0
                hasYesterday = false
            }
        }

        @inline(__always)
        func period(for timestampMs: Int64) -> InboxPeriod {
            if timestampMs >= todayStartMs && timestampMs < tomorrowStartMs {
                return .today
            }
            if hasYesterday && timestampMs >= yesterdayStartMs && timestampMs < yesterdayEndMs {
                return .yesterday
            }
            return .older
        }

        private static func epochMs(_ date: Date) -> Int64 {
            let ms = (date.timeIntervalSince1970 * 1000).rounded(.down)
            if ms >= Double(Int64.max) { return Int64.max }
            if ms <= Double(Int64.min) { return Int64.min }
            return Int64(ms)
        }
    }

    static func of(_ createdAtMs: Int64, now: Date, calendar: Calendar = .current) -> InboxPeriod {
        DayBoundaries(now: now, calendar: calendar).period(for: createdAtMs)
    }

    /// The groups that hold something, in order, each newest first.
    static func group(
        _ items: [InboxItemRecord],
        now: Date,
        calendar: Calendar = .current,
        by time: (InboxItemRecord) -> Int64 = \.createdAtMs
    ) -> [(InboxPeriod, [InboxItemRecord])] {
        guard !items.isEmpty else { return [] }
        let bounds = DayBoundaries(now: now, calendar: calendar)
        var today: [InboxItemRecord] = []
        var yesterday: [InboxItemRecord] = []
        var older: [InboxItemRecord] = []
        for item in items {
            switch bounds.period(for: time(item)) {
            case .today: today.append(item)
            case .yesterday: yesterday.append(item)
            case .older: older.append(item)
            }
        }
        var result: [(InboxPeriod, [InboxItemRecord])] = []
        result.reserveCapacity(3)
        if !today.isEmpty { result.append((.today, today)) }
        if !yesterday.isEmpty { result.append((.yesterday, yesterday)) }
        if !older.isEmpty { result.append((.older, older)) }
        return result
    }
}

/// Memoizes grouped Inbox sections per data revision and local day boundary so
/// selection taps and unrelated view updates avoid re-grouping large lists.
@MainActor
final class InboxGroupingCache {
    var visibleRevision: UInt64 = 0
    var archivedRevision: UInt64 = 0

    private var cachedVisible: (revision: UInt64, bounds: InboxPeriod.DayBoundaries, groups: [(InboxPeriod, [InboxItemRecord])])?
    private var cachedArchived: (revision: UInt64, bounds: InboxPeriod.DayBoundaries, groups: [(InboxPeriod, [InboxItemRecord])])?

    func visible(bounds: InboxPeriod.DayBoundaries) -> [(InboxPeriod, [InboxItemRecord])]? {
        guard let cachedVisible, cachedVisible.revision == visibleRevision, cachedVisible.bounds == bounds else {
            return nil
        }
        return cachedVisible.groups
    }

    func storeVisible(_ groups: [(InboxPeriod, [InboxItemRecord])], bounds: InboxPeriod.DayBoundaries) {
        cachedVisible = (visibleRevision, bounds, groups)
    }

    func archived(bounds: InboxPeriod.DayBoundaries) -> [(InboxPeriod, [InboxItemRecord])]? {
        guard let cachedArchived, cachedArchived.revision == archivedRevision, cachedArchived.bounds == bounds else {
            return nil
        }
        return cachedArchived.groups
    }

    func storeArchived(_ groups: [(InboxPeriod, [InboxItemRecord])], bounds: InboxPeriod.DayBoundaries) {
        cachedArchived = (archivedRevision, bounds, groups)
    }
}

extension InboxStore {
    /// Grouped visible captures, memoized across selection taps and view redraws
    /// for the same items, filter, and local calendar day.
    func groupedVisibleItems(now: Date, calendar: Calendar = .current) -> [(InboxPeriod, [InboxItemRecord])] {
        let currentItems = items
        let currentHidden = hidden
        let currentFilter = typeFilter
        let bounds = InboxPeriod.DayBoundaries(now: now, calendar: calendar)
        if let cached = groupingCache.visible(bounds: bounds) {
            return cached
        }
        let active = currentHidden.isEmpty ? currentItems : currentItems.filter { !currentHidden.contains($0.id) }
        let visible = Self.filtered(active, types: currentFilter)
        let groups = InboxPeriod.group(visible, now: now, calendar: calendar)
        groupingCache.storeVisible(groups, bounds: bounds)
        return groups
    }

    /// Grouped archived captures (newest archived first), memoized per revision
    /// and local calendar day.
    func groupedArchivedItems(now: Date, calendar: Calendar = .current) -> [(InboxPeriod, [InboxItemRecord])] {
        let currentArchived = archivedItems
        let bounds = InboxPeriod.DayBoundaries(now: now, calendar: calendar)
        if let cached = groupingCache.archived(bounds: bounds) {
            return cached
        }
        let sorted = currentArchived.sorted { Self.archivedAt($0) > Self.archivedAt($1) }
        let groups = InboxPeriod.group(sorted, now: now, calendar: calendar, by: Self.archivedAt)
        groupingCache.storeArchived(groups, bounds: bounds)
        return groups
    }
}

extension InboxItemRecord: @retroactive Identifiable {}
