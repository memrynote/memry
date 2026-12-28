package com.memrynote.app.app.shell

import androidx.compose.runtime.CompositionLocalProvider
import androidx.navigation3.runtime.NavEntryDecorator
import com.memrynote.app.app.LocalScreenStoreOwner
import com.memrynote.app.app.VaultGraph

fun screenStoreDecorator(graph: VaultGraph): NavEntryDecorator<StackKey> =
    screenStoreDecorator(onRelease = graph::releaseScreenStores)

internal fun screenStoreDecorator(onRelease: (Any) -> Unit): NavEntryDecorator<StackKey> =
    NavEntryDecorator(onPop = { contentKey -> onRelease(contentKey) }) { entry ->
        CompositionLocalProvider(LocalScreenStoreOwner provides entry.contentKey) {
            entry.Content()
        }
    }
