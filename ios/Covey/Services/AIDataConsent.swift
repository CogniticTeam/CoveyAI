import Foundation

/// What a person is asked to agree to: the companies, and each purpose they receive data for.
struct AIDataDisclosure: Identifiable {
    enum Provider: Hashable {
        case deepSeek, openAI, anthropic, breeze, custom(String)
        /// Named by the image service, because who makes and who carries the pictures can change.
        case image(id: String, name: String)

        var title: String {
            switch self {
            case .deepSeek: "DeepSeek"
            case .openAI: "OpenAI"
            case .anthropic: "Anthropic"
            case .breeze: "BreezeBlue"
            case .image(_, let name): name
            case .custom(let host): host
            }
        }
    }

    /// One company for one purpose. The id is what a person's answer is kept under: a new purpose or a new company
    /// needs a new id, and is asked about on its own; `explanation` has to say everything that is sent for it.
    struct Recipient {
        let id: String
        let provider: Provider
        let explanation: String

        /// The id follows the wording: when the service changes what is said here, the person is asked again.
        private init(id: String, provider: Provider, wording: LocalizedPhrase) {
            self.id = RemoteContent.consentID(id, wording: wording.key)
            self.provider = provider
            explanation = L10n.text(wording)
        }

        static var moderation: Self { Self(id: "deepseek.moderation", provider: .deepSeek,
            wording: "你的问题，用于内容安全审核") }
        static var deepSeek: Self { Self(id: "deepseek.chat", provider: .deepSeek,
            wording: "对话内容和附件，用于回答和生成对话标题") }
        static var search: Self { Self(id: "deepseek.search", provider: .deepSeek,
            wording: "搜索词，用于查找网页和图片") }
        static var imageSearch: Self { Self(id: "deepseek.image-search", provider: .deepSeek,
            wording: "以图搜图时附上的图片") }
        static var chatGPT: Self { Self(id: "openai.chat", provider: .openAI,
            wording: "通过你连接的 ChatGPT 账户回答时的对话内容和附件") }
        static var anthropic: Self { Self(id: "anthropic.official-api", provider: .anthropic,
            wording: "使用 Claude 模型时的对话内容和附件，用于回答") }
        static func imageMaker(_ company: ImageCompany) -> Self { Self(id: "images.maker." + company.id, provider: .image(id: company.id, name: company.name),
            wording: "图片描述、参考图片和要修改的图片，用于生成图片") }
        static func imageCarrier(_ company: ImageCompany) -> Self { Self(id: "images.carrier." + company.id, provider: .image(id: company.id, name: company.name),
            wording: "传输生成图片所需的描述和图片") }
        static var speechInput: Self { Self(id: "deepseek.speech-input", provider: .deepSeek,
            wording: "语音输入的录音，用于转成文字") }
        static var speechOutput: Self { Self(id: "deepseek.speech-output", provider: .deepSeek,
            wording: "要朗读的回答，用于生成语音") }

        static var breezeSpeech: Self { Self(id: "breeze.speech-output", provider: .breeze,
            wording: "要朗读的回答，用于生成语音") }

        static func custom(_ base: String) -> Self {
            let host = URLComponents(string: base)?.host ?? base
            return Self(id: "custom." + ChatPreferences.scope(base), provider: .custom(host),
                wording: "使用你添加的模型时的对话内容和附件，用于回答")
        }
    }

    let id = UUID()
    /// Whose answer this is; see `AIConsentLedger`.
    let owner: String
    let recipients: [Recipient]

    var providers: [Provider] { Self.providers(of: recipients) }

    static func providers(of recipients: [Recipient]) -> [Provider] {
        var seen = Set<Provider>()
        return recipients.map(\.provider).filter { seen.insert($0).inserted }
    }

    /// Who makes and who carries pictures, for the time before the image service has said so itself. Should the
    /// service name another company, that one has another id and is asked about before anything is sent.
    static var usualImageCompanies: [Recipient] {
        [.imageMaker(ImageCompany(id: "volcengine", name: L10n.text("火山引擎（豆包）"))),
         .imageCarrier(ImageCompany(id: "cloudflare", name: "Cloudflare"))]
    }
}

/// How one company stands on the settings page.
struct AIDataSharingEntry: Identifiable {
    let provider: AIDataDisclosure.Provider
    let recipients: [AIDataDisclosure.Recipient]
    let granted: Int
    /// When the last purpose was agreed to; nil for answers from versions that did not keep the time.
    let date: Date?

    var id: AIDataDisclosure.Provider { provider }
    var isAllowed: Bool { granted == recipients.count }
}

protocol AIDataConsentStorage: Sendable {
    func aiDataConsents(owner: String) -> Set<String>
    func setAIDataConsents(_ consents: Set<String>, owner: String)
    func hasAIDataConsent(_ recipientID: String, owner: String) -> Bool
    func aiDataConsentDates(owner: String) -> [String: Date]
    func setAIDataConsentDates(_ dates: [String: Date], owner: String)
    /// Everything answered so far, whatever the answer was: it is not asked again just because the app was opened.
    func aiDataConsentsAsked(owner: String) -> Set<String>
    func setAIDataConsentsAsked(_ asked: Set<String>, owner: String)
}

extension AIDataConsentStorage {
    func hasAIDataConsent(_ recipientID: String, owner: String) -> Bool {
        aiDataConsents(owner: owner).contains(recipientID)
    }
    func aiDataConsentDates(owner: String) -> [String: Date] { [:] }
    func setAIDataConsentDates(_ dates: [String: Date], owner: String) {}
    func aiDataConsentsAsked(owner: String) -> Set<String> { [] }
    func setAIDataConsentsAsked(_ asked: Set<String>, owner: String) {}
}

/// Records answers. Every account has its own; an answer given before signing in waits for the first account
/// that signs in on this device and is then used up, so it never speaks for a second person.
struct AIConsentLedger: Sendable {
    let storage: any AIDataConsentStorage

    /// The answer given before signing in.
    static let beforeSignIn = "setup.before-sign-in"
    /// Says only that the question was answered on this device, so signing out does not bring it back.
    private static let device = "setup.device"

    var answeredOnDevice: Bool { !storage.aiDataConsentsAsked(owner: Self.device).isEmpty }
    func markAnsweredOnDevice() { storage.setAIDataConsentsAsked(["answered"], owner: Self.device) }

    func record(_ ids: [String], allowed: Bool, owner: String, at date: Date = Date()) {
        if allowed {
            let known = storage.aiDataConsents(owner: owner)
            var dates = storage.aiDataConsentDates(owner: owner)
            for id in ids where !known.contains(id) { dates[id] = date }
            storage.setAIDataConsents(known.union(ids), owner: owner)
            storage.setAIDataConsentDates(dates, owner: owner)
        }
        storage.setAIDataConsentsAsked(storage.aiDataConsentsAsked(owner: owner).union(ids), owner: owner)
    }

    /// nil withdraws everything, including services that are no longer listed.
    func withdraw(_ ids: [String]?, owner: String) {
        let known = storage.aiDataConsents(owner: owner)
        // Also the agreement to an earlier wording of the same purpose, or it would count again should that one come back.
        func purpose(_ id: String) -> Substring { id.prefix { $0 != "@" } }
        let purposes = ids.map { Set($0.map(purpose)) }
        let removed = purposes.map { purposes in known.filter { purposes.contains(purpose($0)) }.union(ids ?? []) } ?? known
        storage.setAIDataConsents(known.subtracting(removed), owner: owner)
        storage.setAIDataConsentDates(storage.aiDataConsentDates(owner: owner).filter { !removed.contains($0.key) }, owner: owner)
        storage.setAIDataConsentsAsked(storage.aiDataConsentsAsked(owner: owner).union(removed), owner: owner)
    }

    func forget(owner: String) {
        storage.setAIDataConsents([], owner: owner)
        storage.setAIDataConsentDates([:], owner: owner)
        storage.setAIDataConsentsAsked([], owner: owner)
    }

    func adoptAnswer(for owner: String) {
        let asked = storage.aiDataConsentsAsked(owner: Self.beforeSignIn)
        guard !asked.isEmpty else { return }
        let granted = storage.aiDataConsents(owner: Self.beforeSignIn)
        let known = storage.aiDataConsents(owner: owner)
        let dates = storage.aiDataConsentDates(owner: Self.beforeSignIn).filter { !known.contains($0.key) }
        storage.setAIDataConsents(known.union(granted), owner: owner)
        storage.setAIDataConsentDates(storage.aiDataConsentDates(owner: owner).merging(dates) { $1 }, owner: owner)
        storage.setAIDataConsentsAsked(storage.aiDataConsentsAsked(owner: owner).union(asked), owner: owner)
        forget(owner: Self.beforeSignIn)
    }
}
