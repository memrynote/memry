import AppIntents
import SwiftUI
import WidgetKit

// #4937. The five controls. Each opens the app through
// `OpenQuickActionIntent`, which `MemryWidgetsShared` compiles into the app
// and this extension, as a control's open intent must be.

struct MemryControls: WidgetBundle {
    var body: some Widget {
        NewTaskControl()
        NewNoteControl()
        CaptureControl()
        JournalTodayControl()
        SearchControl()
    }
}

struct NewTaskControl: ControlWidget {
    var body: some ControlWidgetConfiguration { quickActionControl(.newTask) }
}

struct NewNoteControl: ControlWidget {
    var body: some ControlWidgetConfiguration { quickActionControl(.newNote) }
}

struct CaptureControl: ControlWidget {
    var body: some ControlWidgetConfiguration { quickActionControl(.capture) }
}

struct JournalTodayControl: ControlWidget {
    var body: some ControlWidgetConfiguration { quickActionControl(.journalToday) }
}

struct SearchControl: ControlWidget {
    var body: some ControlWidgetConfiguration { quickActionControl(.search) }
}

@MainActor
private func quickActionControl(_ kind: ControlKind) -> some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: kind.rawValue) {
        ControlWidgetButton(action: OpenQuickActionIntent(action: kind.action)) {
            Label(kind.action.title, systemImage: kind.action.symbol)
        }
    }
    .displayName(LocalizedStringResource(stringLiteral: kind.action.title))
    .description(LocalizedStringResource(stringLiteral: kind.description))
}
