import Foundation
import SwiftUI
import Synchronization
import UIKit

/// Syntax colour for a code block, by its `language` prop.
///
/// **A scanner, not a grammar.** Desktop highlights through shiki's TextMate
/// grammars, which are a JavaScript engine's worth of dependency. What a
/// reader needs from colour is to tell keywords, strings, comments, numbers,
/// calls and types apart at a glance, and one pass over the text with a
/// keyword table per language family gets that for the languages notes
/// actually hold. A language this table does not know is still scanned for
/// strings, comments and numbers, which are nearly universal, and never has
/// its text changed — only coloured.
///
/// Colours are `Tokens.Code`, which are shiki's own `github-light` and
/// `github-dark`, the themes desktop uses.
enum CodeHighlighter {
    enum Kind: Int, Equatable, Sendable {
        case plain = 0
        case keyword = 1
        case function = 2
        case string = 3
        case constant = 4
        case variable = 5
        case comment = 6
    }

    struct Token: Equatable, Sendable {
        let text: String
        let kind: Kind
    }

    private static let cache = Mutex(HighlightCache())

    static func clearCache() {
        cache.withLock { $0.removeAll() }
    }

    static func attributed(
        _ code: String,
        language: String?,
        colorScheme: ColorScheme? = nil
    ) -> AttributedString {
        guard !code.isEmpty else { return AttributedString() }
        let rules = Rules.of(language)
        let scheme = SchemeKey(colorScheme)
        let key = CacheKey(code: code, familyId: rules.familyId, scheme: scheme)
        if let cached = cache.withLock({ $0.get(key) }) {
            return cached
        }
        let built = AttributedString(buildNSAttributed(code, rules: rules, colors: palette(for: scheme)))
        cache.withLock { $0.insert(built, for: key, cost: code.utf8.count) }
        return built
    }

    static func tokens(_ code: String, language: String?) -> [Token] {
        guard !code.isEmpty else { return [] }
        let rules = Rules.of(language)
        var out: [Token] = []
        var plainStart: String.Index?

        func flushPlain(upTo end: String.Index) {
            if let start = plainStart, start < end {
                out.append(Token(text: String(code[start..<end]), kind: .plain))
            }
            plainStart = nil
        }

        scan(code, rules: rules) { range, kind in
            if kind == .plain {
                if plainStart == nil { plainStart = range.lowerBound }
            } else {
                flushPlain(upTo: range.lowerBound)
                out.append(Token(text: String(code[range]), kind: kind))
            }
        }
        flushPlain(upTo: code.endIndex)
        return out
    }

    private static func buildNSAttributed(
        _ code: String,
        rules: Rules,
        colors: [UIColor]
    ) -> NSMutableAttributedString {
        let out = NSMutableAttributedString(
            string: code,
            attributes: [.foregroundColor: colors[Kind.plain.rawValue]]
        )
        let utf8 = code.utf8
        if utf8.allSatisfy({ $0 < 0x80 }) {
            scanASCII(code, rules: rules) { start, end, kind in
                guard kind != .plain else { return }
                out.addAttribute(
                    .foregroundColor,
                    value: colors[kind.rawValue],
                    range: NSRange(location: start, length: end - start)
                )
            }
            return out
        }

        var cursor = code.startIndex
        var utf16Cursor = 0
        scanUnicode(code, rules: rules) { range, kind in
            guard kind != .plain else { return }
            if cursor < range.lowerBound {
                utf16Cursor += code.utf16.distance(from: cursor, to: range.lowerBound)
                cursor = range.lowerBound
            }
            let length = code.utf16.distance(from: range.lowerBound, to: range.upperBound)
            out.addAttribute(
                .foregroundColor,
                value: colors[kind.rawValue],
                range: NSRange(location: utf16Cursor, length: length)
            )
            utf16Cursor += length
            cursor = range.upperBound
        }
        return out
    }

    // MARK: - Single-pass scanner

    private static func scan(
        _ code: String,
        rules: Rules,
        emit: (Range<String.Index>, Kind) -> Void
    ) {
        if code.utf8.allSatisfy({ $0 < 0x80 }) {
            let utf8 = code.utf8
            let base = utf8.startIndex
            scanASCII(code, rules: rules) { start, end, kind in
                let lo = utf8.index(base, offsetBy: start)
                let hi = utf8.index(base, offsetBy: end)
                emit(lo..<hi, kind)
            }
        } else {
            scanUnicode(code, rules: rules, emit: emit)
        }
    }

    private static func scanASCII(
        _ code: String,
        rules: Rules,
        emit: (Int, Int, Kind) -> Void
    ) {
        let ran = code.utf8.withContiguousStorageIfAvailable { bytes in
            scanASCIIBytes(code: code, bytes: bytes, rules: rules, emit: emit)
            return true
        }
        if ran == nil {
            var contiguous = code
            contiguous.makeContiguousUTF8()
            contiguous.utf8.withContiguousStorageIfAvailable { bytes in
                scanASCIIBytes(code: contiguous, bytes: bytes, rules: rules, emit: emit)
            }
        }
    }

    private static func scanASCIIBytes(
        code: String,
        bytes: UnsafeBufferPointer<UInt8>,
        rules: Rules,
        emit: (Int, Int, Kind) -> Void
    ) {
        let count = bytes.count
        let utf8 = code.utf8
        let base = utf8.startIndex
        var index = 0
        var previousWord: Substring?

        @inline(__always)
        func matches(_ needle: [UInt8], at pos: Int) -> Bool {
            let len = needle.count
            guard pos + len <= count else { return false }
            for offset in 0..<len where bytes[pos + offset] != needle[offset] { return false }
            return true
        }

        while index < count {
            let b = bytes[index]

            if !rules.lineComments.isEmpty, rules.lineComments.contains(where: { matches($0, at: index) }) {
                var end = index
                while end < count, bytes[end] != 0x0A, bytes[end] != 0x0D { end += 1 }
                emit(index, end, .comment)
                index = end
                continue
            }
            if let (open, close) = rules.blockComment, matches(open, at: index) {
                var end = index + open.count
                while end < count, !matches(close, at: end) { end += 1 }
                end = min(count, end + close.count)
                emit(index, end, .comment)
                index = end
                continue
            }
            if rules.isQuoteByte(b) {
                var end = index + 1
                while end < count, bytes[end] != b {
                    if bytes[end] == 0x5C {
                        end += 1
                        if end >= count { break }
                    }
                    if b != 0x60, bytes[end] == 0x0A || bytes[end] == 0x0D { break }
                    end += 1
                }
                if end + 1 < count, bytes[end] == 0x0D, bytes[end + 1] == 0x0A {
                    end += 2
                } else {
                    end = min(count, end + 1)
                }
                emit(index, end, .string)
                index = end
                continue
            }
            if isASCIIDigit(b), !(index > 0 && (isASCIILetter(bytes[index - 1]) || bytes[index - 1] == 0x5F)) {
                var end = index
                while end < count,
                      isASCIIHexDigit(bytes[end]) || bytes[end] == 0x2E || bytes[end] == 0x78 || bytes[end] == 0x5F {
                    end += 1
                }
                emit(index, end, .constant)
                index = end
                continue
            }
            if isASCIILetter(b) || b == 0x5F || (b == 0x24 && rules.dollarIdentifiers) {
                var end = index
                while end < count,
                      isASCIILetter(bytes[end]) || isASCIIDigit(bytes[end]) || bytes[end] == 0x5F
                      || (bytes[end] == 0x24 && rules.dollarIdentifiers) {
                    end += 1
                }
                let word = code[utf8.index(base, offsetBy: index)..<utf8.index(base, offsetBy: end)]
                var next = end
                while next < count, bytes[next] == 0x20 { next += 1 }
                let isCall = next < count && bytes[next] == 0x28
                let kind = classify(
                    word: word,
                    startsUppercase: isASCIIUpper(b),
                    isMultiChar: (end - index) > 1,
                    isCall: isCall,
                    previousWord: previousWord,
                    rules: rules
                )
                emit(index, end, kind)
                previousWord = word
                index = end
                continue
            }

            if !isASCIIWhitespace(b) { previousWord = nil }
            emit(index, index + 1, .plain)
            index += 1
        }
    }

    private static func scanUnicode(
        _ code: String,
        rules: Rules,
        emit: (Range<String.Index>, Kind) -> Void
    ) {
        let endOfCode = code.endIndex
        var index = code.startIndex
        var previousChar: Character?
        var previousWord: Substring?

        @inline(__always)
        func matches(_ needle: [UInt8], at pos: String.Index) -> Bool {
            code[pos...].utf8.starts(with: needle)
        }

        while index < endOfCode {
            let char = code[index]

            if !rules.lineComments.isEmpty, rules.lineComments.contains(where: { matches($0, at: index) }) {
                var end = index
                while end < endOfCode, code[end] != "\n", code[end] != "\r\n", code[end] != "\r" {
                    end = code.index(after: end)
                }
                emit(index..<end, .comment)
                previousChar = end > index ? code[code.index(before: end)] : previousChar
                index = end
                continue
            }
            if let (open, close) = rules.blockComment, matches(open, at: index) {
                var end = code.utf8.index(index, offsetBy: open.count)
                while end < endOfCode, !matches(close, at: end) {
                    end = code.index(after: end)
                }
                if end < endOfCode {
                    end = code.utf8.index(end, offsetBy: close.count)
                }
                emit(index..<end, .comment)
                previousChar = end > index ? code[code.index(before: end)] : previousChar
                index = end
                continue
            }
            if rules.isQuoteChar(char) {
                var end = code.index(after: index)
                while end < endOfCode, code[end] != char {
                    if code[end] == "\\" {
                        end = code.index(after: end)
                        if end >= endOfCode { break }
                    }
                    if char != "`", code[end] == "\n" || code[end] == "\r\n" || code[end] == "\r" { break }
                    end = code.index(after: end)
                }
                if end < endOfCode { end = code.index(after: end) }
                emit(index..<end, .string)
                previousChar = end > index ? code[code.index(before: end)] : previousChar
                index = end
                continue
            }
            if char.isASCII, char.isNumber, !(previousChar.map { $0.isLetter || $0 == "_" } ?? false) {
                var end = index
                while end < endOfCode {
                    let c = code[end]
                    guard c.isHexDigit || c == "." || c == "x" || c == "_" else { break }
                    end = code.index(after: end)
                }
                emit(index..<end, .constant)
                previousChar = code[code.index(before: end)]
                index = end
                continue
            }
            if char.isLetter || char == "_" || (char == "$" && rules.dollarIdentifiers) {
                var end = index
                while end < endOfCode {
                    let c = code[end]
                    guard c.isLetter || c.isNumber || c == "_" || (c == "$" && rules.dollarIdentifiers) else { break }
                    end = code.index(after: end)
                }
                let word = code[index..<end]
                var next = end
                while next < endOfCode, code[next] == " " { next = code.index(after: next) }
                let isCall = next < endOfCode && code[next] == "("
                let kind = classify(
                    word: word,
                    startsUppercase: char.isUppercase,
                    isMultiChar: word.count > 1,
                    isCall: isCall,
                    previousWord: previousWord,
                    rules: rules
                )
                emit(index..<end, kind)
                previousWord = word
                previousChar = code[code.index(before: end)]
                index = end
                continue
            }

            if !char.isWhitespace { previousWord = nil }
            let next = code.index(after: index)
            emit(index..<next, .plain)
            previousChar = char
            index = next
        }
    }

    @inline(__always)
    private static func classify(
        word: Substring,
        startsUppercase: Bool,
        isMultiChar: Bool,
        isCall: Bool,
        previousWord: Substring?,
        rules: Rules
    ) -> Kind {
        if rules.keywords.contains(word) { return .keyword }
        if rules.constants.contains(word) { return .constant }
        if isCall || (previousWord.map { rules.declarers.contains($0) } ?? false) { return .function }
        if rules.types.contains(word) || (startsUppercase && isMultiChar) { return .constant }
        return .plain
    }

    @inline(__always) private static func isASCIIDigit(_ b: UInt8) -> Bool { b >= 0x30 && b <= 0x39 }
    @inline(__always) private static func isASCIIUpper(_ b: UInt8) -> Bool { b >= 0x41 && b <= 0x5A }
    @inline(__always) private static func isASCIILetter(_ b: UInt8) -> Bool {
        (b >= 0x41 && b <= 0x5A) || (b >= 0x61 && b <= 0x7A)
    }
    @inline(__always) private static func isASCIIHexDigit(_ b: UInt8) -> Bool {
        isASCIIDigit(b) || (b >= 0x41 && b <= 0x46) || (b >= 0x61 && b <= 0x66)
    }
    @inline(__always) private static func isASCIIWhitespace(_ b: UInt8) -> Bool {
        b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0D || b == 0x0B || b == 0x0C
    }
}
