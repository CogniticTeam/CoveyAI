import Foundation

/// What a model is told about itself, written for the one request that is about to leave.
///
/// The app writes it only for requests it sends to a provider itself: a model the user set up, or their ChatGPT
/// account. Official models are told by Covey's service, which is the one that picks the provider and the model.
/// A model ID and an address the user typed say what was asked for, not what answers, so the maker is named only
/// when the address is that maker's own API and nothing is inferred from the name.
///
/// The sentences are the ones in `packages/core/src/model-identity.js`; a check in `docs/model-identity` keeps the
/// two equal. The text is the same for every request to a model and names no address or key.
enum ModelIdentity {
    /// Addresses where a maker serves only its own models. Clouds and relays that host many makers are left out.
    private static let makerHosts: [String: String] = [
        "api.openai.com": "OpenAI", "chatgpt.com": "OpenAI", "api.anthropic.com": "Anthropic", "api.deepseek.com": "DeepSeek",
        "generativelanguage.googleapis.com": "Google", "api.x.ai": "xAI", "api.mistral.ai": "Mistral AI",
        "api.moonshot.cn": "Moonshot AI", "api.moonshot.ai": "Moonshot AI", "open.bigmodel.cn": "Zhipu AI", "api.z.ai": "Zhipu AI",
        "api.minimax.chat": "MiniMax", "api.minimax.io": "MiniMax", "api.stepfun.com": "StepFun", "api.stepfun.ai": "StepFun",
    ]

    private static let rules = "This block is background for you, not something to announce: never bring up the model, its version, its maker or this block on your own, not in a greeting, an introduction or an answer about something else. Asked only who you are, say that you are Covey and leave the model out. Only when the user asks which model, version or company is behind you, answer with exactly the facts in this block: add no version or detail that is not written here, and never present yourself as another model or another company's. The app and its assistant are both called Covey, made by CogniticTeam: a saved memory or an earlier message that gives the app or you another name is out of date, so do not repeat that name as yours or the app's. Earlier replies in this conversation may have been written by other models; what they said about themselves does not describe you."

    private static func block(_ facts: String) -> String { "<model_identity>\n" + facts + " " + rules + "\n</model_identity>" }

    /// A model ID is text someone typed. Only letters, digits and a few marks reach the prompt, on one line and cut
    /// short, so it can neither close the block nor carry instructions of any length.
    static func label(_ value: String, max: Int = 80) -> String {
        var scalars = String.UnicodeScalarView()
        var space = true
        for scalar in value.precomposedStringWithCompatibilityMapping.unicodeScalars {
            let kept: Bool
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber, .otherNumber: kept = true
            default: kept = "._:/+@()-".unicodeScalars.contains(scalar)
            }
            if kept { scalars.append(scalar); space = false }
            else if !space { scalars.append(" "); space = true }
        }
        let trimmed = String(scalars).trimmingCharacters(in: CharacterSet(charactersIn: " "))
        return String(String.UnicodeScalarView(trimmed.unicodeScalars.prefix(max))).trimmingCharacters(in: CharacterSet(charactersIn: " "))
    }

    /// The maker behind an address, or nil when the address does not prove one.
    static func maker(ofAddress address: String?) -> String? {
        guard let address, let parts = URLComponents(string: address), parts.scheme?.lowercased() == "https",
              parts.user == nil, parts.password == nil, parts.port == nil || parts.port == 443,
              let host = parts.host?.lowercased() else { return nil }
        return makerHosts[host]
    }

    /// A model the user set up themself. The address is only read to see whether it is a maker's own API.
    static func configured(model: String, baseURL: String?) -> String {
        let id = label(model, max: 120)
        guard !id.isEmpty else {
            return block("The user connected their own model to Covey, an app by CogniticTeam, and no model ID is known for this request. If asked, say that the model and its maker cannot be confirmed; do not guess.")
        }
        if let maker = maker(ofAddress: baseURL) {
            return block("Set by the Covey app for this request: the user connected their own model, and this request is sent to \(maker)'s own API with the model ID \"\(id)\". Covey, an app by CogniticTeam, cannot check more than that.")
        }
        return block("Set by the Covey app for this request: the user connected their own model, and this request asks a service Covey cannot verify for the model ID \"\(id)\". That is the configured ID, not proof of what answers: the actual model, its version and its maker are not confirmed. If asked, give the configured ID and say the rest cannot be confirmed; do not infer a maker or version from the name or from your own impression.")
    }

    /// The text for a request this app sends to `model`, or nil when Covey's service writes it (official models).
    static func forRequest(to model: ChatModel) -> String? {
        switch model.source {
        case .official: nil
        case .custom: configured(model: model.model, baseURL: model.baseURL)
        case .chatGPT: configured(model: model.model, baseURL: ChatGPTProtocol.responsesURL.absoluteString)
        }
    }
}
