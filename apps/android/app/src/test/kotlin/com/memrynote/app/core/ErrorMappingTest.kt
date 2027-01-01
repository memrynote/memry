package com.memrynote.app.core

import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.BackgroundException
import com.memrynote.core.CaptureException
import com.memrynote.core.CborException
import com.memrynote.core.CompressException
import com.memrynote.core.CrdtException
import com.memrynote.core.CryptoException
import com.memrynote.core.LinkingException
import com.memrynote.core.ManifestException
import com.memrynote.core.NotificationException
import com.memrynote.core.PropertyWriteException
import com.memrynote.core.RecoveryException
import com.memrynote.core.SecureStoreException
import com.memrynote.core.SemanticException
import com.memrynote.core.StorageException
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import kotlin.coroutines.EmptyCoroutineContext
import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ErrorMappingTest {
    private val fakeStrings =
        ErrorStrings { id, args ->
            if (args.isEmpty()) "res:$id" else "res:$id(${args.joinToString(",")})"
        }
    private val logged = mutableListOf<Pair<LogLevel, String>>()
    private val mapping =
        ErrorMapping(
            strings = fakeStrings,
            log = Log.capturing { level, line -> logged.add(level to line) }
        )

    private data class VariantExpectation(
        val error: Throwable,
        val code: String,
        val recourse: UserFacingError.Recourse,
        val visible: Boolean = true
    )

    @Test
    fun mapsEveryVariantToExpectedCodeRecourseAndVisibility() {
        val cases = coreVariantCases() + seamAndFeatureVariantCases()
        for (case in cases) {
            val mapped = mapping.userFacing(case.error)
            assertEquals("code for ${case.error::class}", ErrorCode(case.code), mapped.code)
            assertEquals("recourse for ${case.code}", case.recourse, mapped.recourse)
            assertEquals("visibility for ${case.code}", case.visible, mapped.isUserVisible)
        }
        assertTrue(logged.isEmpty())
    }

    private fun coreVariantCases(): List<VariantExpectation> {
        val r = UserFacingError.Recourse.RETRY
        val l = UserFacingError.Recourse.RETRY_LATER
        val b = UserFacingError.Recourse.BLOCKED
        return listOf(
            VariantExpectation(CancellationException("dropped"), "shell.cancelled", r, visible = false),
            VariantExpectation(CryptoException.InvalidLength("k", 32UL, 16UL), "crypto.invalidLength", b),
            VariantExpectation(CryptoException.InvalidParameter("p"), "crypto.invalidParameter", b),
            VariantExpectation(CryptoException.DecryptionFailed(), "crypto.decryptionFailed", b),
            VariantExpectation(CryptoException.EncryptionFailed(), "crypto.encryptionFailed", r),
            VariantExpectation(CryptoException.OutOfMemory(64UL), "crypto.outOfMemory", r),
            VariantExpectation(CryptoException.InvalidBase64(), "crypto.invalidBase64", b),
            VariantExpectation(CryptoException.InvalidHex(), "crypto.invalidHex", b),
            VariantExpectation(RecoveryException.UnknownWord("w"), "recovery.unknownWord", r),
            VariantExpectation(RecoveryException.BadChecksum(), "recovery.badChecksum", r),
            VariantExpectation(RecoveryException.WrongWordCount(12UL), "recovery.wrongWordCount", r),
            VariantExpectation(RecoveryException.NonAscii(), "recovery.nonAscii", r),
            VariantExpectation(RecoveryException.VerifierMismatch(), "recovery.verifierMismatch", r),
            VariantExpectation(CborException.FieldNotInOrdering("f"), "cbor.fieldNotInOrdering", b),
            VariantExpectation(CborException.Unencodable("u"), "cbor.unencodable", b),
            VariantExpectation(CborException.Malformed("m"), "cbor.malformed", b),
            VariantExpectation(CompressException.IncompleteDeflateStream(), "compress.incompleteDeflateStream", l),
            VariantExpectation(CompressException.Corrupt("c"), "compress.corrupt", l),
            VariantExpectation(CrdtException.DocumentBusy("d", "w"), "crdt.documentBusy", r),
            VariantExpectation(CrdtException.Undecodable("d", "w"), "crdt.undecodable", b),
            VariantExpectation(CrdtException.NotApplicable("d", "w"), "crdt.notApplicable", b),
            VariantExpectation(ApiException.Storage("s"), "api.storage", r),
            VariantExpectation(ApiException.Unauthorized("c", "d"), "api.unauthorized", b),
            VariantExpectation(ApiException.DeviceRevoked("d"), "api.deviceRevoked", b),
            VariantExpectation(ApiException.DeviceLimitReached("d"), "api.deviceLimitReached", b),
            VariantExpectation(ApiException.RateLimited(120UL, "d"), "api.rateLimited", l),
            VariantExpectation(ApiException.WritesDisabled("d"), "api.writesDisabled", l),
            VariantExpectation(ApiException.UpgradeRequired("1.0", "d"), "api.upgradeRequired", b),
            VariantExpectation(ApiException.BootstrapUnavailable(), "api.bootstrapUnavailable", l, visible = false),
            VariantExpectation(ApiException.MalformedResponse("/p", "w"), "api.malformedResponse", b),
            VariantExpectation(ApiException.InvalidClientIdentity("w"), "api.invalidClientIdentity", b),
            VariantExpectation(ApiException.BillingPortalUnavailable("d"), "api.billingPortalUnavailable", b),
            VariantExpectation(ApiException.NoMasterKey(), "api.noMasterKey", r),
            VariantExpectation(AuthException.InvalidState("a", "s"), "auth.invalidState", r),
            VariantExpectation(AuthException.MalformedToken("w"), "auth.malformedToken", b),
            VariantExpectation(AuthException.RefreshBlocked(1000UL), "auth.refreshBlocked", l),
            VariantExpectation(AuthException.SessionExpired(), "auth.sessionExpired", b),
            VariantExpectation(AuthException.NoSetupToken(), "auth.noSetupToken", r)
        )
    }

    private fun seamAndFeatureVariantCases(): List<VariantExpectation> {
        val r = UserFacingError.Recourse.RETRY
        val l = UserFacingError.Recourse.RETRY_LATER
        val b = UserFacingError.Recourse.BLOCKED
        return listOf(
            VariantExpectation(SecureStoreException.Locked(), "secureStore.locked", l),
            VariantExpectation(SecureStoreException.Denied("w"), "secureStore.denied", r),
            VariantExpectation(SecureStoreException.Failed("w"), "secureStore.failed", r),
            VariantExpectation(StorageException.NotOpen(), "storage.notOpen", r),
            VariantExpectation(StorageException.Migration(1u, "w"), "storage.migration", b),
            VariantExpectation(StorageException.MissingFts5(), "storage.missingFts5", b),
            VariantExpectation(StorageException.IndexRebuildRequired("w"), "storage.indexRebuildRequired", l),
            VariantExpectation(StorageException.Corrupt("/p"), "storage.corrupt", b),
            VariantExpectation(StorageException.ForeignSchema("/p"), "storage.foreignSchema", b),
            VariantExpectation(StorageException.OutOfSpace(100UL, 10UL), "storage.outOfSpace", r),
            VariantExpectation(StorageException.Failed("w"), "storage.failed", r),
            VariantExpectation(StorageException.NotFound("w"), "storage.notFound", b),
            VariantExpectation(StorageException.Invalid("w"), "storage.invalid", b),
            VariantExpectation(PropertyWriteException.Retyped("name", "text", "number"), "property.unrepresentable", r),
            VariantExpectation(PropertyWriteException.Storage(StorageException.NotFound("n")), "storage.notFound", b),
            VariantExpectation(TransportException.Offline(), "transport.offline", l),
            VariantExpectation(TransportException.Timeout(5000UL), "transport.timeout", r),
            VariantExpectation(TransportException.Tls("w"), "transport.tls", b),
            VariantExpectation(TransportException.Cancelled(), "transport.cancelled", r, visible = false),
            VariantExpectation(TransportException.Failed("w"), "transport.failed", r),
            VariantExpectation(TransportException.SocketClosed(1006u, "r"), "transport.socketClosed", l),
            VariantExpectation(TransportException.HandshakeRejected(403u), "transport.handshakeRejected", l),
            VariantExpectation(CaptureException.NotPermitted(), "capture.notPermitted", b),
            VariantExpectation(CaptureException.Restricted(), "capture.restricted", b),
            VariantExpectation(CaptureException.Cancelled(), "capture.cancelled", r, visible = false),
            VariantExpectation(CaptureException.Failed("w"), "capture.failed", r),
            VariantExpectation(NotificationException.NotPermitted(), "notification.notPermitted", b),
            VariantExpectation(NotificationException.LimitReached(), "notification.limitReached", b),
            VariantExpectation(NotificationException.Failed("w"), "notification.failed", r),
            VariantExpectation(BackgroundException.Unavailable(), "background.unavailable", b),
            VariantExpectation(BackgroundException.Failed("w"), "background.failed", l),
            VariantExpectation(LinkingException.InvalidQrPayload("w"), "linking.invalidQrPayload", r),
            VariantExpectation(LinkingException.InvalidLength("w", 32UL, 16UL), "linking.invalidLength", r),
            VariantExpectation(LinkingException.InvalidBase64("w"), "linking.invalidBase64", r),
            VariantExpectation(LinkingException.ScanMacInvalid(), "linking.scanMacInvalid", r),
            VariantExpectation(LinkingException.ConfirmMacInvalid(), "linking.confirmMacInvalid", b),
            VariantExpectation(LinkingException.InvalidVaultTransfer("w"), "linking.invalidVaultTransfer", b),
            VariantExpectation(LinkingException.SessionExpired(), "linking.sessionExpired", r),
            VariantExpectation(LinkingException.NotScanned(), "linking.notScanned", r),
            VariantExpectation(LinkingException.AlreadyScanned(), "linking.alreadyScanned", b),
            VariantExpectation(LinkingException.PollBudgetExhausted(5000UL), "linking.pollBudgetExhausted", l),
            VariantExpectation(SyncException.Locked(), "sync.locked", b),
            VariantExpectation(SyncException.UnknownNote("n1"), "sync.unknownNote", b),
            VariantExpectation(SyncException.AttachmentUnverified("dev1"), "sync.attachmentUnverified", b),
            VariantExpectation(SyncException.AttachmentCorrupt("w"), "sync.attachmentCorrupt", r),
            VariantExpectation(SyncException.UnsupportedCryptoVersion(99UL), "sync.unsupportedCryptoVersion", b)
        )
    }

    @Test
    fun delegatesEveryNestedVariant() {
        val nestedPairs =
            listOf(
                RecoveryException.Crypto(CryptoException.OutOfMemory(64UL)) to CryptoException.OutOfMemory(64UL),
                CrdtException.Storage(StorageException.OutOfSpace(10UL, 1UL)) to StorageException.OutOfSpace(10UL, 1UL),
                ApiException.Transport(TransportException.Offline()) to TransportException.Offline(),
                AuthException.Api(ApiException.DeviceRevoked("d")) to ApiException.DeviceRevoked("d"),
                AuthException.SecureStore(SecureStoreException.Locked()) to SecureStoreException.Locked(),
                AuthException.Crypto(CryptoException.DecryptionFailed()) to CryptoException.DecryptionFailed(),
                LinkingException.Crypto(CryptoException.InvalidHex()) to CryptoException.InvalidHex(),
                LinkingException.Cbor(CborException.Malformed("m")) to CborException.Malformed("m"),
                LinkingException.Api(ApiException.UpgradeRequired("2.0", "d")) to
                    ApiException.UpgradeRequired("2.0", "d"),
                LinkingException.SecureStore(SecureStoreException.Denied("d")) to SecureStoreException.Denied("d"),
                SyncException.Api(ApiException.WritesDisabled("d")) to ApiException.WritesDisabled("d"),
                SyncException.Storage(StorageException.NotOpen()) to StorageException.NotOpen(),
                SyncException.SecureStore(SecureStoreException.Failed("f")) to SecureStoreException.Failed("f"),
                SyncException.Crypto(CryptoException.InvalidBase64()) to CryptoException.InvalidBase64(),
                SyncException.Auth(AuthException.SessionExpired()) to AuthException.SessionExpired()
            )

        for ((wrapped, inner) in nestedPairs) {
            assertEquals(mapping.userFacing(inner), mapping.userFacing(wrapped))
        }
    }

    @Test
    fun splitsApiStatusAt399_408_499_500() {
        val status399 = mapping.userFacing(ApiException.Status(399u, null, "d"))
        val status408 = mapping.userFacing(ApiException.Status(408u, null, "d"))
        val status499 = mapping.userFacing(ApiException.Status(499u, "BAD", "d"))
        val status500 = mapping.userFacing(ApiException.Status(500u, null, "d"))

        assertEquals(ErrorCode("api.statusRefused"), status399.code)
        assertEquals(UserFacingError.Recourse.BLOCKED, status399.recourse)

        assertEquals(ErrorCode("api.statusServerFault"), status408.code)
        assertEquals(UserFacingError.Recourse.RETRY_LATER, status408.recourse)

        assertEquals(ErrorCode("api.statusRefused"), status499.code)
        assertEquals(UserFacingError.Recourse.BLOCKED, status499.recourse)

        assertEquals(ErrorCode("api.statusServerFault"), status500.code)
        assertEquals(UserFacingError.Recourse.RETRY_LATER, status500.recourse)
    }

    @Test
    fun splitsPaymentRequiredByVaultLimitCode() {
        val vaultLimit = mapping.userFacing(ApiException.PaymentRequired("SYNC_VAULT_LIMIT_EXCEEDED", "d"))
        val generic = mapping.userFacing(ApiException.PaymentRequired(null, "d"))
        val otherCode = mapping.userFacing(ApiException.PaymentRequired("PLAN_EXPIRED", "d"))

        assertEquals(ErrorCode("api.vaultLimitReached"), vaultLimit.code)
        assertEquals(UserFacingError.Recourse.BLOCKED, vaultLimit.recourse)

        assertEquals(ErrorCode("api.paymentRequired"), generic.code)
        assertEquals(UserFacingError.Recourse.BLOCKED, generic.recourse)

        assertEquals(ErrorCode("api.paymentRequired"), otherCode.code)

        val namedLimit =
            VaultPlanFullException.naming(
                "Work",
                SyncException.Api(ApiException.PaymentRequired("SYNC_VAULT_LIMIT_EXCEEDED", "d"))
            )
        assertTrue(namedLimit is VaultPlanFullException)
        val mappedNamed = mapping.userFacing(namedLimit)
        assertEquals(ErrorCode("api.vaultLimitReached"), mappedNamed.code)
        assertTrue(mappedNamed.title.contains("Work"))

        val untouched =
            VaultPlanFullException.naming("Work", SyncException.Api(ApiException.PaymentRequired("OTHER", "d")))
        assertTrue(untouched is SyncException.Api)
    }

    @Test
    fun mapsLinkingNoAnswerAndSpecificServerLinkingRefusals() {
        assertEquals(ErrorCode("linking.noAnswer"), mapping.linkingNoAnswer.code)
        assertEquals(UserFacingError.Recourse.RETRY, mapping.linkingNoAnswer.recourse)

        fun server(status: UShort, code: String): UserFacingError =
            mapping.userFacing(LinkingException.Api(ApiException.Status(status, code, "detail")))

        val mismatch = server(403u, "LINKING_ACCOUNT_MISMATCH")
        assertEquals(ErrorCode("linking.accountMismatch"), mismatch.code)
        assertEquals(UserFacingError.Recourse.BLOCKED, mismatch.recourse)

        assertEquals(ErrorCode("linking.sessionExpired"), server(410u, "LINKING_SESSION_EXPIRED").code)
        assertEquals(ErrorCode("linking.scanMacInvalid"), server(403u, "LINKING_SECRET_INVALID").code)
        assertEquals(ErrorCode("linking.codeTaken"), server(409u, "LINKING_CONCURRENT_ATTEMPT").code)
        assertEquals(ErrorCode("linking.codeInactive"), server(409u, "LINKING_INVALID_TRANSITION").code)
        assertEquals(ErrorCode("linking.codeInactive"), server(404u, "LINKING_SESSION_NOT_FOUND").code)
    }

    @Test
    fun funnelLogsFaultAndReturnsUnrecognisedForUnknownAndUnmappedErrors() {
        val plain = mapping.userFacing(IllegalStateException("secret-state"))
        val invalid = mapping.userFacing(IllegalArgumentException("secret-input"))
        val manifest = mapping.userFacing(ManifestException.BadSignature("dev-1"))
        val semantic = mapping.userFacing(SemanticException.Unavailable())

        for (mapped in listOf(plain, invalid, manifest, semantic)) {
            assertEquals(ErrorCode("shell.unrecognised"), mapped.code)
            assertEquals(UserFacingError.Recourse.RETRY, mapped.recourse)
            assertTrue(mapped.isUserVisible)
        }
        assertEquals(4, logged.size)
        assertTrue(
            logged.all {
                it ==
                    (LogLevel.FAULT to "unrecognised error reached the shell [code=shell.unrecognised]")
            }
        )
    }

    @Test
    fun payloadSweepNeverEchoesAnyFieldValueInTitleOrGuidance() {
        val marker = "PAYLOAD-7f3a"
        val allWithPayloads = corePayloadErrors(marker) + seamPayloadErrors(marker)
        for (error in allWithPayloads) {
            val mapped = mapping.userFacing(error)
            assertFalse("title echoed payload for ${error::class}", mapped.title.contains(marker))
            assertFalse(
                "guidance echoed payload for ${error::class}",
                mapped.guidance?.contains(marker) == true
            )
            assertFalse("text echoed payload for ${error::class}", mapped.text.contains(marker))
        }
    }

    private fun corePayloadErrors(marker: String): List<Throwable> = listOf(
        CryptoException.InvalidLength(marker, 1UL, 2UL),
        CryptoException.InvalidParameter(marker),
        RecoveryException.UnknownWord(marker),
        CborException.FieldNotInOrdering(marker),
        CborException.Unencodable(marker),
        CborException.Malformed(marker),
        CompressException.Corrupt(marker),
        CrdtException.DocumentBusy(marker, marker),
        CrdtException.Undecodable(marker, marker),
        CrdtException.NotApplicable(marker, marker),
        ApiException.Storage(marker),
        ApiException.Unauthorized(marker, marker),
        ApiException.DeviceRevoked(marker),
        ApiException.DeviceLimitReached(marker),
        ApiException.RateLimited(120UL, marker),
        ApiException.WritesDisabled(marker),
        ApiException.UpgradeRequired(marker, marker),
        ApiException.Status(400u, marker, marker),
        ApiException.Status(503u, marker, marker),
        ApiException.MalformedResponse(marker, marker),
        ApiException.InvalidClientIdentity(marker),
        ApiException.PaymentRequired(marker, marker),
        ApiException.PaymentRequired("SYNC_VAULT_LIMIT_EXCEEDED", marker),
        ApiException.BillingPortalUnavailable(marker),
        AuthException.InvalidState(marker, marker),
        AuthException.MalformedToken(marker)
    )

    private fun seamPayloadErrors(marker: String): List<Throwable> = listOf(
        SecureStoreException.Denied(marker),
        SecureStoreException.Failed(marker),
        StorageException.Migration(1u, marker),
        StorageException.IndexRebuildRequired(marker),
        StorageException.Corrupt(marker),
        StorageException.ForeignSchema(marker),
        StorageException.Failed(marker),
        StorageException.NotFound(marker),
        StorageException.Invalid(marker),
        TransportException.Tls(marker),
        TransportException.Failed(marker),
        TransportException.SocketClosed(1006u, marker),
        CaptureException.Failed(marker),
        NotificationException.Failed(marker),
        BackgroundException.Failed(marker),
        LinkingException.InvalidQrPayload(marker),
        LinkingException.InvalidLength(marker, 1UL, 2UL),
        LinkingException.InvalidBase64(marker),
        LinkingException.InvalidVaultTransfer(marker),
        SyncException.UnknownNote(marker),
        SyncException.AttachmentUnverified(marker),
        SyncException.AttachmentCorrupt(marker),
        PropertyWriteException.Retyped(marker, marker, marker),
        ManifestException.Malformed(marker),
        IllegalStateException(marker)
    )

    @Test
    fun coreExceptionHandlerLogsCodeOnlyForCoreExceptionsAndRethrowsOthers() {
        val handlerLogs = mutableListOf<Pair<LogLevel, String>>()
        var fallbackThrowable: Throwable? = null
        val handler =
            coreExceptionHandler(
                mapping = { mapping },
                log = Log.capturing { level, line -> handlerLogs.add(level to line) },
                fallback = { _, t -> fallbackThrowable = t }
            )

        handler.handleException(EmptyCoroutineContext, RecoveryException.UnknownWord("secret-word"))
        assertNull(fallbackThrowable)
        assertEquals(
            listOf(LogLevel.FAULT to "uncaught core error [code=recovery.unknownWord]"),
            handlerLogs
        )
        assertFalse(handlerLogs.single().second.contains("secret-word"))

        val runtimeError = IllegalArgumentException("bug")
        handler.handleException(EmptyCoroutineContext, runtimeError)
        assertEquals(runtimeError, fallbackThrowable)
    }
}
