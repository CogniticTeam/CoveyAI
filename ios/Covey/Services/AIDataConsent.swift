import Foundation

struct AIDataDisclosure: Identifiable {
    enum Presentation: Equatable {
        case action, settings
    }

    enum Provider: Hashable {
        case deepSeek, openAI, anthropic, custom(String)
        /// Named by the image service, because who makes and who carries the pictures can change.
        case image(id: String, name: String)

        var title: String {
            switch self {
            case .deepSeek: "DeepSeek"
            case .openAI: "OpenAI"
            case .anthropic: "Anthropic"
            case .image(_, let name): name
            case .custom(let host): host
            }
        }

        var icon: String {
            switch self {
            case .deepSeek, .openAI, .anthropic, .image: "sparkles"
            case .custom: "server.rack"
            }
        }
    }

    struct Recipient {
        let id: String
        let provider: Provider
        let explanation: String

        static var moderation: Self { Self(id: "deepseek.moderation", provider: .deepSeek,
            explanation: L10n.text("DeepSeek 会接收当前问题，用于内容安全审核。")) }
        static var deepSeek: Self { Self(id: "deepseek.chat", provider: .deepSeek,
            explanation: L10n.text("DeepSeek 会接收对话上下文、适用的附件及搜索请求，用于回答和联网搜索。")) }
        static var search: Self { Self(id: "deepseek.search", provider: .deepSeek,
            explanation: L10n.text("DeepSeek 会接收搜索查询，用于返回网页结果。")) }
        static var chatGPT: Self { Self(id: "openai.chat", provider: .openAI,
            explanation: L10n.text("OpenAI 会接收对话上下文和适用的附件，用于通过你连接的 ChatGPT 账户回答。")) }
        static var openAIAPI: Self { Self(id: "openai.official-api", provider: .openAI,
            explanation: L10n.text("OpenAI 会接收对话上下文和适用的附件，用于通过官方 API 生成回答。")) }
        static var anthropic: Self { Self(id: "anthropic.official-api", provider: .anthropic,
            explanation: L10n.text("使用 Claude 模型时，Anthropic 会接收对话上下文和适用的附件，用于生成回答；DeepSeek 会接收第一条消息，用于生成对话标题。")) }
        static func imageMaker(_ company: ImageCompany) -> Self { Self(id: "images.maker." + company.id, provider: .image(id: company.id, name: company.name),
            explanation: L10n.text("生成或修改图片时，\(company.name)会接收图片描述、参考图片和要修改的图片。")) }
        static func imageCarrier(_ company: ImageCompany) -> Self { Self(id: "images.carrier." + company.id, provider: .image(id: company.id, name: company.name),
            explanation: L10n.text("\(company.name)负责传输这些内容，图片描述和图片会经过它的服务器。")) }
        static var speechInput: Self { Self(id: "deepseek.speech-input", provider: .deepSeek,
            explanation: L10n.text("DeepSeek 会接收通过语音输入录制的音频，用于转写文字。")) }
        static var speechOutput: Self { Self(id: "deepseek.speech-output", provider: .deepSeek,
            explanation: L10n.text("DeepSeek 会接收要朗读的回复文本，用于生成语音。")) }

        static func custom(_ base: String) -> Self {
            let host = URLComponents(string: base)?.host ?? base
            return Self(id: "custom." + ChatPreferences.scope(base), provider: .custom(host),
                explanation: L10n.text("你配置的模型服务（\(host)）会接收对话上下文和适用的附件，用于生成回答。"))
        }
    }

    let id = UUID()
    let owner: String
    let recipients: [Recipient]
    let presentation: Presentation

    init(owner: String, recipients: [Recipient], presentation: Presentation = .action) {
        self.owner = owner
        self.recipients = recipients
        self.presentation = presentation
    }

    var message: String {
        recipients.map(\.explanation).joined(separator: "\n\n")
    }

    var providers: [Provider] {
        var seen = Set<Provider>()
        return recipients.map(\.provider).filter { seen.insert($0).inserted }
    }
}

protocol AIDataConsentStorage: Sendable {
    func aiDataConsents(owner: String) -> Set<String>
    func setAIDataConsents(_ consents: Set<String>, owner: String)
    func hasAIDataConsent(_ recipientID: String, owner: String) -> Bool
}

extension AIDataConsentStorage {
    func hasAIDataConsent(_ recipientID: String, owner: String) -> Bool {
        aiDataConsents(owner: owner).contains(recipientID)
    }
}
