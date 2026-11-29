import SwiftUI

/// Date defaults and quick-pick options for moving a block to another journal day.
enum MoveToJournalDefaults {
    struct QuickPick: Identifiable, Equatable {
        let id: String
        let title: String
        let date: String
        let symbol: String
    }

    /// Initial calendar selection: the day after `currentJournalDate` when
    /// moving from a journal day, otherwise `today`.
    static func initialDate(currentJournalDate: String?, today: String) -> String {
        if let currentJournalDate, JournalDates.date(currentJournalDate) != nil {
            return JournalDates.adding(1, to: currentJournalDate)
        }
        return today
    }

    /// One-tap shortcuts shown above the calendar, omitting the day the item
    /// already lives on.
    static func quickPicks(currentJournalDate: String?, today: String) -> [QuickPick] {
        let tomorrow = JournalDates.adding(1, to: today)
        let nextWeek = JournalDates.adding(7, to: today)
        let candidates = [
            QuickPick(id: "today", title: JournalCopy.today, date: today, symbol: "sun.max"),
            QuickPick(id: "tomorrow", title: JournalCopy.tomorrow, date: tomorrow, symbol: "sunrise"),
            QuickPick(id: "nextWeek", title: JournalCopy.moveToJournalNextWeek, date: nextWeek, symbol: "calendar")
        ]
        return candidates.filter { $0.date != currentJournalDate }
    }
}

/// Calendar sheet for moving a checklist item or block to another day's journal.
struct MoveToJournalSheet: View {
    let currentJournalDate: String?
    let today: String
    let onPick: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var draft: String

    init(currentJournalDate: String?, today: String, onPick: @escaping (String) -> Void) {
        self.currentJournalDate = currentJournalDate
        self.today = today
        self.onPick = onPick
        _draft = State(initialValue: MoveToJournalDefaults.initialDate(
            currentJournalDate: currentJournalDate,
            today: today
        ))
    }

    private var isSameDay: Bool {
        currentJournalDate != nil && draft == currentJournalDate
    }

    private var quickPicks: [MoveToJournalDefaults.QuickPick] {
        MoveToJournalDefaults.quickPicks(currentJournalDate: currentJournalDate, today: today)
    }

    var body: some View {
        NavigationStack {
            Form {
                if !quickPicks.isEmpty {
                    Section {
                        ForEach(quickPicks) { pick in
                            Button {
                                onPick(pick.date)
                                dismiss()
                            } label: {
                                HStack(spacing: Tokens.Space.small) {
                                    Image(systemName: pick.symbol)
                                        .foregroundStyle(Tokens.Text.tint.color)
                                        .frame(width: Tokens.Space.inset)
                                        .accessibilityHidden(true)
                                    Text(pick.title)
                                        .foregroundStyle(Tokens.Text.primary.color)
                                    Spacer()
                                    Text(JournalCopy.shortDayLabel(pick.date))
                                        .font(Tokens.Typography.caption.font)
                                        .foregroundStyle(Tokens.Text.secondary.color)
                                }
                                .frame(minHeight: Tokens.Size.minimumHitArea)
                                .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("checklist.moveToJournal.quick.\(pick.id)")
                        }
                    }
                }
                Section {
                    DatePicker(
                        JournalCopy.goToDatePicker,
                        selection: Binding(
                            get: { JournalDates.date(draft) ?? Date() },
                            set: { draft = JournalDates.key($0) }
                        ),
                        displayedComponents: .date
                    )
                    .datePickerStyle(.graphical)
                    .labelsHidden()
                    .tint(Tokens.Text.tint.color)
                    .environment(\.calendar, JournalDates.calendar)
                    .accessibilityIdentifier("checklist.moveToJournal.calendar")
                } footer: {
                    if isSameDay {
                        Text(JournalCopy.moveToJournalAlreadyHere)
                    }
                }
            }
            .navigationTitle(JournalCopy.moveToJournalTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                        .accessibilityLabel(JournalCopy.goToDateCancel)
                        .accessibilityIdentifier("checklist.moveToJournal.cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    SheetConfirmButton(label: JournalCopy.moveToJournalConfirm) {
                        onPick(draft)
                        dismiss()
                    }
                    .disabled(isSameDay)
                    .accessibilityIdentifier("checklist.moveToJournal.confirm")
                }
            }
        }
    }
}
