package com.memrynote.app.features.notes.page

import androidx.annotation.StringRes
import com.memrynote.app.R
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.LogDetail
import com.memrynote.app.design.CoverWashStops
import com.memrynote.app.design.Tokens
import com.memrynote.app.features.notes.NotesReading
import com.memrynote.core.BlockAttachment
import java.io.File
import java.net.IDN
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

enum class NoteCoverWash(val id: String, @param:StringRes val nameRes: Int) {
    SAGE("sage", R.string.notes_cover_wash_sage),
    SAND("sand", R.string.notes_cover_wash_sand),
    LILAC("lilac", R.string.notes_cover_wash_lilac),
    CLAY("clay", R.string.notes_cover_wash_clay),
    ASH("ash", R.string.notes_cover_wash_ash),
    FOG("fog", R.string.notes_cover_wash_fog),
    WHEAT("wheat", R.string.notes_cover_wash_wheat),
    MOSS("moss", R.string.notes_cover_wash_moss),
    SLATE("slate", R.string.notes_cover_wash_slate),
    BARK("bark", R.string.notes_cover_wash_bark),
    MIST("mist", R.string.notes_cover_wash_mist),
    PLUM("plum", R.string.notes_cover_wash_plum);

    val ref: String
        get() = "wash:$id"

    val stops: CoverWashStops
        get() = Tokens.Cover.washes[ordinal]

    companion object {
        private const val HASH_MULTIPLIER = 31u

        fun fromId(id: String): NoteCoverWash? = entries.firstOrNull { it.id == id }

        fun forSeed(seed: String): NoteCoverWash {
            var hash = 0u
            for (ch in seed) {
                hash = hash * HASH_MULTIPLIER + ch.code.toUInt()
            }
            val index = (hash % entries.size.toUInt()).toInt()
            return entries[index]
        }
    }
}

data class NoteCoverValue(
    val ref: String,
    val kind: Kind,
    val focus: Int,
    val credit: String?,
    val creditUrl: String?
) {
    sealed interface Kind {
        data class Image(val ref: String) : Kind

        data class Wash(val wash: NoteCoverWash) : Kind
    }

    val isUnsplashCredit: Boolean
        get() {
            val url = creditUrl ?: return false
            val host = normalizedHost(url) ?: return false
            return host == "unsplash.com" || host.endsWith(".unsplash.com")
        }

    fun creditLine(
        unsplashFormat: (String) -> String = { "Photo by $it on Unsplash" },
        otherFormat: (String) -> String = { "Photo by $it" }
    ): String? {
        val name = credit
        return if (name != null && creditUrl != null) {
            if (isUnsplashCredit) unsplashFormat(name) else otherFormat(name)
        } else {
            null
        }
    }

    companion object {
        const val DEFAULT_FOCUS = 50
        private const val MIN_FOCUS = 0
        private const val MAX_FOCUS = 100
        private const val FULLWIDTH_STOP = '\uFF0E'
        private const val IDEOGRAPHIC_STOP = '\u3002'
        private const val HALFWIDTH_STOP = '\uFF61'
        private val IMAGE_EXTENSIONS = setOf("png", "jpg", "jpeg", "gif", "webp", "svg", "avif")
        private val json = Json { ignoreUnknownKeys = true }

        fun of(rawJson: String?): NoteCoverValue? {
            val obj = rawJson?.takeIf { it.isNotBlank() }?.let(::parseObject)
            val ref = (obj?.get("ref") as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
            val legacy = (obj?.get("legacy") as? JsonPrimitive)?.booleanOrNull == true
            val kind = ref?.let { if (legacy) legacyKind(it) else kind(it) }
            if (obj == null || ref == null || kind == null) return null
            val focus = (obj["focus"] as? JsonPrimitive)?.doubleOrNull?.let(::clampFocus) ?: DEFAULT_FOCUS
            val rawCredit = (obj["credit"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                ?.takeIf { it.trim().isNotEmpty() }
            val rawCreditUrl = (obj["creditUrl"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
                ?.takeIf(::isValidHttpUrl)
            val hasBoth = rawCredit != null && rawCreditUrl != null
            return NoteCoverValue(
                ref = ref,
                kind = kind,
                focus = focus,
                credit = if (hasBoth) rawCredit else null,
                creditUrl = if (hasBoth) rawCreditUrl else null
            )
        }

        fun kind(ref: String): Kind? = when {
            ref.startsWith("wash:") -> NoteCoverWash.fromId(ref.removePrefix("wash:"))?.let { Kind.Wash(it) }

            ref.isEmpty() -> null

            isHttp(ref) -> Kind.Image(ref)

            else -> {
                val path = ref.substringBefore('?').substringBefore('#')
                val ext = path.substringAfterLast('.', missingDelimiterValue = "").lowercase(Locale.ROOT)
                if (ext in IMAGE_EXTENSIONS) Kind.Image(ref) else null
            }
        }

        fun legacyKind(ref: String): Kind? = if (ref.isEmpty()) null else Kind.Image(ref)

        fun clampFocus(value: Double): Int {
            if (!value.isFinite()) return DEFAULT_FOCUS
            return value.roundToInt().coerceIn(MIN_FOCUS, MAX_FOCUS)
        }

        private fun parseObject(raw: String): JsonObject? = try {
            json.parseToJsonElement(raw) as? JsonObject
        } catch (_: SerializationException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }

        private fun isHttp(value: String): Boolean {
            val lowered = value.lowercase(Locale.ROOT)
            return lowered.startsWith("http://") || lowered.startsWith("https://")
        }

        private fun isValidHttpUrl(value: String): Boolean {
            if (!isHttp(value)) return false
            return try {
                URI(value)
                true
            } catch (_: URISyntaxException) {
                false
            }
        }

        private fun normalizedHost(rawUrl: String): String? {
            val rawAuthority =
                try {
                    URI(rawUrl).rawAuthority
                } catch (_: URISyntaxException) {
                    null
                }
            val rawHost = rawAuthority?.substringAfterLast('@')?.substringBefore(':')?.takeIf { it.isNotEmpty() }
            if (rawHost == null) return null
            val decoded = decodePercent(rawHost)
                .replace(FULLWIDTH_STOP, '.')
                .replace(IDEOGRAPHIC_STOP, '.')
                .replace(HALFWIDTH_STOP, '.')
            val ascii =
                try {
                    IDN.toASCII(decoded)
                } catch (_: IllegalArgumentException) {
                    decoded
                }
            return ascii.lowercase(Locale.ROOT).trimEnd('.').takeIf { it.isNotEmpty() }
        }

        private fun decodePercent(input: String): String = try {
            URLDecoder.decode(input.replace("+", "%2B"), Charsets.UTF_8.name())
        } catch (_: IllegalArgumentException) {
            input
        }
    }
}

sealed interface NoteCoverSource {
    data class Remote(val url: String) : NoteCoverSource

    data class Attachment(val owners: List<String>, val url: String) : NoteCoverSource

    companion object {
        private const val MIN_ATTACHMENT_SEGMENTS = 3

        fun of(ref: String, noteId: String): NoteCoverSource? {
            val lowered = ref.lowercase(Locale.ROOT)
            return if (lowered.startsWith("http://") || lowered.startsWith("https://")) {
                try {
                    URI(ref)
                    Remote(ref)
                } catch (_: URISyntaxException) {
                    null
                }
            } else {
                val decoded =
                    try {
                        URLDecoder.decode(ref.replace("+", "%2B"), Charsets.UTF_8.name())
                    } catch (_: IllegalArgumentException) {
                        ref
                    }
                val segments = decoded.replace('\\', '/').split('/').filter { it.isNotEmpty() }
                val attachmentsIdx = segments.lastIndexOf("attachments")
                if (attachmentsIdx >= 0 && segments.size - attachmentsIdx >= MIN_ATTACHMENT_SEGMENTS) {
                    val owner = segments[attachmentsIdx + 1]
                    val file = segments.last()
                    val owners = if (owner == noteId) listOf(noteId) else listOf(owner, noteId)
                    Attachment(owners = owners, url = file)
                } else {
                    Attachment(owners = listOf(noteId), url = ref)
                }
            }
        }

        suspend fun binding(owners: List<String>, url: String, reader: NotesReading): NoteCoverBinding {
            for (owner in owners) {
                val found = reader.attachmentForBlock(id = owner, url = url)
                val isLast = owner == owners.last()
                if (found !is BlockAttachment.Unknown || isLast || reader.read(owner) != null) {
                    return NoteCoverBinding(attachment = found, provisional = owner != owners.first())
                }
            }
            return NoteCoverBinding(attachment = BlockAttachment.Unknown, provisional = false)
        }

        @Suppress("LongParameterList", "TooGenericExceptionCaught")
        suspend fun reloadsAfterPass(
            shown: NoteCoverPicture,
            provisional: NoteCoverBinding?,
            ref: String,
            noteId: String,
            reader: NotesReading,
            mapping: ErrorMapping? = null,
            log: Log = Log.storage
        ): Boolean {
            val source = if (provisional != null) of(ref, noteId) as? Attachment else null
            return when {
                shown is NoteCoverPicture.Waiting || shown is NoteCoverPicture.Unbound -> true

                source == null -> false

                else ->
                    try {
                        binding(source.owners, source.url, reader) != provisional
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (error: Throwable) {
                        val code = mapping?.userFacing(error)?.code
                        if (code != null) {
                            log.error("a cover could not be re-bound", LogDetail.Code(code))
                        } else {
                            log.error("a cover could not be re-bound")
                        }
                        false
                    }
            }
        }
    }
}

data class NoteCoverBinding(val attachment: BlockAttachment, val provisional: Boolean)

sealed interface NoteCoverPicture {
    data object Pending : NoteCoverPicture

    data class Local(val file: File) : NoteCoverPicture

    data class Remote(val url: String) : NoteCoverPicture

    data object Waiting : NoteCoverPicture

    data object Missing : NoteCoverPicture

    data object Unbound : NoteCoverPicture
}

data class NoteCoverRead(val picture: NoteCoverPicture, val binding: NoteCoverBinding) {
    companion object {
        fun settle(
            read: NoteCoverRead?,
            shown: NoteCoverPicture?,
            held: NoteCoverBinding?
        ): Pair<NoteCoverPicture, NoteCoverBinding?> {
            val waitingForPeer = shown is NoteCoverPicture.Local &&
                (read?.picture is NoteCoverPicture.Waiting || read?.picture is NoteCoverPicture.Unbound)
            if (read == null || waitingForPeer) {
                val kept =
                    when (shown) {
                        NoteCoverPicture.Pending -> NoteCoverPicture.Waiting

                        null -> NoteCoverPicture.Missing

                        is NoteCoverPicture.Local,
                        is NoteCoverPicture.Remote,
                        NoteCoverPicture.Waiting,
                        NoteCoverPicture.Missing,
                        NoteCoverPicture.Unbound -> shown
                    }
                return kept to held
            }
            return read.picture to read.binding.takeIf { it.provisional }
        }
    }
}
