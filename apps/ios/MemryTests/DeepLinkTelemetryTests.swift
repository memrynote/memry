import Foundation
import Testing

@testable import Memry

@Suite("DeepLinkTelemetry")
struct DeepLinkTelemetryTests {
    @Test func reports_only_the_host_and_never_ids_or_urls() throws {
        let expected: [(String, String)] = [
            ("memry://task/secret-task-id?vault=v1", "task"),
            ("memry://project/secret-project-id", "project"),
            ("memry://note/secret-note-id?label=Private#Heading", "note"),
            ("memry://notes", "notes"),
            ("memry://journal/2026-09-24", "journal"),
            ("memry://journal/today", "journal"),
            ("memry://inbox/secret-inbox-id", "inbox"),
            ("memry://inbox", "inbox"),
            ("memry://calendar?date=2026-09-24&event=secret-ev", "calendar"),
            ("memry://calendar/event/secret-ev?date=2026-09-24", "calendar"),
            ("memry://tasks?tab=today", "tasks"),
            ("memry://tasks?filter=secret-filter", "tasks"),
            ("memry://search", "search"),
            ("memry://capture?kind=inbox", "capture"),
            ("memry://new/task", "new"),
            ("memry://new/note", "new"),
            ("memry://open", "open"),
            ("memry://pair", "pair"),
            ("memry://oauth/callback", "oauth"),
            ("memry://billing/start", "billing_start"),
            ("memry://billing/complete", "billing_complete"),
            ("memry://bogus/secret", "unknown")
        ]

        for (raw, target) in expected {
            let url = try #require(URL(string: raw))
            #expect(DeepLinkTelemetry.target(url) == target, "mismatch for \(raw)")
        }
    }
}
