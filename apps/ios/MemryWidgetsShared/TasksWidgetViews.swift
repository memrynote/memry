import SwiftUI
import WidgetKit

// #4923. The Tasks widget's entry view, by family and state. Each view takes
// its family as a parameter, because `widgetFamily` has no public setter.
// Small and the Lock Screen families open the list with one `widgetURL`;
// from medium up each row opens its task, the header the list, and "+" the
// task composer. Every link carries the vault.

struct TasksWidgetView: View {
    let family: WidgetFamily
    let entry: TasksEntry

    var body: some View {
        switch entry.state {
        case let .content(page):
            Group {
                if page.isEmpty { empty(page) } else { content(page) }
            }
            // Past this size a row's title and due label no longer share a line.
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .widgetURL(listURL(vaultId: page.vaultId))
            .containerBackground(for: .widget) { background }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    private func listURL(vaultId: String) -> URL {
        AppLink(destination: .tasks(.tab(entry.key.link)), vaultId: vaultId).url
    }

    @ViewBuilder private func content(_ page: TasksPage) -> some View {
        switch family {
        case .accessoryInline:
            Text(TasksWidgetCopy.inline(entry.key.title, open: page.list.openCount))
        case .accessoryRectangular:
            TasksRectangularView(page: page)
        default:
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                header(count: page.list.openCount, vaultId: page.vaultId)
                listBody(page)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    @ViewBuilder private func listBody(_ page: TasksPage) -> some View {
        let isToday = page.key == .today
        if !page.showContent || page.list.openCount == 0 {
            Spacer(minLength: 0)
            if page.list.openCount == 0 {
                Text(TasksCopy.allCaughtUp)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .layoutPriority(2)
            }
            if isToday {
                TaskWidgetProgressFooter(
                    done: page.list.doneCount, total: page.list.total, isStacked: family == .systemSmall
                )
            } else if page.list.openCount > 0 {
                Text(TasksWidgetCopy.openCount(page.list.openCount))
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
        } else {
            TaskWidgetRowStack(
                page: page,
                limit: Self.rowLimit(family),
                columns: family == .systemExtraLarge ? 2 : 1,
                spacing: family == .systemMedium || family == .systemSmall ? Tokens.Space.tight : Tokens.Space.small,
                isInteractive: family != .systemSmall
            )
            if isToday, family != .systemSmall {
                TaskWidgetProgressFooter(done: page.list.doneCount, total: page.list.total)
            }
        }
    }

    /// The list holds no task, open or done: the page's empty copy.
    @ViewBuilder private func empty(_ page: TasksPage) -> some View {
        switch family {
        case .accessoryInline:
            Text(TasksWidgetCopy.inline(entry.key.title, open: 0))
        case .accessoryRectangular:
            VStack(alignment: .leading) {
                Text(entry.key.title).font(Tokens.Typography.label.font)
                Text(entry.key.emptyTitle).font(Tokens.Typography.caption.font)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        default:
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                header(count: 0, vaultId: page.vaultId)
                Spacer(minLength: 0)
                Text(entry.key.emptyTitle)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    /// The list's title and open count; from medium up a link to the list
    /// and a "+" that opens the task composer.
    @ViewBuilder private func header(count: Int, vaultId: String) -> some View {
        let title = WidgetHeader(module: .tasks, title: entry.key.title, count: count)
        if family == .systemSmall {
            title
        } else {
            HStack(spacing: Tokens.Space.small) {
                // The link is the element, so VoiceOver and SpringBoard read
                // the header as a link.
                Link(destination: listURL(vaultId: vaultId)) { title }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(entry.key.title)
                    .accessibilityValue(TasksWidgetCopy.openCount(count))
                    .accessibilityAddTraits(.isLink)
                Link(destination: AppLink(destination: .newTask, vaultId: vaultId).url) {
                    Image(systemName: "plus")
                        .font(Tokens.Typography.label.font.weight(.semibold))
                        .foregroundStyle(Tokens.Text.tint.color)
                        .widgetAccentable()
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(TasksWidgetCopy.newTask)
                .accessibilityAddTraits(.isLink)
            }
        }
    }

    private var background: some View {
        WidgetFamilies.isAccessory(family) ? Color.clear : Tokens.Canvas.background.color
    }

    /// The most rows a family shows at the default text size; a larger text
    /// size shows fewer (`TaskWidgetRowStack`).
    static func rowLimit(_ family: WidgetFamily) -> Int {
        switch family {
        case .systemSmall: 3
        case .systemMedium: 4
        case .systemLarge: 9
        case .systemExtraLarge: TasksSnapshot.rowLimit
        default: 2
        }
    }
}

/// The Lock Screen rectangle: the list's title and count, then the next two
/// open tasks with their due labels.
private struct TasksRectangularView: View {
    let page: TasksPage

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(page.key.title).font(Tokens.Typography.label.font)
                Spacer(minLength: 0)
                Text(page.list.openCount, format: .number).font(Tokens.Typography.label.font).monospacedDigit()
            }
            if page.showContent {
                ForEach(page.openRows.prefix(2), id: \.id) { item in
                    TaskWidgetRow(row: item.row, page: page, isAccessory: true)
                }
            } else {
                Text(TasksWidgetCopy.openCount(page.list.openCount)).font(Tokens.Typography.caption.font)
            }
            if page.list.openCount == 0 {
                Text(TasksCopy.allCaughtUp).font(Tokens.Typography.caption.font)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
