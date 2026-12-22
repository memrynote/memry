import SwiftUI
import WidgetKit

// #4923. The Tasks widget's entry view, by family and state. Each view takes
// its family as a parameter, because `widgetFamily` has no public setter.
// Small and the Lock Screen families open the list with one `widgetURL`;
// from medium up each row opens its task, the header the list, and "+" the
// task composer. Every link carries the vault. A project's or a filter's
// header opens that project or filter (#4924).

struct TasksWidgetView: View {
    let family: WidgetFamily
    let entry: TasksEntry
    @Environment(\.redactionReasons) private var redactions

    var body: some View {
        switch entry.state {
        case let .content(page):
            Group {
                if let scope = page.scope, scope.isGone {
                    message(page, scope.goneMessage, count: nil)
                } else if page.scope?.isOmitted == true {
                    message(page, TasksWidgetCopy.openList, count: nil)
                } else if page.isEmpty {
                    empty(page)
                } else {
                    content(page)
                }
            }
            // Past this size a row's title and due label no longer share a line.
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .widgetURL(listURL(page))
            .containerBackground(for: .widget) { background }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    /// The tab, project or filter the widget lists; Tasks' All for one
    /// that is gone.
    private func listURL(_ page: TasksPage) -> URL {
        let destination: AppLink.Destination = switch page.scope {
        case let .some(scope) where scope.isGone: .tasks(.tab(.all))
        case let .some(scope):
            switch scope.selection {
            case let .project(id): .project(id: id)
            case let .filter(id): .tasks(.filter(id: id))
            case let .tab(key): .tasks(.tab(key.link))
            }
        case .none: .tasks(.tab(page.key.link))
        }
        return AppLink(destination: destination, vaultId: page.vaultId).url
    }

    /// The header's title as VoiceOver reads it: a project's or a filter's
    /// name is vault text, read as nothing where a locked device redacts it.
    static func accessibilityTitle(_ page: TasksPage, redactions: RedactionReasons) -> String {
        page.scope?.name != nil && redactions.contains(.privacy) ? "" : page.title
    }

    @ViewBuilder private func content(_ page: TasksPage) -> some View {
        switch family {
        case .accessoryInline:
            Text(TasksWidgetCopy.inline(page.title, open: page.list.openCount))
                .privacySensitive(page.scope?.name != nil)
        case .accessoryRectangular:
            TasksRectangularView(page: page)
        default:
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                header(page, count: page.list.openCount)
                listBody(page)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    @ViewBuilder private func listBody(_ page: TasksPage) -> some View {
        let isToday = page.key == .today
        if !page.showContent || page.rows.isEmpty {
            Spacer(minLength: 0)
            if page.list.openCount == 0 {
                Text(page.noOpenTitle)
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
        message(page, page.key.emptyTitle, count: 0)
    }

    @ViewBuilder private func message(_ page: TasksPage, _ text: String, count: Int?) -> some View {
        switch family {
        case .accessoryInline:
            if let count {
                Text(TasksWidgetCopy.inline(page.title, open: count)).privacySensitive(page.scope?.name != nil)
            } else {
                Text(text)
            }
        case .accessoryRectangular:
            VStack(alignment: .leading) {
                Text(page.title).font(Tokens.Typography.label.font).privacySensitive(page.scope?.name != nil)
                Text(text).font(Tokens.Typography.caption.font)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        default:
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                header(page, count: count)
                Spacer(minLength: 0)
                Text(text)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    /// The list's title (a project's in its colour) and open count; from
    /// medium up a link to the list and a "+" that opens the task composer.
    @ViewBuilder private func header(_ page: TasksPage, count: Int?) -> some View {
        let title = WidgetHeader(
            module: .tasks,
            title: page.title,
            count: count,
            tint: page.scope?.color.map { Tokens.Palette.color($0) },
            isContent: page.scope?.name != nil
        )
        if family == .systemSmall {
            title
        } else {
            HStack(spacing: Tokens.Space.small) {
                // The link is the element, so VoiceOver and SpringBoard read
                // the header as a link.
                Link(destination: listURL(page)) { title }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(Self.accessibilityTitle(page, redactions: redactions))
                    .accessibilityValue(count.map(TasksWidgetCopy.openCount) ?? "")
                    .accessibilityAddTraits(.isLink)
                Link(destination: AppLink(destination: .newTask, vaultId: page.vaultId).url) {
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
/// visible tasks with their due labels. Completed rows can fill spare slots.
private struct TasksRectangularView: View {
    let page: TasksPage

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(page.title).font(Tokens.Typography.label.font).privacySensitive(page.scope?.name != nil)
                Spacer(minLength: 0)
                Text(page.list.openCount, format: .number).font(Tokens.Typography.label.font).monospacedDigit()
            }
            let rows = page.showContent ? Array(page.rows.prefix(2)) : []
            if rows.isEmpty {
                Text(page.list.openCount == 0 ? page.noOpenTitle : TasksWidgetCopy.openCount(page.list.openCount))
                    .font(Tokens.Typography.caption.font)
            } else {
                ViewThatFits(in: .vertical) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(rows, id: \.id) { item in
                            TaskWidgetRow(row: item.row, page: page, isAccessory: true)
                        }
                    }
                    if let row = rows.first?.row {
                        TaskWidgetRow(row: row, page: page, isAccessory: true)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
