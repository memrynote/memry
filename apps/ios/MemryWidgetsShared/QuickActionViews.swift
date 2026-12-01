import SwiftUI
import WidgetKit

// #4920. Each view takes its family as a parameter: `widgetFamily` has no
// public setter, so a view that read it could not be rendered in a test.

/// Home Screen: one row of four titled tiles (medium), or a 2 by 2 grid of
/// symbols (small). Each tile is its own `Link`. An action whose module is
/// off draws dimmed and still opens the app, which says the page is off.
struct QuickActionsView: View {
    let family: WidgetFamily
    let actions: [QuickAction]
    var features = WidgetMeta.Features.allOn

    @Environment(\.widgetRenderingMode) private var renderingMode

    var body: some View {
        content
            .dynamicTypeSize(...QuickActionSymbol.largestTextSize)
            .containerBackground(for: .widget) { Tokens.Canvas.background.color }
    }

    @ViewBuilder private var content: some View {
        if family == .systemSmall {
            Grid(horizontalSpacing: Tokens.Space.small, verticalSpacing: Tokens.Space.small) {
                GridRow { tile(at: 0); tile(at: 1) }
                GridRow { tile(at: 2); tile(at: 3) }
            }
        } else {
            HStack(spacing: Tokens.Space.small) {
                ForEach(actions.indices, id: \.self) { tile(at: $0) }
            }
        }
    }

    @ViewBuilder private func tile(at index: Int) -> some View {
        if actions.indices.contains(index) {
            let action = actions[index]
            let isOff = action.isOff(in: features)
            Link(destination: action.link.url) {
                VStack(spacing: Tokens.Space.tight) {
                    QuickActionSymbol(action: action)
                    if family != .systemSmall {
                        Text(action.title)
                            .font(Tokens.Typography.caption.font)
                            .foregroundStyle(Tokens.Text.primary.color)
                            .multilineTextAlignment(.center)
                            .lineLimit(2)
                            .minimumScaleFactor(0.8)
                    }
                }
                .padding(Tokens.Space.tight)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(tileFill, in: RoundedRectangle(cornerRadius: Tokens.Radius.card, style: .continuous))
                .opacity(isOff ? QuickActionSymbol.offOpacity : 1)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(action.title)
            .accessibilityValue(isOff ? action.module.map(WidgetCopy.moduleOff) ?? "" : "")
            .accessibilityAddTraits(.isLink)
        }
    }

    /// Tinted and clear Home Screens remove colour, so the tile falls back to a
    /// translucent fill that the system tints with the rest of the widget.
    private var tileFill: AnyShapeStyle {
        renderingMode == .fullColor ? AnyShapeStyle(Tokens.Canvas.surface.color) : AnyShapeStyle(.fill.tertiary)
    }
}

/// Lock Screen: the action's symbol over the system's circular background.
struct QuickActionCircularView: View {
    let action: QuickAction
    var features = WidgetMeta.Features.allOn

    var body: some View {
        let isOff = action.isOff(in: features)
        ZStack {
            AccessoryWidgetBackground()
            QuickActionSymbol(action: action)
                .opacity(isOff ? QuickActionSymbol.offOpacity : 1)
        }
        .dynamicTypeSize(...QuickActionSymbol.largestTextSize)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(action.title)
        .accessibilityValue(isOff ? action.module.map(WidgetCopy.moduleOff) ?? "" : "")
        .widgetURL(action.link.url)
        .containerBackground(for: .widget) { Color.clear }
    }
}

private struct QuickActionSymbol: View {
    /// Past this size a medium tile's title truncates to its first letters and
    /// the symbols outgrow the small tiles and the Lock Screen circle.
    static let largestTextSize = DynamicTypeSize.xxxLarge
    /// An action whose module is off.
    static let offOpacity = 0.4

    let action: QuickAction

    var body: some View {
        Image(systemName: action.symbol)
            .font(Tokens.Typography.sectionTitle.font)
            .foregroundStyle(Tokens.Text.tint.color)
            .widgetAccentable()
            .accessibilityHidden(true)
    }
}
