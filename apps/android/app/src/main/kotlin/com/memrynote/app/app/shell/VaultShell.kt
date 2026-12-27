package com.memrynote.app.app.shell

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.runtime.rememberDecoratedNavEntries
import androidx.navigation3.runtime.rememberSaveableStateHolderNavEntryDecorator
import androidx.navigation3.ui.NavDisplay
import com.memrynote.app.app.VaultGraph
import com.memrynote.app.app.links.AppLink
import com.memrynote.app.app.links.AppLinkRouteResult
import com.memrynote.app.app.links.AppLinkShell
import com.memrynote.app.app.links.AppLinks
import com.memrynote.app.app.links.LinkMissing
import com.memrynote.app.app.links.LinkMissingSheet
import com.memrynote.app.app.links.route
import com.memrynote.app.design.Tokens
import com.memrynote.app.design.calmSpec
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.flow.StateFlow

@Composable
fun VaultShell(
    graph: VaultGraph,
    deviceNoun: String,
    modifier: Modifier = Modifier,
    switchVault: (() -> Unit)? = null
) {
    val enabledFeatures by graph.app.localSettings.enabledFeatures.collectAsStateWithLifecycle()
    VaultShellContent(
        vaultId = graph.vaultId,
        navigator = graph.navigator,
        contributions = graph.shell,
        layout = graph.tabLayout,
        appLinks = graph.app.appLinks,
        vaultReady = graph.vaultReady,
        isShown = { tab -> tab.isShown(enabledFeatures) },
        onReleaseScreenStores = graph::releaseScreenStores,
        deviceNoun = deviceNoun,
        switchVault = switchVault,
        modifier = modifier
    )
}

@Suppress("LongParameterList")
@Composable
internal fun VaultShellContent(
    vaultId: String,
    navigator: ShellNavigator,
    contributions: ShellContributions,
    layout: StateFlow<VaultTabLayout>,
    appLinks: AppLinks,
    vaultReady: StateFlow<Boolean>,
    isShown: (VaultTab) -> Boolean,
    onReleaseScreenStores: (Any) -> Unit,
    deviceNoun: String,
    modifier: Modifier = Modifier,
    switchVault: (() -> Unit)? = null,
    today: () -> String = { LocalDate.now().format(DateTimeFormatter.ISO_LOCAL_DATE) }
) {
    val selected by navigator.selected.collectAsStateWithLifecycle()
    val shown by navigator.shown.collectAsStateWithLifecycle()
    val currentLayout by layout.collectAsStateWithLifecycle()
    val navBarHidden by navigator.navigationBarHidden.collectAsStateWithLifecycle()
    var showsMenu by rememberSaveable { mutableStateOf(false) }
    var pendingLinkMissing by remember { mutableStateOf<LinkMissing?>(null) }

    val openQuickCaptureAction: (() -> Unit)? = contributions.quickCapture?.let { capture -> { capture(null) } }
    val toolbarActions =
        remember(switchVault, openQuickCaptureAction) {
            ShellToolbarActions(switchVault = switchVault, openQuickCapture = openQuickCaptureAction)
        }

    ShellAppLinkEffect(
        vaultId = vaultId,
        appLinks = appLinks,
        vaultReady = vaultReady,
        isShown = isShown,
        today = today,
        navigator = navigator,
        contributions = contributions,
        onDismissMenu = { showsMenu = false },
        onRefused = { pendingLinkMissing = it }
    )
    val displayedEntries = rememberShellEntries(shown, navigator, contributions, onReleaseScreenStores)
    val keyHost =
        buildKeyCommandHost(
            layout = currentLayout,
            isModalPresenting = showsMenu || navigator.modal.isNotEmpty() || pendingLinkMissing != null,
            isShown = isShown,
            navigator = navigator,
            contributions = contributions,
            openQuickCapture = openQuickCaptureAction,
            today = today
        )

    CompositionLocalProvider(LocalShellToolbarActions provides toolbarActions) {
        VaultShellScaffold(
            navBarHidden = navBarHidden,
            layout = currentLayout,
            selected = selected,
            displayedEntries = displayedEntries,
            keyHost = keyHost,
            onOpenMenu = { showsMenu = true },
            onTapBarTab = navigator::tapBarTab,
            onBack = { navigator.back() },
            modifier = modifier
        )
    }

    ShellOverlays(
        showsMenu = showsMenu,
        menuPages = currentLayout.menu,
        linkMissing = pendingLinkMissing.takeIf { !showsMenu && navigator.modal.isEmpty() },
        deviceNoun = deviceNoun,
        onSelectMenuPage = { page ->
            showsMenu = false
            navigator.select(page)
        },
        onDismissMenu = { showsMenu = false },
        onDismissLinkMissing = { pendingLinkMissing = null }
    )
}

@Suppress("LongParameterList")
@Composable
private fun VaultShellScaffold(
    navBarHidden: Boolean,
    layout: VaultTabLayout,
    selected: VaultTab,
    displayedEntries: List<NavEntry<StackKey>>,
    keyHost: ShellKeyCommandHost,
    onOpenMenu: () -> Unit,
    onTapBarTab: (VaultTab) -> Unit,
    onBack: () -> Unit,
    modifier: Modifier
) {
    val density = LocalDensity.current
    val showBottomBar = !navBarHidden && WindowInsets.ime.getBottom(density) == 0
    Scaffold(
        modifier =
            modifier
                .fillMaxSize()
                .onPreviewKeyEvent { event -> ShellKeyCommands.handle(event, keyHost) }
                .testTag("shell.root"),
        containerColor = Tokens.Canvas.background.color,
        contentWindowInsets = WindowInsets(0),
        bottomBar = {
            ShellBottomBar(
                visible = showBottomBar,
                layout = layout,
                selected = selected,
                onTapTab = { tab -> if (tab == VaultTab.MORE) onOpenMenu() else onTapBarTab(tab) }
            )
        }
    ) { innerPadding ->
        NavDisplay(
            entries = displayedEntries,
            onBack = onBack,
            modifier = Modifier.fillMaxSize().padding(innerPadding)
        )
    }
}

@Suppress("LongParameterList")
@Composable
private fun ShellAppLinkEffect(
    vaultId: String,
    appLinks: AppLinks,
    vaultReady: StateFlow<Boolean>,
    isShown: (VaultTab) -> Boolean,
    today: () -> String,
    navigator: ShellNavigator,
    contributions: ShellContributions,
    onDismissMenu: () -> Unit,
    onRefused: (LinkMissing) -> Unit
) {
    val pendingLink by appLinks.pending.collectAsStateWithLifecycle()
    val isReady by vaultReady.collectAsStateWithLifecycle()
    LaunchedEffect(pendingLink, isReady, vaultId) {
        val candidate = pendingLink ?: return@LaunchedEffect
        if (candidate.waitsForVaultReady && !isReady) return@LaunchedEffect
        val link = appLinks.take() ?: return@LaunchedEffect
        val result =
            link.route(
                buildAppLinkShell(
                    vaultId = vaultId,
                    isShown = isShown,
                    today = today,
                    navigator = navigator,
                    contributions = contributions,
                    onPrepare = { destination ->
                        onDismissMenu()
                        if (destination !is AppLink.Destination.Search) {
                            navigator.dismiss()
                        }
                    }
                )
            )
        if (result is AppLinkRouteResult.Refused) {
            onRefused(result.missing)
        }
    }
}

@Composable
private fun rememberShellEntries(
    shown: VaultTab,
    navigator: ShellNavigator,
    contributions: ShellContributions,
    onReleaseScreenStores: (Any) -> Unit
): List<NavEntry<StackKey>> {
    val sharedEntryProvider =
        remember(contributions, navigator) {
            contributions.buildEntryProvider(navigator) { tab -> PageLimitation(tab = tab) }
        }
    val stackEntryProvider: (StackKey) -> NavEntry<StackKey> =
        remember(sharedEntryProvider) {
            { key ->
                val inner = sharedEntryProvider(key.route)
                NavEntry(key = key, contentKey = key.contentKey, metadata = inner.metadata) {
                    inner.Content()
                }
            }
        }
    val saveableDecorator = rememberSaveableStateHolderNavEntryDecorator<StackKey>()
    val storeDecorator = remember(onReleaseScreenStores) { screenStoreDecorator(onReleaseScreenStores) }
    val decorators = remember(saveableDecorator, storeDecorator) { listOf(saveableDecorator, storeDecorator) }

    val tabEntries = LinkedHashMap<VaultTab, List<NavEntry<StackKey>>>(VaultTab.SHELL_PAGES.size)
    for (tab in VaultTab.SHELL_PAGES) {
        tabEntries[tab] =
            rememberDecoratedNavEntries(
                backStack = navigator.stack(tab),
                entryDecorators = decorators,
                entryProvider = stackEntryProvider
            )
    }
    val modalEntries =
        rememberDecoratedNavEntries(
            backStack = navigator.modal,
            entryDecorators = decorators,
            entryProvider = stackEntryProvider
        )
    return buildList {
        addAll(tabEntries.getValue(VaultTab.NOTES))
        if (shown != VaultTab.NOTES) {
            addAll(tabEntries.getValue(shown))
        }
        addAll(modalEntries)
    }
}

@Suppress("LongParameterList")
private fun buildKeyCommandHost(
    layout: VaultTabLayout,
    isModalPresenting: Boolean,
    isShown: (VaultTab) -> Boolean,
    navigator: ShellNavigator,
    contributions: ShellContributions,
    openQuickCapture: (() -> Unit)?,
    today: () -> String
): ShellKeyCommandHost = ShellKeyCommandHost(
    layout = layout,
    isModalPresenting = isModalPresenting,
    isShown = isShown,
    selectTab = navigator::select,
    openSearch = contributions.search?.let { factory -> { navigator.present(factory()) } },
    openQuickCapture = openQuickCapture,
    newNote = contributions.newNote,
    newTask = contributions.newTask,
    openTodayJournal =
        if (navigator.canOpen(ShellDestination.JOURNAL_DAY)) {
            { navigator.openJournalDay(today()) }
        } else {
            null
        }
)

@Suppress("LongParameterList")
@Composable
private fun ShellOverlays(
    showsMenu: Boolean,
    menuPages: List<VaultTab>,
    linkMissing: LinkMissing?,
    deviceNoun: String,
    onSelectMenuPage: (VaultTab) -> Unit,
    onDismissMenu: () -> Unit,
    onDismissLinkMissing: () -> Unit
) {
    if (showsMenu) {
        MenuSheet(pages = menuPages, onSelect = onSelectMenuPage, onDismiss = onDismissMenu)
    }
    if (linkMissing != null) {
        LinkMissingSheet(missing = linkMissing, deviceNoun = deviceNoun, onDismiss = onDismissLinkMissing)
    }
}

@Composable
private fun ShellBottomBar(visible: Boolean, layout: VaultTabLayout, selected: VaultTab, onTapTab: (VaultTab) -> Unit) {
    val floatSpec = calmSpec<Float>(Tokens.Motion.NORMAL)
    val offsetSpec = calmSpec<IntOffset>(Tokens.Motion.NORMAL)
    val barSelected = layout.barSelection(selected)
    val items = layout.bar + VaultTab.MORE

    AnimatedVisibility(
        visible = visible,
        enter = slideInVertically(animationSpec = offsetSpec) { it } + fadeIn(floatSpec),
        exit = slideOutVertically(animationSpec = offsetSpec) { it } + fadeOut(floatSpec)
    ) {
        Column {
            HorizontalDivider(color = Tokens.Line.border.color)
            NavigationBar(
                modifier = Modifier.testTag("shell.bottomBar"),
                containerColor = Tokens.Canvas.surface.color,
                contentColor = Tokens.Text.primary.color
            ) {
                for (tab in items) {
                    val label = stringResource(tab.titleRes)
                    NavigationBarItem(
                        selected = barSelected == tab,
                        onClick = { onTapTab(tab) },
                        icon = { Icon(imageVector = tab.icon, contentDescription = null) },
                        label = {
                            Text(
                                text = label,
                                maxLines = 1,
                                softWrap = false,
                                overflow = TextOverflow.Ellipsis
                            )
                        },
                        alwaysShowLabel = true,
                        colors =
                            NavigationBarItemDefaults.colors(
                                selectedIconColor = Tokens.Text.primary.color,
                                selectedTextColor = Tokens.Text.primary.color,
                                indicatorColor = Tokens.Canvas.surfaceActive.color,
                                unselectedIconColor = Tokens.Text.secondary.color,
                                unselectedTextColor = Tokens.Text.secondary.color
                            ),
                        modifier = Modifier.testTag("shell.tab.${tab.id}")
                    )
                }
            }
        }
    }
}

@Suppress("LongParameterList")
private fun buildAppLinkShell(
    vaultId: String,
    isShown: (VaultTab) -> Boolean,
    today: () -> String,
    navigator: ShellNavigator,
    contributions: ShellContributions,
    onPrepare: (AppLink.Destination) -> Unit
): AppLinkShell {
    val tasksWired = contributions.rootContent(VaultTab.TASKS) != null
    val inboxWired = contributions.rootContent(VaultTab.INBOX) != null
    return AppLinkShell(
        openVaultId = vaultId,
        isShown = isShown,
        today = today,
        openTask = if (navigator.canOpen(ShellDestination.TASK)) navigator::openTask else null,
        openProject = if (navigator.canOpen(ShellDestination.PROJECT)) navigator::openProject else null,
        openNote = if (navigator.canOpen(ShellDestination.NOTE)) navigator::openNote else null,
        openNotesRoot = navigator::openNotesRoot,
        openJournalDay = if (navigator.canOpen(ShellDestination.JOURNAL_DAY)) navigator::openJournalDay else null,
        openInboxItem = if (navigator.canOpen(ShellDestination.INBOX_ITEM)) navigator::openInboxItem else null,
        openInbox = if (inboxWired) navigator::openInbox else null,
        openCalendar =
            contributions.onCalendarLink?.let { handler ->
                { date, event ->
                    navigator.dismiss()
                    navigator.select(VaultTab.CALENDAR)
                    handler(date, event)
                }
            },
        openTasksCurrent = if (tasksWired) navigator::openTasks else null,
        openTasksTab = if (tasksWired) navigator::openTasksTab else null,
        openTasksFilter = if (tasksWired) navigator::openTasksFilter else null,
        openSearch = contributions.search?.let { factory -> { navigator.present(factory()) } },
        openCapture = contributions.quickCapture,
        newTask = contributions.newTask,
        newNote = contributions.newNote,
        prepareForNavigation = onPrepare
    )
}
