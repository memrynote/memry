import Foundation
import MemryCore

// The advanced filter's strings and labels, from desktop's `tasks.json`
// (`filters.advanced.*`) and `rule-labels.ts`.

extension TasksCopy {
    static let rulesEntry = String(localized: "Advanced filter")
    static let rulesEntryHint = String(localized: "Rules with and, or, not")
    static let rulesTitle = String(localized: "Advanced filter")
    static let rulesMatch = String(localized: "Match", comment: "Advanced filter: leads 'Match [all] of these'")
    static let rulesOfThese = String(localized: "of these", comment: "Advanced filter: ends 'Match [all] of these'")
    static let rulesAddRule = String(localized: "Add rule")
    static let rulesAddGroup = String(localized: "Add group")
    static let rulesClear = String(localized: "Clear rules")
    static let rulesRemoveRule = String(localized: "Remove rule")
    static let rulesRemoveGroup = String(localized: "Remove group")
    static let rulesUnknown = String(localized: "Rule from a newer version")
    static let rulesEmpty = String(localized: "No rules yet. Add one to start filtering.")
    static let rulesPick = String(localized: "Pick…")
    static let rulesTitlePlaceholder = String(localized: "Text in the title")
    static let filterLocation = String(localized: "Location")
    static let filterSearchLocations = String(localized: "Search folders and notes")
    static let filterNoLocations = String(localized: "No folders or notes hold tasks yet")

    static func rulesMatchCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 task matches") : String(localized: "\(count) tasks match")
    }

    static func rulesSkipped(_ count: Int) -> String {
        count == 1 ? String(localized: "1 rule skipped") : String(localized: "\(count) rules skipped")
    }

    static func rulesCount(_ count: Int) -> String {
        count == 1 ? String(localized: "1 rule") : String(localized: "\(count) rules")
    }

    static func ruleMatchLabel(_ match: String) -> String {
        switch match {
        case "all": String(localized: "all", comment: "Advanced filter: match all of these rules")
        case "any": String(localized: "any", comment: "Advanced filter: match any of these rules")
        case "none": String(localized: "none", comment: "Advanced filter: match none of these rules")
        default: match
        }
    }

    static func ruleFieldLabel(_ field: String) -> String {
        switch field {
        case "title": String(localized: "Title")
        case "status": String(localized: "Status")
        case "priority": String(localized: "Priority")
        case "due": String(localized: "Due date")
        case "project": String(localized: "Project")
        case "location": String(localized: "Location")
        case "tags": String(localized: "Tags")
        case "repeat": String(localized: "Repeats")
        case "hasTime": String(localized: "Has time")
        default: field
        }
    }

    static func ruleOpLabel(field: String, op: String) -> String {
        if field == "tags" {
            switch op {
            case "any": return String(localized: "has any of")
            case "all": return String(localized: "has all of")
            case "none": return String(localized: "has none of")
            default: break
            }
        }
        switch op {
        case "contains": return String(localized: "contains")
        case "notContains": return String(localized: "does not contain")
        case "any": return String(localized: "is any of")
        case "none": return String(localized: "is none of")
        case "all": return String(localized: "has all of")
        case "empty": return String(localized: "is empty")
        case "notEmpty": return String(localized: "is not empty")
        case "is": return String(localized: "is")
        case "isNot": return String(localized: "is not")
        default: return op
        }
    }

    static func ruleValueLabel(field: String, value: String, projects: [ProjectItem]) -> String {
        switch field {
        case "priority": return TaskFilterOptions.priorityLabel(value)
        case "status": return projects.flatMap(\.statuses).first { $0.id == value }?.name ?? value
        case "project": return projects.first { $0.id == value }?.name ?? value
        case "tags": return "#\(value)"
        case "due": return value == "custom" ? filterCustomRange : dueFilterLabel(value)
        case "repeat": return repeatFilterLabel(value)
        case "hasTime": return hasTimeFilterLabel(value)
        default: return value
        }
    }

    /// A rule's values as words, a custom due range as its two ends.
    static func ruleValues(_ rule: TaskFilterNode, projects: [ProjectItem]) -> [String] {
        switch rule.field {
        case "title":
            return rule.values.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        case "location":
            return rule.folderPaths.map { $0.split(separator: "/").last.map(String.init) ?? $0 } + rule.noteIds
        case "due":
            return rule.values.map { value in
                guard value == "custom" else { return dueFilterLabel(value) }
                let start = rule.dueStart.map(TaskFilterOptions.displayDate) ?? "…"
                let end = rule.dueEnd.map(TaskFilterOptions.displayDate) ?? "…"
                return String(localized: "\(start) – \(end)", comment: "A custom due date range")
            }
        default:
            return TaskFilterRuleVocabulary.isValueless(rule.op)
                ? []
                : rule.values.map { ruleValueLabel(field: rule.field, value: $0, projects: projects) }
        }
    }

    /// The rules as one sentence, as desktop's `summarizeExpression` reads
    /// them: "Priority Urgent or not ( Tags #work or Priority High )". Rules
    /// with no value are left out.
    static func rulesSummary(_ root: TaskFilterNode, projects: [ProjectItem]) -> String {
        summaryParts(root, projects: projects, top: true) ?? ""
    }

    private static func summaryParts(_ group: TaskFilterNode, projects: [ProjectItem], top: Bool) -> String? {
        let parts: [String] = group.rules.compactMap { node in
            if node.isGroup { return summaryParts(node, projects: projects, top: false) }
            guard node.isKnownRule else { return nil }
            let values = ruleValues(node, projects: projects)
            if values.isEmpty, !TaskFilterRuleVocabulary.isValueless(node.op) { return nil }
            let negative = TaskFilterRuleVocabulary.isNegative(node.op)
            let field = ruleFieldLabel(node.field)
            let tail = values.isEmpty ? ruleOpLabel(field: node.field, op: node.op) : values.joined(separator: ", ")
            let words = String(
                localized: "\(field) \(tail)",
                comment: "Filter summary: a rule's field, then its operator or values, e.g. 'Tags #work, #home'"
            )
            return negative ? String(localized: "not \(words)", comment: "Filter summary: negates a rule") : words
        }
        guard !parts.isEmpty else { return nil }
        let joined = parts.joined(
            separator: group.match == "all"
                ? String(localized: " and ", comment: "Filter summary: joins rules that all must match")
                : String(localized: " or ", comment: "Filter summary: joins rules where any may match")
        )
        if group.match == "none" {
            return String(localized: "not ( \(joined) )", comment: "Filter summary: a group where no rule may match")
        }
        return top || parts.count == 1 ? joined : "( \(joined) )"
    }
}
