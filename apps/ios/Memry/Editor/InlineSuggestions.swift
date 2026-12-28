//
//  InlineSuggestions.swift
//  The `[[` and `@` menus: when they are open, what they offer, and the
//  attributes the node they insert carries.
//
//  Desktop references: `use-wiki-link-suggestions.ts`, `use-mention-suggestions.ts`,
//  `date-suggestions.ts`, `packages/editor-schema/src/inline/{wiki-link,date-mention}.ts`.
//

import Foundation
import MemryCore

/// A wiki link's props, as desktop's `createWikiLinkInlineContent` writes them.
enum WikiLinkAttrs {
    /// `alias` is empty when the link shows its target, and an alias equal to
    /// the target is no alias (`wikiLinkToText`).
    static func attrs(target: String, alias: String?) -> [String: String] {
        let alias = alias?.trimmingCharacters(in: .whitespaces) ?? ""
        return ["target": target, "alias": alias == target ? "" : alias]
    }
}

/// A date mention's value, desktop's `DateMentionValue`.
struct DateMentionValue: Equatable, Sendable {
    /// The instant, spelled as JavaScript's `toISOString` spells it.
    var dateISO: String
    var hasTime: Bool
    var dateFormat = "relative"
    /// `none`, or `at` for "Remind me".
    var remind = "none"
    var timeFormat = "system"

    func attrs(anchorId: String) -> [String: String] {
        [
            "anchorId": anchorId,
            "dateISO": dateISO,
            "hasTime": hasTime ? "true" : "false",
            "dateFormat": dateFormat,
            "remind": remind,
            "timeFormat": timeFormat,
        ]
    }

    /// Desktop's `dm_<uuid>` anchor (`insertDatePill`).
    static func mintAnchorId() -> String { "dm_" + UUID().uuidString.lowercased() }

    /// `Date.prototype.toISOString`: UTC, milliseconds, `Z`.
    static func iso(_ date: Date) -> String {
        ISO8601FastParser.formatUTC(date)
    }
}

/// An open `[[` or `@` menu: the text it will replace, and what is typed.
enum InlineTrigger: Equatable {
    /// `range` covers `[[query` and a closing `]]` right after the caret.
    case wiki(range: NSRange, query: String)
    /// `range` covers `@query`.
    case mention(range: NSRange, query: String)
    /// `range` covers `/query`: the slash menu.
    case slash(range: NSRange, query: String)

    var range: NSRange {
        switch self {
        case let .wiki(range, _), let .mention(range, _), let .slash(range, _): range
        }
    }

    var query: String {
        switch self {
        case let .wiki(_, query), let .mention(_, query), let .slash(_, query): query
        }
    }

    /// The trigger the caret sits in, or `nil`.
    static func active(in text: String, caret: Int) -> InlineTrigger? {
        let string = text as NSString
        guard caret >= 0, caret <= string.length else { return nil }
        if let wiki = wiki(in: string, caret: caret) { return wiki }
        // The trigger nearer the caret is the one being typed.
        let candidates = [mention(in: string, caret: caret), slash(in: string, caret: caret)].compactMap { $0 }
        return candidates.max { $0.range.location < $1.range.location }
    }

    /// `/` at the start of the block or after whitespace, with a query that
    /// does not start with a space.
    private static func slash(in string: NSString, caret: Int) -> InlineTrigger? {
        var index = caret - 1
        while index >= 0, caret - index <= 40 {
            let character = string.character(at: index)
            if stops.contains(character) { return nil }
            if character == 47 { // "/"
                if index > 0 {
                    let before = string.character(at: index - 1)
                    guard before == 32 || before == 9 || before == 0xA0 else { return nil }
                }
                let query = string.substring(with: NSRange(location: index + 1, length: caret - index - 1))
                if let first = query.unicodeScalars.first, CharacterSet.whitespaces.contains(first) { return nil }
                return .slash(range: NSRange(location: index, length: caret - index), query: query)
            }
            index -= 1
        }
        return nil
    }

    private static let stops: Set<unichar> = [10, 0xFFFC]

    private static func wiki(in string: NSString, caret: Int) -> InlineTrigger? {
        var index = caret - 1
        while index >= 1 {
            let character = string.character(at: index)
            if stops.contains(character) { return nil }
            if character == 93, string.character(at: index - 1) == 93 { return nil } // "]]"
            if character == 91, string.character(at: index - 1) == 91 { // "[["
                let start = index - 1
                var query = string.substring(with: NSRange(location: index + 1, length: caret - index - 1))
                var length = caret - start
                if caret + 2 <= string.length,
                   string.substring(with: NSRange(location: caret, length: 2)) == "]]" {
                    length += 2
                } else if query.hasSuffix("]"), caret < string.length, string.character(at: caret) == 93 {
                    // Half way through typing the closing `]]`.
                    query.removeLast()
                    length += 1
                }
                return .wiki(range: NSRange(location: start, length: length), query: query)
            }
            index -= 1
        }
        return nil
    }

    private static func mention(in string: NSString, caret: Int) -> InlineTrigger? {
        var index = caret - 1
        while index >= 0, caret - index <= 40 {
            let character = string.character(at: index)
            if stops.contains(character) { return nil }
            if character == 64 { // "@"
                if index > 0 {
                    let before = string.character(at: index - 1)
                    guard before == 32 || before == 9 || before == 0xA0 || before == 0xFFFC else { return nil }
                }
                let query = string.substring(with: NSRange(location: index + 1, length: caret - index - 1))
                return .mention(range: NSRange(location: index, length: caret - index), query: query)
            }
            index -= 1
        }
        return nil
    }
}

/// `[[target]]` and `[[target|alias]]` typed out in full: the text desktop's
/// input rule and collab promotion turn into a `wikiLink` node.
enum WikiLinkText {
    struct Match: Equatable {
        let range: NSRange
        let target: String
        let alias: String
    }

    // Desktop's `WIKI_LINK_FULL_PATTERN`, unanchored.
    private static let pattern = try? NSRegularExpression(pattern: "\\[\\[([^\\]|\\n\u{FFFC}]+)(?:\\|([^\\]\\n\u{FFFC}]+))?\\]\\]")

    static func matches(in text: String) -> [Match] {
        guard let pattern else { return [] }
        let string = text as NSString
        return pattern.matches(in: text, range: NSRange(location: 0, length: string.length)).compactMap { result in
            let target = string.substring(with: result.range(at: 1)).trimmingCharacters(in: .whitespaces)
            let aliasRange = result.range(at: 2)
            let alias = aliasRange.location == NSNotFound
                ? "" : string.substring(with: aliasRange).trimmingCharacters(in: .whitespaces)
            guard !target.isEmpty else { return nil }
            return Match(range: result.range, target: target, alias: alias)
        }
    }

    /// The matches in `text` that touch what changed since `base`: a link
    /// typed since the last commit. A link already in `base` was converted by
    /// that commit, or arrived as literal text, and desktop's input rule only
    /// fires on typing; converting it again would land its offsets on the
    /// text that follows it.
    static func typed(in text: String, since base: String) -> [Match] {
        let new = text as NSString
        let old = base as NSString
        guard !new.isEqual(to: base) else { return [] }
        let limit = min(new.length, old.length)
        var prefix = 0
        while prefix < limit, new.character(at: prefix) == old.character(at: prefix) { prefix += 1 }
        var suffix = 0
        while suffix < limit - prefix,
              new.character(at: new.length - 1 - suffix) == old.character(at: old.length - 1 - suffix) {
            suffix += 1
        }
        let changed = NSRange(location: prefix, length: new.length - suffix - prefix)
        return matches(in: text).filter { match in
            // A pure deletion changed a point: it formed the link only from
            // strictly inside it.
            if changed.length == 0 {
                return match.range.location < changed.location && changed.location < NSMaxRange(match.range)
            }
            return match.range.location < NSMaxRange(changed) && changed.location < NSMaxRange(match.range)
        }
    }

    /// A typed link as its commit writes it: the literal, starting `start`
    /// core bytes into the pane's text.
    struct Typed: Equatable {
        let start: Int
        let literal: String
        let target: String
        let alias: String
    }

    /// Where each literal starts in `live`, the block's text as the core
    /// holds it after the write, in core bytes; `nil` for one it no longer
    /// holds. Each `start` is in the written text, `typedLength` bytes.
    /// Another pane's edit before a literal moves it by the length
    /// difference, and one after it moves it not at all, so of several
    /// copies of a literal the one nearest either place is the typed one.
    /// Literals come in order and stay in order.
    static func locate(_ links: [(start: Int, literal: String)], in live: String, typedLength: Int) -> [Int?] {
        let bytes = Array(live.utf8)
        let shift = bytes.count - typedLength
        var from = 0
        return links.map { link in
            let needle = Array(link.literal.utf8)
            var best: (start: Int, distance: Int)?
            var index = from
            while index + needle.count <= bytes.count {
                if bytes[index ..< index + needle.count].elementsEqual(needle) {
                    let distance = min(abs(index - link.start), abs(index - link.start - shift))
                    if distance < best?.distance ?? .max { best = (index, distance) }
                }
                index += 1
            }
            if let best { from = best.start + needle.count }
            return best?.start
        }
    }

    /// `search|alias`, desktop's `parseWikiLinkQuery` without headings.
    static func parseQuery(_ query: String) -> (search: String, alias: String) {
        let parts = query.split(separator: "|", maxSplits: 1, omittingEmptySubsequences: false)
        let search = parts.first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
        let alias = parts.count > 1 ? String(parts[1]).trimmingCharacters(in: .whitespaces) : ""
        return (search, alias)
    }
}

/// One row of the `[[` or `@` menu.
struct EditorSuggestion: Identifiable, Equatable {
    enum Kind: Equatable {
        /// A link to a note by its target (a title, or a path stem when the
        /// title is shared), with the alias typed after `|`.
        case note(title: String, alias: String)
        /// A link to a note that does not exist yet (desktop's `create` row).
        case create(title: String, alias: String)
        case date(DateMentionValue)
        /// A slash menu row.
        case slash(BlockCatalog.Row)
    }

    let id: String
    let title: String
    var subtitle: String?
    let symbol: String
    let kind: Kind
}

enum EditorSuggestions {
    static let limit = 10

    /// Pre-folded note title for single-pass `@` mention ranking without
    /// per-keystroke `lowercased()` allocations.
    struct IndexedTitle: Equatable, Sendable {
        let title: String
        let lower: String
        let isASCII: Bool

        init(_ title: String) {
            self.init(title: title, lower: title.lowercased())
        }

        init(title: String, lower: String) {
            self.title = title
            self.lower = lower
            self.isASCII = lower.utf8.allSatisfy { $0 < 0x80 }
        }
    }

    static func indexTitles(_ titles: [String]) -> [IndexedTitle] {
        titles.map(IndexedTitle.init)
    }

    static func wiki(query: String, notes: [NoteSummary]) -> [EditorSuggestion] {
        let (search, _) = WikiLinkText.parseQuery(query)
        let ranked = wikiLinkCandidates(query: search, notes: notes, limit: UInt32(limit))
        return wiki(query: query, ranked: ranked)
    }

    static func wiki(query: String, ranked: WikiLinkCandidates) -> [EditorSuggestion] {
        let (search, alias) = WikiLinkText.parseQuery(query)
        if !alias.isEmpty, ranked.exact, let exact = ranked.candidates.first {
            return [EditorSuggestion(id: "alias:\(exact.linkTarget)", title: alias, subtitle: exact.title, symbol: "link", kind: .note(title: exact.linkTarget, alias: alias))]
        }
        var out = ranked.candidates.map { row in
            let title = row.title.isEmpty ? String(localized: "Untitled") : row.title
            let detail = [row.matchedName.map { _ in "\u{2192} \(title)" }, row.folder].compactMap(\.self)
            return EditorSuggestion(
                id: "note:\(row.noteId)", title: row.matchedName ?? title,
                subtitle: detail.isEmpty ? nil : detail.joined(separator: " \u{00B7} "),
                symbol: "doc.text", kind: .note(title: row.linkTarget, alias: alias.isEmpty ? row.matchedName ?? "" : alias)
            )
        }
        if !search.isEmpty, !ranked.exact {
            out.append(EditorSuggestion(
                id: "create:\(search)", title: String(localized: "Create \u{201c}\(search)\u{201d}"),
                symbol: "plus", kind: .create(title: search, alias: alias)
            ))
        }
        return out
    }

    /// The `@` menu (`getMentionItems`): the date and "Remind me" rows when
    /// the query reads as a date (empty is today), "Now" for `@now`, then
    /// notes.
    static func mention(
        query: String, titles: [String], now: Date = .now, calendar: Calendar = .current
    ) -> [EditorSuggestion] {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        var out = mentionDateRows(trimmed: trimmed, now: now, calendar: calendar)
        out += rankTop(titles, trimmed, limit: limit).map(noteSuggestion)
        return out
    }

    /// `@` menu over pre-folded titles, avoiding O(N) `map(\.title)` and
    /// `lowercased()` allocations on every keystroke.
    static func mention(
        query: String, index: [IndexedTitle], now: Date = .now, calendar: Calendar = .current
    ) -> [EditorSuggestion] {
        let trimmed = query.trimmingCharacters(in: .whitespaces)
        var out = mentionDateRows(trimmed: trimmed, now: now, calendar: calendar)
        out += rankTop(index, trimmed, limit: limit).map(noteSuggestion)
        return out
    }

    private static func mentionDateRows(
        trimmed: String, now: Date, calendar: Calendar
    ) -> [EditorSuggestion] {
        var out: [EditorSuggestion] = []
        if isNowQuery(trimmed) {
            var minute = now
            minute = calendar.date(bySetting: .second, value: 0, of: minute) ?? minute
            let value = DateMentionValue(dateISO: DateMentionValue.iso(minute), hasTime: true)
            out.append(EditorSuggestion(
                id: "now", title: String(localized: "Now"), subtitle: label(value, now: now),
                symbol: "clock", kind: .date(value)
            ))
        }
        if let parsed = parseDate(trimmed, now: now, calendar: calendar) {
            let date = DateMentionValue(dateISO: DateMentionValue.iso(parsed.date), hasTime: parsed.hasTime)
            out.append(EditorSuggestion(id: "date", title: label(date, now: now), symbol: "calendar", kind: .date(date)))
            // Desktop's reminder default: the parsed instant, or tomorrow at
            // 09:00 when that instant has passed.
            var remindAt = parsed.date
            var remindHasTime = parsed.hasTime
            if parsed.date <= now {
                let tomorrow = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: now)) ?? now
                remindAt = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: tomorrow) ?? tomorrow
                remindHasTime = false
            }
            var remind = DateMentionValue(dateISO: DateMentionValue.iso(remindAt), hasTime: remindHasTime)
            remind.remind = "at"
            out.append(EditorSuggestion(
                id: "remind", title: String(localized: "Remind me"),
                subtitle: label(DateMentionValue(dateISO: remind.dateISO, hasTime: true), now: now),
                symbol: "alarm", kind: .date(remind)
            ))
        }
        return out
    }

    private static func noteSuggestion(_ title: String) -> EditorSuggestion {
        EditorSuggestion(
            id: "note:\(title)", title: title.isEmpty ? String(localized: "Untitled") : title,
            symbol: "doc.text", kind: .note(title: title, alias: "")
        )
    }

    static func isNowQuery(_ query: String) -> Bool {
        let lower = query.lowercased()
        return lower.count >= 2 && "now".hasPrefix(lower)
    }

    /// How a date value reads, through the same label the note draws.
    static func label(_ value: DateMentionValue, now: Date) -> String {
        let run = InlineRun(
            text: "", marks: ["dateMention"],
            markAttrs: ["dateMention.dateISO": value.dateISO, "dateMention.hasTime": value.hasTime ? "true" : "false"],
            target: nil
        )
        return NoteInlineLabel.dateMention(run, now: now)
    }

    /// Titles containing `search`, prefix matches first. Empty search lists
    /// every title in the order given (most recently modified first).
    static func rank(_ titles: [String], _ search: String) -> [String] {
        guard !search.isEmpty else { return titles }
        let lowerSearch = search.lowercased()
        var prefixed: [String] = []
        var contained: [String] = []
        for title in titles {
            if title.lowercased().hasPrefix(lowerSearch) {
                prefixed.append(title)
            } else if title.localizedCaseInsensitiveContains(search) {
                contained.append(title)
            }
        }
        return prefixed + contained
    }

    static func rankTop(_ titles: [String], _ search: String, limit: Int = limit) -> [String] {
        guard limit > 0 else { return [] }
        guard !search.isEmpty else { return Array(titles.prefix(limit)) }
        let lowerSearch = search.lowercased()
        var prefixed: [String] = []
        var contained: [String] = []
        prefixed.reserveCapacity(limit)
        contained.reserveCapacity(limit)
        for title in titles {
            if title.lowercased().hasPrefix(lowerSearch) {
                prefixed.append(title)
                if prefixed.count == limit { return prefixed }
            } else if contained.count < limit - prefixed.count, title.localizedCaseInsensitiveContains(search) {
                contained.append(title)
            }
        }
        return prefixed + contained.prefix(limit - prefixed.count)
    }

    /// Single-pass top-`limit` ranking over pre-folded titles with early exit
    /// once `limit` prefix matches are found.
    static func rankTop(_ index: [IndexedTitle], _ search: String, limit: Int = limit) -> [String] {
        guard limit > 0 else { return [] }
        guard !search.isEmpty else { return index.prefix(limit).map(\.title) }
        let lowerSearch = search.lowercased()
        let asciiSearch = lowerSearch.utf8.allSatisfy { $0 < 0x80 }
        let needleBytes = asciiSearch ? Array(lowerSearch.utf8) : []
        var prefixed: [String] = []
        var contained: [String] = []
        prefixed.reserveCapacity(limit)
        contained.reserveCapacity(limit)
        for item in index {
            if item.lower.hasPrefix(lowerSearch) {
                prefixed.append(item.title)
                if prefixed.count == limit { return prefixed }
            } else if contained.count < limit - prefixed.count {
                let matched = if asciiSearch && item.isASCII {
                    containsASCII(haystack: item.lower, needle: needleBytes)
                } else {
                    item.title.localizedCaseInsensitiveContains(search)
                }
                if matched { contained.append(item.title) }
            }
        }
        return prefixed + contained.prefix(limit - prefixed.count)
    }

    private static func containsASCII(haystack: String, needle: [UInt8]) -> Bool {
        let needleCount = needle.count
        guard needleCount > 0 else { return true }
        let first = needle[0]
        return haystack.utf8.withContiguousStorageIfAvailable { buf -> Bool in
            let limit = buf.count - needleCount
            guard limit >= 0 else { return false }
            var i = 0
            while i <= limit {
                if buf[i] == first {
                    var j = 1
                    while j < needleCount && buf[i + j] == needle[j] { j += 1 }
                    if j == needleCount { return true }
                }
                i += 1
            }
            return false
        } ?? haystack.contains(String(decoding: needle, as: UTF8.self))
    }

    // MARK: - Dates

    private static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]
    private static let dateDetectorLock = NSLock()
    private static let dateDetector = try? NSDataDetector(
        types: NSTextCheckingResult.CheckingType.date.rawValue
    )
    private static let hasTimeRegex = try? NSRegularExpression(
        pattern: "\\d{1,2}(:\\d{2})?\\s*(am|pm)|\\d{1,2}:\\d{2}"
    )

    /// A date the query names, at 09:00 when it names no time (desktop's
    /// `buildDateSuggestions` base). An empty query is today.
    static func parseDate(
        _ query: String, now: Date, calendar: Calendar = .current
    ) -> (date: Date, hasTime: Bool)? {
        let lower = query.lowercased().trimmingCharacters(in: .whitespaces)
        let today = calendar.startOfDay(for: now)
        func at9(_ day: Date) -> (Date, Bool) {
            (calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day, false)
        }
        func days(_ count: Int) -> Date { calendar.date(byAdding: .day, value: count, to: today) ?? today }

        switch lower {
        case "", "today": return at9(today)
        case "tomorrow", "tmr", "tmrw": return at9(days(1))
        case "yesterday": return at9(days(-1))
        case "next week": return at9(days(7))
        case "next month": return at9(calendar.date(byAdding: .month, value: 1, to: today) ?? today)
        default: break
        }
        let words = lower.split(separator: " ").map(String.init)
        let named = words.last.flatMap { word in weekdays.firstIndex { $0 == word || ($0.hasPrefix(word) && word.count >= 3) } }
        if let named, words.count == 1 || (words.count == 2 && words[0] == "next") {
            let current = calendar.component(.weekday, from: today) - 1
            var ahead = (named - current + 7) % 7
            if ahead == 0 { ahead = 7 }
            return at9(days(ahead))
        }
        if words.count == 3, words[0] == "in", let count = Int(words[1]) {
            let unit: Calendar.Component? = words[2].hasPrefix("day") ? .day
                : words[2].hasPrefix("week") ? .weekOfYear
                : words[2].hasPrefix("month") ? .month : nil
            if let unit, let day = calendar.date(byAdding: unit, value: count, to: today) { return at9(day) }
        }
        guard lower.rangeOfCharacter(from: .decimalDigits) != nil || lower.count > 3,
              let detector = dateDetector
        else { return nil }
        let queryLength = (query as NSString).length
        let match = dateDetectorLock.withLock {
            detector.firstMatch(in: query, range: NSRange(location: 0, length: queryLength))
        }
        guard let match, match.range.length == queryLength, let date = match.date else { return nil }
        let lowerLength = (lower as NSString).length
        let hasTime = hasTimeRegex?.firstMatch(in: lower, range: NSRange(location: 0, length: lowerLength)) != nil
        return hasTime ? (date, true) : at9(calendar.startOfDay(for: date))
    }
}
