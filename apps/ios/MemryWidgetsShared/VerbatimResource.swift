import Foundation

extension LocalizedStringResource {
    /// Text the system shows as is where an API takes a resource: our copy,
    /// already looked up in the reader's language, or user content such as a
    /// project, filter, folder, tag or note name. `init(stringLiteral:)` made
    /// the system look the text up again as a key, so a project named "Today"
    /// read "Heute" in German. No catalog has the "Verbatim" table, so the
    /// lookup falls back to the text itself. The resource's locale is the
    /// process's current one either way, the locale our copy was looked up in.
    static func verbatim(_ text: String) -> LocalizedStringResource {
        LocalizedStringResource(String.LocalizationValue(text), table: "Verbatim")
    }
}
