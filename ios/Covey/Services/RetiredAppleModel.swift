import Foundation

/// The Apple on-device and Private Cloud Compute models were removed from the app. Saved
/// selections and older conversations may still carry their identifiers; treat them as retired
/// so they fall back to the default model.
enum RetiredAppleModel {
    static func matches(_ id: String) -> Bool { id == "apple-local" || id == "apple-cloud" }
}
