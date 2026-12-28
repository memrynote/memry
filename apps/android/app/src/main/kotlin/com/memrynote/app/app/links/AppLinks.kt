package com.memrynote.app.app.links

import android.net.Uri
import com.memrynote.app.app.DeepLinkTelemetry
import com.memrynote.app.core.Log
import com.memrynote.app.core.telemetry.Telemetry
import java.net.URI
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class AppLinks(private val telemetry: Telemetry, private val log: Log = Log.app) {
    private val _pending = MutableStateFlow<AppLink?>(null)
    val pending: StateFlow<AppLink?> = _pending.asStateFlow()

    private val rawHostHandlers = ConcurrentHashMap<String, (String) -> Unit>()

    fun registerRawHost(host: String, handler: (String) -> Unit) {
        rawHostHandlers[host.lowercase(Locale.ROOT)] = handler
    }

    fun accept(uri: Uri): Boolean {
        DeepLinkTelemetry.opened(uri, telemetry)
        return acceptParsed(uri.toString(), uri.host)
    }

    fun accept(raw: String): Boolean {
        val parsedUri = parseJavaUriOrNull(raw)
        if (parsedUri != null) {
            DeepLinkTelemetry.opened(parsedUri, telemetry)
        } else {
            recordRawMemryScheme(raw)
        }
        return acceptParsed(raw, parsedUri?.host ?: extractRawHost(raw))
    }

    fun request(link: AppLink) {
        _pending.value = link
    }

    fun take(): AppLink? = _pending.getAndUpdateNull()

    private fun MutableStateFlow<AppLink?>.getAndUpdateNull(): AppLink? {
        while (true) {
            val current = value ?: return null
            if (compareAndSet(current, null)) return current
        }
    }

    private fun acceptParsed(raw: String, host: String?): Boolean {
        val link = AppLink.parse(raw)
        val rawHandler = if (link == null) host?.lowercase(Locale.ROOT)?.let { rawHostHandlers[it] } else null
        return when {
            link != null -> {
                request(link)
                true
            }

            rawHandler != null -> {
                rawHandler(raw)
                true
            }

            else -> {
                log.notice("a link for an unknown target was ignored")
                false
            }
        }
    }

    @Suppress("SwallowedException")
    private fun parseJavaUriOrNull(raw: String): URI? = try {
        URI(raw)
    } catch (_: IllegalArgumentException) {
        null
    } catch (_: java.net.URISyntaxException) {
        null
    }

    private fun recordRawMemryScheme(raw: String) {
        val schemeSep = raw.indexOf("://")
        if (schemeSep <= 0) return
        val scheme = raw.substring(0, schemeSep).lowercase(Locale.ROOT)
        if (scheme != AppLink.SCHEME) return
        val host = extractRawHost(raw)
        val synthetic =
            if (!host.isNullOrEmpty() && host.all { it.isLetterOrDigit() || it == '-' }) {
                URI.create("${AppLink.SCHEME}://$host")
            } else {
                URI.create("${AppLink.SCHEME}://invalid")
            }
        DeepLinkTelemetry.opened(synthetic, telemetry)
    }

    private fun extractRawHost(raw: String): String? {
        val schemeSep = raw.indexOf("://")
        if (schemeSep <= 0) return null
        val rest = raw.substring(schemeSep + 3)
        val end = rest.indexOfFirst { it == '/' || it == '?' || it == '#' }
        val host = if (end >= 0) rest.substring(0, end) else rest
        return host.takeIf { it.isNotEmpty() }
    }
}
