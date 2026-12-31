import Foundation

/// The image page's ready-made requests. The service keeps the list, so every Covey app shows the same one and
/// a new sample needs no update; see docs/image-generation/protocol-v1.md.
struct ImageTemplateCatalog: Codable, Equatable, Sendable {
    struct Category: Codable, Equatable, Identifiable, Sendable { let id: String; let title: String }
    var categories: [Category]
    var templates: [ImageTemplate]

    static var builtIn: Self {
        Self(categories: [Category(id: "photo", title: L10n.text("照片")), Category(id: "illustration", title: L10n.text("插画")), Category(id: "design", title: L10n.text("设计"))],
             templates: ImageTemplate.builtIn)
    }
}

/// A ready-made request. The prompts are Covey's own.
struct ImageTemplate: Codable, Identifiable, Equatable, Sendable {
    let id: String
    let category: String
    let title: String
    let prompt: String
    var aspectRatio: String?
    var needsPhoto: Bool?
    /// Samples made with this very request by our own models, for the card and for the panel.
    var thumb: String?
    var image: String?

    var aspect: ImageAspect? { aspectRatio.flatMap(ImageAspect.init) }
    /// Works on a picture the person adds, so the panel offers the camera and the photo library.
    var wantsPhoto: Bool { needsPhoto ?? (category == "photo") }

    init(id: String, category: String, title: String, prompt: String, aspect: ImageAspect? = nil) {
        self.id = id; self.category = category; self.title = title; self.prompt = prompt
        aspectRatio = aspect?.label ?? "auto"; needsPhoto = category == "photo"
    }

    /// What the app itself knows, for the first visit without a connection. Built on demand, so a change of language shows at once.
    static var builtIn: [Self] {
        [
            Self(id: "film-look", category: "photo", title: L10n.text("胶片质感"),
                 prompt: L10n.text("把这张照片处理成胶片质感：柔和的自然光，细腻颗粒，略暖的色调，高光不刺眼。主体、构图和细节保持不变。")),
            Self(id: "clean-background", category: "photo", title: L10n.text("清理背景"),
                 prompt: L10n.text("移除照片背景里的路人和杂物，自然补全被遮挡的部分。主体、构图、光线和色彩保持不变。")),
            Self(id: "pet-storybook", category: "photo", title: L10n.text("宠物绘本"),
                 prompt: L10n.text("把照片里的宠物画成绘本插图：彩铅线条，柔和的水彩底色，背景简单。保留它的毛色、花纹和神态。")),
            Self(id: "first-snow", category: "photo", title: L10n.text("换成雪天"),
                 prompt: L10n.text("把这张照片换成雪后的清晨：屋顶、地面和树枝覆着新雪，天空淡蓝，光线柔和。建筑、道路和拍摄角度保持不变。")),
            Self(id: "watercolor-town", category: "illustration", title: L10n.text("水彩小镇"),
                 prompt: L10n.text("一幅水彩画：清晨的海边小镇，石板路通向港口，几艘小船停在岸边，薄雾，留白较多，纸张纹理清晰。"), aspect: ImageAspect(width: 3, height: 4)),
            Self(id: "tiny-room", category: "illustration", title: L10n.text("微缩房间"),
                 prompt: L10n.text("等距视角的微缩书房：木书桌、台灯、绿植和装满书的墙，黏土质感，柔和的侧光，纯色背景。"), aspect: ImageAspect(width: 1, height: 1)),
            Self(id: "picture-book", category: "illustration", title: L10n.text("绘本一页"),
                 prompt: L10n.text("儿童绘本的一页：一只狐狸提着灯笼走在下雪的森林里，暖色灯光照亮雪地，彩铅质感，画面上方留出放文字的空间。"), aspect: ImageAspect(width: 4, height: 3)),
            Self(id: "night-train", category: "illustration", title: L10n.text("夜行列车"),
                 prompt: L10n.text("复古旅行海报风格的插画：列车在夜里穿过山谷，窗户透出暖光，深蓝天空，色块简洁，没有文字。"), aspect: ImageAspect(width: 3, height: 4)),
            Self(id: "logo-draft", category: "design", title: L10n.text("标志草案"),
                 prompt: L10n.text("为一家社区咖啡馆设计标志：由杯子和街角两个元素组成的简洁图形，单色，白底，边缘清晰，没有文字。"), aspect: ImageAspect(width: 1, height: 1)),
            Self(id: "product-shot", category: "design", title: L10n.text("产品主图"),
                 prompt: L10n.text("陶瓷马克杯的产品主图：浅灰背景，左侧柔光，自然投影，杯身哑光质感，画面干净，没有文字和道具。"), aspect: ImageAspect(width: 1, height: 1)),
            Self(id: "event-poster", category: "design", title: L10n.text("活动海报"),
                 prompt: L10n.text("春季植物市集的海报：大面积留白，一枝手绘的花斜放在画面中央，上方留出放标题的空间，配色不超过三种，没有文字。"), aspect: ImageAspect(width: 3, height: 4)),
            Self(id: "sticker-set", category: "design", title: L10n.text("一组贴纸"),
                 prompt: L10n.text("六枚贴纸排成两行：同一只橘猫的六种表情，粗描边，白色轮廓，风格一致，浅色背景。"), aspect: ImageAspect(width: 4, height: 3)),
        ]
    }
}

/// Covey's own ideas for the image page, the same ones in the same order as on Desktop. Their words are written from
/// Desktop's list (`ios/scripts/sync-image-ideas.mjs`), and their pictures are Desktop's files, made by our own
/// models without a visible mark. Both come with the app, so the page is complete at once, also without a connection.
struct ImageIdeas: Decodable, Sendable {
    struct Idea: Decodable, Sendable {
        let id: String, category: String, aspectRatio: String
        /// Simplified Chinese, traditional Chinese, English.
        let title: [String], prompt: [String]
    }
    var order: [String] = []
    var ideas: [Idea] = []
    /// Width and height of the pictures that are here, by id.
    var shapes: [String: [Int]] = [:]
    private enum CodingKeys: String, CodingKey { case order, ideas }

    static let folder = "image-ideas"
    /// How a picture inside the app is named where an address is expected.
    static let scheme = "covey-idea:"
    static let shipped = load(.main)

    static func load(_ bundle: Bundle) -> Self {
        load(list: bundle.url(forResource: "ImageIdeas", withExtension: "json"), shapes: bundle.url(forResource: "shapes", withExtension: "json", subdirectory: folder))
    }
    static func load(list: URL?, shapes: URL?) -> Self {
        guard let list, let data = try? Data(contentsOf: list), var ideas = try? JSONDecoder().decode(Self.self, from: data) else { return Self() }
        if let shapes, let data = try? Data(contentsOf: shapes) {
            ideas.shapes = (try? JSONDecoder().decode([String: [Int]].self, from: data))?.filter { $0.value.count == 2 && $0.value.allSatisfy { $0 > 0 } } ?? [:]
        }
        return ideas
    }

    static func isOwn(_ address: String?) -> Bool { address?.hasPrefix(scheme) == true }
    static func file(_ address: String, in bundle: Bundle = .main) -> URL? {
        guard address.hasPrefix(scheme) else { return nil }
        return bundle.url(forResource: String(address.dropFirst(scheme.count)), withExtension: "jpg", subdirectory: folder)
    }

    /// The longer side to decode at, so that the picture fills a field of this many pixels without being enlarged.
    func pixels(_ address: String?, filling width: Int, _ height: Int) -> Int? {
        guard let address, address.hasPrefix(Self.scheme), let shape = shapes[String(address.dropFirst(Self.scheme.count))] else { return nil }
        let scale = max(Double(width) / Double(shape[0]), Double(height) / Double(shape[1]))
        return min(shape.max() ?? 0, Int((Double(shape.max() ?? 0) * scale).rounded(.up)))
    }

    /// The language now shown, when it is neither Chinese nor English: the ideas' words are then in `ImageIdeas.strings`.
    private static func translated(_ language: String) -> AppLanguage? {
        guard let known = AppLanguage(rawValue: language), known == L10n.language else { return nil }
        return [.englishUK, .englishUS, .simplifiedChinese, .traditionalHongKong, .traditionalTaiwan].contains(known) ? nil : known
    }
    private static func words(_ key: String, _ language: AppLanguage?) -> String? {
        guard let language else { return nil }
        let value = L10n.runtime(key, language: language, table: "ImageIdeas")
        return value == key ? nil : value
    }

    private static func text(_ language: String) -> Int {
        let code = language.lowercased()
        if ["zh-hant", "zh-tw", "zh-hk", "zh-mo"].contains(where: code.hasPrefix) { return 1 }
        return code == "zh" || code.hasPrefix("zh-") ? 0 : 2
    }

    /// The service's templates and our ideas as one list in the page's order. Whatever has a picture in the app shows
    /// that one. An idea without its picture, or of a category the service does not list, is left out.
    func dress(_ catalog: ImageTemplateCatalog, language: String) -> ImageTemplateCatalog {
        guard !shapes.isEmpty else { return catalog }
        let known = Set(catalog.templates.map(\.id)), categories = Set(catalog.categories.map(\.id)), text = Self.text(language)
        var all = catalog.templates, titles = catalog.categories
        let own = Self.translated(language)
        if own != nil {
            // The service writes its list in Chinese and English only. What the app knows itself, it shows in the person's language.
            let inApp = ImageTemplateCatalog.builtIn
            all = all.map { template in
                guard let mine = inApp.templates.first(where: { $0.id == template.id }) else { return template }
                var copy = ImageTemplate(id: template.id, category: template.category, title: mine.title, prompt: mine.prompt)
                copy.aspectRatio = template.aspectRatio; copy.needsPhoto = template.needsPhoto; copy.thumb = template.thumb; copy.image = template.image
                return copy
            }
            titles = titles.map { category in inApp.categories.first { $0.id == category.id } ?? category }
        }
        for idea in ideas where shapes[idea.id] != nil && !known.contains(idea.id) && categories.contains(idea.category) && idea.title.count == 3 && idea.prompt.count == 3 {
            var template = ImageTemplate(id: idea.id, category: idea.category, title: Self.words(idea.id + ".title", own) ?? idea.title[text],
                                         prompt: Self.words(idea.id + ".prompt", own) ?? idea.prompt[text], aspect: ImageAspect(idea.aspectRatio))
            template.needsPhoto = false
            all.append(template)
        }
        let place = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        var result = catalog
        result.categories = titles
        result.templates = all.enumerated().map { index, template -> (Int, Int, ImageTemplate) in
            var template = template
            if shapes[template.id] != nil { template.thumb = Self.scheme + template.id; template.image = template.thumb }
            return (place[template.id] ?? order.count, index, template)
        }.sorted { ($0.0, $0.1) < ($1.0, $1.1) }.map(\.2)
        return result
    }
}

extension ImageTemplateCatalog {
    /// With Covey's own ideas and pictures, as the page shows it.
    func withIdeas(_ ideas: ImageIdeas = .shipped, language: String = L10n.language.localeIdentifier) -> Self { ideas.dress(self, language: language) }
}
