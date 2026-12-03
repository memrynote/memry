import XCTest

/// `<group>/widgets` in this simulator's data folder, found by the group id in
/// each shared container's metadata. The runner reaches it through the host's
/// file system; off a simulator, or before the app created the container, the
/// test skips.
func appGroupWidgets() throws -> URL {
    let home = NSHomeDirectory()
    guard let range = home.range(of: "/data/Containers/") else {
        throw XCTSkip("Not on a simulator: no app group container.")
    }
    let groups = URL(fileURLWithPath: String(home[..<range.lowerBound]) + "/data/Containers/Shared/AppGroup")
    let folders = (try? FileManager.default.contentsOfDirectory(at: groups, includingPropertiesForKeys: nil)) ?? []
    let group = folders.first { folder in
        let meta = folder.appendingPathComponent(".com.apple.mobile_container_manager.metadata.plist")
        return NSDictionary(contentsOf: meta)?["MCMMetadataIdentifier"] as? String == "group.com.memrynote.app"
    }
    guard let group else {
        throw XCTSkip("No app group container for group.com.memrynote.app: launch the app on this simulator first.")
    }
    return group.appendingPathComponent("widgets")
}
