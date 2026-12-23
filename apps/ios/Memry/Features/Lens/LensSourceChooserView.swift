import SwiftUI

// Lens step 05 (#5978). Source chooser and camera-permission fallback views
// used by `LensFlowSheet` when launched with `.chooseSource`, on hardware
// without a camera (e.g. Simulator), after retaking all pages, or when camera
// permission is denied / restricted.

struct LensSourceChooserView: View {
    let isDocumentScannerSupported: Bool
    let isCameraAvailable: Bool
    let onSelect: (LensCaptureSource) -> Void
    let onCancel: () -> Void

    private struct SourceOption {
        let source: LensCaptureSource
        let title: String
        let detail: String
        let symbol: String
        let enabled: Bool
        let identifier: String
    }

    private var options: [SourceOption] {
        [
            SourceOption(
                source: .documentScan,
                title: String(localized: "Scan document"),
                detail: isDocumentScannerSupported
                    ? String(localized: "Multi-page document with automatic edges and searchable text.")
                    : String(localized: "Document scanning is not available on this \(ThisDevice.noun)."),
                symbol: "doc.viewfinder",
                enabled: isDocumentScannerSupported,
                identifier: "lens.source.documentScan"
            ),
            SourceOption(
                source: .cameraPhoto,
                title: String(localized: "Take photo"),
                detail: isCameraAvailable
                    ? String(localized: "Snap a whiteboard, receipt, or note with the camera.")
                    : String(localized: "A camera is not available on this \(ThisDevice.noun)."),
                symbol: "camera",
                enabled: isCameraAvailable,
                identifier: "lens.source.cameraPhoto"
            ),
            SourceOption(
                source: .photoLibrary,
                title: String(localized: "Choose from Photos"),
                detail: String(localized: "Import one or more photos for OCR, searchable PDF, or images."),
                symbol: "photo.on.rectangle",
                enabled: true,
                identifier: "lens.source.photoLibrary"
            )
        ]
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: Tokens.Space.section) {
                    VStack(alignment: .leading, spacing: Tokens.Space.small) {
                        Text("Capture or import")
                            .font(Tokens.Typography.sectionTitle.font)
                            .foregroundStyle(Tokens.Text.primary.color)
                            .accessibilityAddTraits(.isHeader)
                        Text(subtitle)
                            .font(Tokens.Typography.supporting.font)
                            .foregroundStyle(Tokens.Text.secondary.color)
                    }

                    VStack(spacing: Tokens.Space.medium) {
                        ForEach(options, id: \.source) { option in
                            sourceRow(option)
                        }
                    }
                }
                .padding(.horizontal, Tokens.Space.screenInline)
                .padding(.vertical, Tokens.Space.section)
                .measuredColumn(Tokens.Size.form)
            }
            .background(Tokens.Canvas.background.color)
            .navigationTitle("Lens")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(LensCopy.cancel, action: onCancel)
                }
            }
        }
    }

    private var subtitle: String {
        if !isDocumentScannerSupported && !isCameraAvailable {
            return String(localized: "Choose photos from your library to recognize text or build a searchable PDF.")
        }
        return String(localized: "Choose how you want to add pages. Everything stays on this \(ThisDevice.noun).")
    }

    private func sourceRow(_ option: SourceOption) -> some View {
        Button { onSelect(option.source) } label: {
            HStack(alignment: .center, spacing: Tokens.Space.medium) {
                Image(systemName: option.symbol)
                    .font(Tokens.Typography.heading.font)
                    .foregroundStyle(option.enabled ? Tokens.Text.primary.color : Tokens.Text.tertiary.color)
                    .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
                    .background(Tokens.Canvas.surfaceActive.color, in: .rect(cornerRadius: Tokens.Radius.control))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: Tokens.Space.tight) {
                    Text(option.title)
                        .font(Tokens.Typography.heading.font)
                        .foregroundStyle(option.enabled ? Tokens.Text.primary.color : Tokens.Text.secondary.color)
                    Text(option.detail)
                        .font(Tokens.Typography.supporting.font)
                        .foregroundStyle(Tokens.Text.secondary.color)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
                if option.enabled {
                    Image(systemName: "chevron.forward")
                        .font(Tokens.Typography.caption.font)
                        .foregroundStyle(Tokens.Text.tertiary.color)
                        .accessibilityHidden(true)
                }
            }
            .padding(Tokens.Space.inset)
            .frame(maxWidth: .infinity, minHeight: Tokens.Size.minimumHitArea, alignment: .leading)
            .background(Tokens.Canvas.surface.color, in: .rect(cornerRadius: Tokens.Radius.card))
            .overlay {
                RoundedRectangle(cornerRadius: Tokens.Radius.card)
                    .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!option.enabled)
        .accessibilityIdentifier(option.identifier)
    }
}

struct LensCameraPermissionView: View {
    let block: LensPermissionBlock
    let onOpenSettings: () -> Void
    let onChoosePhotos: () -> Void
    let onCancel: () -> Void

    var body: some View {
        NavigationStack {
            Group {
                switch block {
                case .denied:
                    NoticeScreen(
                        symbol: "camera",
                        title: String(localized: "Memry does not have camera access."),
                        detail: String(
                            localized: "Allow camera access in Settings to scan documents with this \(ThisDevice.noun)."
                        )
                    ) {
                        Button("Open Settings", action: onOpenSettings).memryPrimaryAction()
                        Button("Choose from Photos", action: onChoosePhotos).memrySecondaryAction()
                    }
                case .restricted:
                    NoticeScreen(
                        symbol: "hand.raised",
                        title: String(localized: "Camera access is restricted on this \(ThisDevice.noun)."),
                        detail: String(localized: """
                            A device profile or Screen Time rule controls camera access, \
                            so you cannot turn it on yourself.
                            """)
                    ) {
                        Button("Choose from Photos", action: onChoosePhotos).memryPrimaryAction()
                    }
                }
            }
            .navigationTitle("Lens")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(LensCopy.cancel, action: onCancel)
                }
            }
        }
    }
}
