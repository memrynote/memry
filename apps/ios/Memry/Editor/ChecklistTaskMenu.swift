//
//  ChecklistTaskMenu.swift
//  TP054. A checklist item's task actions: convert it into a task, and
//  nest it (Tab) or lift it (Shift-Tab).
//
//  Desktop converts a checklist item from its context menu
//  (`ContentArea.tsx`, `handleEditorContextMenu` -> `convertCheckboxToTask`)
//  and makes it a subtask when it is nested directly under a task line
//  (`analyzeTaskIntents`). Both rules are the core's
//  (`Tasks.convertChecklistItem`); the phone has no Tab key, so the nesting
//  is offered here as Indent / Outdent beside the conversion.
//

import SwiftUI

/// Adds the checklist and task actions to one checklist item, when the screen can write.
struct ChecklistTaskMenu: ViewModifier {
    /// The item's block id; `nil` draws the item without actions.
    let blockId: String?
    var isCanceled = false
    var session: EditorSession?

    @Environment(\.noteTasks) private var actions

    private func requestConversion(_ blockId: String) {
        if let session, session.convertChecklist != nil {
            session.convertToTask(blockId)
        } else if let convert = actions?.convert {
            Task { await convert(blockId) }
        }
    }

    func body(content: Content) -> some View {
        let canConvert = !isCanceled && actions?.convert != nil
        let canCancel = session != nil
        let canMoveJournal = blockId.flatMap { id in session?.canMoveBlockToJournal(id) } ?? false
        let hasNest = actions?.indent != nil || actions?.outdent != nil
        if let blockId, canConvert || canCancel || canMoveJournal || hasNest {
            content
                .contextMenu {
                    if canConvert {
                        Button {
                            requestConversion(blockId)
                        } label: {
                            Label(TasksCopy.convertToTask, systemImage: "checkmark.circle.badge.plus")
                        }
                        .accessibilityIdentifier("tasks.noteChecklist.convert")
                    }
                    if let session {
                        Button {
                            session.toggleChecklistCanceled(blockId)
                        } label: {
                            Label(
                                isCanceled ? TasksCopy.restoreChecklistItem : TasksCopy.cancelChecklistItem,
                                systemImage: isCanceled ? "arrow.uturn.backward.circle" : "xmark.circle"
                            )
                        }
                        .accessibilityIdentifier("tasks.noteChecklist.cancel")
                        if canMoveJournal {
                            Button {
                                session.requestMoveToJournal(blockId)
                            } label: {
                                Label(TasksCopy.moveToJournalDay, systemImage: "calendar")
                            }
                            .accessibilityIdentifier("tasks.noteChecklist.moveToJournal")
                        }
                    }
                    if let indent = actions?.indent {
                        Button {
                            indent(blockId)
                        } label: {
                            Label(TasksCopy.indentLine, systemImage: "increase.indent")
                        }
                    }
                    if let outdent = actions?.outdent {
                        Button {
                            outdent(blockId)
                        } label: {
                            Label(TasksCopy.outdentLine, systemImage: "decrease.indent")
                        }
                    }
                }
                .accessibilityActions {
                    if canConvert {
                        Button(TasksCopy.convertToTask) { requestConversion(blockId) }
                    }
                    if let session {
                        Button(isCanceled ? TasksCopy.restoreChecklistItem : TasksCopy.cancelChecklistItem) {
                            session.toggleChecklistCanceled(blockId)
                        }
                        if canMoveJournal {
                            Button(TasksCopy.moveToJournalDay) { session.requestMoveToJournal(blockId) }
                        }
                    }
                    if let indent = actions?.indent {
                        Button(TasksCopy.indentLine) { indent(blockId) }
                    }
                    if let outdent = actions?.outdent {
                        Button(TasksCopy.outdentLine) { outdent(blockId) }
                    }
                }
                .disabled(actions?.isBusy(blockId) ?? false)
                .accessibilityIdentifier("tasks.noteChecklist.item")
        } else {
            content
        }
    }
}
