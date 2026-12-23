import SwiftUI

// Calm persistent reminder strip rendered at the top of `VaultListView` when a
// paid account has deferred recovery key setup or needs unlock. Uses `Tokens`
// only, logical layout, Dynamic Type reflow, and 44pt touch targets.

struct EncryptionGateNotice: View {
    let state: EncryptionGateState
    let action: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if let copy = state.pendingAction {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Tokens.Space.small))
                : AnyLayout(HStackLayout(alignment: .center, spacing: Tokens.Space.medium))
            VStack(spacing: 0) {
                layout {
                    HStack(alignment: .top, spacing: Tokens.Space.small) {
                        Image(systemName: copy.symbol)
                            .font(Tokens.Typography.label.font)
                            .foregroundStyle(Tokens.Text.tint.color)
                            .accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                            Text(copy.statusTitle)
                                .font(Tokens.Typography.label.font)
                                .foregroundStyle(Tokens.Text.primary.color)
                            Text(copy.detail)
                                .font(Tokens.Typography.caption.font)
                                .foregroundStyle(Tokens.Text.secondary.color)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .accessibilityElement(children: .combine)

                    Button(action: action) {
                        Text(copy.actionTitle)
                            .font(Tokens.Typography.label.font)
                            .foregroundStyle(Tokens.Text.primary.color)
                            .padding(.horizontal, Tokens.Space.medium)
                            .frame(minHeight: Tokens.Size.minimumHitArea)
                            .background(Tokens.Canvas.background.color, in: .rect(cornerRadius: Tokens.Radius.control))
                            .overlay(
                                RoundedRectangle(cornerRadius: Tokens.Radius.control)
                                    .stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
                            )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("encryptionGate.banner.action")
                }
                .padding(.horizontal, Tokens.Space.inset)
                .padding(.vertical, Tokens.Space.small)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Tokens.Canvas.surface.color)

                Divider().overlay(Tokens.Line.border.color)
            }
            .accessibilityIdentifier("encryptionGate.banner")
        }
    }
}
