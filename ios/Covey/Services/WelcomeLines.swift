import Foundation

/// Empty-chat welcome lines. Each new conversation shows one at random from the
/// classic line, the lines for this part of the day and the general lines, never
/// the same one twice in a row. The pick is kept as an id so a language switch
/// translates the same line instead of drawing a new one.
enum WelcomeLines {
    enum DaySlot: String, CaseIterable, Sendable {
        case morning, afternoon, evening, night
        init(hour: Int) {
            switch hour {
            case 5..<12: self = .morning
            case 12..<18: self = .afternoon
            case 18..<23: self = .evening
            default: self = .night
            }
        }
    }

    static let classicID = "classic"
    static let lastPickKey = "chat.lastWelcomeLine"

    static var classic: String { L10n.text("相逢于此，畅叙所思") }

    static func greeting(for slot: DaySlot) -> String {
        switch slot {
        case .morning: L10n.text("早上好")
        case .afternoon: L10n.text("下午好")
        case .evening: L10n.text("晚上好")
        case .night: L10n.text("夜深了")
        }
    }

    static var general: [String] {
        RemoteContent.list("welcome.general") ?? [
            L10n.text("今天想聊点什么？"),
            L10n.text("有什么我可以帮你的？"),
            L10n.text("从哪里开始好呢？"),
            L10n.text("说说你的想法吧"),
            L10n.text("手头在忙什么？"),
            L10n.text("有问题，尽管问"),
            L10n.text("想写点新的，还是改点旧的？"),
            L10n.text("把难题交给我看看"),
            L10n.text("慢慢说，我在听"),
            L10n.text("今天要搞定哪件事？"),
            L10n.text("一起把它理清楚"),
            L10n.text("有个想法？说来听听"),
            L10n.text("准备好了，随时开始"),
            L10n.text("遇到卡住的地方了吗？"),
            L10n.text("先从一个小问题开始也行"),
            L10n.text("想到哪儿，就从哪儿说起")
        ]
    }

    static func lines(for slot: DaySlot) -> [String] {
        if let lines = RemoteContent.list("welcome." + slot.rawValue) { return lines }
        return switch slot {
        case .morning: [
            L10n.text("新的一天，先做哪件事？"),
            L10n.text("今天有什么计划？"),
            L10n.text("趁早上清醒，先啃最难的？")
        ]
        case .afternoon: [
            L10n.text("下午了，进展如何？"),
            L10n.text("喝口水，接着来"),
            L10n.text("下午想推进点什么？")
        ]
        case .evening: [
            L10n.text("忙了一天，还有要收尾的吗？"),
            L10n.text("今晚想聊点什么？"),
            L10n.text("一天快结束了，理一理？")
        ]
        case .night: [
            L10n.text("夜深了，别熬太晚"),
            L10n.text("还没睡？在想什么"),
            L10n.text("夜里安静，适合想事情")
        ]
        }
    }

    /// Every id this part of the day may show: `classic`, `<slot>.N`, `general.N`.
    static func ids(for slot: DaySlot) -> [String] {
        [classicID]
            + lines(for: slot).indices.map { "\(slot.rawValue).\($0)" }
            + general.indices.map { "general.\($0)" }
    }

    /// The localized text of an id; unknown ids fall back to the classic line.
    static func text(for id: String) -> String {
        let parts = id.split(separator: ".", maxSplits: 1).map(String.init)
        guard parts.count == 2, let index = Int(parts[1]) else { return classic }
        let list = parts[0] == "general" ? general : DaySlot(rawValue: parts[0]).map(lines(for:)) ?? []
        return list.indices.contains(index) ? list[index] : classic
    }

    /// A random id that differs from `last` whenever there is any other choice.
    static func pick(from ids: [String], last: String?, random: (Int) -> Int = { Int.random(in: 0..<$0) }) -> String {
        let choices = ids.filter { $0 != last }
        guard !choices.isEmpty else { return ids.first ?? classicID }
        return choices[min(choices.count - 1, max(0, random(choices.count)))]
    }

    /// Picks the next line for a new conversation and remembers it.
    static func next(hour: Int = Calendar.current.component(.hour, from: Date()), defaults: UserDefaults = .standard) -> String {
        let id = pick(from: ids(for: DaySlot(hour: hour)), last: defaults.string(forKey: lastPickKey))
        defaults.set(id, forKey: lastPickKey)
        return id
    }
}
