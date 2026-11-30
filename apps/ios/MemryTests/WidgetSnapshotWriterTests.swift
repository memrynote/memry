import Foundation
import MemryCore
import Synchronization
import Testing

@testable import Memry

// #4922. The writer through the real file store in a temporary directory, with
// an exporter that counts its builds and can be held part way.

private struct CountFile: WidgetSnapshotFile, Equatable {
    static let fileName = "count.json"
    static let supportedSchema = 1
    var schema = 1
    var vaultId: String
    var writtenAt: Date
    var count: Int
}

/// Builds `CountFile` with whatever `value` holds, counting builds. With a
/// gate it parks the core queue inside `build` until the test opens it.
private final class CountingExporter: WidgetSnapshotExporter, @unchecked Sendable {
    let kinds = ["memry.test"]
    let carriesContent = true
    let value = Mutex(1)
    let builds = Mutex(0)
    let entered = DispatchSemaphore(value: 0)
    let gate: DispatchSemaphore?

    init(gated: Bool = false) {
        gate = gated ? DispatchSemaphore(value: 0) : nil
    }

    func build(_ context: WidgetExportContext) throws -> CountFile {
        builds.withLock { $0 += 1 }
        entered.signal()
        gate?.wait()
        return CountFile(vaultId: "vault-1", writtenAt: context.now, count: value.withLock { $0 })
    }

    /// Waits off the main actor until a build has started.
    func waitForBuild() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.global().async {
                self.entered.wait()
                continuation.resume()
            }
        }
    }
}

@MainActor
private final class Reloads {
    var kinds: [String] = []
}

@MainActor
private func writer(
    _ exporter: CountingExporter,
    group: TemporaryGroup,
    reloads: Reloads = Reloads(),
    sleep: @escaping @Sendable (Duration) async throws -> Void = { _ in try Task.checkCancellation() }
) -> WidgetSnapshotWriter {
    WidgetSnapshotWriter(
        vault: Vault(noHandle: Vault.NoHandle()),
        secureStore: TaskTestKeychain(),
        exporters: [exporter],
        files: group.store,
        executor: CoreExecutor(label: "widget-writer-tests"),
        device: { WidgetDeviceSettings(features: .allOn, showContent: true) },
        reload: { reloads.kinds.append($0) },
        sleep: sleep
    )
}

@MainActor
@Suite("Widget snapshot writer")
struct WidgetSnapshotWriterTests {
    @Test("a write that changes a file reloads the kinds that read it; an unchanged one reloads nothing")
    func reloadsOnlyOnChange() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let reloads = Reloads()
        let writer = writer(exporter, group: group, reloads: reloads)

        await writer.write()
        #expect(group.store.read(CountFile.self).value?.count == 1)
        #expect(reloads.kinds == ["memry.test"])

        await writer.write()
        #expect(reloads.kinds == ["memry.test"])

        exporter.value.withLock { $0 = 2 }
        await writer.write()
        #expect(group.store.read(CountFile.self).value?.count == 2)
        #expect(reloads.kinds == ["memry.test", "memry.test"])
    }

    @Test("requests made before a run starts are one run")
    func requestsCollapse() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let writer = writer(exporter, group: group)

        writer.request()
        writer.request()
        await writer.request().value

        #expect(exporter.builds.withLock { $0 } == 1)
    }

    @Test("requests made while a run is out are one more run, with the newest values")
    func requestsDuringARunAreOneMore() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter(gated: true)
        let writer = writer(exporter, group: group)

        let run = writer.request()
        await exporter.waitForBuild()
        exporter.value.withLock { $0 = 7 }
        writer.request()
        writer.request()
        exporter.gate?.signal()
        exporter.gate?.signal()
        await run.value

        #expect(exporter.builds.withLock { $0 } == 2)
        #expect(group.store.read(CountFile.self).value?.count == 7)
    }

    @Test("a clear retires the writer, also part way through a run")
    func clearRetiresTheWriter() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter(gated: true)
        let writer = writer(exporter, group: group)

        let run = writer.request()
        await exporter.waitForBuild()
        try group.store.clear()
        exporter.gate?.signal()
        await run.value
        #expect(!FileManager.default.fileExists(atPath: group.folder.path), "a run from before the clear wrote")

        await writer.write()
        #expect(exporter.builds.withLock { $0 } == 1, "a retired writer ran its exporters")
        #expect(!FileManager.default.fileExists(atPath: group.folder.path))
    }

    @Test("the pre-write hook runs before each export")
    func prepareRunsFirst() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let writer = writer(exporter, group: group)
        writer.prepare = { exporter.value.withLock { $0 = 42 } }

        await writer.write()

        #expect(group.store.read(CountFile.self).value?.count == 42)
    }

    @Test("sync passes in a burst write once, after the debounce")
    func syncPassesDebounce() async throws {
        let group = try TemporaryGroup()
        let exporter = CountingExporter()
        let waits = Mutex<[Duration]>([])
        let writer = writer(exporter, group: group) { duration in
            waits.withLock { $0.append(duration) }
            try Task.checkCancellation()
        }

        let first = writer.syncPassFinished()
        let second = writer.syncPassFinished()
        await first.value
        await second.value

        #expect(exporter.builds.withLock { $0 } == 1)
        #expect(waits.withLock { $0 }.allSatisfy { $0 == WidgetSnapshotWriter.syncDebounce })
        #expect(WidgetSnapshotWriter.syncDebounce >= .seconds(5) && WidgetSnapshotWriter.syncDebounce <= .seconds(10))

        let dropped = writer.syncPassFinished()
        writer.cancelPending()
        await dropped.value
        #expect(exporter.builds.withLock { $0 } == 1)
    }
}
