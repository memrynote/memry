package com.memrynote.app.device

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.memrynote.app.core.AndroidErrorStrings
import com.memrynote.app.core.ErrorMapping
import com.memrynote.app.core.Log
import com.memrynote.app.core.RateLimitWait
import com.memrynote.app.core.ThisDevice
import com.memrynote.core.ApiException
import com.memrynote.core.AuthException
import com.memrynote.core.BackgroundException
import com.memrynote.core.CaptureException
import com.memrynote.core.CborException
import com.memrynote.core.CompressException
import com.memrynote.core.CrdtException
import com.memrynote.core.CryptoException
import com.memrynote.core.LinkingException
import com.memrynote.core.NotificationException
import com.memrynote.core.RecoveryException
import com.memrynote.core.SecureStoreException
import com.memrynote.core.StorageException
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import kotlinx.coroutines.CancellationException
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ErrorCopyDeviceTest {
    private data class ExpectedCopy(val error: Throwable, val title: String, val guidance: String?)

    @Test
    fun resolvesEveryErrorSentenceFromRealResources() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val strings = AndroidErrorStrings(context)
        val mapping = ErrorMapping(strings, ThisDevice(context), Log.capturing { _, _ -> })

        val cases =
            shellAndCryptoCases +
                payloadAndCrdtCases +
                apiCases +
                authAndSecureStoreCases +
                storageAndTransportCases +
                deviceSeamCases +
                linkingAndSyncCases

        for (case in cases) {
            val mapped = mapping.userFacing(case.error)
            assertEquals("title for ${mapped.code.text}", case.title, mapped.title)
            assertEquals("guidance for ${mapped.code.text}", case.guidance, mapped.guidance)
        }

        assertEquals("Memry did not hear back about that code.", mapping.linkingNoAnswer.title)
        assertEquals(
            "Check your connection and that your other device still shows the code, then try again.",
            mapping.linkingNoAnswer.guidance
        )

        assertRateLimitCopy(strings)
    }

    private fun assertRateLimitCopy(strings: AndroidErrorStrings) {
        val checks =
            listOf(
                null to "Nothing has been lost. Try again in a little while.",
                43UL to "Nothing has been lost. Try again in a moment.",
                60UL to "Nothing has been lost. Try again in about 1 minute.",
                2358UL to "Nothing has been lost. Try again in about 40 minutes.",
                3600UL to "Nothing has been lost. Try again in about 1 hour.",
                3601UL to "Nothing has been lost. Try again in about 2 hours."
            )
        for ((seconds, expected) in checks) {
            assertEquals(expected, RateLimitWait(seconds).guidance(strings))
        }
    }

    private val shellAndCryptoCases: List<ExpectedCopy> = listOf(
        ExpectedCopy(CancellationException("cancelled"), "Cancelled.", null),
        ExpectedCopy(
            IllegalStateException("unknown"),
            "Memry hit a problem it could not identify.",
            "As far as Memry can tell nothing was changed. " +
                "Try again; if it keeps happening it is worth reporting."
        ),
        ExpectedCopy(
            CryptoException.InvalidLength("k", 32UL, 16UL),
            "Memry could not read that data.",
            "It was not the size Memry expected. Nothing on this device was changed."
        ),
        ExpectedCopy(
            CryptoException.InvalidParameter("p"),
            "Memry could not complete that.",
            "Nothing on this device was changed."
        ),
        ExpectedCopy(
            CryptoException.DecryptionFailed(),
            "Memry could not decrypt that item.",
            "It was encrypted with a different key, or it was altered. Your other notes are unaffected."
        ),
        ExpectedCopy(
            CryptoException.EncryptionFailed(),
            "Memry could not encrypt that change.",
            "It was not saved. Try again."
        ),
        ExpectedCopy(
            CryptoException.OutOfMemory(64UL),
            "Your device ran out of memory while unlocking.",
            "Your recovery phrase was correct. Close a few apps, then try again."
        ),
        ExpectedCopy(
            CryptoException.InvalidBase64(),
            "Memry could not read an encoded value.",
            "It was not valid base64. Nothing on this device was changed."
        ),
        ExpectedCopy(
            CryptoException.InvalidHex(),
            "Memry could not read an encoded value.",
            "It was not valid hexadecimal. Nothing on this device was changed."
        )
    )

    private val payloadAndCrdtCases: List<ExpectedCopy> = listOf(
        ExpectedCopy(
            RecoveryException.UnknownWord("w"),
            "One of those words is not in Memry's word list.",
            "Check each word for a typo. A recovery phrase only uses words from that list."
        ),
        ExpectedCopy(
            RecoveryException.BadChecksum(),
            "Every word is real, but that is not a phrase Memry issued.",
            "A word is probably mistyped or out of order. Check it against the phrase you saved."
        ),
        ExpectedCopy(
            RecoveryException.WrongWordCount(12UL),
            "A recovery phrase is 24 words.",
            "Check for a missing or repeated word."
        ),
        ExpectedCopy(
            RecoveryException.NonAscii(),
            "That phrase contains characters Memry cannot use.",
            "Recovery phrases are plain English letters. Retype it without accents or another alphabet."
        ),
        ExpectedCopy(
            RecoveryException.VerifierMismatch(),
            "That is a valid recovery phrase, but not this account's.",
            "Check you are signed in to the right account, or use the phrase you saved for it."
        ),
        ExpectedCopy(
            CborException.FieldNotInOrdering("f"),
            "Memry could not prepare that item for sync.",
            "It holds a field this version does not know how to send. Updating Memry may fix it."
        ),
        ExpectedCopy(
            CborException.Unencodable("u"),
            "Memry could not prepare that item for sync.",
            "A value in it could not be encoded. It stays on this device and was not lost."
        ),
        ExpectedCopy(
            CborException.Malformed("m"),
            "Memry could not read an item that arrived.",
            "It was not in a shape this version understands. Updating Memry may fix it."
        ),
        ExpectedCopy(
            CompressException.IncompleteDeflateStream(),
            "That note arrived incomplete.",
            "Memry declined to overwrite your copy with it. It will be fetched again on the next sync."
        ),
        ExpectedCopy(
            CompressException.Corrupt("c"),
            "That note's contents could not be unpacked.",
            "Memry left the copy on this device as it is. It will be fetched again on the next sync."
        ),
        ExpectedCopy(
            CrdtException.DocumentBusy("d", "w"),
            "That note is busy.",
            "Another change to it is still being saved. Try again in a moment."
        ),
        ExpectedCopy(
            CrdtException.Undecodable("d", "w"),
            "Memry could not read a change that arrived for that note.",
            "The note on this device was left as it is."
        ),
        ExpectedCopy(
            CrdtException.NotApplicable("d", "w"),
            "Memry could not apply a change to that note.",
            "The note on this device was left as it is."
        )
    )

    private val apiCases: List<ExpectedCopy> = listOf(
        ExpectedCopy(
            ApiException.Storage("s"),
            "This device could not read its own Memry database.",
            "Restart Memry. If it keeps happening, free up storage space on this device."
        ),
        ExpectedCopy(
            ApiException.Unauthorized("c", "d"),
            "Memry is no longer signed in on this device.",
            "Sign in again to continue."
        ),
        ExpectedCopy(
            ApiException.DeviceRevoked("d"),
            "This device's access to your account was revoked.",
            "Its copy of your vault has been removed. Sign in again to use Memry here."
        ),
        ExpectedCopy(
            ApiException.DeviceLimitReached("d"),
            "Your account is signed in on too many devices.",
            "Revoke a device you no longer use (Settings → Account → Devices on a signed-in device). " +
                "Then sign in again on this device."
        ),
        ExpectedCopy(
            ApiException.RateLimited(120UL, "d"),
            "Memry is being asked to slow down.",
            "Nothing has been lost. Try again in about 2 minutes."
        ),
        ExpectedCopy(
            ApiException.WritesDisabled("d"),
            "Memry is read-only right now.",
            "Your changes are saved on this device and will sync once writing is available again."
        ),
        ExpectedCopy(
            ApiException.UpgradeRequired("1.0", "d"),
            "This version of Memry is too old to sync.",
            "Update Memry from Google Play to start syncing again."
        ),
        ExpectedCopy(ApiException.BootstrapUnavailable(), "Memry is syncing the ordinary way.", null),
        ExpectedCopy(
            ApiException.Status(500u, null, "d"),
            "The Memry server could not handle that request.",
            "Nothing was lost. Try again in a few minutes."
        ),
        ExpectedCopy(
            ApiException.Status(400u, null, "d"),
            "The Memry server refused that request.",
            "Repeating it will not change the answer. Updating Memry may fix it."
        ),
        ExpectedCopy(
            ApiException.MalformedResponse("/p", "w"),
            "Memry could not read the server's answer.",
            "Nothing was changed. Updating Memry may fix it."
        ),
        ExpectedCopy(
            ApiException.InvalidClientIdentity("w"),
            "This copy of Memry cannot identify itself to the server.",
            "Reinstalling Memry from Google Play should fix it."
        ),
        ExpectedCopy(
            ApiException.PaymentRequired("SYNC_VAULT_LIMIT_EXCEEDED", "d"),
            "Your plan has no room for another synced vault.",
            "This vault stays on this device. Choose a larger plan, or delete a vault you no longer sync."
        ),
        ExpectedCopy(
            ApiException.PaymentRequired(null, "d"),
            "Sync needs a plan.",
            "Your notes stay on this device. Choose a plan in Settings to sync them."
        ),
        ExpectedCopy(
            ApiException.BillingPortalUnavailable("d"),
            "This subscription is not managed on memrynote.com.",
            "Manage it where you subscribed: in Google Play under Payments and subscriptions, " +
                "or in the Apple Account settings of an iPhone or iPad."
        ),
        ExpectedCopy(
            ApiException.NoMasterKey(),
            "This device is not unlocked for your account yet.",
            "Enter your recovery phrase, or link this device from another device, then try again."
        )
    )

    private val authAndSecureStoreCases: List<ExpectedCopy> = listOf(
        ExpectedCopy(
            AuthException.InvalidState("a", "s"),
            "Memry could not do that from where it is.",
            "Nothing has changed and nothing is lost. Start that step again."
        ),
        ExpectedCopy(
            AuthException.MalformedToken("w"),
            "Memry's stored sign-in details are unreadable.",
            "Sign in again to replace them."
        ),
        ExpectedCopy(
            AuthException.RefreshBlocked(1000UL),
            "Memry is waiting before it reconnects your account.",
            "There is nothing to do. It will retry on its own shortly."
        ),
        ExpectedCopy(AuthException.SessionExpired(), "Your session has expired.", "Sign in again to continue."),
        ExpectedCopy(
            AuthException.NoSetupToken(),
            "Memry could not finish setting up this device.",
            "Start sign-in again from the beginning."
        ),
        ExpectedCopy(
            SecureStoreException.Locked(),
            "Memry cannot reach its keys until this device is unlocked.",
            "Unlock this device, then open Memry again. Your vault is still here."
        ),
        ExpectedCopy(
            SecureStoreException.Denied("w"),
            "Android refused Memry access to its key store.",
            "Close Memry and open it again. If it keeps happening, restart this device."
        ),
        ExpectedCopy(
            SecureStoreException.Failed("w"),
            "Memry could not read its keys from the key store.",
            "Close Memry and open it again."
        )
    )

    private val storageAndTransportCases: List<ExpectedCopy> = listOf(
        ExpectedCopy(StorageException.NotOpen(), "Memry's database is not open yet.", "Wait a moment, then try again."),
        ExpectedCopy(
            StorageException.Migration(1u, "w"),
            "Memry could not upgrade its database.",
            "Your notes are untouched and still at the previous version. Updating Memry may fix it."
        ),
        ExpectedCopy(
            StorageException.MissingFts5(),
            "Search is unavailable in this build of Memry.",
            "Everything else works. Reinstalling Memry from Google Play should restore search."
        ),
        ExpectedCopy(
            StorageException.IndexRebuildRequired("w"),
            "Memry is rebuilding its search index.",
            "Your notes are safe. Search results will be incomplete until it finishes."
        ),
        ExpectedCopy(
            StorageException.Corrupt("/p"),
            "Memry's database is damaged.",
            "Close Memry and open it again. If it keeps happening, restore from your last backup or sync."
        ),
        ExpectedCopy(
            StorageException.ForeignSchema("/p"),
            "That folder holds a database from another version of Memry.",
            "Nothing was changed. Choose a different vault."
        ),
        ExpectedCopy(
            StorageException.OutOfSpace(10UL, 1UL),
            "This device is out of storage.",
            "Free up some space, then try again. Nothing was lost."
        ),
        ExpectedCopy(
            StorageException.Failed("w"),
            "Memry could not read or write its database.",
            "Close Memry and open it again."
        ),
        ExpectedCopy(
            StorageException.NotFound("w"),
            "That item is no longer in this vault.",
            "It may have been deleted on another device. Nothing was changed."
        ),
        ExpectedCopy(
            StorageException.Invalid("w"),
            "Memry could not make that change.",
            "Nothing was changed. Check the value and try again."
        ),
        ExpectedCopy(
            TransportException.Offline(),
            "You are offline.",
            "Memry will sync when the connection is back. Your changes are saved on this device."
        ),
        ExpectedCopy(
            TransportException.Timeout(5000UL),
            "The Memry server took too long to answer.",
            "Try again, or wait for the next sync."
        ),
        ExpectedCopy(
            TransportException.Tls("w"),
            "Memry could not verify the server's certificate.",
            "Memry stopped rather than send anything. This can happen on networks that inspect traffic."
        ),
        ExpectedCopy(TransportException.Cancelled(), "That request was cancelled.", null),
        ExpectedCopy(
            TransportException.Failed("w"),
            "Memry could not reach the server.",
            "Try again, or wait for the next sync."
        ),
        ExpectedCopy(
            TransportException.SocketClosed(1006u, "r"),
            "Memry's live connection closed.",
            "It will reconnect on its own. Your changes are saved on this device."
        ),
        ExpectedCopy(
            TransportException.HandshakeRejected(403u),
            "Memry's live connection was refused.",
            "Your changes are saved on this device and sync on the next pass."
        )
    )

    private val deviceSeamCases: List<ExpectedCopy> = listOf(
        ExpectedCopy(
            CaptureException.NotPermitted(),
            "Memry does not have camera access.",
            "Allow the camera in Settings, or type the linking code instead."
        ),
        ExpectedCopy(
            CaptureException.Restricted(),
            "Camera access is blocked on this device.",
            "A device policy controls it, so you cannot turn it on yourself. Type the linking code instead."
        ),
        ExpectedCopy(CaptureException.Cancelled(), "Scanning was cancelled.", null),
        ExpectedCopy(
            CaptureException.Failed("w"),
            "The camera could not start.",
            "Try again, or type the linking code instead."
        ),
        ExpectedCopy(
            NotificationException.NotPermitted(),
            "Memry cannot send you reminders.",
            "Allow notifications in Settings. Your reminders are kept and will be scheduled if you do."
        ),
        ExpectedCopy(
            NotificationException.LimitReached(),
            "Android limits how many reminders can be scheduled at a time.",
            "Memry scheduled the soonest ones and kept the rest, scheduling them as those pass."
        ),
        ExpectedCopy(NotificationException.Failed("w"), "Memry could not schedule that reminder.", "Try again."),
        ExpectedCopy(
            BackgroundException.Unavailable(),
            "Background activity is restricted for Memry.",
            "Memry will only sync while it is open. " +
                "Allow background usage for Memry in Settings to sync in the background."
        ),
        ExpectedCopy(
            BackgroundException.Failed("w"),
            "A background sync did not finish.",
            "Memry will try again the next time it runs."
        )
    )

    private val linkingAndSyncCases: List<ExpectedCopy> = listOf(
        ExpectedCopy(
            LinkingException.InvalidQrPayload("w"),
            "That is not a Memry linking code.",
            "Scan the code your other device is showing, or paste it exactly as it appears."
        ),
        ExpectedCopy(
            LinkingException.InvalidLength("w", 32UL, 16UL),
            "That linking code is not the right size.",
            "Part of it is missing or was altered. Show a new code on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.InvalidBase64("w"),
            "Memry could not read part of that linking code.",
            "It may have been copied incompletely. Show a new code on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.ScanMacInvalid(),
            "That code is not the one your other device is showing.",
            "Show a new code on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.ConfirmMacInvalid(),
            "Memry could not verify that device.",
            "The two devices did not agree on a key, so nothing was transferred. " +
                "Start the link again on another device."
        ),
        ExpectedCopy(
            LinkingException.InvalidVaultTransfer("w"),
            "Your other device's vault list did not arrive intact.",
            "Nothing was unlocked on this device. Start the link again on another device."
        ),
        ExpectedCopy(
            LinkingException.SessionExpired(),
            "That linking code has expired.",
            "Codes are only good for a few minutes. Show a new one on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.NotScanned(),
            "Memry has no linking code to check yet.",
            "Scan the code your other device is showing to start."
        ),
        ExpectedCopy(
            LinkingException.AlreadyScanned(),
            "Memry is already linking with a code you scanned.",
            "Finish that link on another device, or stop it here and scan a new code."
        ),
        ExpectedCopy(
            LinkingException.PollBudgetExhausted(5000UL),
            "Memry is checking with the server too often.",
            "It will check again shortly. Nothing has been lost."
        ),
        ExpectedCopy(
            LinkingException.Api(ApiException.Status(403u, "LINKING_ACCOUNT_MISMATCH", "")),
            "This device is signed in to a different Memry account.",
            "The code came from a device on another account. Sign in here with that device's account, " +
                "or show a code on a device signed in to this account."
        ),
        ExpectedCopy(
            LinkingException.Api(ApiException.Status(410u, "LINKING_SESSION_EXPIRED", "")),
            "That linking code has expired.",
            "Codes are only good for a few minutes. Show a new one on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.Api(ApiException.Status(403u, "LINKING_SECRET_INVALID", "")),
            "That code is not the one your other device is showing.",
            "Show a new code on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.Api(ApiException.Status(409u, "LINKING_CONCURRENT_ATTEMPT", "")),
            "Another device already used that linking code.",
            "Show a new code on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.Api(ApiException.Status(409u, "LINKING_INVALID_TRANSITION", "")),
            "That linking code is no longer active.",
            "It was used, cancelled, or replaced by a newer one. Show a new code on your other device and scan it."
        ),
        ExpectedCopy(
            LinkingException.Api(ApiException.Status(404u, "LINKING_SESSION_NOT_FOUND", "")),
            "That linking code is no longer active.",
            "It was used, cancelled, or replaced by a newer one. Show a new code on your other device and scan it."
        ),
        ExpectedCopy(
            SyncException.Locked(),
            "This device holds no key for your account.",
            "Nothing has been lost. Unlock Memry on this device before it can download your notes."
        ),
        ExpectedCopy(
            SyncException.UnknownNote("n1"),
            "This vault has no record of that note.",
            "It may have been deleted on another device. Nothing else was changed."
        ),
        ExpectedCopy(
            SyncException.AttachmentUnverified("dev1"),
            "This attachment could not be verified.",
            "Memry will not open a file it cannot confirm came from one of your devices. " +
                "Your note is unchanged."
        ),
        ExpectedCopy(
            SyncException.AttachmentCorrupt("w"),
            "This attachment did not download correctly.",
            "The file was incomplete or damaged in transit. Try again."
        ),
        ExpectedCopy(
            SyncException.UnsupportedCryptoVersion(99UL),
            "This version of Memry is too old to read your synced data.",
            "Update Memry from Google Play to continue syncing."
        )
    )
}
