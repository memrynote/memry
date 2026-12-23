extension VaultFillViewModel {
    enum Banner: Equatable {
        case none
        case failure(UserFacingError)
    }

    var banner: Banner {
        if case let .failed(error) = phase { return .failure(error) }
        return .none
    }
}
