package com.memrynote.app.features.tasks.settings

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.core.resolve
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.filters.Choice
import com.memrynote.app.features.tasks.store.TaskListRules
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.TasksTab
import kotlinx.coroutines.delay

private const val DAYS_LIMIT = 90L
private const val DEBOUNCE = 400L

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskSettingsScreen(store: TasksStore, onBack: () -> Unit) {
    val failure by store.failure.collectAsStateWithLifecycle()
    val data by store.data.collectAsStateWithLifecycle()
    LaunchedEffect(store) { store.load() }
    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(stringResource(R.string.tasks_settings_title)) },
                navigationIcon = {
                    IconButton(onClick = onBack) { Icon(MemryIcons.back, stringResource(R.string.design_back)) }
                }
            )
        }
    ) { padding ->
        Column(Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(Tokens.Space.screenInline)) {
            failure?.let { ErrorNotice(error = it) }
            val settings = data.settings
            if (settings == null) {
                Text(stringResource(R.string.tasks_settings_loading))
            } else {
                ProjectChoice(store)
                Choice(
                    stringResource(R.string.tasks_settings_sort),
                    mapOf(
                        "manual" to stringResource(R.string.tasks_settings_manual),
                        "dueDate" to stringResource(R.string.tasks_detail_field_due_date),
                        "priority" to stringResource(R.string.tasks_sort_field_priority),
                        "createdAt" to stringResource(R.string.tasks_settings_created)
                    ),
                    listOf(settings.defaultSortOrder)
                ) { pick -> store.launchAction { run { it.setDefaultSortOrder(pick.single()) } } }
                val views = TasksTab.entries.filterNot { it == TasksTab.ARCHIVED }
                Choice(
                    stringResource(R.string.tasks_settings_view),
                    views.associate { it.rawValue to TaskListRules.tabTitle(it).resolve() },
                    listOf(settings.defaultView)
                ) { pick -> store.launchAction { run { it.setDefaultView(pick.single()) } } }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.tasks_settings_nested))
                        Text(
                            stringResource(R.string.tasks_settings_nested_help),
                            style = Tokens.Typography.caption.style
                        )
                    }
                    Switch(
                        checked = settings.nestedSubtasks,
                        onCheckedChange = { value -> store.launchAction { run { it.setNestedSubtasks(value) } } },
                        modifier = Modifier.testTag("tasks.settings.nestedSubtasks")
                    )
                }
                StaleDays(store, settings.staleInboxDays)
                Text(stringResource(R.string.tasks_settings_footnote), style = Tokens.Typography.caption.style)
            }
        }
    }
}

@Composable
private fun ProjectChoice(store: TasksStore) {
    val data by store.data.collectAsStateWithLifecycle()
    val id = data.settings?.defaultProjectId
    val inbox = data.projects.firstOrNull { it.isInbox }?.name.orEmpty()
    val options = mutableMapOf("" to stringResource(R.string.tasks_settings_none, inbox))
    for (project in data.projects) {
        if (project.archivedAt == null) {
            options[project.id] = project.name
        } else if (project.id == id) {
            options[id] = stringResource(R.string.tasks_settings_archived, project.name)
        }
    }
    if (id != null && id !in options) options[id] = stringResource(R.string.tasks_settings_missing)
    Choice(stringResource(R.string.tasks_settings_project), options, listOf(id.orEmpty())) { pick ->
        store.launchAction { run { it.setDefaultProject(pick.single().ifEmpty { null }) } }
    }
}

@Composable
private fun StaleDays(store: TasksStore, stored: Long) {
    var days by rememberSaveable(stored) { mutableLongStateOf(stored) }
    LaunchedEffect(days) {
        if (days != stored) {
            val value = days
            delay(DEBOUNCE)
            store.launchAction {
                if (run { it.setStaleInboxDays(value) } == null && days == value) days = stored
            }
        }
    }
    Text(stringResource(R.string.tasks_settings_stale))
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(onClick = { days-- }, enabled = days > 1) { Text("−") }
        Text(pluralStringResource(R.plurals.tasks_settings_days, days.toInt(), days))
        TextButton(onClick = { days++ }, enabled = days < DAYS_LIMIT) { Text("+") }
    }
}
