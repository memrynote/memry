package com.memrynote.app.core.links

import com.memrynote.app.seams.WebFetching
import java.net.URI
import java.net.URISyntaxException
import java.util.Locale

data class LinkPage(
    val title: String? = null,
    val description: String? = null,
    val heroImage: String? = null,
    val siteName: String? = null,
    val favicon: String? = null
) {
    val isEmpty: Boolean
        get() = title == null && description == null && heroImage == null && siteName == null && favicon == null

    companion object {
        private val TAG_PATTERN = Regex("""<(meta|link)\s[^>]*>""", RegexOption.IGNORE_CASE)
        private val ATTR_PATTERN = Regex("""([a-zA-Z:_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
        private val TITLE_PATTERN = Regex("""<title[^>]*>([^<]*)</title>""", RegexOption.IGNORE_CASE)
        private val ENTITIES =
            listOf(
                "&quot;" to "\"",
                "&#39;" to "'",
                "&#x27;" to "'",
                "&apos;" to "'",
                "&lt;" to "<",
                "&gt;" to ">",
                "&nbsp;" to " ",
                "&amp;" to "&"
            )

        fun read(html: String, baseUrl: String): LinkPage? {
            val page = parse(html.take(WebFetching.DEFAULT_PAGE_LIMIT), baseUrl)
            return page.takeUnless { it.isEmpty }
        }

        fun parse(html: String, baseUrl: String): LinkPage {
            val tags = LinkedHashMap<String, String>()
            var icon: String? = null
            for (match in TAG_PATTERN.findAll(html)) {
                val raw = match.value
                val attrs = parseAttributes(raw)
                if (raw.startsWith("<link", ignoreCase = true)) {
                    if (icon == null) icon = extractIconHref(attrs)
                } else {
                    recordMetaTag(attrs, tags)
                }
            }
            val titleTag = extractTitleTag(html)
            val baseUri = parseBaseUri(baseUrl)
            return LinkPage(
                title = tags["og:title"] ?: tags["twitter:title"] ?: titleTag,
                description = tags["og:description"] ?: tags["twitter:description"] ?: tags["description"],
                heroImage = resolveHttpUrl(tags["og:image"] ?: tags["og:image:url"] ?: tags["twitter:image"], baseUri),
                siteName = tags["og:site_name"] ?: tags["application-name"],
                favicon = resolveHttpUrl(icon, baseUri)
            )
        }

        private fun extractIconHref(attrs: Map<String, String>): String? {
            val relTokens = attrs["rel"]?.lowercase(Locale.ROOT)?.split(' ')?.filter { it.isNotEmpty() }
            return if (relTokens?.contains("icon") == true) attrs["href"] else null
        }

        private fun recordMetaTag(attrs: Map<String, String>, tags: MutableMap<String, String>) {
            val key = (attrs["property"] ?: attrs["name"])?.lowercase(Locale.ROOT) ?: return
            val content = attrs["content"]?.let(::decodeEntities)?.trim()?.takeIf { it.isNotEmpty() } ?: return
            if (!tags.containsKey(key)) {
                tags[key] = content
            }
        }

        private fun extractTitleTag(html: String): String? = TITLE_PATTERN.find(html)
            ?.groupValues
            ?.getOrNull(1)
            ?.let(::decodeEntities)
            ?.trim()
            ?.takeIf { it.isNotEmpty() }

        private fun parseAttributes(tag: String): Map<String, String> {
            val out = HashMap<String, String>()
            for (match in ATTR_PATTERN.findAll(tag)) {
                val key = match.groupValues[1].lowercase(Locale.ROOT)
                val value = match.groups[2]?.value ?: match.groups[3]?.value.orEmpty()
                out[key] = value
            }
            return out
        }

        private fun decodeEntities(text: String): String {
            var decoded = text
            for ((entity, replacement) in ENTITIES) {
                decoded = decoded.replace(entity, replacement)
            }
            return decoded
        }

        private fun parseBaseUri(raw: String): URI? = try {
            URI(raw)
        } catch (_: URISyntaxException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }

        private fun resolveHttpUrl(raw: String?, base: URI?): String? {
            val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
            val resolved =
                try {
                    if (base != null) base.resolve(trimmed) else URI(trimmed)
                } catch (_: URISyntaxException) {
                    null
                } catch (_: IllegalArgumentException) {
                    null
                }
            val scheme = resolved?.scheme?.lowercase(Locale.ROOT)
            return if (scheme == "http" || scheme == "https") resolved.toString() else null
        }
    }
}

class LinkPageCache(maxEntries: Int = DEFAULT_CAPACITY) {
    private val lock = Any()
    private val map =
        object : LinkedHashMap<String, LinkPage>(maxEntries, LOAD_FACTOR, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, LinkPage>?): Boolean =
                size > maxEntries
        }

    fun get(url: String): LinkPage? = synchronized(lock) { map[url] }

    fun put(url: String, page: LinkPage) {
        synchronized(lock) { map[url] = page }
    }

    fun clear() {
        synchronized(lock) { map.clear() }
    }

    companion object {
        const val DEFAULT_CAPACITY: Int = 64
        private const val LOAD_FACTOR = 0.75f
        val shared: LinkPageCache = LinkPageCache()
    }
}
