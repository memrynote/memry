//
//  EditorToolbarColumn.swift
//  The keyboard toolbar keeps to the page's column. UIKit lays the keyboard
//  accessory across the whole window, and on an iPad the sidebar and the
//  notes list sit beside the page: the toolbar's strip ran over their rows
//  and took the taps meant for them.
//

import UIKit

/// The keyboard accessory: a window-wide strip holding the toolbar over the
/// page's column. A touch on the strip beside the toolbar falls through to
/// the sidebar or the list under it.
final class AccessoryStrip: UIView {
    private let toolbar: UIView
    // Left and right, not leading and trailing: `keep(to:)` places the
    // toolbar at physical screen x, which right-to-left does not mirror.
    private lazy var left = toolbar.leftAnchor.constraint(equalTo: leftAnchor)
    private lazy var right = rightAnchor.constraint(equalTo: toolbar.rightAnchor)

    init(toolbar: UIView) {
        self.toolbar = toolbar
        super.init(frame: .zero)
        backgroundColor = .clear
        translatesAutoresizingMaskIntoConstraints = false
        addSubview(toolbar)
        NSLayoutConstraint.activate([
            left, right,
            toolbar.topAnchor.constraint(equalTo: topAnchor),
            toolbar.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    /// The toolbar's height as last told to UIKit.
    private var told: CGFloat?

    /// The toolbar's own height: UIKit re-sizes an accessory only when the
    /// accessory itself says its size changed, and the page's keyboard inset
    /// follows. The toolbar's height moves with its safe area (the home
    /// indicator's strip while the keys are away), which it says only to
    /// itself, so the strip passes each change on as the toolbar did when it
    /// was the accessory. No width: UIKit lays the accessory across the
    /// window, and the toolbar's own width changes as it is laid out, each
    /// change one more pass of the keys for nothing (#7285).
    override var intrinsicContentSize: CGSize {
        let height = toolbar.intrinsicContentSize.height
        told = height
        return CGSize(width: UIView.noIntrinsicMetric, height: height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if let told, told != toolbar.intrinsicContentSize.height { invalidateIntrinsicContentSize() }
    }

    override func safeAreaInsetsDidChange() {
        super.safeAreaInsetsDidChange()
        invalidateIntrinsicContentSize()
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }

    /// Puts the toolbar over the part of `column`, a span of the screen's
    /// x, that the strip spans, or across the strip with none or no part.
    func keep(to column: ClosedRange<CGFloat>?) {
        guard let screen = window?.screen else { return }
        let strip = convert(bounds, to: screen.coordinateSpace)
        let span = strip.minX ... strip.maxX
        let shared = column.map { $0.clamped(to: span) }.flatMap { $0.upperBound > $0.lowerBound ? $0 : nil }
        let inset = shared.map { ($0.lowerBound - strip.minX, strip.maxX - $0.upperBound) } ?? (0, 0)
        guard left.constant != inset.0 || right.constant != inset.1 else { return }
        left.constant = inset.0
        right.constant = inset.1
    }
}

extension EditorSession {
    /// Moves the toolbar over the page holding the caret: as a block takes
    /// the caret, as the keys move, and as the focused block is laid out
    /// again, which a list shown or hidden beside the page does.
    func placeToolbar() {
        accessory.keep(to: pageColumn())
    }

    /// The page holding the caret, across the screen. `nil` with no caret,
    /// or no page around it. Inside its safe area: the page runs on under
    /// the sidebar and the list, which float over its edge.
    private func pageColumn() -> ClosedRange<CGFloat>? {
        guard let textView = field?.textView, textView.isFirstResponder, let screen = textView.window?.screen,
              let page = Self.page(holding: textView)
        else { return nil }
        let insets = page.safeAreaInsets
        let visible = page.bounds.inset(by: UIEdgeInsets(top: 0, left: insets.left, bottom: 0, right: insets.right))
        let frame = page.convert(visible, to: screen.coordinateSpace)
        return frame.minX ... frame.maxX
    }
}
