import SwiftUI
import WidgetKit

// #4923. Task Progress: how much of today is done, the Tasks page's "N of M
// done today". Counts only, no vault text. The whole tile opens Today.

struct TaskProgressView: View {
    let family: WidgetFamily
    let entry: TasksEntry

    var body: some View {
        switch entry.state {
        case let .content(page):
            content(page)
                .widgetURL(AppLink(destination: .tasks(.tab(.today)), vaultId: page.vaultId).url)
                .containerBackground(for: .widget) { background }
        case .empty, .noSnapshot, .stale, .moduleOff:
            if let message = entry.state.message {
                WidgetMessageView(family: family, message: message)
            }
        }
    }

    @ViewBuilder private func content(_ page: TasksPage) -> some View {
        let done = page.list.doneCount
        let total = page.list.total
        if family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                TaskWidgetProgressRing(done: done, total: total, lineWidth: 5)
                    .padding(Tokens.Space.tight)
                Text(done, format: .number)
                    .font(Tokens.Typography.heading.font)
                    .monospacedDigit()
                    .minimumScaleFactor(0.6)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(TasksCopy.todayProgress(done: done, total: total))
        } else {
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                WidgetHeader(module: .tasks, title: TasksCopy.tabToday)
                ZStack {
                    TaskWidgetProgressRing(done: done, total: total, lineWidth: 10)
                    Text(done, format: .number)
                        .font(Tokens.Typography.screenTitle.font)
                        .foregroundStyle(Tokens.Text.primary.color)
                        .monospacedDigit()
                        .minimumScaleFactor(0.5)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityHidden(true)
                Text(total > 0 ? TasksCopy.todayProgress(done: done, total: total) : TasksCopy.todayEmptyTitle)
                    .font(Tokens.Typography.caption.font)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
    }

    @ViewBuilder private var background: some View {
        if WidgetFamilies.isAccessory(family) {
            Color.clear
        } else {
            Tokens.Canvas.background.color
        }
    }
}

/// A ring filled to done over total.
struct TaskWidgetProgressRing: View {
    let done: Int
    let total: Int
    let lineWidth: CGFloat

    private var fraction: Double { total > 0 ? Double(done) / Double(total) : 0 }

    var body: some View {
        ZStack {
            Circle()
                .stroke(Tokens.Text.tertiary.color.opacity(0.3), lineWidth: lineWidth)
            Circle()
                .trim(from: 0, to: fraction)
                .stroke(Tokens.Task.progress.color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .widgetAccentable()
        }
    }
}
