import SwiftUI

extension View {
    /// Opens Quick Open when this scroll view is pulled down past its top and
    /// released. No spinner: the scroll view only bounces.
    func pullToQuickOpen() -> some View {
        modifier(PullToQuickOpen())
    }

    /// In a one-to-three-row strip, the rubber band can be shorter than
    /// the threshold. Measure the finger travel, but only from the top.
    func pullToQuickOpenOnStrip() -> some View {
        modifier(QuickOpenStripPull())
    }

    /// Fixed headers and empty pages have no page offset to observe.
    func pullToQuickOpenOnSurface() -> some View {
        modifier(QuickOpenSurfacePull())
    }
}

enum PullToQuickOpenMetrics {
    /// How far past the top a pull arms Quick Open.
    static let threshold = Tokens.Size.minimumHitArea * 2

    /// Whether `overscroll` points past the top arms Quick Open.
    static func arms(overscroll: CGFloat) -> Bool {
        overscroll >= threshold
    }
}

private struct PullToQuickOpen: ViewModifier {
    @Environment(\.openGlobalSearch) private var openGlobalSearch
    @State private var distance: CGFloat = 0
    @State private var startedAtTop = false
    @State private var dragging = false

    func body(content: Content) -> some View {
        content
            .scrollBounceBehavior(.always, axes: .vertical)
            .onScrollGeometryChange(for: CGFloat.self) { geometry in
                max(0, -(geometry.contentOffset.y + geometry.contentInsets.top))
            } action: { _, value in
                distance = value
            }
            .onScrollPhaseChange { old, phase, context in
                let offset = context.geometry.contentOffset.y + context.geometry.contentInsets.top
                if phase == .tracking || (phase == .interacting && old != .tracking) {
                    // Dragging back to the top isn't the same as starting there.
                    startedAtTop = offset <= 0.5
                }
                if dragging, phase == .decelerating || phase == .idle,
                   PullToQuickOpenMetrics.arms(overscroll: max(0, -offset)) {
                    openGlobalSearch?()
                }
                dragging = phase == .interacting && startedAtTop
            }
            .modifier(QuickOpenFeedback(distance: dragging ? distance : 0))
    }
}

private struct QuickOpenStripPull: ViewModifier {
    @State private var startedAtTop = false

    func body(content: Content) -> some View {
        content
            .scrollBounceBehavior(.always, axes: .vertical)
            .onScrollPhaseChange { old, phase, context in
                if phase == .tracking || (phase == .interacting && old != .tracking) {
                    startedAtTop = context.geometry.contentOffset.y + context.geometry.contentInsets.top <= 0.5
                }
            }
            .modifier(QuickOpenSurfacePull(enabled: startedAtTop))
    }
}

private struct QuickOpenSurfacePull: ViewModifier {
    var enabled = true
    @Environment(\.openGlobalSearch) private var openGlobalSearch
    @GestureState private var distance: CGFloat = 0

    private func pull(_ translation: CGSize) -> CGFloat {
        enabled && translation.height > abs(translation.width) ? translation.height : 0
    }

    func body(content: Content) -> some View {
        content
            .contentShape(Rectangle())
            .simultaneousGesture(
                DragGesture(minimumDistance: 24)
                    .updating($distance) { value, distance, _ in
                        distance = pull(value.translation)
                    }
                    .onEnded { value in
                        if PullToQuickOpenMetrics.arms(overscroll: pull(value.translation)) {
                            openGlobalSearch?()
                        }
                    }
            )
            .modifier(QuickOpenFeedback(distance: distance))
    }
}

private struct QuickOpenFeedback: ViewModifier {
    @Environment(\.openGlobalSearch) private var openGlobalSearch
    let distance: CGFloat
    private var armed: Bool { openGlobalSearch != nil && PullToQuickOpenMetrics.arms(overscroll: distance) }

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .top) {
                if armed {
                    VStack(spacing: Tokens.Space.small) {
                        Image(systemName: "magnifyingglass")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(width: 40, height: 40)
                            .background(.black.opacity(0.8), in: Circle())
                        Text("Release to search")
                            .font(.footnote)
                            .foregroundStyle(Tokens.Text.secondary.color)
                    }
                    .frame(height: distance)
                    .allowsHitTesting(false)
                }
            }
            .sensoryFeedback(.impact(weight: .medium), trigger: armed) { _, isArmed in isArmed }
    }
}
