import SwiftUI

/// Calm introduction shown before generating the 24-word recovery key.
struct SetupIntroScreen: View {
    let planName: String?
    let onCreate: () -> Void

    private var headline: String {
        if let planName, !planName.isEmpty {
            return "Your \(planName) plan is active"
        }
        return "Set up your recovery key"
    }

    private var summary: String {
        if planName != nil {
            return "Create your 24-word recovery key to turn on end-to-end encrypted sync."
        }
        return "Create a 24-word recovery key to protect your encrypted vault across devices."
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Tokens.Space.section) {
                Spacer(minLength: Tokens.Space.section)
                Image(systemName: "key.horizontal")
                    .font(Tokens.Typography.sectionTitle.font)
                    .foregroundStyle(Tokens.Text.primary.color)
                    .frame(width: Tokens.Size.actionHeight, height: Tokens.Size.actionHeight)
                    .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.card))
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: Tokens.Space.small) {
                    Text(headline)
                        .font(Tokens.Typography.screenTitle.font)
                        .foregroundStyle(Tokens.Text.primary.color)
                        .accessibilityAddTraits(.isHeader)
                    Text(summary)
                        .font(Tokens.Typography.body.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                    Text(
                        "Your notes are encrypted on this \(ThisDevice.noun) before they sync. "
                            + "Memry never sees your key or your notes, and cannot reset your "
                            + "recovery key if it is lost."
                    )
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)

                Button("Create recovery key", action: onCreate)
                    .memryPrimaryAction()
                    .accessibilityIdentifier("setup.intro.create")
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .measuredColumn(Tokens.Size.form)
            .padding(.horizontal, Tokens.Space.screenInline)
            .padding(.vertical, Tokens.Space.screenBlock)
        }
        .background(Tokens.Canvas.background.color)
    }
}
