import Foundation
import MemryCore

// IB22 / D7. The app's half of the Share extension: captures what the
// extension left in the app group, through the composer's own path
// (`quick-capture`, desktop's value for its floating capture window), and
// keeps the digests the extension's duplicate notice reads current.

/// Runs known-link digest hashing and atomic disk writes off `@MainActor`,
/// serialized per app-group root in generation order across vault switches and
/// skipping unchanged link URL sets only after a write actually succeeds.
actor KnownLinksPublisher {
    static let shared = KnownLinksPublisher()

    @MainActor private static var generationCounter: UInt64 = 0

    @MainActor
    static func nextGeneration() -> UInt64 {
        generationCounter &+= 1
        return generationCounter
    }

    private var lastPublished: [URL: Set<String>] = [:]
    private var lastGeneration: [URL: UInt64] = [:]
    private(set) var writeCount = 0

    func publish(items: [InboxItemRecord], root: URL, generation: UInt64) {
        let key = root.standardizedFileURL
        let currentGen = lastGeneration[key] ?? 0
        guard generation >= currentGen else { return }
        lastGeneration[key] = generation
        var urls = Set<String>()
        for item in items {
            if let url = item.sourceUrl { urls.insert(url) }
        }
        if let last = lastPublished[key], last == urls,
           FileManager.default.fileExists(atPath: ShareQueue.knownLinksFile(root: key).path) {
            return
        }
        if ShareQueue.publishKnownLinks(uniqueAddresses: urls, root: key) {
            lastPublished[key] = urls
            writeCount += 1
        }
    }
}

extension InboxStore {
    /// Captures every waiting drop into this vault, oldest first. A drop is
    /// removed once the capture ran, whatever it answered: a duplicate or a
    /// refused file would answer the same way on every retry.
    func ingestShared() async {
        guard let root = shareRoot else { return }
        let pending = await Task.detached(priority: .utility) {
            ShareQueue.pending(root: root)
        }.value
        guard !pending.isEmpty else { return }
        var saved = 0
        var duplicates = 0
        for (drop, payload) in pending {
            switch await capture(drop, payload: payload) {
            case .captured: saved += 1
            case .duplicate: duplicates += 1
            case .failed: Log.core.error("a shared capture could not be saved")
            }
            ShareQueue.remove(drop.id, root: root)
        }
        if saved > 0 {
            showToast(InboxCopy.savedFromShare(saved))
        } else if duplicates > 0 {
            showToast(InboxCopy.sharedAlreadyCaptured)
        }
    }

    /// The live link captures' digests, for the extension's duplicate notice.
    /// Executes off `@MainActor` via `knownLinksPublisher` so large link lists
    /// never hitch the main thread.
    func publishKnownLinks() async {
        guard let root = shareRoot else { return }
        let generation = KnownLinksPublisher.nextGeneration()
        let snapshot = items
        await knownLinksPublisher.publish(items: snapshot, root: root, generation: generation)
    }

    private func capture(_ drop: ShareDrop, payload: URL?) async -> InboxCaptureResult {
        switch drop.kind {
        case .link, .text:
            return await capture(drop.text ?? "", force: drop.force, source: "quick-capture")
        case .file:
            guard let payload, let data = try? Data(contentsOf: payload) else { return .failed }
            return await captureFile(
                data: data,
                filename: drop.filename ?? "Shared file",
                mimeType: drop.mimeType ?? "application/octet-stream",
                source: "quick-capture"
            )
        }
    }
}
