import Foundation
import MemryCore

// IB22 / D7. The app's half of the Share extension: captures what the
// extension left in the app group, through the composer's own path
// (`quick-capture`, desktop's value for its floating capture window), and
// keeps the digests the extension's duplicate notice reads current.

/// Runs known-link digest hashing and atomic disk writes off `@MainActor`,
/// serialized in generation order and skipping unchanged link URL sets.
actor KnownLinksPublisher {
    private var lastPublished: (root: URL, urls: Set<String>)?
    private var lastGeneration: UInt64 = 0
    private(set) var writeCount = 0

    func publish(items: [InboxItemRecord], root: URL, generation: UInt64) {
        guard generation >= lastGeneration else { return }
        lastGeneration = generation
        var urls = Set<String>()
        for item in items {
            if let url = item.sourceUrl { urls.insert(url) }
        }
        if let last = lastPublished, last.root == root, last.urls == urls,
           FileManager.default.fileExists(atPath: ShareQueue.knownLinksFile(root: root).path) {
            return
        }
        ShareQueue.publishKnownLinks(uniqueAddresses: urls, root: root)
        lastPublished = (root, urls)
        writeCount += 1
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
        knownLinksGeneration &+= 1
        let generation = knownLinksGeneration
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
