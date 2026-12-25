import Foundation

/// Things to draw, shown one after another in the empty field of the image page.
/// A round shows every line once in a new order, and no round starts with the line the last one ended on. Kept as an
/// index, so another language translates the same line.
struct ComposerHints {
    static var lines: [String] {
        [
            L10n.text("雨后屋檐下的一只蜗牛"),
            L10n.text("漂在云上的图书馆"),
            L10n.text("给奶奶画一张生日贺卡"),
            L10n.text("用折纸折出一片森林"),
            L10n.text("鲸鱼游过城市的夜空"),
            L10n.text("一碗热气腾腾的拉面"),
            L10n.text("火星上的第一间花店"),
            L10n.text("老式收音机的剖面图"),
            L10n.text("给球队设计一枚队徽"),
            L10n.text("沙漠中央的旋转木马"),
            L10n.text("毛线织成的早餐"),
            L10n.text("萤火虫照亮的露营地"),
            L10n.text("机器人第一天上学"),
            L10n.text("一张去月球的登机牌"),
            L10n.text("恐龙排队等公交"),
            L10n.text("把周一画成一种天气"),
            L10n.text("玻璃瓶里的一场风暴"),
            L10n.text("把卧室改成北欧风"),
            L10n.text("水母形状的吊灯"),
            L10n.text("戴礼帽的刺猬先生"),
            L10n.text("像素风格的海底城堡"),
            L10n.text("十八世纪的宇航员"),
            L10n.text("印着彗星的纪念邮票"),
            L10n.text("竹林深处的茶室"),
            L10n.text("从热气球上俯瞰梯田"),
            L10n.text("爵士乐队的唱片封面"),
            L10n.text("蚂蚁眼中的野餐"),
            L10n.text("霓虹街头的复古跑车"),
            L10n.text("拼贴风格的旅行手账"),
            L10n.text("冻在冰川里的时钟")
        ]
    }

    /// How long one line stays.
    static let pause: Duration = .seconds(4)

    private(set) var current: Int
    private var upcoming: [Int]

    init() {
        upcoming = Array(Self.lines.indices).shuffled()
        current = upcoming.removeFirst()
    }

    var text: String { Self.lines[current] }

    /// The next line that `fits`. When none does, as with very large text on a small phone, the next one all the same.
    mutating func advance(fits: (String) -> Bool = { _ in true }) {
        let lines = Self.lines
        if !upcoming.contains(where: { fits(lines[$0]) }) {
            var round = Array(lines.indices).shuffled()
            if round.first == current { round.swapAt(0, round.count - 1) }
            upcoming = round
        }
        let position = upcoming.firstIndex { $0 != current && fits(lines[$0]) } ?? 0
        current = upcoming.remove(at: position)
    }
}
