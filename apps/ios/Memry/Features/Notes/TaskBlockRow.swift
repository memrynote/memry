import MemryCore
import os
import SwiftUI

/// A task in a note body, as desktop's row draws it: the status circle, the
/// priority, the title, then the project and the due date.
///
/// The task is the authority once it is here — a tick made on another device
/// shows even if the block's own `checked` prop has not caught up. With no
/// task in this vault the row draws from the block's props alone, and offers
/// no controls: desktop hands an unresolved task line none either (#1907),
/// because there is no row behind it to complete or open.
///
/// TP054: the circle completes or reopens the task through the core (which
/// ticks the line in every note holding it), and the title opens the task in
/// the Tasks tab, desktop's "Open in task panel".
struct TaskBlockRow: View {
    let title: String
    let isChecked: Bool
    let card: TaskCard?
    var moveToJournal: (() -> Void)?

    @Environment(\.noteTasks) private var actions

    private var done: Bool { card?.isDone ?? isChecked }
    private var shownTitle: String { card?.title ?? title }
    private var taskId: String? { card?.id }
    private var dueLabel: String? { card?.dueDate.flatMap(Self.dueLabel) }

    private var toggle: (() -> Void)? {
        guard let taskId, let setDone = actions?.setDone else { return nil }
        return { setDone(taskId, !done) }
    }

    private var open: (() -> Void)? {
        guard let taskId, let open = actions?.open else { return nil }
        return { open(taskId) }
    }

    private var isBusy: Bool {
        taskId.map { actions?.isBusy($0) ?? false } ?? false
    }

    var body: some View {
        HStack(alignment: .center, spacing: Tokens.Space.small) {
            circle
            if let priority = card?.priority, priority > 0 {
                TaskPriorityIcon(priority: priority)
                    .accessibilityHidden(true)
            }
            titleView
            Spacer(minLength: Tokens.Space.small)
            if let project = card?.projectName, !project.isEmpty {
                Chip(text: project, color: Tokens.Palette.color(card?.projectColor))
                    .accessibilityHidden(true)
            }
            if let dueLabel {
                Text(dueLabel)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .accessibilityHidden(true)
            }
        }
        // Contained rather than combined, so the circle and the title stay
        // two controls a UI test and Switch Control can reach; the title
        // carries the whole row's sentence and its actions for VoiceOver.
        .accessibilityElement(children: .contain)
        .contextMenu {
            if let toggle {
                Button(action: toggle) {
                    Label(
                        done ? TasksCopy.reopenTask : TasksCopy.completeTask,
                        systemImage: done ? "arrow.uturn.backward.circle" : "checkmark.circle"
                    )
                }
            }
            if let open {
                Button(action: open) {
                    Label(TasksCopy.openInTasks, systemImage: "arrow.up.forward.square")
                }
            }
            if let moveToJournal {
                Button(action: moveToJournal) {
                    Label(TasksCopy.moveToJournalDay, systemImage: "calendar")
                }
                .accessibilityIdentifier("tasks.noteBlock.moveToJournal")
            }
        }
    }

    @ViewBuilder
    private var circle: some View {
        let icon = Image(systemName: done ? "checkmark.circle.fill" : "circle.dashed")
            .font(Tokens.Typography.body.font)
            .foregroundStyle(done ? Tokens.Task.complete.color : Tokens.Text.tertiary.color)
        if let toggle {
            Button(action: toggle) {
                icon
                    .frame(
                        minWidth: Tokens.Size.minimumHitArea,
                        minHeight: Tokens.Size.minimumHitArea
                    )
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(isBusy)
            .sensoryFeedback(.success, trigger: done) { _, isDone in isDone }
            .accessibilityLabel(done ? TasksCopy.reopenTask : TasksCopy.completeTask)
            .accessibilityValue(done ? TasksCopy.taskDone : TasksCopy.taskNotDone)
            .accessibilityIdentifier("tasks.noteBlock.toggle")
        } else {
            icon.accessibilityHidden(true)
        }
    }

    @ViewBuilder
    private var titleView: some View {
        let text = Text(shownTitle)
            .font(Tokens.Typography.supporting.font.weight(.medium))
            .strikethrough(done, color: Tokens.Text.secondary.color)
            .foregroundStyle(done ? Tokens.Text.secondary.color : Tokens.Text.primary.color)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
        if let open {
            Button(action: open) {
                text
                    .frame(minHeight: Tokens.Size.minimumHitArea, alignment: .leading)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .modifier(TitleAccessibility(row: self))
            .accessibilityIdentifier("tasks.noteBlock.open")
        } else {
            text.modifier(TitleAccessibility(row: self))
        }
    }

    /// The title's VoiceOver reading: the whole row as one sentence, its
    /// state, and the row's actions.
    private struct TitleAccessibility: ViewModifier {
        let row: TaskBlockRow

        func body(content: Content) -> some View {
            content
                .accessibilityLabel(row.accessibilityText)
                .accessibilityValue(row.done ? TasksCopy.taskDone : TasksCopy.taskNotDone)
                .accessibilityHint(row.card == nil ? TasksCopy.taskNotHere : "")
                .accessibilityActions {
                    if let toggle = row.toggle {
                        Button(row.done ? TasksCopy.reopenTask : TasksCopy.completeTask, action: toggle)
                    }
                    if let open = row.open {
                        Button(TasksCopy.openInTasks, action: open)
                    }
                    if let moveToJournal = row.moveToJournal {
                        Button(TasksCopy.moveToJournalDay, action: moveToJournal)
                    }
                }
        }
    }

    /// Everything the row shows, as one sentence for VoiceOver.
    private var accessibilityText: String {
        var parts = [shownTitle]
        if let priority = card?.priority, priority > 0 {
            parts.append(TasksCopy.blockPriority(priority))
        }
        if let project = card?.projectName, !project.isEmpty {
            parts.append(TasksCopy.blockProject(project))
        }
        if let dueLabel { parts.append(TasksCopy.blockDue(dueLabel)) }
        return parts.joined(separator: ", ")
    }

    /// `Oct 3`, as desktop's row spells a due day. A calendar day, so read
    /// in UTC rather than shifted into the reader's zone.
    nonisolated static func dueLabel(_ text: String) -> String? {
        dueLabel(text, locale: .current, calendar: .current)
    }

    /// Locale- and calendar-parameterized entry point shared by `dueLabel(_:)`
    /// and unit tests verifying formatting parity across locales and calendars.
    nonisolated static func dueLabel(_ text: String, locale: Locale, calendar: Calendar) -> String? {
        guard let civil = DueLabelCache.parsePrefix(text) else { return nil }
        return DueLabelCache.shared.format(
            civil: civil,
            locale: locale,
            calendar: calendar
        )
    }
}

private final class DueLabelCache: @unchecked Sendable {
    static let shared = DueLabelCache()

    struct CivilDay {
        let year: Int
        let month: Int
        let day: Int
    }

    @inline(__always)
    static func parsePrefix(_ text: String) -> CivilDay? {
        let prefix = text.prefix(10)
        let utf8 = prefix.utf8
        guard utf8.count == 10 else { return nil }
        var index = utf8.startIndex
        @inline(__always) func digits(_ count: Int) -> Int? {
            var value = 0
            for _ in 0 ..< count {
                let byte = utf8[index]
                guard byte >= 48, byte <= 57 else { return nil }
                index = utf8.index(after: index)
                value = value * 10 + Int(byte - 48)
            }
            return value
        }
        guard let year = digits(4), year >= 1, utf8[index] == 45 else { return nil }
        index = utf8.index(after: index)
        guard let month = digits(2), (1 ... 12).contains(month), utf8[index] == 45 else { return nil }
        index = utf8.index(after: index)
        guard let day = digits(2),
              day >= 1,
              day <= CalendarDates.daysInMonth(year: year, month: month)
        else { return nil }
        return CivilDay(year: year, month: month, day: day)
    }

    private struct CacheState {
        var localeIdentifier = ""
        var calendarIdentifier: Calendar.Identifier = .gregorian
        var style: Date.FormatStyle?
        var gregorianDays: [String?] = []
        var nonGregorianDays: [Int: String] = [:]

        mutating func ensureStyle(locale: Locale, calendar: Calendar) -> Date.FormatStyle {
            let locId = locale.identifier
            let calId = calendar.identifier
            if let style, localeIdentifier == locId, calendarIdentifier == calId {
                return style
            }
            localeIdentifier = locId
            calendarIdentifier = calId
            var next = Date.FormatStyle(locale: locale, calendar: calendar).month(.abbreviated).day()
            next.timeZone = .gmt
            style = next
            gregorianDays = calId == .gregorian ? [String?](repeating: nil, count: 12 * 32) : []
            nonGregorianDays.removeAll(keepingCapacity: true)
            return next
        }
    }

    private let lock = OSAllocatedUnfairLock(initialState: CacheState())

    func format(civil: CivilDay, locale: Locale, calendar: Calendar) -> String {
        lock.withLock { state in
            let style = state.ensureStyle(locale: locale, calendar: calendar)
            if calendar.identifier == .gregorian {
                let slot = (civil.month - 1) * 32 + civil.day
                if let cached = state.gregorianDays[slot] { return cached }
                let dayIndex = CalendarDates.dayIndex(year: 2024, month: civil.month, day: civil.day)
                let formatted = style.format(CalendarDates.utcMidnight(dayIndex: dayIndex))
                state.gregorianDays[slot] = formatted
                return formatted
            }
            let dayIndex = CalendarDates.dayIndex(year: civil.year, month: civil.month, day: civil.day)
            if let cached = state.nonGregorianDays[dayIndex] { return cached }
            if state.nonGregorianDays.count >= 512 {
                state.nonGregorianDays.removeAll(keepingCapacity: true)
            }
            let formatted = style.format(CalendarDates.utcMidnight(dayIndex: dayIndex))
            state.nonGregorianDays[dayIndex] = formatted
            return formatted
        }
    }
}
