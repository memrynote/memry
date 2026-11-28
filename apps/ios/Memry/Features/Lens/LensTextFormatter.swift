import Foundation

/// Formatted text produced by live camera scanning or OCR, ready for either
/// single-field insertion (`plainText`) or multi-block CRDT note insertion
/// (`paragraphs`).
struct LensScannedText: Sendable, Equatable, Hashable {
    static let empty = LensScannedText(plainText: "", paragraphs: [])

    let plainText: String
    let paragraphs: [String]

    var isEmpty: Bool { paragraphs.isEmpty }
}

/// Pure, deterministic formatter that turns raw VisionKit / OCR text lines
/// into clean paragraphs and list items for MemryNote's editor and composers.
enum LensTextFormatter {
    /// Bounds input size before scanning so pathological transcripts cannot
    /// stall the main actor or allocate unbounded buffers.
    static let maxInputScalarCount = 200_000

    private static let bulletPrefixes = ["- ", "* ", "+ ", "\u{2022} ", "\u{25E6} ", "\u{25AA} "]
    private static let minorTitleWords: Set<String> = [
        "a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "via", "with"
    ]
    private static let headingDisallowedSuffixes: Set<Character> = [
        ".", ",", ";", "!", "?", "-", "\u{2013}", "\u{2014}", "\u{3002}", "\u{3001}", "\u{FF0C}", "\u{FF01}", "\u{FF1F}"
    ]
    private static let sentenceTerminalSuffixes: Set<Character> = [
        ".", "!", "?", "\u{3002}", "\u{FF01}", "\u{FF1F}"
    ]

    /// Normalizes line endings, strips incidental whitespace, unwraps soft line
    /// breaks, and preserves explicit paragraphs, list items, and short
    /// heading-like lines.
    static func format(_ raw: String) -> LensScannedText {
        let bounded = boundInput(raw)
        let normalized = normalizeLineEndings(bounded)
        let rawLines = normalized.split(separator: "\n", omittingEmptySubsequences: false)
        let lines = rawLines.map(cleanLine)

        var blocks: [String] = []
        var current = ""
        var currentIsListItem = false

        func flushCurrent() {
            if !current.isEmpty {
                blocks.append(current)
                current = ""
                currentIsListItem = false
            }
        }

        for index in lines.indices {
            let line = lines[index]
            if line.isEmpty {
                flushCurrent()
                continue
            }

            if isMarkdownHeading(line) {
                flushCurrent()
                blocks.append(line)
                continue
            }

            if isListItem(line) {
                flushCurrent()
                current = line
                currentIsListItem = true
                continue
            }

            let nextLine = index + 1 < lines.count ? lines[index + 1] : ""
            if current.isEmpty && isStandaloneHeading(line, followedBy: nextLine) {
                blocks.append(line)
                continue
            }

            if current.isEmpty {
                current = line
                currentIsListItem = false
                continue
            }

            if currentIsListItem && !shouldContinueListItem(current, with: line) {
                flushCurrent()
                current = line
                currentIsListItem = false
                continue
            }

            current = joinLines(current, line)
        }

        flushCurrent()
        guard !blocks.isEmpty else { return .empty }
        return LensScannedText(plainText: assemblePlainText(blocks), paragraphs: blocks)
    }

    /// Combines multiple captured chunks (for example, continuous multi-page
    /// scans) into a single formatted result, separating non-empty chunks as
    /// distinct paragraphs.
    static func format(chunks: [String]) -> LensScannedText {
        let nonEmpty = chunks
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !nonEmpty.isEmpty else { return .empty }
        return format(nonEmpty.joined(separator: "\n\n"))
    }

    // MARK: - Input normalization

    private static func boundInput(_ raw: String) -> String {
        guard raw.unicodeScalars.count > maxInputScalarCount else { return raw }
        var scalarTotal = 0
        var endIndex = raw.startIndex
        for index in raw.indices {
            let count = raw[index].unicodeScalars.count
            if scalarTotal + count > maxInputScalarCount { break }
            scalarTotal += count
            endIndex = raw.index(after: index)
        }
        return String(raw[..<endIndex])
    }

    private static func normalizeLineEndings(_ text: String) -> String {
        text
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .replacingOccurrences(of: "\u{2029}", with: "\n\n")
            .replacingOccurrences(of: "\u{2028}", with: "\n")
    }

    private static func cleanLine(_ line: Substring) -> String {
        line.trimmingCharacters(in: .whitespaces)
    }

    // MARK: - Block classification

    static func isListItem(_ line: String) -> Bool {
        for prefix in bulletPrefixes where line.hasPrefix(prefix) && line.count > prefix.count {
            return true
        }
        return isNumberedListItem(line)
    }

    private static func isNumberedListItem(_ line: String) -> Bool {
        var digits = 0
        var index = line.startIndex
        while index < line.endIndex, line[index].isASCII, line[index].isNumber {
            digits += 1
            if digits > 4 { return false }
            index = line.index(after: index)
        }
        guard digits > 0, index < line.endIndex else { return false }
        let delimiter = line[index]
        guard delimiter == "." || delimiter == ")" else { return false }
        let afterDelimiter = line.index(after: index)
        guard afterDelimiter < line.endIndex, line[afterDelimiter] == " " || line[afterDelimiter] == "\t" else {
            return false
        }
        let remainder = line[line.index(after: afterDelimiter)...].trimmingCharacters(in: .whitespaces)
        return !remainder.isEmpty
    }

    private static func isMarkdownHeading(_ line: String) -> Bool {
        var hashes = 0
        var index = line.startIndex
        while index < line.endIndex, line[index] == "#" {
            hashes += 1
            if hashes > 6 { return false }
            index = line.index(after: index)
        }
        guard hashes > 0, index < line.endIndex, line[index] == " " else { return false }
        let title = line[line.index(after: index)...].trimmingCharacters(in: .whitespaces)
        return !title.isEmpty
    }

    private static func isStandaloneHeading(_ line: String, followedBy nextLine: String) -> Bool {
        guard !nextLine.isEmpty, line.count <= 60 else { return false }
        let words = line.split(whereSeparator: \.isWhitespace)
        guard !words.isEmpty, words.count <= 8 else { return false }
        if let last = line.last, headingDisallowedSuffixes.contains(last) { return false }
        if startsWithLowercase(nextLine) { return false }

        if line.hasSuffix(":") || line.hasSuffix("\u{FF1A}") { return true }
        if isAllCapsHeading(line) { return true }
        if isTitleCaseHeading(words), !isAllCapsHeading(nextLine), nextLooksLikeBodyOrList(nextLine, after: line) {
            return true
        }
        return false
    }

    private static func startsWithLowercase(_ text: String) -> Bool {
        guard let first = text.first else { return false }
        return first.isLetter && first.isLowercase
    }

    private static func isAllCapsHeading(_ line: String) -> Bool {
        var hasUppercase = false
        for character in line where character.isLetter {
            if character.isLowercase { return false }
            if character.isUppercase { hasUppercase = true }
        }
        return hasUppercase
    }

    private static func isTitleCaseHeading(_ words: [Substring]) -> Bool {
        guard let firstWord = words.first,
              let firstLetter = firstWord.first(where: \.isLetter),
              firstLetter.isUppercase
        else { return false }

        for (offset, word) in words.enumerated() where offset > 0 {
            let clean = word.trimmingCharacters(in: .punctuationCharacters)
            guard !clean.isEmpty else { continue }
            if minorTitleWords.contains(clean.lowercased()) { continue }
            guard let letter = clean.first(where: \.isLetter) else { continue }
            if !letter.isUppercase { return false }
        }
        return true
    }

    private static func nextLooksLikeBodyOrList(_ nextLine: String, after heading: String) -> Bool {
        if isListItem(nextLine) || isMarkdownHeading(nextLine) { return true }
        let hasLowercase = nextLine.contains { $0.isLetter && $0.isLowercase }
        guard hasLowercase else { return false }
        let nextWords = nextLine.split(whereSeparator: \.isWhitespace).count
        return nextLine.count > heading.count || nextWords >= 4
    }

    private static func shouldContinueListItem(_ current: String, with nextLine: String) -> Bool {
        if startsWithLowercase(nextLine) { return true }
        if let last = current.last, last == "," || last == ";" { return true }
        if current.count >= 36, let last = current.last, !sentenceTerminalSuffixes.contains(last) {
            return true
        }
        return false
    }

    // MARK: - Joining and assembly

    private static func joinLines(_ first: String, _ second: String) -> String {
        guard let lastScalar = first.unicodeScalars.last,
              let firstScalar = second.unicodeScalars.first
        else {
            return first + second
        }
        if isCJKNoSpaceScalar(lastScalar) && isCJKNoSpaceScalar(firstScalar) {
            return first + second
        }
        return "\(first) \(second)"
    }

    private static func isCJKNoSpaceScalar(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x3000...0x30FF, // CJK symbols, Hiragana, Katakana
             0x3400...0x4DBF, // CJK Unified Ideographs Extension A
             0x4E00...0x9FFF, // CJK Unified Ideographs
             0xF900...0xFAFF, // CJK Compatibility Ideographs
             0xFF00...0xFF60: // Fullwidth forms
            true
        default:
            false
        }
    }

    private static func assemblePlainText(_ blocks: [String]) -> String {
        var result = ""
        for index in blocks.indices {
            if index > 0 {
                let bothListItems = isListItem(blocks[index - 1]) && isListItem(blocks[index])
                result.append(bothListItems ? "\n" : "\n\n")
            }
            result.append(blocks[index])
        }
        return result
    }
}
