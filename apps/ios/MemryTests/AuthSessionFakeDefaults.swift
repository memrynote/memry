import Foundation
import MemryCore
@testable import Memry

// Spec 006 widened `AuthSessionProtocol` with the Settings account calls.
// The scripted sessions in this target predate them and never exercise them,
// so they get refusing defaults here instead of one stub per fake.

struct UnscriptedSettingsCall: Error {}

extension AuthSessionProtocol {
    func mobileVaults(history: String?) async throws -> MobileVaultDirectory {
        MobileVaultDirectory(vaults: try await vaults(), localOnlyIds: [], history: history, afterReset: false)
    }

    func createFreshVault() async throws -> String {
        throw UnscriptedSettingsCall()
    }

    func cloudResetStatus() async throws -> CloudResetStatus {
        throw UnscriptedSettingsCall()
    }

    func requestCloudResetCode() async throws -> CloudResetChallenge {
        throw UnscriptedSettingsCall()
    }

    func scheduleCloudReset(challengeId _: String, code _: String, confirmation _: String) async throws -> CloudResetStatus {
        throw UnscriptedSettingsCall()
    }

    func recoverPendingReset(masterKey _: Data, requestId _: String) async throws {
        throw UnscriptedSettingsCall()
    }

    func retryPendingRecovery() async throws {
        throw UnscriptedSettingsCall()
    }

    func cancelCloudReset(requestId _: String) async throws -> CloudResetStatus {
        throw UnscriptedSettingsCall()
    }

    func abandonEmailSignIn() throws -> AuthState { throw UnscriptedSettingsCall() }
    func abandonSetup() throws -> AuthState { throw UnscriptedSettingsCall() }
    func devices() async throws -> [AccountDevice] { throw UnscriptedSettingsCall() }
    func renameDevice(id _: String, name _: String) async throws { throw UnscriptedSettingsCall() }
    func revokeDevice(id _: String) async throws { throw UnscriptedSettingsCall() }
    func storage() async throws -> StorageUsage { throw UnscriptedSettingsCall() }
    func billing() async throws -> BillingStatus { throw UnscriptedSettingsCall() }
    func deleteVault(vaultId _: String) async throws { throw UnscriptedSettingsCall() }
    func registerMobileVault(vaultId _: String, name _: String, history _: String?) async throws -> String? {
        throw UnscriptedSettingsCall()
    }
    func submitAppStoreTransaction(signedTransactionInfo _: String) async throws -> BillingStatus {
        throw UnscriptedSettingsCall()
    }
    func checkoutToken() async throws -> CheckoutToken { throw UnscriptedSettingsCall() }
    func billingPortalUrl() async throws -> String { throw UnscriptedSettingsCall() }
    func refreshBilling() async throws -> BillingStatus { throw UnscriptedSettingsCall() }
    func sendTelemetry(batchJson _: Data) async -> TelemetryDelivery { .accepted }
    func sendFeedback(payloadJson _: Data) async throws { throw UnscriptedSettingsCall() }
    func deviceApprover() -> DeviceApprover {
        fatalError("deviceApprover is not scripted in this fake")
    }
}
