import XCTest

/// Opens the pages of the app and writes down every text that is not in its language, for people to judge: names and code are listed too.
/// Nothing fails here. LANGUAGE_SCAN=<file> turns it on, LANGUAGE_SCAN_LANGUAGE is "ru" unless set (a language with letters of its own finds the most).
final class LanguageScanUITests: XCTestCase {
    private let app = XCUIApplication()
    private var seen = Set<String>(), out = "", visited = 0
    private var language: String { ProcessInfo.processInfo.environment["LANGUAGE_SCAN_LANGUAGE"] ?? "ru" }

    private func open(_ arguments: [String]) {
        app.terminate()
        app.launchArguments = arguments + ["-AppleLanguages", "(\(language))"]
        app.launch(); Thread.sleep(forTimeInterval: 2.5)
    }
    private func foreign(_ text: String) -> Bool {
        let han = text.range(of: #"\p{Han}"#, options: .regularExpression) != nil
        let latin = text.range(of: #"[A-Za-z]{3,}"#, options: .regularExpression) != nil
        switch language {
        case "ru": return han || (latin && text.range(of: #"\p{Cyrillic}"#, options: .regularExpression) == nil)
        case "ar": return han || (latin && text.range(of: #"\p{Arabic}"#, options: .regularExpression) == nil)
        case "zh-Hant": return text.range(of: "[这们为与说还关闭无连网络请录权响应误时间设务图档读写过发现选择输项数页动态启单传载链词种类结构缩损坏进让从会样东两严]", options: .regularExpression) != nil
        default: return han
        }
    }
    private func scan(_ place: String) {
        let tree = app.debugDescription
        let pattern = try! NSRegularExpression(pattern: #"(?:label|value|placeholderValue|title): '?((?:[^'\n]|'(?=\w))+)'?"#)
        for match in pattern.matches(in: tree, range: NSRange(tree.startIndex..., in: tree)) {
            let text = String(tree[Range(match.range(at: 1), in: tree)!]).trimmingCharacters(in: .whitespaces)
            if foreign(text), seen.insert(text).inserted { out += "\(place) | \(text.prefix(160))\n" }
        }
    }
    private func title() -> String { app.navigationBars.firstMatch.exists ? app.navigationBars.firstMatch.identifier : "" }
    private func press(_ place: String, depth: Int, again: () -> Void) {
        let start = title()
        // What lies behind a sheet is in the tree too, so only what can be touched counts.
        var labels: [String] = []
        for button in app.buttons.allElementsBoundByIndex where button.isHittable && !button.label.isEmpty && !button.identifier.contains("close") && !labels.contains(button.label) { labels.append(button.label) }
        for label in labels.prefix(24) {
            let button = app.buttons.matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.first { $0.isHittable }
            guard let button else { continue }
            button.tap(); Thread.sleep(forTimeInterval: 0.8)
            let here = "\(place) › \(label.prefix(30))"
            visited += 1; scan(here)
            if app.alerts.firstMatch.exists { app.alerts.buttons.firstMatch.tap(); Thread.sleep(forTimeInterval: 0.4) }
            guard title() != start || app.state != .runningForeground else { continue }
            if depth > 0, app.state == .runningForeground {
                press(here, depth: depth - 1) {
                    again()
                    if let row = app.buttons.matching(NSPredicate(format: "label == %@", label)).allElementsBoundByIndex.first(where: { $0.isHittable }) { row.tap(); Thread.sleep(forTimeInterval: 0.8) }
                }
            }
            again()
        }
    }

    func testWritesDownTextInAnotherLanguage() throws {
        guard let file = ProcessInfo.processInfo.environment["LANGUAGE_SCAN"] else { throw XCTSkip("LANGUAGE_SCAN is not set") }
        continueAfterFailure = true
        defer { try? out.write(toFile: file, atomically: true, encoding: .utf8) }
        for sheet in (ProcessInfo.processInfo.environment["LANGUAGE_SCAN_PAGES"] ?? "settings,models,subscription,home,login,content,history").split(separator: ",").map(String.init) {
            let arguments = ["home": ["--store-fixture", "--images-fixture", "--sidebar-pins-fixture"], "login": ["--show-login"], "content": ["--content-fixture"], "history": ["--sidebar-reference-fixture"]][sheet]
                ?? ["--claude-models-fixture", "--device-settings-fixture", "--passkeys-fixture", "--sidebar-pins-fixture", "--open", sheet]
            let start = { self.open(arguments) }
            start(); scan(sheet)
            visited = 0
            press(sheet, depth: sheet == "settings" ? 1 : 0, again: start)
            out += "-- \(sheet): \(visited) pressed\n"
            try? out.write(toFile: file, atomically: true, encoding: .utf8)
        }
    }
}
