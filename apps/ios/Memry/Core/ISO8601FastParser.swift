//
//  ISO8601FastParser.swift
//  Allocation-free RFC 3339 / ISO 8601 parsing and UTC formatting using
//  Howard Hinnant's civil-calendar arithmetic, with cached formatter fallback
//  for uncommon valid shapes.
//

import Foundation

enum ISO8601FastParser {
    // ISO8601DateFormatter is documented thread-safe once configured.
    private nonisolated(unsafe) static let fallbackFractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter
    }()

    private nonisolated(unsafe) static let fallbackPlain: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter
    }()

    /// Parses an ISO 8601 / RFC 3339 internet date-time string with optional
    /// fractional seconds and `Z` or `±HH:MM` / `±HHMM` timezone offset.
    static func parse(_ value: String) -> Date? {
        var needsFallback = false
        let fast: Date? = value.utf8.withContiguousStorageIfAvailable { buf in
            parseInternetDateTime(buf, needsFallback: &needsFallback)
        } ?? {
            let bytes = Array(value.utf8)
            return bytes.withUnsafeBufferPointer { buf in
                parseInternetDateTime(buf, needsFallback: &needsFallback)
            }
        }()
        if let fast { return fast }
        guard needsFallback else { return nil }
        return fallbackFractional.date(from: value) ?? fallbackPlain.date(from: value)
    }

    /// Parses an internet date-time string, or a bare `YYYY-MM-DD` full date
    /// as midnight UTC (matching `ISO8601DateFormatter` `.withFullDate`).
    static func parseDateOrDay(_ value: String) -> Date? {
        if let instant = parse(value) { return instant }
        guard value.utf8.count == 10 else { return nil }
        return value.utf8.withContiguousStorageIfAvailable { buf in
            parseFullDateUTC(buf)
        } ?? {
            let bytes = Array(value.utf8)
            return bytes.withUnsafeBufferPointer { parseFullDateUTC($0) }
        }()
    }

    /// Formats `date` as UTC RFC 3339 with millisecond precision
    /// (`YYYY-MM-DDTHH:MM:SS.sssZ`), matching `Date.prototype.toISOString`
    /// and `ISO8601DateFormatter` with `[.withInternetDateTime, .withFractionalSeconds]`.
    static func formatUTC(_ date: Date) -> String {
        let t = date.timeIntervalSince1970
        guard t.isFinite else { return fallbackFractional.string(from: date) }
        let roundedMs = (t * 1000.0).rounded()
        guard roundedMs >= Double(Int64.min / 2), roundedMs <= Double(Int64.max / 2) else {
            return fallbackFractional.string(from: date)
        }
        let totalMs = Int64(roundedMs)
        var sec = totalMs / 1000
        var ms = Int(totalMs % 1000)
        if ms < 0 {
            ms += 1000
            sec -= 1
        }
        let day = sec >= 0 ? sec / 86_400 : (sec - 86_399) / 86_400
        let sod = Int(sec - day * 86_400)
        let hour = sod / 3600
        let minute = (sod % 3600) / 60
        let second = sod % 60
        let z = day + 719_468
        let era = (z >= 0 ? z : z - 146_096) / 146_097
        let doe = z - era * 146_097
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
        let y = yoe + era * 400
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        let mp = (5 * doy + 2) / 153
        let d = Int(doy - (153 * mp + 2) / 5 + 1)
        let m = Int(mp + (mp < 10 ? 3 : -9))
        let year = Int(y + (m <= 2 ? 1 : 0))
        guard (0...9999).contains(year) else { return fallbackFractional.string(from: date) }

        var buf = [UInt8](repeating: 48, count: 24)
        buf[0] = UInt8(48 + (year / 1000) % 10)
        buf[1] = UInt8(48 + (year / 100) % 10)
        buf[2] = UInt8(48 + (year / 10) % 10)
        buf[3] = UInt8(48 + year % 10)
        buf[4] = 45 // '-'
        buf[5] = UInt8(48 + m / 10)
        buf[6] = UInt8(48 + m % 10)
        buf[7] = 45 // '-'
        buf[8] = UInt8(48 + d / 10)
        buf[9] = UInt8(48 + d % 10)
        buf[10] = 84 // 'T'
        buf[11] = UInt8(48 + hour / 10)
        buf[12] = UInt8(48 + hour % 10)
        buf[13] = 58 // ':'
        buf[14] = UInt8(48 + minute / 10)
        buf[15] = UInt8(48 + minute % 10)
        buf[16] = 58 // ':'
        buf[17] = UInt8(48 + second / 10)
        buf[18] = UInt8(48 + second % 10)
        buf[19] = 46 // '.'
        buf[20] = UInt8(48 + (ms / 100) % 10)
        buf[21] = UInt8(48 + (ms / 10) % 10)
        buf[22] = UInt8(48 + ms % 10)
        buf[23] = 90 // 'Z'
        return String(decoding: buf, as: UTF8.self)
    }

    // MARK: - Byte Parsers

    private static func parseInternetDateTime(
        _ buf: UnsafeBufferPointer<UInt8>,
        needsFallback: inout Bool
    ) -> Date? {
        let count = buf.count
        guard count >= 20 else { return nil }
        guard buf[4] == 45, buf[7] == 45,
              buf[10] == 84, // 'T'
              buf[13] == 58, buf[16] == 58,
              let year = read4(buf, at: 0),
              let month = read2(buf, at: 5),
              let day = read2(buf, at: 8),
              let hour = read2(buf, at: 11),
              let minute = read2(buf, at: 14),
              let second = read2(buf, at: 17)
        else { return nil }

        guard isValidDate(year: year, month: month, day: day),
              (0...23).contains(hour),
              (0...59).contains(minute)
        else { return nil }

        guard second <= 59 else {
            if second == 60 { needsFallback = true }
            return nil
        }

        var pos = 19
        var ms = 0
        if pos < count, buf[pos] == 46 { // '.'
            pos += 1
            var fracCount = 0
            var scale = 100
            while pos < count, let d = digit(buf[pos]) {
                if scale > 0 {
                    ms += d * scale
                    scale /= 10
                }
                fracCount += 1
                pos += 1
            }
            guard fracCount >= 1 else { return nil }
            if fracCount > 9 {
                needsFallback = true
                return nil
            }
        } else if pos < count, buf[pos] == 44 { // ',' decimal separator
            needsFallback = true
            return nil
        }

        guard pos < count else { return nil }
        let tzOffset: Int
        let tzByte = buf[pos]
        if tzByte == 90 { // 'Z'
            guard pos + 1 == count else { return nil }
            tzOffset = 0
        } else if tzByte == 43 || tzByte == 45 { // '+' or '-'
            let sign = tzByte == 43 ? 1 : -1
            if pos + 6 == count, buf[pos + 3] == 58,
               let th = read2(buf, at: pos + 1),
               let tm = read2(buf, at: pos + 4),
               th <= 23, tm <= 59 {
                tzOffset = sign * (th * 3600 + tm * 60)
            } else if pos + 5 == count,
                      let th = read2(buf, at: pos + 1),
                      let tm = read2(buf, at: pos + 3),
                      th <= 23, tm <= 59 {
                tzOffset = sign * (th * 3600 + tm * 60)
            } else if pos + 3 == count,
                      let th = read2(buf, at: pos + 1),
                      th <= 23 {
                tzOffset = sign * (th * 3600)
            } else {
                return nil
            }
        } else {
            return nil
        }

        let days = daysFromCivil(year: year, month: month, day: day)
        let seconds = Int64(days) * 86_400 + Int64(hour * 3600 + minute * 60 + second - tzOffset)
        return Date(timeIntervalSince1970: Double(seconds) + Double(ms) / 1000.0)
    }

    private static func parseFullDateUTC(_ buf: UnsafeBufferPointer<UInt8>) -> Date? {
        guard buf.count == 10, buf[4] == 45, buf[7] == 45,
              let year = read4(buf, at: 0),
              let month = read2(buf, at: 5),
              let day = read2(buf, at: 8),
              isValidDate(year: year, month: month, day: day)
        else { return nil }
        let days = daysFromCivil(year: year, month: month, day: day)
        return Date(timeIntervalSince1970: Double(Int64(days) * 86_400))
    }

    @inline(__always)
    private static func digit(_ byte: UInt8) -> Int? {
        byte >= 48 && byte <= 57 ? Int(byte - 48) : nil
    }

    @inline(__always)
    private static func read2(_ buf: UnsafeBufferPointer<UInt8>, at index: Int) -> Int? {
        guard let a = digit(buf[index]), let b = digit(buf[index + 1]) else { return nil }
        return a * 10 + b
    }

    @inline(__always)
    private static func read4(_ buf: UnsafeBufferPointer<UInt8>, at index: Int) -> Int? {
        guard let hi = read2(buf, at: index), let lo = read2(buf, at: index + 2) else { return nil }
        return hi * 100 + lo
    }

    @inline(__always)
    private static func isValidDate(year: Int, month: Int, day: Int) -> Bool {
        guard (1...12).contains(month), day >= 1 else { return false }
        let maxDay: Int
        switch month {
        case 2:
            let leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
            maxDay = leap ? 29 : 28
        case 4, 6, 9, 11:
            maxDay = 30
        default:
            maxDay = 31
        }
        return day <= maxDay
    }

    @inline(__always)
    private static func daysFromCivil(year: Int, month: Int, day: Int) -> Int {
        let y = month <= 2 ? year - 1 : year
        let era = (y >= 0 ? y : y - 399) / 400
        let yoe = y - era * 400
        let mp = month > 2 ? month - 3 : month + 9
        let doy = (153 * mp + 2) / 5 + day - 1
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146_097 + doe - 719_468
    }
}
