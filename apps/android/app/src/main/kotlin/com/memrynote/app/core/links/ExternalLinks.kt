package com.memrynote.app.core.links

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import java.util.Locale

sealed interface ExternalLinkAction {
    data class Browsable(val url: String) : ExternalLinkAction

    data class View(val url: String) : ExternalLinkAction

    data object Refused : ExternalLinkAction
}

object ExternalLinks {
    private val BROWSABLE_SCHEMES = setOf("http", "https")
    private val DIRECT_VIEW_SCHEMES = setOf("mailto", "tel", "sms", "geo")
    private val REFUSED_SCHEMES = setOf("file", "content", "javascript", "data", "intent", "android-app")
    private val SCHEME_PATTERN = Regex("""^([a-zA-Z][a-zA-Z0-9+.-]*):""")

    fun classify(rawUrl: String): ExternalLinkAction {
        val trimmed = rawUrl.trim()
        val scheme =
            if (trimmed.isEmpty()) {
                null
            } else {
                SCHEME_PATTERN.find(trimmed)?.groupValues?.get(1)?.lowercase(Locale.ROOT)
            }
        return when (scheme) {
            null, in REFUSED_SCHEMES -> ExternalLinkAction.Refused
            in BROWSABLE_SCHEMES -> ExternalLinkAction.Browsable(trimmed)
            in DIRECT_VIEW_SCHEMES -> ExternalLinkAction.View(trimmed)
            else -> ExternalLinkAction.Browsable(trimmed)
        }
    }

    fun open(context: Context, url: String): Boolean {
        val action = classify(url)
        val intent =
            when (action) {
                is ExternalLinkAction.Browsable ->
                    Intent(Intent.ACTION_VIEW, action.url.toUri()).apply {
                        addCategory(Intent.CATEGORY_BROWSABLE)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }

                is ExternalLinkAction.View ->
                    Intent(Intent.ACTION_VIEW, action.url.toUri()).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }

                ExternalLinkAction.Refused -> return false
            }
        return try {
            context.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }
}
