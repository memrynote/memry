import Foundation
import MemryCore
import SwiftUI
import Testing
import UIKit

@testable import Memry

@Suite("LensReviewRender", .serialized)
@MainActor
struct LensReviewRenderTests {
    private struct RenderCase {
        let name: String
        let size: CGSize
        let horizontal: UserInterfaceSizeClass
        let vertical: UserInterfaceSizeClass
        let style: UIUserInterfaceStyle
        let dynamicType: DynamicTypeSize
        let layoutDirection: LayoutDirection
        let mode: LensOutputMode
        let emptyOCR: Bool
    }

    private static let renderCases: [RenderCase] = [
        RenderCase(
            name: "iphone-portrait-light", size: CGSize(width: 393, height: 852),
            horizontal: .compact, vertical: .regular, style: .light,
            dynamicType: .large, layoutDirection: .leftToRight, mode: .documentAndText, emptyOCR: false
        ),
        RenderCase(
            name: "iphone-portrait-dark", size: CGSize(width: 393, height: 852),
            horizontal: .compact, vertical: .regular, style: .dark,
            dynamicType: .large, layoutDirection: .leftToRight, mode: .documentAndText, emptyOCR: false
        ),
        RenderCase(
            name: "iphone-portrait-ax5", size: CGSize(width: 393, height: 852),
            horizontal: .compact, vertical: .regular, style: .light,
            dynamicType: .accessibility5, layoutDirection: .leftToRight, mode: .ocrText, emptyOCR: false
        ),
        RenderCase(
            name: "iphone-portrait-rtl", size: CGSize(width: 393, height: 852),
            horizontal: .compact, vertical: .regular, style: .light,
            dynamicType: .large, layoutDirection: .rightToLeft, mode: .documentAndText, emptyOCR: false
        ),
        RenderCase(
            name: "iphone-empty-ocr-notice", size: CGSize(width: 393, height: 852),
            horizontal: .compact, vertical: .regular, style: .light,
            dynamicType: .large, layoutDirection: .leftToRight, mode: .ocrText, emptyOCR: true
        ),
        RenderCase(
            name: "ipad-13-portrait", size: CGSize(width: 1024, height: 1366),
            horizontal: .regular, vertical: .regular, style: .light,
            dynamicType: .large, layoutDirection: .leftToRight, mode: .documentAndText, emptyOCR: false
        ),
        RenderCase(
            name: "ipad-13-landscape", size: CGSize(width: 1366, height: 1024),
            horizontal: .regular, vertical: .regular, style: .light,
            dynamicType: .large, layoutDirection: .leftToRight, mode: .documentAndText, emptyOCR: false
        ),
        RenderCase(
            name: "ipad-13-half-width", size: CGSize(width: 512, height: 1024),
            horizontal: .compact, vertical: .regular, style: .light,
            dynamicType: .large, layoutDirection: .leftToRight, mode: .documentAndText, emptyOCR: false
        ),
        RenderCase(
            name: "ipad-mini-portrait", size: CGSize(width: 744, height: 1133),
            horizontal: .regular, vertical: .regular, style: .light,
            dynamicType: .large, layoutDirection: .leftToRight, mode: .documentAndText, emptyOCR: false
        )
    ]

    @Test("LensReviewView and LensFlowSheet render cleanly across iPhone, iPad, Dark, AX5, and RTL")
    func renderMatrixAcrossDevicesAndAppearances() async throws {
        let snapshotDir = ProcessInfo.processInfo.environment["MEMRY_LENS_SNAPSHOT_DIR"]
        if let snapshotDir {
            try FileManager.default.createDirectory(atPath: snapshotDir, withIntermediateDirectories: true)
        }

        for item in Self.renderCases {
            let model = await makePopulatedModel(mode: item.mode, emptyOCR: item.emptyOCR)
            let review = LensReviewView(
                model: model,
                folders: sampleFolders,
                notes: sampleNotes,
                isDocumentScannerSupported: true,
                isCameraAvailable: true,
                onAddPages: { _ in },
                onSaved: { _ in },
                onCancel: {},
                today: "2099-06-15",
                defaultFolder: "Finance",
                isFeatureOn: { _ in true }
            )
            .environment(\.horizontalSizeClass, item.horizontal)
            .environment(\.verticalSizeClass, item.vertical)
            .environment(\.dynamicTypeSize, item.dynamicType)
            .environment(\.layoutDirection, item.layoutDirection)
            .environment(\.colorScheme, item.style == .dark ? .dark : .light)

            let image = renderView(
                review,
                size: item.size,
                style: item.style,
                rtl: item.layoutDirection == .rightToLeft
            )
            #expect(image.size == item.size)
            if let snapshotDir {
                try savePNG(image, to: "\(snapshotDir)/\(item.name).png")
            }
        }

        try verifyChooserAndPermissionScreens(snapshotDir: snapshotDir)
    }

    private func verifyChooserAndPermissionScreens(snapshotDir: String?) throws {
        let chooser = LensSourceChooserView(
            isDocumentScannerSupported: false,
            isCameraAvailable: false,
            onSelect: { _ in },
            onCancel: {}
        )
        let chooserImage = renderView(chooser, size: CGSize(width: 393, height: 852), style: .light)
        #expect(chooserImage.size == CGSize(width: 393, height: 852))
        if let snapshotDir {
            try savePNG(chooserImage, to: "\(snapshotDir)/iphone-source-chooser.png")
        }

        for block in [LensPermissionBlock.denied, .restricted] {
            let notice = LensCameraPermissionView(
                block: block,
                onOpenSettings: {},
                onChoosePhotos: {},
                onCancel: {}
            )
            let img = renderView(notice, size: CGSize(width: 393, height: 852), style: .light)
            #expect(img.size == CGSize(width: 393, height: 852))
            if let snapshotDir {
                let suffix = block == .denied ? "denied" : "restricted"
                try savePNG(img, to: "\(snapshotDir)/iphone-permission-\(suffix).png")
            }
        }
    }

    private func makePopulatedModel(mode: LensOutputMode, emptyOCR: Bool) async -> LensViewModel {
        let pages: [LensOCRPage] = emptyOCR
            ? [LensOCRPage(pageIndex: 0, lines: [], fullText: "")]
            : [
                LensOCRPage(
                    pageIndex: 0,
                    lines: [
                        ocrLine("Q3 Architecture Review"),
                        ocrLine("All scan payloads remain end-to-end encrypted on device.")
                    ],
                    fullText: "Q3 Architecture Review\nAll scan payloads remain end-to-end encrypted on device."
                ),
                LensOCRPage(
                    pageIndex: 1,
                    lines: [ocrLine("Action items for next sprint")],
                    fullText: "Action items for next sprint"
                )
            ]
        let model = makeModel(
            source: .documentScan,
            destination: .newNote(title: "", folderPath: "Finance"),
            harness: LensHarness(),
            ocr: StubLensOCR(pagesByBatch: [pages])
        )
        let docPages = emptyOCR
            ? [makeDocumentPageImage(heading: "Blank Scan", accent: .systemGray4)]
            : [
                makeDocumentPageImage(heading: "Q3 Architecture Review", accent: .systemOrange),
                makeDocumentPageImage(heading: "Sprint Action Items", accent: .systemBlue)
            ]
        model.appendPages(docPages, from: .documentScan)
        await waitUntil { if case .ready = model.ocrState { true } else { false } }
        model.outputMode = mode
        return model
    }

    private var sampleFolders: [FolderSummary] {
        [
            FolderSummary(path: "Finance", parentPath: nil, name: "Finance", icon: nil),
            FolderSummary(path: "Projects/Lens", parentPath: "Projects", name: "Lens", icon: nil)
        ]
    }

    private var sampleNotes: [NoteSummary] {
        [
            NoteSummary(
                id: "note-1", title: "Quarterly Planning", folderPath: "Projects/Lens",
                emoji: nil, createdAt: nil, modifiedAt: nil, aliases: []
            )
        ]
    }

    private func makeDocumentPageImage(heading: String, accent: UIColor) -> UIImage {
        let size = CGSize(width: 480, height: 640)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            accent.setFill()
            ctx.fill(CGRect(x: 36, y: 40, width: 408, height: 10))
            let attrs: [NSAttributedString.Key: Any] = [
                .font: UIFont.systemFont(ofSize: 28, weight: .semibold),
                .foregroundColor: UIColor(white: 0.15, alpha: 1)
            ]
            (heading as NSString).draw(in: CGRect(x: 36, y: 72, width: 408, height: 80), withAttributes: attrs)
            UIColor(white: 0.85, alpha: 1).setFill()
            for row in 0..<8 {
                let width: CGFloat = row == 7 ? 240 : 408
                ctx.fill(CGRect(x: 36, y: 170 + CGFloat(row) * 44, width: width, height: 16))
            }
        }
    }

    private func renderView(
        _ view: some View,
        size: CGSize,
        style: UIUserInterfaceStyle,
        rtl: Bool = false
    ) -> UIImage {
        let host = UIHostingController(rootView: view)
        host.overrideUserInterfaceStyle = style
        host.view.semanticContentAttribute = rtl ? .forceRightToLeft : .forceLeftToRight

        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
            ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first

        let window: UIWindow
        if let scene {
            window = UIWindow(windowScene: scene)
        } else {
            window = UIWindow(frame: CGRect(origin: .zero, size: size))
        }
        window.frame = CGRect(origin: .zero, size: size)
        window.bounds = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = style
        window.semanticContentAttribute = rtl ? .forceRightToLeft : .forceLeftToRight
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = CGRect(origin: .zero, size: size)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            if !host.view.drawHierarchy(in: CGRect(origin: .zero, size: size), afterScreenUpdates: true) {
                host.view.layer.render(in: ctx.cgContext)
            }
        }
        window.isHidden = true
        window.rootViewController = nil
        return image
    }

    private func savePNG(_ image: UIImage, to path: String) throws {
        guard let data = image.pngData() else { return }
        try data.write(to: URL(fileURLWithPath: path))
    }
}
