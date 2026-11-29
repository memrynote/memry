import Foundation
import MemryCore

// The vault's background reader of text inside PDF and image attachments
// (#5980), so search finds a word in a scan or a photo, offline.
//
// **One per vault, beside `VaultSearchIndex`.** The vault scope builds both
// over one `Search` handle and asks this one to run after every finished
// reindex, after an attachment lands on disk, on return to the foreground and
// when the device cools. It debounces, runs one pass at a time at `.utility`,
// and stops on vault switch, sign-out and backgrounding. In the background
// it stays stopped until the app is active again, whatever schedules it. Every page is in
// `index.db` once read, so a stopped pass loses nothing: the next one resumes.
//
// **Freshness stays `VaultSearchIndex`'s.** A pass refreshes one owner's FTS
// row and tells the index owner (`textLanded`), which moves `completed` so an
// open search re-reads, without a reindex. The scope schedules this indexer on
// `reindexed`, which a flush does not move, so a pass never schedules itself.

@MainActor
final class AttachmentOCRIndexer {
    /// An attachment was downloaded or uploaded, so its bytes are on disk.
    nonisolated static let attachmentLanded = Notification.Name("memry.attachmentText.attachmentLanded")

    /// Times new attachment text became searchable. For tests.
    private(set) var flushes = 0

    private let pass: AttachmentOCRPass
    private let debounce: Duration
    private let textLanded: @MainActor () -> Void
    private var scheduled: Task<Void, Never>?
    private var running: Task<Void, Never>?
    /// The cancelled pass. The next one waits for it, so two passes never
    /// write the same job.
    private var retired: Task<Void, Never>?
    /// A request arrived during a pass that may have walked past it.
    private var again = false
    /// Which `running` a finishing pass belongs to, so a pass cancelled and
    /// replaced does not clear its successor.
    private var generation = 0
    /// The app is in the background: no pass starts.
    private var suspended = false

    init(
        pass: AttachmentOCRPass, debounce: Duration = .milliseconds(500),
        textLanded: @escaping @MainActor () -> Void
    ) {
        self.pass = pass
        self.debounce = debounce
        self.textLanded = textLanded
    }

    /// The production indexer: on-device Vision at `.utility`, retried under
    /// each new app build.
    convenience init(store: any AttachmentOCRStoring, textLanded: @escaping @MainActor () -> Void) {
        let bundle = Bundle.main
        let appVersion = TelemetryContext.appVersion(
            marketing: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
            build: bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        )
        let recognizer = VisionLensOCR(priority: .utility)
        let pass = AttachmentOCRPass(store: store, recognizer: recognizer, appVersion: appVersion)
        self.init(pass: pass, textLanded: textLanded)
    }

    /// Attachments may need reading: run a pass soon.
    func schedule() {
        guard !suspended else { return }
        scheduled?.cancel()
        scheduled = Task { [weak self, debounce] in
            try? await Task.sleep(for: debounce)
            guard !Task.isCancelled else { return }
            self?.start()
        }
    }

    /// Stops the pass at its next page. What it read stays read.
    func cancel() {
        scheduled?.cancel()
        scheduled = nil
        running?.cancel()
        if let running { retired = running }
        running = nil
        again = false
    }

    /// The app went to the background: stop the pass, and start none until
    /// `resume()`.
    func suspend() {
        suspended = true
        cancel()
    }

    /// The app is active again: run a pass soon.
    func resume() {
        suspended = false
        schedule()
    }

    /// Waits for the scheduled pass and the one in flight. For tests.
    func settle() async {
        await scheduled?.value
        await retired?.value
        while let running {
            await running.value
            if self.running == running { break }
        }
    }

    private func start() {
        guard !suspended else { return }
        if running != nil {
            again = true
            return
        }
        generation += 1
        let token = generation
        let previous = retired
        let pass = pass
        running = Task.detached(priority: .utility) { [weak self] in
            await previous?.value
            var more = true
            while more, !Task.isCancelled {
                await pass.run { [weak self] in await self?.flushed() }
                more = await self?.next(token) ?? false
            }
        }
    }

    /// In one main-actor turn, so a request arriving now either joins this
    /// pass or starts a new one, never neither.
    private func next(_ token: Int) -> Bool {
        guard token == generation else { return false }
        if again {
            again = false
            return true
        }
        running = nil
        return false
    }

    private func flushed() {
        flushes += 1
        textLanded()
    }
}
