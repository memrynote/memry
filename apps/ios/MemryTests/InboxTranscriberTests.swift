import Foundation
import os
import Synchronization
import Testing

@testable import Memry

private final class FakeTask: InboxRecognitionTask, Sendable {
    let cancels = Atomic<Int>(0)
    func cancel() { cancels.add(1, ordering: .relaxed) }
}

private final class LogSink: Sendable {
    private let lines = OSAllocatedUnfairLock(initialState: [String]())

    var log: Log {
        Log(capturing: { _, line in
            self.lines.withLock { $0.append(line) }
        })
    }

    var recorded: [String] {
        lines.withLock { $0 }
    }
}

@Suite("Inbox transcriber")
struct InboxTranscriberTests {
    private static let spanishAndEnglish: Set<Locale> = Set(
        ["es-419", "es-CL", "es-CO", "es-ES", "es-MX", "es-US", "en-US", "en-GB"].map(Locale.init(identifier:))
    )

    @Test("a recognizer that never calls back times out and cancels its task")
    func silentRecognizerTimesOut() async {
        let task = FakeTask()
        let result = await InboxTranscriber.recognize(timeout: .milliseconds(50)) { _ in task }
        #expect(result == .timedOut)
        #expect(task.cancels.load(ordering: .relaxed) == 1)
    }

    @Test("the first result wins; later callbacks and the timeout are ignored")
    func firstResultWins() async {
        let task = FakeTask()
        let result = await InboxTranscriber.recognize(timeout: .milliseconds(50)) { finish in
            finish(.text("[agent] first"))
            finish(.text("[agent] second"))
            finish(.empty)
            return task
        }
        #expect(result == .text("[agent] first"))
        try? await Task.sleep(for: .milliseconds(100))
        #expect(task.cancels.load(ordering: .relaxed) == 1)
    }

    @Test("a result delivered later on another queue resumes the caller")
    func asyncResult() async {
        let task = FakeTask()
        let result = await InboxTranscriber.recognize(timeout: .seconds(3600)) { finish in
            let recognizer = Thread { finish(.text("[agent] late")) }
            recognizer.qualityOfService = .userInitiated
            recognizer.start()
            return task
        }
        #expect(result == .text("[agent] late"))
    }

    @Test("cancelling the caller resumes it as cancelled")
    func cancellation() async {
        let task = FakeTask()
        let waiting = Task { await InboxTranscriber.recognize(timeout: .seconds(30)) { _ in task } }
        try? await Task.sleep(for: .milliseconds(50))
        waiting.cancel()
        #expect(await waiting.value == .cancelled)
        #expect(task.cancels.load(ordering: .relaxed) == 1)
    }

    @Test("falls back to another on-device variant of the same language when primary lacks on-device support")
    func fallsBackAcrossSpanishVariants() {
        let resolution: SpeechResolution<String> = InboxTranscriber.resolveRecognizer(
            current: Locale(identifier: "es_AR"),
            preferredLanguages: ["es"],
            supportedLocales: Self.spanishAndEnglish
        ) { locale in
            let id = locale.identifier.replacingOccurrences(of: "_", with: "-")
            let resolved: Locale = switch id {
            case "es-AR": Locale(identifier: "es-419")
            case "es": Locale(identifier: "es-ES")
            default: locale
            }
            let resolvedID = resolved.identifier.replacingOccurrences(of: "_", with: "-")
            return (recognizer: resolvedID, locale: resolved, supportsOnDevice: resolvedID == "es-MX")
        }
        #expect(resolution == .fallback("es-MX", locale: Locale(identifier: "es-MX"), checkedCount: 5))
    }

    @Test("prefers a same-language preferredLanguage variant before alphabetical fallback")
    func prefersUserPreferredRegionalVariant() {
        let resolution: SpeechResolution<String> = InboxTranscriber.resolveRecognizer(
            current: Locale(identifier: "es_US"),
            preferredLanguages: ["en-US", "es-MX"],
            supportedLocales: Self.spanishAndEnglish
        ) { locale in
            let id = locale.identifier.replacingOccurrences(of: "_", with: "-")
            let onDevice = id == "es-MX" || id == "es-ES"
            return (recognizer: id, locale: locale, supportsOnDevice: onDevice)
        }
        #expect(resolution == .fallback("es-MX", locale: Locale(identifier: "es-MX"), checkedCount: 2))
    }

    @Test("never crosses to another language even when that language supports on-device recognition")
    func neverCrossesLanguageBoundary() {
        let resolution: SpeechResolution<String> = InboxTranscriber.resolveRecognizer(
            current: Locale(identifier: "es_AR"),
            preferredLanguages: ["en-US", "es"],
            supportedLocales: Self.spanishAndEnglish
        ) { locale in
            let id = locale.identifier.replacingOccurrences(of: "_", with: "-")
            let resolved: Locale = switch id {
            case "es-AR": Locale(identifier: "es-419")
            case "es": Locale(identifier: "es-ES")
            default: locale
            }
            let resolvedID = resolved.identifier.replacingOccurrences(of: "_", with: "-")
            return (recognizer: resolvedID, locale: resolved, supportsOnDevice: resolvedID.hasPrefix("en"))
        }
        #expect(resolution == .onDeviceUnavailable(checkedCount: 6))
    }

    @Test("uses primary recognizer directly when current locale supports on-device recognition")
    func usesPrimaryWhenOnDeviceAvailable() {
        var probed: [String] = []
        let resolution: SpeechResolution<String> = InboxTranscriber.resolveRecognizer(
            current: Locale(identifier: "tr_TR"),
            preferredLanguages: ["tr"],
            supportedLocales: Set(["tr-TR", "en-US"].map(Locale.init(identifier:)))
        ) { locale in
            let id = locale.identifier.replacingOccurrences(of: "_", with: "-")
            probed.append(id)
            return (recognizer: id, locale: locale, supportsOnDevice: true)
        }
        #expect(resolution == .primary("tr-TR", locale: Locale(identifier: "tr_TR")))
        #expect(probed == ["tr-TR"])
    }

    @Test("prefers matching script when falling back across Chinese variants")
    func prefersMatchingChineseScript() {
        let chinese: Set<Locale> = Set(["zh-CN", "zh-HK", "zh-TW"].map(Locale.init(identifier:)))
        let resolution: SpeechResolution<String> = InboxTranscriber.resolveRecognizer(
            current: Locale(identifier: "zh-Hant-US"),
            preferredLanguages: [],
            supportedLocales: chinese
        ) { locale in
            let id = locale.identifier.replacingOccurrences(of: "_", with: "-")
            if id == "zh-Hant-US" { return nil }
            return (recognizer: id, locale: locale, supportsOnDevice: id == "zh-CN" || id == "zh-TW")
        }
        #expect(resolution == .fallback("zh-TW", locale: Locale(identifier: "zh-TW"), checkedCount: 2))
    }

    @Test("reports unsupportedLanguage when Apple Speech has no recognizer for the language")
    func reportsUnsupportedLanguage() {
        let resolution: SpeechResolution<String> = InboxTranscriber.resolveRecognizer(
            current: Locale(identifier: "fil_PH"),
            preferredLanguages: ["fil"],
            supportedLocales: Self.spanishAndEnglish
        ) { _ in nil }
        #expect(resolution == .unsupportedLanguage)
    }

    @Test("recognition outcomes map to store failures and emit privacy-safe diagnostic logs")
    func recognitionOutcomesLogDiagnostics() {
        let sink = LogSink()
        let es = Locale(identifier: "es_ES")
        #expect(InboxTranscriber.outcome(for: .text("hola"), locale: es, log: sink.log) == .transcribed("hola"))
        #expect(InboxTranscriber.outcome(for: .empty, locale: es, log: sink.log) == .failed(.recognitionFailed))
        #expect(InboxTranscriber.outcome(for: .error(1110), locale: es, log: sink.log) == .failed(.recognitionFailed))
        #expect(InboxTranscriber.outcome(for: .timedOut, locale: es, log: sink.log) == .failed(.recognitionFailed))
        #expect(InboxTranscriber.outcome(for: .cancelled, locale: es, log: sink.log) == .failed(.recognitionFailed))

        #expect(sink.recorded == [
            "voice transcription returned empty text [code=inbox.voice.emptyResult code=lang.es]",
            "voice transcription recognition failed [code=inbox.voice.recognitionError code=lang.es status=1110]",
            "voice transcription timed out [code=inbox.voice.timedOut code=lang.es]",
            "voice transcription cancelled [code=inbox.voice.cancelled code=lang.es]"
        ])
    }
}
