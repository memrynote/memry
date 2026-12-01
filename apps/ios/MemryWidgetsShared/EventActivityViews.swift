import SwiftUI
import WidgetKit

// #4938. The Live Activity's views: the Lock Screen banner and the Dynamic
// Island's regions, in the Up Next widget's vocabulary (the item's rail and
// hue, `UpNextCopy` times). The app updates an activity only while it runs, so
// every view draws both phases without an update: the time to the start counts
// itself ("in 5 min", then "2 min ago"), and the bar under the title stays
// empty until the start and fills to the end. `isStale` (past the end) shows
// "Ended" instead. The title is vault text: `privacySensitive()`, as in Up
// Next. Each view is a function of its inputs, so a test renders it.

extension EventActivityAttributes.ContentState {
    /// The state as an Up Next item, whose hue and time format it shares.
    var item: CalendarSnapshot.Item {
        CalendarSnapshot.Item(
            title: title, startAt: startAt, endAt: endAt, isAllDay: false, color: colorHex, kind: "event"
        )
    }
}

/// "in 5 min" before the start, "2 min ago" after it, or "Ended".
struct EventActivityCountdown: View {
    let state: EventActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        if isStale {
            Text(EventActivityCopy.ended)
        } else {
            Text(
                .currentDate,
                format: .reference(to: state.startAt, allowedFields: [.hour, .minute, .second], maxFieldCount: 1)
            )
        }
    }
}

/// The bar from the start to the end, empty before the start.
struct EventActivityProgress: View {
    let state: EventActivityAttributes.ContentState

    var body: some View {
        ProgressView(timerInterval: state.startAt ... max(state.endAt, state.startAt), countsDown: false) {
            EmptyView()
        } currentValueLabel: {
            EmptyView()
        }
        .progressViewStyle(.linear)
        .tint(state.item.hue.rail.color)
        .accessibilityHidden(true)
    }
}

struct EventActivityLockScreenView: View {
    let state: EventActivityAttributes.ContentState
    let isStale: Bool

    var body: some View {
        HStack(alignment: .top, spacing: Tokens.Space.small) {
            CalendarWidgetRail(item: state.item)
            VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                Text(state.title)
                    .font(Tokens.Typography.body.font.weight(.semibold))
                    .foregroundStyle(Tokens.Text.primary.color)
                    .lineLimit(2)
                    .privacySensitive()
                HStack(alignment: .firstTextBaseline) {
                    Text(UpNextCopy.time(state.item))
                        .foregroundStyle(Tokens.Text.secondary.color)
                    Spacer(minLength: Tokens.Space.small)
                    EventActivityCountdown(state: state, isStale: isStale)
                        .fontWeight(.semibold)
                        .monospacedDigit()
                        .foregroundStyle(state.item.hue.meta.color)
                }
                .font(Tokens.Typography.caption.font)
                .lineLimit(1)
                if !isStale { EventActivityProgress(state: state) }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(Tokens.Space.section)
        // The Lock Screen gives an activity 160 pt at most.
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityElement(children: .combine)
    }
}

/// The Dynamic Island's regions.
enum EventActivityIsland {
    /// Compact leading: the event's colour dot.
    struct Dot: View {
        let state: EventActivityAttributes.ContentState

        var body: some View {
            Circle()
                .fill(state.item.hue.rail.color)
                .frame(width: 10, height: 10)
                .accessibilityHidden(true)
        }
    }

    /// Minimal: the calendar symbol in the event's colour.
    struct Symbol: View {
        let state: EventActivityAttributes.ContentState

        var body: some View {
            Image(systemName: "calendar")
                .foregroundStyle(state.item.hue.rail.color)
                .dynamicTypeSize(...DynamicTypeSize.large)
                .accessibilityLabel(UpNextCopy.event)
        }
    }

    /// Compact trailing: a timer to the start, then from it, in digits that
    /// fit the island; "Ended" once stale.
    struct Trailing: View {
        let state: EventActivityAttributes.ContentState
        let isStale: Bool

        var body: some View {
            Group {
                if isStale {
                    Text(EventActivityCopy.ended)
                } else {
                    Text(state.startAt, style: .timer)
                }
            }
            .font(.caption.weight(.semibold).monospacedDigit())
            .foregroundStyle(state.item.hue.rail.color)
            .multilineTextAlignment(.trailing)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(maxWidth: 52)
            .dynamicTypeSize(...DynamicTypeSize.large)
        }
    }

    /// Expanded: the title, then the time range and the countdown, then the
    /// bar.
    struct Expanded: View {
        let state: EventActivityAttributes.ContentState
        let isStale: Bool

        var body: some View {
            VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                Text(state.title)
                    .font(.headline)
                    .lineLimit(1)
                    .privacySensitive()
                HStack(alignment: .firstTextBaseline) {
                    Text(UpNextCopy.time(state.item))
                        .foregroundStyle(.secondary)
                    Spacer(minLength: Tokens.Space.small)
                    EventActivityCountdown(state: state, isStale: isStale)
                        .fontWeight(.semibold)
                        .monospacedDigit()
                        .foregroundStyle(state.item.hue.rail.color)
                }
                .font(.caption)
                .lineLimit(1)
                if !isStale { EventActivityProgress(state: state) }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .accessibilityElement(children: .combine)
        }
    }
}
