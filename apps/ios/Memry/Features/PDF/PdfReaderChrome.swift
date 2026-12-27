import SwiftUI

// Reader chrome pills split from `PdfReaderView.swift` to keep every file
// under the 400-line ceiling:
// - `PdfPageStepperPill` (iPad top bar, Paper F1/F2)
// - `PdfCompactBottomPill` (iPhone floating bottom bar, Paper F3b)

struct PdfPageStepperPill: View {
    let currentPage: Int
    let totalPages: Int
    let onStep: (Int) -> Void

    var body: some View {
        HStack(spacing: Tokens.Space.small) {
            Button { onStep(-1) } label: {
                Image(systemName: "chevron.left")
                    .frame(width: 28, height: 32)
            }
            .buttonStyle(.plain)
            .disabled(currentPage <= 1)
            .accessibilityLabel(String(localized: "Previous page"))

            Text("\(currentPage) / \(totalPages)")
                .font(Tokens.Typography.technicalCaption.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .accessibilityIdentifier("pdf.reader.pageIndicator")

            Button { onStep(1) } label: {
                Image(systemName: "chevron.right")
                    .frame(width: 28, height: 32)
            }
            .buttonStyle(.plain)
            .disabled(currentPage >= totalPages)
            .accessibilityLabel(String(localized: "Next page"))
        }
        .padding(.horizontal, Tokens.Space.small)
        .background(Tokens.Canvas.background.color, in: Capsule())
        .overlay(Capsule().stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline))
    }
}

/// Paper F3b compact bottom pill: `< 8 / 24 > | Find | Night | Highlights`.
struct PdfCompactBottomPill: View {
    let currentPage: Int
    let totalPages: Int
    let highlightCount: Int
    let isNightReading: Bool
    let onStep: (Int) -> Void
    let onToggleFind: () -> Void
    let onToggleNight: () -> Void
    let onOpenHighlights: () -> Void

    var body: some View {
        HStack(spacing: Tokens.Space.small) {
            Button { onStep(-1) } label: {
                Image(systemName: "chevron.left")
                    .frame(width: 32, height: Tokens.Size.minimumHitArea)
            }
            .buttonStyle(.plain)
            .disabled(currentPage <= 1)
            .accessibilityLabel(String(localized: "Previous page"))

            Text("\(currentPage) / \(totalPages)")
                .font(Tokens.Typography.technicalCaption.font)
                .foregroundStyle(Tokens.Text.primary.color)
                .accessibilityIdentifier("pdf.reader.pageIndicator")

            Button { onStep(1) } label: {
                Image(systemName: "chevron.right")
                    .frame(width: 32, height: Tokens.Size.minimumHitArea)
            }
            .buttonStyle(.plain)
            .disabled(currentPage >= totalPages)
            .accessibilityLabel(String(localized: "Next page"))

            Divider().frame(height: 20).overlay(Tokens.Line.border.color)

            Button(action: onToggleFind) {
                Image(systemName: "magnifyingglass")
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Find in PDF"))

            Button(action: onToggleNight) {
                Image(systemName: isNightReading ? "sun.max" : "moon")
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(
                isNightReading
                    ? String(localized: "Switch to light reading mode")
                    : String(localized: "Switch to night reading mode")
            )
            .accessibilityIdentifier("pdf.reader.nightToggle")

            Button(action: onOpenHighlights) {
                HStack(spacing: 4) {
                    Image(systemName: "highlighter")
                    if highlightCount > 0 {
                        Text("\(highlightCount)")
                            .font(Tokens.Typography.caption.font)
                    }
                }
                .foregroundStyle(
                    highlightCount == 0 ? Tokens.Text.primary.color : Tokens.Text.tint.color
                )
                .frame(minWidth: Tokens.Size.minimumHitArea, minHeight: Tokens.Size.minimumHitArea)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(String(localized: "Highlights"))
            .accessibilityIdentifier("pdf.reader.highlightsToggle")
        }
        .foregroundStyle(Tokens.Text.primary.color)
        .padding(.horizontal, Tokens.Space.medium)
        .background(Tokens.Canvas.background.color, in: Capsule())
        .overlay(Capsule().stroke(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline))
        .shadow(color: Color.black.opacity(0.12), radius: 10, y: 4)
        .accessibilityIdentifier("pdf.reader.bottomPill")
    }
}
