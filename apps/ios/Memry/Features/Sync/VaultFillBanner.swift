extension VaultFillViewModel {
    enum Banner: Equatable {
        case none
        case failure(UserFacingError)
    }

    /// Whether `error` belongs to the transient network/server outage class
    /// already explained by `RegistryNotice` during offline vault launch (#8099).
    static func isTransientOutage(_ error: UserFacingError) -> Bool {
        VaultSelectionViewModel.localFirstCodes.contains(error.code)
    }

    var banner: Banner {
        guard case let .failed(error) = phase else { return .none }
        if registryOutage, Self.isTransientOutage(error) { return .none }
        return .failure(error)
    }
}
