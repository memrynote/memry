import AppIntents
import Foundation
import Testing

@testable import Memry

// #4937. The five controls. iOS stores each placed control's kind, its
// intent's type and parameter names and the `QuickAction` raw value, so these
// tests pin them as literals.

@MainActor
@Suite("Quick action controls", .serialized)
struct QuickActionControlTests {
    @Test("persisted names never change")
    func persistedNames() {
        #expect(ControlKind.allCases.map(\.rawValue) == [
            "memry.control.new-task",
            "memry.control.new-note",
            "memry.control.capture",
            "memry.control.journal-today",
            "memry.control.search"
        ])
        #expect(String(describing: OpenQuickActionIntent.self) == "OpenQuickActionIntent")
        let children = Array(Mirror(reflecting: OpenQuickActionIntent(action: .search)).children)
        #expect(children.compactMap(\.label) == ["_action"])
        #expect(children.first?.value is IntentParameter<String?>)
    }

    @Test("each control's intent opens the URL its quick action defined")
    func controlURLs() {
        let expected: [ControlKind: (action: QuickAction, url: String)] = [
            .newTask: (.newTask, "memry://new/task"),
            .newNote: (.newNote, "memry://new/note"),
            .capture: (.capture, "memry://capture"),
            .journalToday: (.journalToday, "memry://journal/today"),
            .search: (.search, "memry://search")
        ]
        #expect(Set(expected.keys) == Set(ControlKind.allCases))
        for kind in ControlKind.allCases {
            let intent = OpenQuickActionIntent(action: kind.action)
            #expect(intent.action == expected[kind]?.action.rawValue)
            #expect(intent.quickAction.link.url.absoluteString == expected[kind]?.url)
        }
    }

    @Test("perform() hands the action's link to the app's link path once")
    func performRequestsLinkOnce() async throws {
        let original = OpenQuickActionIntent.openURL
        defer { OpenQuickActionIntent.openURL = original }
        for kind in ControlKind.allCases {
            var opened: [URL] = []
            OpenQuickActionIntent.openURL = { opened.append($0) }
            _ = try await OpenQuickActionIntent(action: kind.action).perform()
            #expect(opened == [kind.action.link.url])
        }
    }

    @Test("the app routes a control's intent through the same function as onOpenURL")
    func appWiresIntentToLinkPath() async throws {
        defer { _ = AppLinks.shared.take() }
        _ = AppLinks.shared.take()
        _ = try await OpenQuickActionIntent(action: .journalToday).perform()
        #expect(AppLinks.shared.take() == AppLink(destination: .journalToday))
        #expect(AppLinks.shared.take() == nil)
    }

    @Test("a stored value no case matches opens Quick Capture")
    func unknownValue() {
        var intent = OpenQuickActionIntent()
        #expect(intent.quickAction == .capture)
        intent.action = "retired"
        #expect(intent.quickAction == .capture)
    }
}
