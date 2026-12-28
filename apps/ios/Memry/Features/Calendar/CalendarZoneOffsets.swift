import Foundation

/// Precomputed timezone offsets across a bounded date window so batch
/// bucketing evaluates `secondsFromGMT` with integer comparisons instead of
/// repeated `CFTimeZone` lookups, falling back to `timeZone` outside the range.
struct CalendarZoneOffsets: Sendable {
    struct Transition: Sendable {
        let instant: TimeInterval
        let offset: Int
    }

    let timeZone: TimeZone
    private let rangeStart: TimeInterval
    private let rangeEnd: TimeInterval
    private let baseOffset: Int
    private let transitions: [Transition]

    init(timeZone: TimeZone, from start: Date, to end: Date) {
        self.timeZone = timeZone
        let low = start.addingTimeInterval(-3 * 86_400)
        let high = end.addingTimeInterval(3 * 86_400)
        rangeStart = low.timeIntervalSinceReferenceDate
        rangeEnd = high.timeIntervalSinceReferenceDate
        baseOffset = timeZone.secondsFromGMT(for: low)
        var list: [Transition] = []
        var cursor = low
        while let next = timeZone.nextDaylightSavingTimeTransition(after: cursor), next <= high {
            list.append(Transition(
                instant: next.timeIntervalSinceReferenceDate,
                offset: timeZone.secondsFromGMT(for: next)
            ))
            cursor = next
        }
        transitions = list
    }

    @inline(__always)
    func secondsFromGMT(for date: Date) -> Int {
        let instant = date.timeIntervalSinceReferenceDate
        guard instant >= rangeStart, instant <= rangeEnd else {
            return timeZone.secondsFromGMT(for: date)
        }
        var offset = baseOffset
        for transition in transitions {
            if instant >= transition.instant { offset = transition.offset } else { break }
        }
        return offset
    }
}

struct CalendarSpanSlice: Sendable {
    let startIndex: Int
    let endIndex: Int
    let startDate: Date?
    let endDate: Date?

    var isMultiDay: Bool { endIndex > startIndex }
}
