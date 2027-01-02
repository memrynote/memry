package com.memrynote.app.features.tasks.filters

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.memrynote.app.R
import com.memrynote.app.design.ErrorNotice
import com.memrynote.app.design.FilterField
import com.memrynote.app.design.MemryIcons
import com.memrynote.app.design.MemrySheet
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.tasks.store.FilterPreset
import com.memrynote.app.features.tasks.store.TaskFilterNode
import com.memrynote.app.features.tasks.store.TaskFilterSpec
import com.memrynote.app.features.tasks.store.TasksData
import com.memrynote.app.features.tasks.store.TasksStore
import com.memrynote.app.features.tasks.store.clearListFilters
import com.memrynote.app.features.tasks.store.editFilters
import com.memrynote.app.features.tasks.store.seededWithRules
import kotlinx.coroutines.delay

private const val SEARCH_DELAY = 250L
private const val LARGE_FONT = 1.3f

private enum class Page(val title: Int) {
    MAIN(R.string.tasks_filter_title),
    SAVED(R.string.tasks_filter_saved),
    RULES(R.string.tasks_filter_advanced),
    TAGS(R.string.tasks_detail_field_tags),
    LOCATION(R.string.tasks_filter_location)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskFilterButton(store: TasksStore) {
    val data by store.data.collectAsStateWithLifecycle()
    val view by store.view.collectAsStateWithLifecycle()
    val filters = view.filters
    val rules = if (filters.expression == null) 0 else data.result?.ruleCount?.toInt() ?: 0
    val count = filters.copy(expression = null).activeCount + rules
    val description = pluralStringResource(R.plurals.tasks_filter_count, count, count)
    var page by rememberSaveable { mutableStateOf<Page?>(null) }
    IconButton(
        onClick = { page = Page.MAIN },
        modifier = Modifier.testTag("tasks.filterButton").semantics { stateDescription = description }
    ) {
        BadgedBox(badge = { if (count > 0) Badge { Text(count.toString()) } }) {
            Icon(MemryIcons.tune, stringResource(R.string.tasks_filter_title))
        }
    }
    val current = page ?: return
    val failure by store.failure.collectAsStateWithLifecycle()
    val back = { page = if (current == Page.MAIN) null else Page.MAIN }
    MemrySheet(
        onDismissRequest = back,
        title = stringResource(current.title),
        confirm = {
            TextButton(onClick = back, modifier = Modifier.testTag("tasks.filter.done")) {
                Text(stringResource(R.string.tasks_detail_done))
            }
        },
        skipPartiallyExpanded = true
    ) {
        failure?.let { ErrorNotice(error = it) }
        Column(Modifier.fillMaxWidth().imePadding().padding(horizontal = Tokens.Space.screenInline)) {
            when (current) {
                Page.MAIN -> MainFilters(store, data, filters, count, rules) { page = it }

                Page.SAVED -> SavedFilters(store, data) { page = null }

                Page.RULES -> RuleBuilder(store, data, filters)

                Page.TAGS -> TagPage(data, filters.tags) { tags ->
                    store.launchAction { editFilters { it.copy(tags = tags) } }
                }

                Page.LOCATION -> Locations(store, filters.folderPaths, filters.noteIds) { folders, notes ->
                    store.launchAction { editFilters { it.copy(folderPaths = folders, noteIds = notes) } }
                }
            }
        }
    }
}

@Suppress("LongMethod", "LongParameterList")
@Composable
private fun MainFilters(
    store: TasksStore,
    data: TasksData,
    filters: TaskFilterSpec,
    count: Int,
    rules: Int,
    open: (Page) -> Unit
) {
    var search by rememberSaveable(filters.search) { mutableStateOf(filters.search) }
    var saving by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(search) {
        if (search != filters.search) {
            delay(SEARCH_DELAY)
            store.launchAction { editFilters { it.copy(search = search) } }
        }
    }
    val labels = filterLabels(data)
    Column(
        Modifier.verticalScroll(rememberScrollState()).testTag("tasks.filter.sheet"),
        verticalArrangement = Arrangement.spacedBy(Tokens.Space.small)
    ) {
        FilterField(search, { search = it }, stringResource(R.string.tasks_parent_picker_search))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Tokens.Space.small),
            maxItemsInEachRow = if (LocalDensity.current.fontScale >= LARGE_FONT) 1 else Int.MAX_VALUE
        ) {
            for (preset in FilterPreset.entries) {
                val active = preset.matches(filters)
                FilterChip(
                    selected = active,
                    modifier = Modifier.testTag("tasks.filter.preset.${preset.name.lowercase()}"),
                    onClick = {
                        search = ""
                        store.launchAction { editFilters { if (active) TaskFilterSpec() else preset.spec } }
                    },
                    label = { Text(stringResource(preset.label)) }
                )
            }
        }
        Dimensions(filters, labels, { open(Page.TAGS) }) { next ->
            store.launchAction { editFilters { next } }
        }
        TextButton(onClick = { open(Page.LOCATION) }, modifier = Modifier.testTag("tasks.filter.location")) {
            val locations = filters.noteIds.size + filters.folderPaths.size
            Text(stringResource(R.string.tasks_filter_location) + " · " + locations)
        }
        TextButton(modifier = Modifier.testTag("tasks.filter.rules"), onClick = {
            store.launchAction {
                val seeded = filters.seededWithRules()
                if (seeded != filters) editFilters { seeded }
            }
            open(Page.RULES)
        }) {
            val summary = filters.expression?.let { labels.summary(TaskFilterNode(it)) }.orEmpty()
            Text(stringResource(R.string.tasks_filter_advanced) + " · " + rules + " " + summary)
        }
        if (data.savedFilters.isNotEmpty()) {
            TextButton(onClick = { open(Page.SAVED) }, modifier = Modifier.testTag("tasks.filter.savedViews")) {
                Text(stringResource(R.string.tasks_filter_saved) + " · " + data.savedFilters.size)
            }
        }
        HorizontalDivider()
        FlowRow {
            TextButton(
                modifier = Modifier.testTag("tasks.filter.clearAll"),
                enabled = filters.isActive || search.isNotEmpty(),
                onClick = {
                    search = ""
                    store.launchAction { clearListFilters() }
                }
            ) { Text(stringResource(R.string.tasks_empty_clear_all_filters)) }
            Button(enabled = count > 0, onClick = { saving = true }, modifier = Modifier.testTag("tasks.filter.save")) {
                Text(stringResource(R.string.tasks_filter_save))
            }
        }
    }
    if (saving) FilterNameDialog(store, null) { saving = false }
}
