package com.memrynote.app.core

import android.annotation.SuppressLint
import android.content.Context
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import com.memrynote.app.R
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
import com.memrynote.core.PropertyWriteException
import com.memrynote.core.RecoveryException
import com.memrynote.core.SecureStoreException
import com.memrynote.core.StorageException
import com.memrynote.core.SyncException
import com.memrynote.core.TransportException
import kotlinx.coroutines.CancellationException

data class UserFacingError(
    val code: ErrorCode,
    val title: String,
    val guidance: String?,
    val recourse: Recourse,
    val isUserVisible: Boolean
) {
    enum class Recourse {
        RETRY,
        RETRY_LATER,
        BLOCKED
    }

    val text: String
        get() = if (guidance == null) title else "$title $guidance"
}

class VaultPlanFullException(val vaultName: String) : Exception() {
    override fun equals(other: Any?): Boolean = other is VaultPlanFullException && other.vaultName == vaultName

    override fun hashCode(): Int = vaultName.hashCode()

    companion object {
        private const val SYNC_VAULT_LIMIT_EXCEEDED = "SYNC_VAULT_LIMIT_EXCEEDED"

        fun naming(vaultName: String, error: Throwable): Throwable {
            val api =
                when (error) {
                    is ApiException -> error
                    is SyncException.Api -> error.source
                    else -> null
                }
            return if (api is ApiException.PaymentRequired && api.code == SYNC_VAULT_LIMIT_EXCEEDED) {
                VaultPlanFullException(vaultName)
            } else {
                error
            }
        }
    }
}

fun interface ErrorStrings {
    fun get(@StringRes id: Int, vararg args: Any): String

    @SuppressLint("ResourceType")
    fun quantity(@PluralsRes id: Int, quantity: Int, vararg args: Any): String = get(id, quantity, *args)
}

class AndroidErrorStrings(private val context: Context) : ErrorStrings {
    override fun get(@StringRes id: Int, vararg args: Any): String =
        if (args.isEmpty()) context.getString(id) else context.getString(id, *args)

    override fun quantity(@PluralsRes id: Int, quantity: Int, vararg args: Any): String = if (args.isEmpty()) {
        context.resources.getQuantityString(id, quantity)
    } else {
        context.resources.getQuantityString(id, quantity, *args)
    }
}

@Suppress("TooManyFunctions")
class ErrorMapping(internal val strings: ErrorStrings, private val log: Log = Log.core) {
    val cancelled: UserFacingError
        get() =
            copy(
                code = ErrorCode("shell.cancelled"),
                title = strings.get(R.string.error_shell_cancelled_title),
                guidance = null,
                recourse = UserFacingError.Recourse.RETRY,
                visible = false
            )

    val unrecognised: UserFacingError
        get() =
            copy(
                code = ErrorCode("shell.unrecognised"),
                title = strings.get(R.string.error_shell_unrecognised_title),
                guidance = strings.get(R.string.error_shell_unrecognised_guidance),
                recourse = UserFacingError.Recourse.RETRY
            )

    val linkingNoAnswer: UserFacingError
        get() =
            copy(
                code = ErrorCode("linking.noAnswer"),
                title = strings.get(R.string.error_linking_no_answer_title),
                guidance = strings.get(R.string.error_linking_no_answer_guidance),
                recourse = UserFacingError.Recourse.RETRY
            )

    fun vaultMergeBlocked(targetName: String): UserFacingError = copy(
        code = ErrorCode("vault.mergeBlocked"),
        title = strings.get(R.string.error_vault_merge_blocked_title, targetName),
        guidance = strings.get(R.string.error_vault_merge_blocked_guidance),
        recourse = UserFacingError.Recourse.RETRY
    )

    internal fun copy(
        code: ErrorCode,
        title: String,
        guidance: String? = null,
        recourse: UserFacingError.Recourse = UserFacingError.Recourse.BLOCKED,
        visible: Boolean = true
    ): UserFacingError = UserFacingError(
        code = code,
        title = title,
        guidance = guidance,
        recourse = recourse,
        isUserVisible = visible
    )

    fun userFacing(error: Throwable): UserFacingError {
        if (error is VaultPlanFullException) {
            return userFacing(error)
        }
        val mapped = mappedCoreError(error) ?: mappedSeamError(error)
        return when {
            mapped != null -> mapped

            error is CancellationException -> cancelled

            else -> {
                val fallback = unrecognised
                log.fault("unrecognised error reached the shell", LogDetail.Code(fallback.code))
                fallback
            }
        }
    }

    private fun mappedCoreError(error: Throwable): UserFacingError? = when (error) {
        is CryptoException -> userFacing(error)
        is RecoveryException -> userFacing(error)
        is CborException -> userFacing(error)
        is CompressException -> userFacing(error)
        is CrdtException -> userFacing(error)
        is ApiException -> userFacing(error)
        is AuthException -> userFacing(error)
        is LinkingException -> userFacing(error)
        is SyncException -> userFacing(error)
        else -> null
    }

    private fun mappedSeamError(error: Throwable): UserFacingError? = when (error) {
        is SecureStoreException -> userFacing(error)
        is StorageException -> userFacing(error)
        is PropertyWriteException -> userFacing(error)
        is TransportException -> userFacing(error)
        is CaptureException -> userFacing(error)
        is NotificationException -> userFacing(error)
        is BackgroundException -> userFacing(error)
        else -> null
    }

    fun userFacing(error: CryptoException): UserFacingError = when (error) {
        is CryptoException.InvalidLength ->
            copy(
                ErrorCode("crypto.invalidLength"),
                strings.get(R.string.error_crypto_invalid_length_title),
                strings.get(R.string.error_crypto_invalid_length_guidance)
            )

        is CryptoException.InvalidParameter ->
            copy(
                ErrorCode("crypto.invalidParameter"),
                strings.get(R.string.error_crypto_invalid_parameter_title),
                strings.get(R.string.error_crypto_invalid_parameter_guidance)
            )

        is CryptoException.DecryptionFailed ->
            copy(
                ErrorCode("crypto.decryptionFailed"),
                strings.get(R.string.error_crypto_decryption_failed_title),
                strings.get(R.string.error_crypto_decryption_failed_guidance)
            )

        is CryptoException.EncryptionFailed ->
            copy(
                ErrorCode("crypto.encryptionFailed"),
                strings.get(R.string.error_crypto_encryption_failed_title),
                strings.get(R.string.error_crypto_encryption_failed_guidance),
                UserFacingError.Recourse.RETRY
            )

        is CryptoException.OutOfMemory ->
            copy(
                ErrorCode("crypto.outOfMemory"),
                strings.get(R.string.error_crypto_out_of_memory_title),
                strings.get(R.string.error_crypto_out_of_memory_guidance),
                UserFacingError.Recourse.RETRY
            )

        is CryptoException.InvalidBase64 ->
            copy(
                ErrorCode("crypto.invalidBase64"),
                strings.get(R.string.error_crypto_invalid_base64_title),
                strings.get(R.string.error_crypto_invalid_base64_guidance)
            )

        is CryptoException.InvalidHex ->
            copy(
                ErrorCode("crypto.invalidHex"),
                strings.get(R.string.error_crypto_invalid_hex_title),
                strings.get(R.string.error_crypto_invalid_hex_guidance)
            )
    }

    fun userFacing(error: RecoveryException): UserFacingError = when (error) {
        is RecoveryException.UnknownWord ->
            copy(
                ErrorCode("recovery.unknownWord"),
                strings.get(R.string.error_recovery_unknown_word_title),
                strings.get(R.string.error_recovery_unknown_word_guidance),
                UserFacingError.Recourse.RETRY
            )

        is RecoveryException.BadChecksum ->
            copy(
                ErrorCode("recovery.badChecksum"),
                strings.get(R.string.error_recovery_bad_checksum_title),
                strings.get(R.string.error_recovery_bad_checksum_guidance),
                UserFacingError.Recourse.RETRY
            )

        is RecoveryException.WrongWordCount ->
            copy(
                ErrorCode("recovery.wrongWordCount"),
                strings.get(R.string.error_recovery_wrong_word_count_title),
                strings.get(R.string.error_recovery_wrong_word_count_guidance),
                UserFacingError.Recourse.RETRY
            )

        is RecoveryException.NonAscii ->
            copy(
                ErrorCode("recovery.nonAscii"),
                strings.get(R.string.error_recovery_non_ascii_title),
                strings.get(R.string.error_recovery_non_ascii_guidance),
                UserFacingError.Recourse.RETRY
            )

        is RecoveryException.VerifierMismatch ->
            copy(
                ErrorCode("recovery.verifierMismatch"),
                strings.get(R.string.error_recovery_verifier_mismatch_title),
                strings.get(R.string.error_recovery_verifier_mismatch_guidance),
                UserFacingError.Recourse.RETRY
            )

        is RecoveryException.Crypto -> userFacing(error.source)
    }

    fun userFacing(error: CborException): UserFacingError = when (error) {
        is CborException.FieldNotInOrdering ->
            copy(
                ErrorCode("cbor.fieldNotInOrdering"),
                strings.get(R.string.error_cbor_field_not_in_ordering_title),
                strings.get(R.string.error_cbor_field_not_in_ordering_guidance)
            )

        is CborException.Unencodable ->
            copy(
                ErrorCode("cbor.unencodable"),
                strings.get(R.string.error_cbor_unencodable_title),
                strings.get(R.string.error_cbor_unencodable_guidance)
            )

        is CborException.Malformed ->
            copy(
                ErrorCode("cbor.malformed"),
                strings.get(R.string.error_cbor_malformed_title),
                strings.get(R.string.error_cbor_malformed_guidance)
            )
    }

    fun userFacing(error: CompressException): UserFacingError = when (error) {
        is CompressException.IncompleteDeflateStream ->
            copy(
                ErrorCode("compress.incompleteDeflateStream"),
                strings.get(R.string.error_compress_incomplete_deflate_stream_title),
                strings.get(R.string.error_compress_incomplete_deflate_stream_guidance),
                UserFacingError.Recourse.RETRY_LATER
            )

        is CompressException.Corrupt ->
            copy(
                ErrorCode("compress.corrupt"),
                strings.get(R.string.error_compress_corrupt_title),
                strings.get(R.string.error_compress_corrupt_guidance),
                UserFacingError.Recourse.RETRY_LATER
            )
    }

    fun userFacing(error: CrdtException): UserFacingError = when (error) {
        is CrdtException.DocumentBusy ->
            copy(
                ErrorCode("crdt.documentBusy"),
                strings.get(R.string.error_crdt_document_busy_title),
                strings.get(R.string.error_crdt_document_busy_guidance),
                UserFacingError.Recourse.RETRY
            )

        is CrdtException.Undecodable ->
            copy(
                ErrorCode("crdt.undecodable"),
                strings.get(R.string.error_crdt_undecodable_title),
                strings.get(R.string.error_crdt_undecodable_guidance)
            )

        is CrdtException.NotApplicable ->
            copy(
                ErrorCode("crdt.notApplicable"),
                strings.get(R.string.error_crdt_not_applicable_title),
                strings.get(R.string.error_crdt_not_applicable_guidance)
            )

        is CrdtException.Storage -> userFacing(error.source)
    }

    // Exhaustive 15-variant sealed dispatch; splitting or adding an else violates the contract.
    @Suppress("CyclomaticComplexMethod", "LongMethod")
    fun userFacing(error: ApiException): UserFacingError = when (error) {
        is ApiException.Transport -> userFacing(error.source)

        is ApiException.Storage ->
            copy(
                ErrorCode("api.storage"),
                strings.get(R.string.error_api_storage_title),
                strings.get(R.string.error_api_storage_guidance),
                UserFacingError.Recourse.RETRY
            )

        is ApiException.Unauthorized ->
            copy(
                ErrorCode("api.unauthorized"),
                strings.get(R.string.error_api_unauthorized_title),
                strings.get(R.string.error_api_unauthorized_guidance)
            )

        is ApiException.DeviceRevoked ->
            copy(
                ErrorCode("api.deviceRevoked"),
                strings.get(R.string.error_api_device_revoked_title),
                strings.get(R.string.error_api_device_revoked_guidance)
            )

        is ApiException.DeviceLimitReached ->
            copy(
                ErrorCode("api.deviceLimitReached"),
                strings.get(R.string.error_api_device_limit_reached_title),
                strings.get(R.string.error_api_device_limit_reached_guidance)
            )

        is ApiException.RateLimited ->
            copy(
                ErrorCode("api.rateLimited"),
                strings.get(R.string.error_api_rate_limited_title),
                RateLimitWait(error.retryAfterS).guidance(strings),
                UserFacingError.Recourse.RETRY_LATER
            )

        is ApiException.WritesDisabled ->
            copy(
                ErrorCode("api.writesDisabled"),
                strings.get(R.string.error_api_writes_disabled_title),
                strings.get(R.string.error_api_writes_disabled_guidance),
                UserFacingError.Recourse.RETRY_LATER
            )

        is ApiException.UpgradeRequired ->
            copy(
                ErrorCode("api.upgradeRequired"),
                strings.get(R.string.error_api_upgrade_required_title),
                strings.get(R.string.error_api_upgrade_required_guidance)
            )

        is ApiException.BootstrapUnavailable ->
            copy(
                ErrorCode("api.bootstrapUnavailable"),
                strings.get(R.string.error_api_bootstrap_unavailable_title),
                guidance = null,
                recourse = UserFacingError.Recourse.RETRY_LATER,
                visible = false
            )

        is ApiException.Status -> statusCopy(error.status)

        is ApiException.MalformedResponse ->
            copy(
                ErrorCode("api.malformedResponse"),
                strings.get(R.string.error_api_malformed_response_title),
                strings.get(R.string.error_api_malformed_response_guidance)
            )

        is ApiException.InvalidClientIdentity ->
            copy(
                ErrorCode("api.invalidClientIdentity"),
                strings.get(R.string.error_api_invalid_client_identity_title),
                strings.get(R.string.error_api_invalid_client_identity_guidance)
            )

        is ApiException.PaymentRequired -> paymentRequiredCopy(error.code)

        is ApiException.BillingPortalUnavailable ->
            copy(
                ErrorCode("api.billingPortalUnavailable"),
                strings.get(R.string.error_api_billing_portal_unavailable_title),
                strings.get(R.string.error_api_billing_portal_unavailable_guidance)
            )

        is ApiException.NoMasterKey ->
            copy(
                ErrorCode("api.noMasterKey"),
                strings.get(R.string.error_api_no_master_key_title),
                strings.get(R.string.error_api_no_master_key_guidance),
                UserFacingError.Recourse.RETRY
            )
    }

    fun userFacing(error: AuthException): UserFacingError = when (error) {
        is AuthException.Api -> userFacing(error.source)

        is AuthException.SecureStore -> userFacing(error.source)

        is AuthException.Crypto -> userFacing(error.source)

        is AuthException.InvalidState ->
            copy(
                ErrorCode("auth.invalidState"),
                strings.get(R.string.error_auth_invalid_state_title),
                strings.get(R.string.error_auth_invalid_state_guidance),
                UserFacingError.Recourse.RETRY
            )

        is AuthException.MalformedToken ->
            copy(
                ErrorCode("auth.malformedToken"),
                strings.get(R.string.error_auth_malformed_token_title),
                strings.get(R.string.error_auth_malformed_token_guidance)
            )

        is AuthException.RefreshBlocked ->
            copy(
                ErrorCode("auth.refreshBlocked"),
                strings.get(R.string.error_auth_refresh_blocked_title),
                strings.get(R.string.error_auth_refresh_blocked_guidance),
                UserFacingError.Recourse.RETRY_LATER
            )

        is AuthException.SessionExpired ->
            copy(
                ErrorCode("auth.sessionExpired"),
                strings.get(R.string.error_auth_session_expired_title),
                strings.get(R.string.error_auth_session_expired_guidance)
            )

        is AuthException.NoSetupToken ->
            copy(
                ErrorCode("auth.noSetupToken"),
                strings.get(R.string.error_auth_no_setup_token_title),
                strings.get(R.string.error_auth_no_setup_token_guidance),
                UserFacingError.Recourse.RETRY
            )
    }

    fun userFacing(error: SecureStoreException): UserFacingError = mapSecureStoreError(error)

    fun userFacing(error: PropertyWriteException): UserFacingError = when (error) {
        is PropertyWriteException.Retyped -> invalidProperty()
        is PropertyWriteException.Storage -> userFacing(error.source)
    }

    fun invalidProperty(): UserFacingError = copy(
        ErrorCode("property.unrepresentable"),
        strings.get(R.string.notes_metadata_error_unrepresentable_title),
        strings.get(R.string.notes_metadata_error_unrepresentable_guidance),
        UserFacingError.Recourse.RETRY
    )

    fun propertyNameTaken(name: String): UserFacingError = copy(
        ErrorCode("property.nameTaken"),
        strings.get(R.string.notes_metadata_error_name_taken_title, name),
        strings.get(R.string.notes_metadata_error_name_taken_guidance),
        UserFacingError.Recourse.RETRY
    )

    fun userFacing(error: StorageException): UserFacingError = mapStorageError(error)

    fun userFacing(error: TransportException): UserFacingError = mapTransportError(error)

    fun userFacing(error: CaptureException): UserFacingError = mapCaptureError(error)

    fun userFacing(error: NotificationException): UserFacingError = mapNotificationError(error)

    fun userFacing(error: BackgroundException): UserFacingError = mapBackgroundError(error)

    fun userFacing(error: LinkingException): UserFacingError = mapLinkingError(error)

    fun userFacing(error: SyncException): UserFacingError = mapSyncError(error)

    fun userFacing(error: VaultPlanFullException): UserFacingError = copy(
        ErrorCode("api.vaultLimitReached"),
        strings.get(R.string.error_api_vault_limit_reached_named_title, error.vaultName),
        strings.get(R.string.error_api_vault_limit_reached_named_guidance)
    )

    private fun statusCopy(status: UShort): UserFacingError =
        if (status >= HTTP_SERVER_ERROR || status == HTTP_REQUEST_TIMEOUT) {
            copy(
                ErrorCode("api.statusServerFault"),
                strings.get(R.string.error_api_status_server_fault_title),
                strings.get(R.string.error_api_status_server_fault_guidance),
                UserFacingError.Recourse.RETRY_LATER
            )
        } else {
            copy(
                ErrorCode("api.statusRefused"),
                strings.get(R.string.error_api_status_refused_title),
                strings.get(R.string.error_api_status_refused_guidance)
            )
        }

    private fun paymentRequiredCopy(code: String?): UserFacingError = if (code == SYNC_VAULT_LIMIT_EXCEEDED) {
        copy(
            ErrorCode("api.vaultLimitReached"),
            strings.get(R.string.error_api_vault_limit_reached_title),
            strings.get(R.string.error_api_vault_limit_reached_guidance)
        )
    } else {
        copy(
            ErrorCode("api.paymentRequired"),
            strings.get(R.string.error_api_payment_required_title),
            strings.get(R.string.error_api_payment_required_guidance)
        )
    }

    companion object {
        private const val HTTP_SERVER_ERROR: UShort = 500u
        private const val HTTP_REQUEST_TIMEOUT: UShort = 408u
        private const val SYNC_VAULT_LIMIT_EXCEEDED = "SYNC_VAULT_LIMIT_EXCEEDED"
        private val SERVER_CODE_PATTERN = Regex("^[A-Z][A-Z0-9_]{0,63}$")

        fun serverCode(code: String?): String? = code?.takeIf { SERVER_CODE_PATTERN.matches(it) }
    }
}
