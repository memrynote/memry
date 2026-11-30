import SwiftUI
import WidgetKit

// #4922. The views every data widget shares. Each takes its family as a
// parameter, because `widgetFamily` has no public setter and a view that read
// it could not be rendered in a test. None sets a `widgetURL`: a tap on a tile
// without one opens the app, which is all these states ask for.

/// No snapshot, a stale one, or the module turned off: the Memry mark and one
/// line of copy.
struct WidgetMessageView: View {
    let family: WidgetFamily
    let message: WidgetMessage

    var body: some View {
        content
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(message.text)
            .containerBackground(for: .widget) { background }
    }

    @ViewBuilder private var content: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                mark(height: 18)
            }
        case .accessoryRectangular:
            HStack(spacing: Tokens.Space.small) {
                mark(height: 16)
                line.frame(maxWidth: .infinity, alignment: .leading)
            }
        case .accessoryInline:
            Text(message.text)
        default:
            VStack(alignment: .leading, spacing: Tokens.Space.small) {
                mark(height: 22)
                Spacer(minLength: 0)
                line
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }

    private var line: some View {
        Text(message.text)
            .font(Tokens.Typography.label.font)
            .foregroundStyle(Tokens.Text.primary.color)
            .lineLimit(3)
            .minimumScaleFactor(0.8)
    }

    private func mark(height: CGFloat) -> some View {
        MemryMark()
            .fill(Tokens.Tint.base.color)
            .frame(width: height * MemryMark.aspectRatio, height: height)
            .widgetAccentable()
    }

    @ViewBuilder private var background: some View {
        if WidgetFamilies.isAccessory(family) {
            Color.clear
        } else {
            Tokens.Canvas.background.color
        }
    }
}

/// The top line of a data widget: the module's symbol, a title and an
/// optional count at the trailing edge.
struct WidgetHeader: View {
    let module: WidgetModule
    var title: String?
    var count: Int?
    /// The symbol's colour, such as a project's; the tint by default.
    var tint: Color?
    /// The title is vault text (a project's name): redacted where titles are.
    var isContent = false

    var body: some View {
        HStack(spacing: Tokens.Space.tight) {
            Image(systemName: module.symbol)
                .foregroundStyle(tint ?? Tokens.Text.tint.color)
                .widgetAccentable()
                .accessibilityHidden(true)
            Text(title ?? module.title)
                .foregroundStyle(Tokens.Text.primary.color)
                .lineLimit(1)
                .privacySensitive(isContent)
            Spacer(minLength: Tokens.Space.tight)
            if let count {
                Text(count, format: .number)
                    .foregroundStyle(Tokens.Text.secondary.color)
                    .monospacedDigit()
            }
        }
        .font(Tokens.Typography.label.font)
        .accessibilityElement(children: .combine)
    }
}

enum WidgetFamilies {
    static func isAccessory(_ family: WidgetFamily) -> Bool {
        [.accessoryCircular, .accessoryRectangular, .accessoryInline].contains(family)
    }
}
