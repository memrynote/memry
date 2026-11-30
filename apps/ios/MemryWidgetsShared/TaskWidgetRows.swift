import SwiftUI
import WidgetKit

// #4923. The row, section header and footer every list widget reuses. The
// title is vault text: `privacySensitive()`, so a locked device redacts it,
// and VoiceOver does not read it there either.
// Colours come from `Tokens.Task`, and each pairs with text (DESIGN.md).

/// One task: a circle in its priority's colour, the title on one line and the
/// due label in its tone, beside the title or, where the row is narrow, under it.
struct TaskWidgetRow: View {
    let row: TasksSnapshot.Row
    let page: TasksPage
    /// The due label under the title (the small widget).
    var stacksDue = false
    /// On the Lock Screen the title takes the system's style, not the app's.
    var isAccessory = false
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Tokens.Space.small) {
            Image(systemName: row.hasOpenSubtasks ? "circle.dashed" : "circle")
                .font(Tokens.Typography.caption.font.weight(.semibold))
                .foregroundStyle(circleColor)
                .accessibilityHidden(true)
            if stacksDue {
                VStack(alignment: .leading, spacing: 0) {
                    title
                    due
                }
            } else {
                title
                Spacer(minLength: Tokens.Space.tight)
                due.layoutPriority(1)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.accessibilityTitle(row, redactions: redactions))
        .accessibilityValue(dueDescription)
    }

    /// The title as VoiceOver reads it: nothing where a locked device
    /// redacts it, because a label is not redacted with the view it names.
    static func accessibilityTitle(_ row: TasksSnapshot.Row, redactions: RedactionReasons) -> String {
        redactions.contains(.privacy) ? "" : row.title ?? ""
    }

    /// The due label as VoiceOver reads it, or nothing.
    var dueDescription: String { dueLabel.map(TasksCopy.rowDue) ?? "" }

    private var title: some View {
        Text(row.title ?? "")
            .font(Tokens.Typography.caption.font)
            .foregroundStyle(isAccessory ? Color.primary : Tokens.Text.primary.color)
            .lineLimit(1)
            .privacySensitive()
    }

    @ViewBuilder private var due: some View {
        if let label = dueLabel, let text = dueText(label) {
            Text(text)
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(label.color)
                .lineLimit(1)
        }
    }

    private var circleColor: Color {
        row.priority > 0 ? Tokens.Task.priority(Int64(row.priority)).color : Tokens.Text.tertiary.color
    }

    private var dueLabel: TaskDueLabel? {
        row.dueDate.flatMap { TaskDueLabel.make(date: $0, time: row.dueTime, today: page.today, isDone: row.isDone) }
    }

    /// The page's rule: a row in a list that already names its day shows the
    /// time alone.
    private func dueText(_ label: TaskDueLabel) -> String? {
        let namesDay = (page.key == .today && label.tone == .today)
            || (page.key == .tomorrow && label.tone == .tomorrow)
        return label.text(omittingDay: namesDay)
    }
}

/// The header over a run of rows, such as "Overdue".
struct TaskWidgetSectionHeader: View {
    let title: String
    var color = Tokens.Text.secondary.color

    var body: some View {
        Text(title)
            .font(Tokens.Typography.caption.font.weight(.semibold))
            .foregroundStyle(color)
            .lineLimit(1)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Today's progress under the list: a bar and "N of M done today", the line
/// under the bar where the tile is narrow.
struct TaskWidgetProgressFooter: View {
    let done: Int
    let total: Int
    var isStacked = false

    var body: some View {
        let layout = isStacked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Tokens.Space.tight))
            : AnyLayout(HStackLayout(spacing: Tokens.Space.small))
        layout {
            GeometryReader { proxy in
                ZStack(alignment: .leading) {
                    Capsule().fill(Tokens.Text.tertiary.color.opacity(0.3))
                    Capsule()
                        .fill(Tokens.Task.progress.color)
                        .frame(width: proxy.size.width * (total > 0 ? Double(done) / Double(total) : 0))
                        .widgetAccentable()
                }
            }
            .frame(height: Tokens.Space.tight)
            .accessibilityHidden(true)
            Text(TasksCopy.todayProgress(done: done, total: total))
                .font(Tokens.Typography.caption.font)
                .foregroundStyle(Tokens.Text.secondary.color)
                .lineLimit(isStacked ? 2 : 1)
                .layoutPriority(1)
        }
        .accessibilityElement(children: .combine)
    }
}

/// The open rows of a page that fit: the most rows whose height fits, never
/// smaller text. On Today and Next 7 the leading overdue rows get the Overdue
/// header and the rows after them the list's, as the page's sections do.
struct TaskWidgetRowStack: View {
    let page: TasksPage
    let limit: Int
    var columns = 1
    var spacing = Tokens.Space.tight
    /// Medium and up: the Overdue header, and each row a link to its task.
    /// Small has one link for the whole tile.
    var isInteractive = true
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        ViewThatFits(in: .vertical) {
            ForEach((1 ... max(limit, 1)).reversed(), id: \.self) { count in
                rows(count)
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }

    private func rows(_ count: Int) -> some View {
        let shown = Array(page.openRows.prefix(count))
        let perColumn = Int((Double(shown.count) / Double(columns)).rounded(.up))
        return HStack(alignment: .top, spacing: Tokens.Space.inset) {
            ForEach(0 ..< columns, id: \.self) { column in
                let start = column * perColumn
                columnView(Array(shown.dropFirst(start).prefix(perColumn)), offset: start)
                    .frame(maxWidth: .infinity, alignment: .topLeading)
            }
        }
    }

    private func columnView(_ rows: [(id: String, row: TasksSnapshot.Row)], offset: Int) -> some View {
        VStack(alignment: .leading, spacing: spacing) {
            // A later column that opens mid-section keeps a header's height,
            // so its rows sit level with the first column's.
            if isInteractive, offset > 0, page.list.overdue > 0, page.header(before: offset) == nil {
                TaskWidgetSectionHeader(title: TasksCopy.overdueGroup).hidden().accessibilityHidden(true)
            }
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, item in
                if isInteractive, let header = page.header(before: offset + index) {
                    TaskWidgetSectionHeader(
                        title: header,
                        color: offset + index == 0 ? Tokens.Task.dueOverdue.color : Tokens.Text.secondary.color
                    )
                }
                if isInteractive {
                    Link(destination: AppLink(destination: .task(id: item.id), vaultId: page.vaultId).url) {
                        TaskWidgetRow(row: item.row, page: page)
                    }
                    // The link is the element, so VoiceOver and SpringBoard
                    // read the row as a link.
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(TaskWidgetRow.accessibilityTitle(item.row, redactions: redactions))
                    .accessibilityValue(TaskWidgetRow(row: item.row, page: page).dueDescription)
                    .accessibilityAddTraits(.isLink)
                } else {
                    TaskWidgetRow(row: item.row, page: page, stacksDue: true)
                }
            }
        }
    }
}

extension TasksPage {
    /// The header over open row `index`, as the page titles its sections:
    /// Overdue over the leading overdue rows, and on Today "Today" over the
    /// first row after them; none without overdue rows. Next 7 names no row
    /// after Overdue: its page splits them into the core's due-date groups
    /// (Today, Tomorrow, This Week), which the file does not carry.
    func header(before index: Int) -> String? {
        let overdue = list.overdue
        guard overdue > 0 else { return nil }
        if index == 0 { return TasksCopy.overdueGroup }
        if index == overdue, key == .today { return key.title }
        return nil
    }
}
