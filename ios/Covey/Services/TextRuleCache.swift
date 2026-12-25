import Foundation

/// Remembers which model names a fixed rule matches. The model list is asked for many times while a page is drawn, and
/// running the patterns over every name each time took longer than the rest of the page.
final class TextRuleCache: @unchecked Sendable {
    private let rule: @Sendable (String) -> Bool
    private let lock = NSLock()
    private var known: [String: Bool] = [:]

    init(_ rule: @escaping @Sendable (String) -> Bool) { self.rule = rule }

    func matches(_ text: String) -> Bool {
        if let ready = lock.withLock({ known[text] }) { return ready }
        let result = rule(text)
        lock.withLock {
            if known.count >= 1_000 { known.removeAll() }
            known[text] = result
        }
        return result
    }
}
