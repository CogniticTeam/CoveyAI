import AppIntents
import Foundation

/// Siri and Shortcuts entry points. They only bring Covey forward and hand the request to the root
/// view through ConversationOpenRouter: the chat itself runs with the person's current model choice
/// (the same default as a new chat in the app), and nothing is sent without them.
@MainActor
enum CoveyShortcutSession {
    private(set) static weak var model: AppModel?
    static func bind(_ model: AppModel) { self.model = model }

    /// The signed-in model, after start-up; nil when nobody is signed in.
    static func authenticatedModel() async -> AppModel? {
        guard let model else { return nil }
        let identity = model.identityGeneration
        await model.bootstrap()
        guard model.identityGeneration == identity, model.canUseAccount, model.sheet != .login else { return nil }
        return model
    }
}

enum CoveyShortcutError: LocalizedError {
    case login, missing, empty, tooLong
    var errorDescription: String? {
        switch self {
        case .login: L10n.text("请先在 Covey 中完成登录。")
        case .missing: L10n.text("此对话不存在，或不属于当前登录身份。")
        case .empty: L10n.text("请输入要问 Covey 的内容。")
        case .tooLong: L10n.text("内容太长，请缩短后再试。")
        }
    }
}

struct NewCoveyConversationIntent: AppIntent {
    static var title: LocalizedStringResource = "新建 Covey 对话"
    static var description = IntentDescription("打开 Covey 并开始一个新对话。")
    static var openAppWhenRun: Bool { true }
    @available(iOS 26.0, *) static var supportedModes: IntentModes { .foreground }
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static var isDiscoverable: Bool { true }
    @MainActor func perform() async throws -> some IntentResult {
        guard let model = await CoveyShortcutSession.authenticatedModel() else { throw CoveyShortcutError.login }
        ConversationOpenRouter.shared.enqueue(.newConversation, owner: model.owner)
        return .result()
    }
}

struct AskCoveyIntent: AppIntent {
    static var title: LocalizedStringResource = "问 Covey"
    static var description = IntentDescription("打开 Covey，把文字放进新对话的输入框，确认后再发送。")
    static var openAppWhenRun: Bool { true }
    @available(iOS 26.0, *) static var supportedModes: IntentModes { .foreground }
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static var isDiscoverable: Bool { true }
    @Parameter(title: "问题", requestValueDialog: "想问 Covey 什么？") var text: String
    @MainActor func perform() async throws -> some IntentResult {
        let question = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !question.isEmpty else { throw CoveyShortcutError.empty }
        guard question.count <= 32_000 else { throw CoveyShortcutError.tooLong }
        guard let model = await CoveyShortcutSession.authenticatedModel() else { throw CoveyShortcutError.login }
        // A draft only: the person sees the model and sends it, so no reply is charged unasked.
        ConversationOpenRouter.shared.enqueue(.draft(question), owner: model.owner)
        return .result()
    }
}

struct CoveyConversationEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Covey 对话"
    static var defaultQuery = CoveyConversationQuery()
    let id: String
    let title: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(title)") }
}

/// Conversations of the signed-in person only; ids carry the account scope so another account's
/// shortcut cannot open them.
struct CoveyConversationQuery: EntityQuery {
    @MainActor func suggestedEntities() async throws -> [CoveyConversationEntity] {
        guard let model = await CoveyShortcutSession.authenticatedModel() else { return [] }
        let scope = ChatPreferences.scope(model.owner), owner = model.owner
        let rows = await model.shortcutSuggestions()
        guard owner == model.owner, model.canUseAccount else { return [] }
        return rows.map { CoveyConversationEntity(id: scope + ":" + $0.id.uuidString, title: $0.title) }
    }

    @MainActor func entities(for identifiers: [String]) async throws -> [CoveyConversationEntity] {
        guard let model = await CoveyShortcutSession.authenticatedModel() else { return [] }
        let owner = model.owner
        var result: [CoveyConversationEntity] = []
        for identifier in identifiers.prefix(30) {
            let parts = identifier.split(separator: ":")
            guard parts.count == 2, let id = UUID(uuidString: String(parts[1])),
                  let summary = await model.shortcutConversation(id: id, scope: String(parts[0])) else { continue }
            result.append(CoveyConversationEntity(id: identifier, title: summary.title))
        }
        guard owner == model.owner, model.canUseAccount else { return [] }
        return result
    }
}

struct OpenCoveyConversationIntent: AppIntent {
    static var title: LocalizedStringResource = "打开 Covey 对话"
    static var description = IntentDescription("打开 Covey 中的一个对话。")
    static var openAppWhenRun: Bool { true }
    @available(iOS 26.0, *) static var supportedModes: IntentModes { .foreground }
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
    static var isDiscoverable: Bool { true }
    @Parameter(title: "对话") var conversation: CoveyConversationEntity
    @MainActor func perform() async throws -> some IntentResult {
        guard let model = await CoveyShortcutSession.authenticatedModel() else { throw CoveyShortcutError.login }
        let entities = try await CoveyConversationQuery().entities(for: [conversation.id])
        guard !entities.isEmpty, conversation.id.hasPrefix(ChatPreferences.scope(model.owner) + ":"),
              let value = conversation.id.split(separator: ":").last, let id = UUID(uuidString: String(value)) else { throw CoveyShortcutError.missing }
        ConversationOpenRouter.shared.enqueue(.open(id), owner: model.owner)
        return .result()
    }
}

struct CoveyShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskCoveyIntent(), phrases: ["问 \(.applicationName)", "用 \(.applicationName) 提问"], shortTitle: "问 Covey", systemImageName: "bubble.left")
        AppShortcut(intent: NewCoveyConversationIntent(), phrases: ["在 \(.applicationName) 开始新对话", "新建 \(.applicationName) 对话"], shortTitle: "新对话", systemImageName: "square.and.pencil")
        AppShortcut(intent: OpenCoveyConversationIntent(), phrases: ["打开 \(.applicationName) 对话"], shortTitle: "打开对话", systemImageName: "clock")
    }
}
