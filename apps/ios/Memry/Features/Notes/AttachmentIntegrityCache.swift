import Darwin
import Foundation
import MemryCore
import os

// Attachment path resolution and integrity cache, split from
// `NoteAttachmentViews.swift`. Caches parsed manifest sizes and positively
// verified intact local paths so SwiftUI attachment views never run synchronous
// `FileManager` / `lstat` or `JSONSerialization` inside `body` on `@MainActor`.

/// Where the core writes attachment bytes.
///
/// The row stores a path **relative** to the vault's `images/` directory,
/// because an iOS sandbox container moves between launches and an absolute
/// path stored today is a dangling path tomorrow. The absolute form is
/// rebuilt here, every time, from the container as it is now.
enum AttachmentPaths {
    /// Set by every vault open, from whichever thread runs it. Locked because
    /// two opens racing on a bare `URL?` release the old value twice (#2677).
    static var imagesDirectory: URL? {
        get { images.withLock { $0 } }
        set { images.withLock { $0 = newValue } }
    }

    private static let images = OSAllocatedUnfairLock<URL?>(initialState: nil)

    static func url(for relativePath: String) -> URL {
        let base = imagesDirectory ?? URL.temporaryDirectory
        return base.appending(path: relativePath)
    }
}

extension CachedAttachment {
    /// `localPath` when all of the file is there: on disk at the manifest's
    /// plaintext `size`. A missing or torn file reads as not downloaded, so
    /// the page asks again and the core downloads it over (#5247).
    var intactPath: String? { intactPath(under: AttachmentPaths.url(for:)) }

    func intactPath(under url: (String) -> URL) -> String? {
        AttachmentIntegrityCache.shared.verifyIntactPath(for: self, under: url)
    }
}

extension NoteAttachmentBinding {
    /// Pure in-memory resolution for SwiftUI `body`: hits positive entries in
    /// ``AttachmentIntegrityCache`` without filesystem I/O, and returns the
    /// bound attachment when an async off-main-thread integrity check is needed.
    static func cachedOf(
        _ url: String?,
        _ resolve: ((String) -> BlockAttachment)?,
        cache: AttachmentIntegrityCache = .shared,
        baseDirectory: URL? = AttachmentPaths.imagesDirectory
    ) -> CachedResolution {
        guard let url, !url.isEmpty, let resolve else {
            return CachedResolution(binding: .waiting, pending: nil, bound: nil)
        }
        switch resolve(url) {
        case let .remote(address):
            return CachedResolution(binding: .remote(address), pending: nil, bound: nil)
        case let .bound(attachment):
            guard let localPath = attachment.localPath, !localPath.isEmpty else {
                return CachedResolution(binding: .waitingFor(attachment.attachmentId), pending: nil, bound: attachment)
            }
            if let path = cache.cachedIntactPath(for: attachment, baseDirectory: baseDirectory) {
                let resolvedURL = (baseDirectory ?? URL.temporaryDirectory).appending(path: path)
                return CachedResolution(
                    binding: .file(resolvedURL, attachment.filename ?? path, attachment.attachmentId),
                    pending: nil,
                    bound: attachment
                )
            }
            return CachedResolution(binding: .waitingFor(attachment.attachmentId), pending: attachment, bound: attachment)
        case .unknown:
            return CachedResolution(binding: .waiting, pending: nil, bound: nil)
        case .ambiguous:
            return CachedResolution(binding: .ambiguous, pending: nil, bound: nil)
        }
    }

    struct CachedResolution {
        let binding: NoteAttachmentBinding
        let pending: CachedAttachment?
        let bound: CachedAttachment?

        func binding(
            using verified: (key: NoteAttachmentIntegrityKey, intactPath: String?)?,
            pendingKey: NoteAttachmentIntegrityKey?
        ) -> NoteAttachmentBinding {
            guard let pending, let pendingKey, let verified, verified.key == pendingKey else {
                return binding
            }
            guard let intact = verified.intactPath else {
                return .waitingFor(pending.attachmentId)
            }
            return .file(AttachmentPaths.url(for: intact), pending.filename ?? intact, pending.attachmentId)
        }
    }
}

struct NoteAttachmentIntegrityKey: Equatable {
    let attachmentId: String
    let localPath: String
    let manifest: String?
    let basePath: String
    let recheckToken: Int

    static func make(for attachment: CachedAttachment, recheckToken: Int) -> Self? {
        guard let localPath = attachment.localPath, !localPath.isEmpty else { return nil }
        let base = (AttachmentPaths.imagesDirectory ?? URL.temporaryDirectory).path(percentEncoded: false)
        return Self(
            attachmentId: attachment.attachmentId,
            localPath: localPath,
            manifest: attachment.manifest,
            basePath: base,
            recheckToken: recheckToken
        )
    }
}

final class AttachmentIntegrityCache: @unchecked Sendable {
    static let shared = AttachmentIntegrityCache()

    private final class ManifestSizeBox: NSObject {
        let size: UInt64?
        init(_ size: UInt64?) { self.size = size }
    }

    private let manifestSizes = NSCache<NSString, ManifestSizeBox>()
    private let verifiedPaths = NSCache<NSString, NSString>()

    init(countLimit: Int = 512) {
        manifestSizes.countLimit = countLimit
        verifiedPaths.countLimit = countLimit
    }

    /// Pure in-memory lookup of a previously verified intact path. Returns
    /// `nil` on a cache miss without touching the filesystem.
    func cachedIntactPath(for attachment: CachedAttachment, baseDirectory: URL?) -> String? {
        guard let localPath = attachment.localPath, !localPath.isEmpty else { return nil }
        let key = cacheKey(baseDirectory: baseDirectory, localPath: localPath, manifest: attachment.manifest)
        return verifiedPaths.object(forKey: key) as String?
    }

    /// Verifies a single attachment against disk using POSIX `lstat()` and
    /// cached manifest size parsing. Always reflects current disk state and
    /// evicts any stale positive cache entry when the file is missing or torn.
    func verifyIntactPath(for attachment: CachedAttachment, under url: (String) -> URL) -> String? {
        guard let localPath = attachment.localPath, !localPath.isEmpty else { return nil }
        let fullPath = url(localPath).path(percentEncoded: false)
        let key = cacheKey(fullPath: fullPath, manifest: attachment.manifest)
        var st = stat()
        guard lstat(fullPath, &st) == 0,
              (st.st_mode & S_IFMT) == S_IFREG,
              st.st_size >= 0
        else {
            verifiedPaths.removeObject(forKey: key)
            return nil
        }
        let length = UInt64(st.st_size)
        guard let expectedSize = manifestSize(for: attachment.manifest) else {
            return localPath
        }
        guard length == expectedSize else {
            verifiedPaths.removeObject(forKey: key)
            return nil
        }
        return localPath
    }

    /// Verifies integrity off `@MainActor` and caches positive intact hits.
    /// Negative results are never cached so newly downloaded files transition
    /// without stale misses.
    func verifyAsync(for attachment: CachedAttachment, baseDirectory: URL?) async -> String? {
        guard !Task.isCancelled else { return nil }
        guard let localPath = attachment.localPath, !localPath.isEmpty else { return nil }
        let key = cacheKey(baseDirectory: baseDirectory, localPath: localPath, manifest: attachment.manifest)
        if let hit = verifiedPaths.object(forKey: key) as String? {
            return hit
        }
        let base = baseDirectory ?? URL.temporaryDirectory
        let task = Task.detached(priority: .userInitiated) { [self] () -> String? in
            guard !Task.isCancelled else { return nil }
            let intact = verifyIntactPath(for: attachment) { base.appending(path: $0) }
            guard !Task.isCancelled else { return nil }
            if let intact {
                verifiedPaths.setObject(intact as NSString, forKey: key)
            }
            return intact
        }
        return await withTaskCancellationHandler {
            await task.value
        } onCancel: {
            task.cancel()
        }
    }

    func invalidate(for attachment: CachedAttachment, baseDirectory: URL?) {
        guard let localPath = attachment.localPath, !localPath.isEmpty else { return }
        let key = cacheKey(baseDirectory: baseDirectory, localPath: localPath, manifest: attachment.manifest)
        verifiedPaths.removeObject(forKey: key)
    }

    func removeAll() {
        manifestSizes.removeAllObjects()
        verifiedPaths.removeAllObjects()
    }

    private func manifestSize(for manifest: String?) -> UInt64? {
        guard let manifest, !manifest.isEmpty else { return nil }
        let key = manifest as NSString
        if let cached = manifestSizes.object(forKey: key) {
            return cached.size
        }
        let parsed: UInt64?
        if let data = manifest.data(using: .utf8),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let size = (object["size"] as? NSNumber)?.uint64Value {
            parsed = size
        } else {
            parsed = nil
        }
        manifestSizes.setObject(ManifestSizeBox(parsed), forKey: key)
        return parsed
    }

    private func cacheKey(baseDirectory: URL?, localPath: String, manifest: String?) -> NSString {
        let fullPath = (baseDirectory ?? URL.temporaryDirectory)
            .appending(path: localPath)
            .path(percentEncoded: false)
        return cacheKey(fullPath: fullPath, manifest: manifest)
    }

    private func cacheKey(fullPath: String, manifest: String?) -> NSString {
        "\(fullPath)#\(manifest ?? "")" as NSString
    }
}
