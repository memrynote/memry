package com.memrynote.app.features.tasks.filters

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import com.memrynote.app.R
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.TaskFilterNode
import com.memrynote.app.features.tasks.store.TaskFilterSpec
import com.memrynote.app.features.tasks.store.TasksData
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.editFilters
import kotlinx.serialization.json.JsonPrimitive

private typealias Change = (TaskFilterNode) -> TaskFilterNode?

@Composable
internal fun RuleBuilder(store: TasksStore, data: TasksData, filters: TaskFilterSpec) {
    val labels = filterLabels(data)
    val root = filters.expression?.let(::TaskFilterNode) ?: TaskFilterNode.group()
    val matched = data.result?.filteredCount?.toInt() ?: 0
    val skipped = root.leafCount - (data.result?.ruleCount?.toInt() ?: 0)
    var location by rememberSaveable { mutableStateOf<List<Int>?>(null) }
    fun edit(path: List<Int>, change: Change) {
        store.launchAction {
            editFilters { spec ->
                val tree = spec.expression?.let(::TaskFilterNode) ?: TaskFilterNode.group()
                val next = tree.updating(path, change)
                spec.copy(expression = next?.takeIf { it.rules.isNotEmpty() }?.json)
            }
        }
    }
    val path = location
    if (path != null) {
        val node = path.fold<Int, TaskFilterNode?>(root) { group, index -> group?.rules?.getOrNull(index) }
        TextButton(onClick = { location = null }) { Text(stringResource(R.string.tasks_detail_done)) }
        if (node != null) {
            Locations(store, node.strings("folderPaths"), node.strings("noteIds")) { folders, notes ->
                edit(path) { it.withValues("folderPaths", folders).withValues("noteIds", notes) }
            }
        }
    } else {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Text(pluralStringResource(R.plurals.tasks_filter_matches, matched, matched))
            if (skipped > 0) Text(pluralStringResource(R.plurals.tasks_filter_skipped, skipped, skipped))
            Group(root, labels, emptyList(), store.today(), { location = it }, ::edit)
            if (root.rules.isNotEmpty()) {
                TextButton(onClick = { edit(emptyList()) { null } }) {
                    Text(stringResource(R.string.tasks_filter_clear_rules))
                }
            }
        }
    }
}

@Suppress("LongParameterList")
@Composable
private fun Group(
    group: TaskFilterNode,
    labels: FilterLabels,
    path: List<Int>,
    today: String,
    location: (List<Int>) -> Unit,
    edit: (List<Int>, Change) -> Unit
) {
    Choice(stringResource(R.string.tasks_filter_match), labels.matches, listOf(group.match)) { match ->
        edit(path) { it.with("match", JsonPrimitive(match.first())) }
    }
    group.rules.forEachIndexed { index, node ->
        val child = path + index
        Card(Modifier.fillMaxWidth().padding(vertical = Tokens.Space.small)) {
            Column(Modifier.padding(Tokens.Space.small)) {
                when {
                    node.isGroup && path.isEmpty() -> Group(node, labels, child, today, location, edit)

                    node.isGroup -> Text(labels.summary(node))

                    node.op !in TaskFilterNode.operators[node.field].orEmpty() ->
                        Text(stringResource(R.string.tasks_filter_unknown))

                    else -> Rule(node, labels, today, { location(child) }) { edit(child, it) }
                }
                TextButton(onClick = { edit(child) { null } }) {
                    Text(stringResource(R.string.tasks_filter_remove))
                }
            }
        }
    }
    TextButton(onClick = { edit(path) { it.append(TaskFilterNode.rule("priority")) } }) {
        Text(stringResource(R.string.tasks_filter_add_rule))
    }
    if (path.isEmpty()) {
        TextButton(onClick = {
            edit(path) { it.append(TaskFilterNode.group("any").append(TaskFilterNode.rule("priority"))) }
        }) { Text(stringResource(R.string.tasks_filter_add_group)) }
    }
}

@Composable
private fun Rule(
    node: TaskFilterNode,
    labels: FilterLabels,
    today: String,
    location: () -> Unit,
    edit: (Change) -> Unit
) {
    val field = node.field
    val values = node.strings("values")
    Choice("", labels.fields - "completion", listOf(field)) { pick ->
        if (field != pick.first()) edit { TaskFilterNode.rule(pick.first()) }
    }
    val operators = labels.operators.filterKeys { it in TaskFilterNode.operators.getValue(field) }
    Choice("", operators, listOf(node.op)) { pick -> edit { it.with("op", JsonPrimitive(pick.first())) } }
    when {
        node.op == "empty" || node.op == "notEmpty" -> Unit

        field == "title" -> OutlinedTextField(
            value = values.firstOrNull().orEmpty(),
            onValueChange = { text -> edit { it.withValues("values", listOf(text)) } },
            label = { Text(labels.fields.getValue(field)) }
        )

        field == "location" -> TextButton(onClick = location) {
            Text(labels.summary(node).ifBlank { labels.fields.getValue(field) })
        }

        else -> {
            Choice(
                "",
                labels.choices.getValue(field) - "any" - "all",
                values,
                multiple = field != "repeat" && field != "hasTime",
                tags = field == "tags"
            ) { pick -> edit { it.withValues("values", pick) } }
            if (field == "due" && "custom" in values) RuleRange(node, today, edit)
        }
    }
}

@Composable
private fun RuleRange(node: TaskFilterNode, today: String, edit: (Change) -> Unit) {
    var picking by rememberSaveable { mutableStateOf(false) }
    val start = node.text("dueStart") ?: today
    val end = node.text("dueEnd") ?: start
    fun write(first: String, last: String) {
        edit { it.with("dueStart", JsonPrimitive(first)).with("dueEnd", JsonPrimitive(last)) }
    }
    LaunchedEffect(node) {
        if (node.text("dueStart") == null || node.text("dueEnd") == null) write(start, end)
    }
    TextButton(onClick = { picking = true }) { Text("$start – $end") }
    if (picking) DueRange(start, end, { picking = false }, ::write)
}
