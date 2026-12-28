package com.memrynote.app.core

import android.content.Context
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource

/**
 * Store-emitted UI text resolved in Compose or with a [Context] so stores never
 * hold a [Context] reference. Nested [UiText] entries in [args] resolve recursively.
 */
sealed interface UiText {
    data class Resource(@param:StringRes val id: Int, val args: List<Any> = emptyList()) : UiText {
        constructor(@StringRes id: Int, vararg args: Any) : this(id = id, args = args.toList())
    }

    data class Plural(@param:PluralsRes val id: Int, val quantity: Int, val args: List<Any> = emptyList()) : UiText {
        constructor(@PluralsRes id: Int, quantity: Int, vararg args: Any) : this(
            id = id,
            quantity = quantity,
            args = args.toList()
        )
    }

    data class Literal(val text: String) : UiText
}

@Suppress("SpreadOperator")
@Composable
fun UiText.resolve(): String = when (this) {
    is UiText.Resource -> {
        if (args.isEmpty()) {
            stringResource(id)
        } else {
            val resolved = Array<Any>(args.size) { i -> resolveArg(args[i]) }
            stringResource(id, *resolved)
        }
    }

    is UiText.Plural -> {
        if (args.isEmpty()) {
            pluralStringResource(id, quantity)
        } else {
            val resolved = Array<Any>(args.size) { i -> resolveArg(args[i]) }
            pluralStringResource(id, quantity, *resolved)
        }
    }

    is UiText.Literal -> text
}

@Composable
private fun resolveArg(arg: Any): Any = if (arg is UiText) arg.resolve() else arg

@Suppress("SpreadOperator")
fun UiText.resolve(context: Context): String = when (this) {
    is UiText.Resource -> {
        if (args.isEmpty()) {
            context.getString(id)
        } else {
            val resolved = Array<Any>(args.size) { i -> resolveArg(args[i], context) }
            context.getString(id, *resolved)
        }
    }

    is UiText.Plural -> {
        if (args.isEmpty()) {
            context.resources.getQuantityString(id, quantity)
        } else {
            val resolved = Array<Any>(args.size) { i -> resolveArg(args[i], context) }
            context.resources.getQuantityString(id, quantity, *resolved)
        }
    }

    is UiText.Literal -> text
}

private fun resolveArg(arg: Any, context: Context): Any = if (arg is UiText) arg.resolve(context) else arg
