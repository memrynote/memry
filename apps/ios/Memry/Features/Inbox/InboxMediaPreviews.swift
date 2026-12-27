import AVKit
import Darwin
import SwiftUI

// Asynchronous media views for Inbox rows and details:
// - `InboxThumbnail`: resolves thumbnail/attachment files and downsamples off `@MainActor`.
// - `InboxPDFPreview`: renders PDF page 0 off `@MainActor` via `PDFThumbnailCache`.
// - `InboxVideoPlayer` + `InboxVideoPlayerController`: retains a single `AVPlayer` per URL
//   across re-renders and pauses/tears down on URL change and view disappearance.

/// Pure in-memory cache of resolved `InboxThumbnail` bitmaps so scrolling and
/// multi-select taps perform zero `FileManager`/`stat` syscalls on `@MainActor`.
final class InboxThumbnailMemoryCache: @unchecked Sendable {
    static let shared = InboxThumbnailMemoryCache()

    private let cache = NSCache<NSString, UIImage>()

    init(totalCostLimit: Int = 8 * 1024 * 1024) {
        cache.totalCostLimit = totalCostLimit
    }

    func image(for key: String) -> UIImage? {
        cache.object(forKey: key as NSString)
    }

    func store(_ image: UIImage, for key: String) {
        let cost = image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0
        cache.setObject(image, forKey: key as NSString, cost: cost)
    }

    func removeAll() {
        cache.removeAllObjects()
    }
}

/// A trailing thumbnail (Paper 01: 44pt, control radius, hairline), resolved
/// and downsampled off the main actor from the vault directory when this device
/// holds the file.
struct InboxThumbnail: View {
    let thumbnailPath: String?
    let attachmentPath: String?
    let vaultDirectory: URL?
    let downloadGeneration: Int

    @Environment(\.displayScale) private var displayScale
    @State private var loaded: (cacheKey: String, image: UIImage)?

    private var maxPixels: Int {
        ImageDownsampler.pixelSize(points: Tokens.Size.minimumHitArea, scale: displayScale)
    }

    private var taskKey: TaskKey {
        TaskKey(
            vaultPath: vaultDirectory?.path(percentEncoded: false),
            thumbnailPath: thumbnailPath,
            attachmentPath: attachmentPath,
            downloadGeneration: downloadGeneration,
            maxPixels: maxPixels
        )
    }

    private var image: UIImage? {
        let key = taskKey
        if let loaded, loaded.cacheKey == key.cacheKey {
            return loaded.image
        }
        guard key.hasCandidate else { return nil }
        return InboxThumbnailMemoryCache.shared.image(for: key.cacheKey)
    }

    var body: some View {
        let key = taskKey
        Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Tokens.Canvas.surfaceActive.color
            }
        }
        .frame(width: Tokens.Size.minimumHitArea, height: Tokens.Size.minimumHitArea)
        .clipShape(.rect(cornerRadius: Tokens.Radius.control))
        .overlay {
            RoundedRectangle(cornerRadius: Tokens.Radius.control)
                .strokeBorder(Tokens.Line.border.color, lineWidth: Tokens.Size.hairline / 2)
        }
        .task(id: key) {
            guard key.hasCandidate, let vaultDirectory else {
                loaded = nil
                return
            }
            if let hit = InboxThumbnailMemoryCache.shared.image(for: key.cacheKey) {
                if loaded?.cacheKey != key.cacheKey {
                    loaded = (key.cacheKey, hit)
                }
                return
            }
            let thumb = thumbnailPath
            let attachment = attachmentPath
            let resolved = await Task.detached(priority: .userInitiated) {
                Self.resolveFile(thumbnailPath: thumb, attachmentPath: attachment, vaultDirectory: vaultDirectory)
            }.value
            guard !Task.isCancelled, let resolved else { return }
            let decoded = await ImageThumbnailCache.shared.load(url: resolved, maxPixelSize: key.maxPixels)
            guard !Task.isCancelled, let decoded else { return }
            InboxThumbnailMemoryCache.shared.store(decoded, for: key.cacheKey)
            loaded = (key.cacheKey, decoded)
        }
        .accessibilityHidden(true)
    }

    /// Resolves `thumbnailPath` then `attachmentPath` off `@MainActor`.
    nonisolated static func resolveFile(
        thumbnailPath: String?,
        attachmentPath: String?,
        vaultDirectory: URL?
    ) -> URL? {
        guard let vaultDirectory else { return nil }
        if let thumbnailPath, !thumbnailPath.isEmpty {
            let candidate = vaultDirectory.appendingPathComponent(thumbnailPath)
            if access(candidate.path(percentEncoded: false), F_OK) == 0 {
                return candidate
            }
        }
        if let attachmentPath, !attachmentPath.isEmpty {
            let candidate = vaultDirectory.appendingPathComponent(attachmentPath)
            if access(candidate.path(percentEncoded: false), F_OK) == 0 {
                return candidate
            }
        }
        return nil
    }

    private struct TaskKey: Equatable {
        let vaultPath: String?
        let thumbnailPath: String?
        let attachmentPath: String?
        let downloadGeneration: Int
        let maxPixels: Int

        var hasCandidate: Bool {
            vaultPath != nil && (!(thumbnailPath?.isEmpty ?? true) || !(attachmentPath?.isEmpty ?? true))
        }

        var cacheKey: String {
            "\(vaultPath ?? "")#\(thumbnailPath ?? "")#\(attachmentPath ?? "")#\(maxPixels)"
        }
    }
}

/// Renders a local PDF's first page off `@MainActor` via ``PDFThumbnailCache``.
struct InboxPDFPreview<Fallback: View>: View {
    let file: URL
    var size: CGSize = CGSize(width: 600, height: 800)
    var cache: PDFThumbnailCache = .shared
    @ViewBuilder let fallback: () -> Fallback

    @State private var loaded: (url: URL, image: UIImage?)?

    private var currentImage: UIImage? {
        if let loaded, loaded.url == file { return loaded.image }
        return cache.cached(url: file, size: size)
    }

    private var didFail: Bool {
        if let loaded, loaded.url == file { return loaded.image == nil }
        return false
    }

    var body: some View {
        Group {
            if let image = currentImage {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .clipShape(.rect(cornerRadius: Tokens.Radius.card))
                    .accessibilityHidden(true)
            } else if didFail {
                fallback()
            } else {
                RoundedRectangle(cornerRadius: Tokens.Radius.card)
                    .fill(Tokens.Canvas.surface.color)
                    .frame(height: 240)
                    .overlay { ProgressView().accessibilityHidden(true) }
            }
        }
        .task(id: file) {
            let rendered = await cache.load(url: file, size: size)
            guard !Task.isCancelled else { return }
            loaded = (file, rendered)
        }
    }
}

/// Owns a single `AVPlayer` per URL so SwiftUI re-renders reuse the active
/// player while URL changes and exit stop playback cleanly.
@MainActor
final class InboxVideoPlayerController {
    private let makePlayer: (URL) -> AVPlayer
    private(set) var player: AVPlayer?
    private(set) var currentURL: URL?

    init(makePlayer: @escaping (URL) -> AVPlayer = { AVPlayer(url: $0) }) {
        self.makePlayer = makePlayer
    }

    @discardableResult
    func bind(url: URL) -> AVPlayer {
        if currentURL == url, let existing = player {
            return existing
        }
        teardown()
        let next = makePlayer(url)
        currentURL = url
        player = next
        return next
    }

    func pause() {
        player?.pause()
    }

    func teardown() {
        player?.pause()
        player?.replaceCurrentItem(with: nil)
        player = nil
        currentURL = nil
    }

    isolated deinit {
        player?.pause()
        player?.replaceCurrentItem(with: nil)
    }
}

/// Video player that keeps its `AVPlayer` in `@State` across re-renders and
/// pauses or tears down on URL change and view disappearance.
struct InboxVideoPlayer: View {
    let file: URL

    @State private var controller = InboxVideoPlayerController()
    @State private var activePlayer: AVPlayer?

    var body: some View {
        VideoPlayer(player: activePlayer)
            .frame(height: 240)
            .clipShape(.rect(cornerRadius: Tokens.Radius.card))
            .onAppear {
                activePlayer = controller.bind(url: file)
            }
            .onChange(of: file) { _, nextURL in
                activePlayer = controller.bind(url: nextURL)
            }
            .onDisappear {
                controller.pause()
            }
    }
}
