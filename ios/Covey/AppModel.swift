import CoreGraphics
import Foundation
import Combine
import CryptoKit
#if canImport(UIKit)
import UIKit
#endif

@MainActor
final class AppModel: ObservableObject {
    /// The account's plan or Credits changed elsewhere (Desktop work, a renewal, a reset card); object is the owner.
    static let accountQuotaChanged = Notification.Name("CoveyAccountQuotaChanged")
    @Published var draft = "" { didSet { if draft != oldValue { draftUpdatedAt = Date() } } }
    var conversationSync: (any ConversationSyncing)?
    var syncDraftID = UUID().uuidString
    @Published var cloudSyncEnabled = false { didSet { if account != nil { preferences.setCloudSyncEnabled(cloudSyncEnabled,owner:owner) } } }
    @Published private(set) var cloudSyncing = false
    @Published private(set) var cloudSyncError: String?
    @Published private(set) var remoteDrafts: [SyncedDraft] = []
    private var draftUpdatedAt = Date()
    var generationLifecycle: any GenerationLifecycle = EmptyGenerationLifecycle()
    /// Text on the image page, kept apart from the message being written in the chat.
    @Published var imageDraft = ""
    /// What the service offers for pictures now; nil until it has answered, or while it is switched off.
    @Published private(set) var imageCapabilities: ImageCapabilities?
    @Published private(set) var imageServiceState = ImageServiceState.unknown
    /// Whether the service has answered since the app opened. A kept answer may miss a company added since, so nothing is sent on its word alone.
    private var imageServiceAnswered = false
    /// Nil until known, and where the service does not offer the choice.
    @Published private(set) var imageWatermark: ImageWatermark?
    @Published private(set) var imageModelID: String?
    @Published private(set) var imageTemplates = ImageTemplateCatalog.builtIn.withIdeas()
    @Published private(set) var draftAttachments: [ChatAttachment] = []
    @Published private(set) var isImportingAttachments = false
    /// The page of a scan being read right now.
    @Published private(set) var scanProgress: ScanProgress?
    private var scanTask: Task<Void, Never>?
    @Published private(set) var isVoiceBusy = false
    @Published private(set) var voiceRequestID: UUID?
    @Published var sheet: AppSheet?
    @Published var banner: String? {
        didSet {
            feedbackNotice = banner.map { AppFeedbackNotice(message: $0) }
        }
    }
    @Published var storageError: String? {
        didSet {
            if let storageError {
                let text = AppErrorText(sentences: storageError)
                showError(text.title, text.message) { [weak self] in Task { await self?.retryStorage() } }
            }
        }
    }
    @Published private(set) var mobileEntitlements = MobileEntitlements()
    @Published private(set) var feedbackNotice: AppFeedbackNotice?
    @Published private(set) var errorNotice: AppErrorNotice?
    @Published private(set) var composerFocusRequest = UUID()

    /// The composer shows a sent message being changed; what is shared meanwhile waits for the end of it.
    @Published var isEditingMessage = false

    func requestComposerFocus() { composerFocusRequest = UUID() }
    @Published var conversation: Conversation? {
        didSet { if let conversation { rememberConversation(conversation) } }
    }
    private var cachedConversations: [UUID: Conversation] = [:]
    private var conversationCacheOrder: [UUID] = []
    private var historyPrefetch: Task<Void, Never>?
    private var historyOpenRequest = UUID()
    /// The open chat, started or not, is a temporary one.
    @Published private(set) var isTemporaryChat = false
    /// Counts changes to the memory, for the notes under replies.
    @Published private(set) var memoryRevision = 0
    /// Set while the person is asked whether the temporary chat may end.
    @Published private(set) var temporaryExit: TemporaryExit?
    struct TemporaryExit: Identifiable {
        let id = UUID()
        fileprivate let answer: @MainActor (Bool) -> Void
    }
    @Published var summaries: [ConversationSummary] = []
    @Published private(set) var pinnedConversations: [ConversationSummary] = []
    @Published private(set) var sidebarDestination: SidebarMessageDestination?
    private var pendingSidebarDestination: SidebarMessageDestination?
    private var pinRefreshID = UUID()
    @Published var customModels: [CustomModel] = []
    @Published var officialModels: [ChatModel] = [] { didSet { syncMediaLimits() } }
    @Published var chatGPTStatus: ChatGPTAccountStatus?
    @Published var selectedModelID: String? { didSet { syncMediaLimits() } }
    /// Context, attachment and memory limits of the account's plan for official models (/tochat/quota).
    @Published private(set) var officialPlanLimits = PlanLimits.standard { didSet { syncMediaLimits() } }
    var planLimits: PlanLimits { officialPlanLimits }
    @Published private var allowanceUsedUp: (owner: String?, state: AccountQuotaOverview.UsedUp)?
    /// Which official model still answers, without thinking, while the allowance is used up. Nil while some is left.
    var usedUpAllowance: AccountQuotaOverview.UsedUp? { allowanceUsedUp.flatMap { $0.owner == owner ? $0.state : nil } }
    @Published var draftEffort: String?
    @Published private(set) var draftThinkingEnabled = true
    @Published private(set) var draftWebSearchEnabled = false
    @Published var historyQuery = ""
    @Published var hasMoreHistory = false
    @Published var isLoadingHistory = false
    @Published var isBootstrapping = true
    @Published var isRefreshingModels = false
    @Published var isSigningOut = false
    @Published var isStopping = false
    @Published var sessionVerified = false
    @Published private(set) var serviceURL: String
    /// Nothing is loaded or sent until the phone knows where it is.
    @Published private(set) var networkRegionUnverified: Bool
    @Published private var networkCountry: String?
    /// Covey is not offered where the phone is. Chats, plan and account stay open; nothing can be sent.
    @Published private(set) var regionClosed = false
    /// The notice was read; it comes back after the next launch, or when the region closes again.
    @Published private var regionNoticeRead = false
    var showsRegionNotice: Bool { regionClosed && !regionNoticeRead }
    /// Covers everything until it was read to its end.
    @Published private(set) var reminder: Reminder?
    /// The owner for whom the region was open earlier since Covey was opened: a closed one is then a find during use.
    private var regionOpenFor: String?
    /// The owner for whom it was found closed during use. It stays closed until Covey is opened again, as the reminder says.
    private var regionHeldFor: String?
    private var ageReminderLater = false
    /// The account waits for its age check. Chats, plan and account stay open; nothing can be sent.
    @Published private(set) var ageHeld = false
    private var useClosed: Bool { regionClosed || ageHeld }
    private var regionAskedAt: (owner: String, date: Date)?
    @Published private var chinaServiceBase = CoveyServiceEdition.china.origin
    private var failedChinaServiceBases = Set<String>()
    @Published private(set) var aiDataDisclosure: AIDataDisclosure?
    /// The question of the first-run pages. Prepared at launch and after signing in only, never while someone is working.
    @Published private(set) var setupDisclosure: AIDataDisclosure?
    /// The app asks for its permissions and for third-party services before anything else.
    var asksForSetup = false
    @Published private(set) var aiDataAuthorizationRevision = UUID()
    @Published var appearance: AppAppearance {
        didSet { preferences.appearance = appearance }
    }
    @Published var speechInputProvider: SpeechInputProvider { didSet { preferences.speechInputProvider = speechInputProvider } }
    @Published var speechOutputProvider: SpeechOutputProvider { didSet { preferences.speechOutputProvider = speechOutputProvider } }
    /// The voice of `SpeechOutputProvider.breeze`.
    @Published var breezeVoice: BreezeVoice? { didSet { preferences.breezeVoice = breezeVoice } }
    /// Both sides of a chat send voice messages.
    @Published var voiceChatEnabled: Bool { didSet { preferences.voiceChatEnabled = voiceChatEnabled } }
    /// The two choices that go with it. They keep their value while `voiceChatEnabled` is off, and do nothing then.
    @Published var autoPlaysVoice: Bool { didSet { preferences.autoPlaysVoice = autoPlaysVoice } }
    @Published var autoShowsVoiceText: Bool { didSet { preferences.autoShowsVoiceText = autoShowsVoiceText } }
    var playsNewVoiceReplies: Bool { voiceChatEnabled && autoPlaysVoice }
    var showsVoiceTextByDefault: Bool { voiceChatEnabled && autoShowsVoiceText }
    @Published private(set) var pendingVoiceMessage: PendingVoiceMessage?
    let voiceNotes: VoiceNotes
    @Published var systemVoiceID: String { didSet { preferences.systemVoiceID = systemVoiceID } }
    @Published var speechLocale: String { didSet { preferences.speechLocale = speechLocale } }
    @Published var localSpeechReady = false
    @Published var language: AppLanguage {
        didSet { preferences.language = language; L10n.use(language) }
    }
    @Published var readoutVoice: SpeechVoice {
        didSet { preferences.readoutVoice = readoutVoice }
    }
    @Published private(set) var promotionNotice: PromotionNotice?
    /// When the free access everybody has right now ends; nil with a plan of one's own.
    @Published private(set) var promotionEndsAt: Date?
    private var promotionCheckedAt: (owner: String, date: Date)?
    @Published private(set) var replyCompletion: ChatReplyCompletion?
    @Published private(set) var appleAccountLink: AppleAccountLink?
    @Published private(set) var account: AccountProfile?
    /// Unread messages in the account inbox (`/account/messages`), for the Settings badge.
    @Published var unreadMessages = 0
    /// Languages the service translates messages into, until it names them itself.
    var inboxLanguages: Set<String> = ["en", "zh", "zh-Hant", "ja", "ko", "fr", "de", "it", "es", "pt", "ru", "hi"]
    /// Chat-history sync with Covey for desktop (Settings → Sync).
    @Published private(set) var generationID: UUID?
    @Published private(set) var generatingMessageID: UUID?

    private let preferences: ChatPreferences
    private let credentials: any CredentialStorage
    private let client: HTTPClient
    private let chatGPT: ChatGPTAccountService
    private let mobileModelAccess: MobileOfficialModelAccess
    private let images: GeneratedImageStore
    private let uploads: AttachmentStore
    private let imageFiles: ImageFileCache
    private var imageRuns: [UUID: ImageJobRun] = [:]
    /// Those the person stopped with a button, and not a deletion or a change of account.
    private var imagesStoppedByPerson: Set<UUID> = []
    /// Saves for conversations that are not open, one after another.
    private var imageWrites: Task<Void, Never>?
    private var draftEpoch = UUID()
    private var importRequests = Set<UUID>()
    private var voiceTask: Task<Void, Never>?
    private var voiceCredentialWarmup: Task<Void, Never>?
    /// The recording behind `pendingVoiceMessage`, and how this device recognizes speech itself.
    private var pendingVoice: (file: URL, recognize: @MainActor (URL) async throws -> String)?
    /// The used-up allowance is announced once, not after every reply that then stays unread.
    private var saidVoiceAllowanceIsUsedUp = false
    private let regionalRouting: Bool
    private let aiConsent: any AIDataConsentStorage
    private var consentLedger: AIConsentLedger { AIConsentLedger(storage: aiConsent) }
    private let databaseURL: URL
    private var store: ConversationStore?
    private var authSession: AuthSession?
    private var deepSeekKey: String?
    private var deepSeekKeyTask: Task<String, Error>?
    private var generationTask: Task<Void, Never>?
    private var generationConversation: Conversation?
    /// Background generation: what this phone still expects from the service, and the reply being read now.
    private let replyLedger = ReplyTaskLedger()
    private var replyGate: ReplyTaskGate?
    private var generationOnServer = false
    private var contextVersion = 0 {
        didSet {
            answerTemporaryExit(false)
            endTemporaryChat()
            aiDataDisclosure = nil
            setupDisclosure = nil
            mobileEntitlements = MobileEntitlements()
            remoteDrafts = []; cloudSyncError = nil
            appleAccountLink = nil
            replyCompletion = nil
            voiceCredentialWarmup?.cancel(); voiceCredentialWarmup = nil
            deepSeekKeyTask?.cancel()
            deepSeekKeyTask = nil
            deepSeekKey = nil
            draftThinkingEnabled = true
            draftWebSearchEnabled = false
            imageDraft = ""
            imageCapabilities = nil; imageModelID = nil; imageWatermark = nil
            imageServiceState = .unknown; imageServiceAnswered = false
            stopFollowingImages()
            voiceNotes.cancelAll(); saidVoiceAllowanceIsUsedUp = false
            resetDraftInputs()
        }
    }
    /// Counts what `RemoteContent` was changed to, so that everything on screen reads it again.
    @Published private(set) var contentRevision = 0
    private let contentStore = RemoteContentStore()
    private var contentAsked: (code: String, date: Date)?
    private var bootstrapped = false
    private var bootstrapTask: Task<Void, Never>?

    init(preferences: ChatPreferences = ChatPreferences(), credentials: any CredentialStorage = KeychainStore(),
         client: HTTPClient = HTTPClient(), databaseURL: URL = URL.applicationSupportDirectory.appending(path: "Covey/chat.sqlite3"),
         store: ConversationStore? = nil,
         images: GeneratedImageStore = GeneratedImageStore(), uploads: AttachmentStore = AttachmentStore(),
         imageFiles: ImageFileCache = ImageFileCache(), voices: VoiceNoteStore = VoiceNoteStore(),
         regionalRouting: Bool = false, aiConsent: (any AIDataConsentStorage)? = nil) {
        self.preferences = preferences
        self.aiConsent = aiConsent ?? preferences
        self.credentials = credentials
        self.client = client
        self.chatGPT = ChatGPTAccountService(client: client, credentials: credentials)
        self.mobileModelAccess = MobileOfficialModelAccess(client: client, credentials: credentials)
        self.images = images
        self.uploads = uploads
        self.imageFiles = imageFiles
        self.regionalRouting = regionalRouting
        self.networkRegionUnverified = regionalRouting
        self.databaseURL = databaseURL
        self.store = store
        self.serviceURL = preferences.serviceURL
        self.appearance = preferences.appearance
        self.voiceNotes = VoiceNotes(store: voices)
        self.voiceChatEnabled = preferences.voiceChatEnabled
        self.autoPlaysVoice = preferences.autoPlaysVoice
        self.autoShowsVoiceText = preferences.autoShowsVoiceText
        self.speechInputProvider = preferences.speechInputProvider
        self.speechOutputProvider = preferences.speechOutputProvider
        self.speechLocale = preferences.speechLocale
        self.systemVoiceID = preferences.systemVoiceID
        self.breezeVoice = preferences.breezeVoice
        self.language = .system
        preferences.language = .system
        self.readoutVoice = preferences.readoutVoice
        L10n.use(.system)
        // The last good answer counts from the first page on; a new one is read behind it.
        if regionalRouting, let content = contentStore.load(RemoteContent.code(for: L10n.language)) { RemoteContent.show(content) }
    }

    /// Where requests go. `serviceURL` alone says whose chats, sign-in and files these are (see `owner`), so it stays as it is
    /// for people who came from an early regional version. Both addresses reach the same service and accounts, but the old one
    /// has no CDN in front and nothing to fall back to.
    var activeServiceURL: String {
        let china = CoveyServiceEdition.china.origin
        let global = CoveyServiceEdition.global.origin
        let primary = CoveyServiceEdition.defaultOrigin
        guard regionalRouting, [china, global, primary].contains(serviceURL) else { return serviceURL }
        if networkCountry == "CN" { return chinaServiceBase }
        return primary
    }
    var serviceEdition: CoveyServiceEdition? {
        CoveyServiceEdition.edition(for: networkCountry) ?? CoveyServiceEdition.officialEdition(for: activeServiceURL)
    }
    var owner: String { serviceURL + (account.map { "|account:\($0.id)" } ?? "|guest") }
    var identityGeneration: Int { contextVersion }
    var isSpecialEdition: Bool { regionalRouting && serviceEdition == .china }
    var isAuthenticated: Bool { !networkRegionUnverified && account != nil && sessionVerified && account?.banned != true }
    var canUseAccount: Bool { isAuthenticated && !isSigningOut }
    var requiresAuthentication: Bool { !isBootstrapping && !networkRegionUnverified && !isAuthenticated }
    private var canStartAuthentication: Bool { !networkRegionUnverified }
    var models: [ChatModel] {
        guard canUseAccount else { return [] }
        if isSpecialEdition { return officialModels.filter { $0.model == OfficialChatPolicy.modelID } }
        let subscription = chatGPTStatus.flatMap { status -> [ChatModel]? in
            guard status.connected else { return nil }
            return status.models.filter { status.selectedModelIDs.contains($0.id) }.map { item in
                ChatModel(id: "codex:" + item.id, name: item.name, model: item.id, source: .chatGPT, baseURL: nil,
                          efforts: item.effortsDeclared ? item.efforts : [], allowed: true, providerID: "chatgpt", inputTypes: item.vision ? ["text", "image"] : ["text"])
            }
        } ?? []
        let available = officialModels + customModels.map(\.option) + subscription
        return available.filter { !$0.isRetiredDoubao && !$0.isGPTModel }
    }
    var isGenerating: Bool { generationID != nil }
    var generatingConversationID: UUID? { generationConversation?.id }
    var isGeneratingInOpenConversation: Bool {
        guard let generatingConversationID else { return false }
        return conversation?.id == generatingConversationID
    }
    var selectedChatModel: ChatModel? {
        if isSpecialEdition { return models.first { $0.model == OfficialChatPolicy.modelID } }
        let id = conversation?.modelID ?? selectedModelID
        if let model = models.first(where: { $0.id == id }) { return model }
        // Chats kept on V4 Pro (taken down on 2026-12-24) go on with Flash.
        if id == "official-" + OfficialChatPolicy.deepSeekProID { return models.first { $0.source == .official && $0.model == OfficialChatPolicy.modelID } }
        if let id, RetiredDoubao.matches(id) || RetiredAppleModel.matches(id) || ChatModel.isGPTModelID(id)
            || customModels.contains(where: { $0.id == id && $0.option.isGPTModel })
            || conversation?.workspace == .images || conversation?.inputMode == .images {
            return models.first { $0.id == selectedModelID && $0.allowed } ?? models.first(where: \.allowed)
        }
        return nil
    }
    var selectedModel: ChatModel? { selectedChatModel }
    private func syncMediaLimits() {
        MediaInputPolicy.limits = selectedChatModel?.source == .official ? officialPlanLimits : .standard
    }
    var composerModelOptions: [ChatModel] {
        models.filter { $0.allowed && ($0.model != OfficialChatPolicy.deepSeekProID || $0.source != .official) }
    }

    var composerModelSelectionID: String? {
        guard let selectedModel else { return nil }
        return selectedModel.source == .official && selectedModel.model == OfficialChatPolicy.deepSeekProID
            ? models.first { $0.source == .official && $0.model == OfficialChatPolicy.modelID }?.id
            : selectedModel.id
    }

    var composerThinkingSteps: [ComposerThinkingStep] {
        guard let selectedModel, selectedModel.allowed else { return [] }
        if selectedModel.supportsDeepSeekFeatures {
            let supportedModels = selectedModel.source == .official
                ? models.filter { $0.source == .official && $0.allowed && $0.supportsDeepSeekFeatures }
                : [selectedModel]
            return ComposerThinkingStep.deepSeek.compactMap { step in
                guard let target = supportedModels.first(where: { $0.model == step.modelID }),
                      step.effort.map(target.efforts.contains) ?? true else { return nil }
                return selectedModel.source == .official
                    ? step : ComposerThinkingStep(title: step.title, effort: step.effort, modelID: nil)
            }
        }
        return ComposerThinkingStep.reasoning.filter { step in
            step.effort.map(selectedModel.efforts.contains) ?? false
        }
    }

    var composerThinkingIndex: Int {
        let steps = composerThinkingSteps
        return steps.firstIndex { step in
            step.effort == reasoningEffort && (step.modelID == nil || step.modelID == selectedModel?.model)
        } ?? steps.firstIndex { $0.effort == "high" } ?? 0
    }

    func chooseComposerThinking(_ step: ComposerThinkingStep) async {
        guard canUseAccount, !isGenerating, let previous = selectedModel,
              composerThinkingSteps.contains(step) else { return }
        let target = step.modelID == nil ? previous : models.first {
            $0.source == .official && $0.model == step.modelID && $0.allowed
        }
        guard let target else {
            showError(L10n.text("当前模型无法使用"), L10n.text("请在模型菜单中重新选择。"))
            return
        }
        if let effort = step.effort, !target.efforts.contains(effort) { return }
        selectedModelID = target.id
        preferences.selectModel(target.id, owner: owner)
        draftEffort = step.effort
        draftThinkingEnabled = step.effort != nil
        if var current = conversation {
            current.modelID = target.id
            current.reasoningEffort = step.effort
            current.thinkingEnabled = draftThinkingEnabled
            touch(&current)
            conversation = current
            await save(current)
        }
    }
    var reasoningEffort: String? {
        if selectedModel?.supportsThinkingToggle == true && !thinkingEnabled { return nil }
        if let conversation {
            if let model = selectedModel, model.id != conversation.modelID { return defaultEffort(for: model) }
            return conversation.reasoningEffort
        }
        return draftEffort ?? selectedModel.flatMap(defaultEffort)
    }
    var thinkingEnabled: Bool { conversation.map { $0.thinkingEnabled ?? true } ?? draftThinkingEnabled }
    var webSearchEnabled: Bool { conversation.map { $0.webSearchEnabled ?? false } ?? draftWebSearchEnabled }

    func setThinkingEnabled(_ enabled: Bool) async {
        guard canUseAccount, !isGenerating, let model = selectedModel else { return }
        if model.supportsThinkingToggle {
            draftThinkingEnabled = enabled
            if var current = conversation { current.thinkingEnabled = enabled; touch(&current); conversation = current; await save(current) }
        } else if !enabled && model.efforts.contains("none") { await chooseEffort("none") }
        else if enabled, let effort = model.efforts.first(where: { $0 != "none" }) { await chooseEffort(effort) }
    }

    func setWebSearchEnabled(_ enabled: Bool) async {
        guard canUseAccount, !isGenerating, selectedModel != nil else { return }
        draftWebSearchEnabled = enabled
        if var current = conversation { current.webSearchEnabled = enabled; touch(&current); conversation = current; await save(current) }
    }
    var canSend: Bool {
        (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draftAttachments.isEmpty) && canSendAnything
    }
    /// Everything a message needs apart from what it says.
    private var canSendAnything: Bool {
        guard canUseAccount, !useClosed, !isBootstrapping, !isGenerating, !isVoiceBusy, !isImportingAttachments, !isSigningOut, storageError == nil, conversation?.policyClosed != true, store != nil, openImageTask == nil,
              let model = selectedModel, model.allowed else { return false }
        guard mediaValidationError == nil else { return false }
        if model.source == .official, (!sessionVerified || account?.banned == true) { return false }
        return reasoningEffort == nil || model.efforts.contains(reasoningEffort!)
    }
    var canRetry: Bool {
        guard conversation?.isFromDesktop != true, conversation?.policyClosed != true, canUseAccount, !useClosed, !isGenerating, storageError == nil, let model = selectedModel, model.allowed,
              let message = conversation?.messages.last,
              reasoningEffort == nil || model.efforts.contains(reasoningEffort!) else { return false }
        guard mediaValidationError == nil, !isVoiceBusy, !isImportingAttachments else { return false }
        if model.source == .official, (!sessionVerified || account?.banned == true) { return false }
        return message.role == .assistant && (message.status == .failed || message.status == .stopped)
    }

    func authenticationService() throws -> AuthService {
        guard canStartAuthentication else { throw CancellationError() }
        return AuthService(baseURL: try CoveyServiceEdition.serviceBaseURL(activeServiceURL), client: client)
    }

    func recoverChinaLoginRoute(after error: Error) async -> Bool {
        let current = activeServiceURL
        guard regionalRouting, networkCountry == "CN", canStartAuthentication,
              CoveyServiceEdition.chinaServiceBases.contains(current), CoveyServiceEdition.canUseLoginBackup(after: error) else { return false }
        let identity = contextVersion
        let alternatives = CoveyServiceEdition.chinaServiceBases.filter { $0 != current && !failedChinaServiceBases.contains($0) }
        guard let available = await CoveyServiceEdition.reachableChinaRoute(alternatives, client: client), !Task.isCancelled,
              identity == contextVersion, canStartAuthentication, activeServiceURL == current else { return false }
        failedChinaServiceBases.insert(current)
        chinaServiceBase = available
        return true
    }

    func readRegionNotice() { regionNoticeRead = true }

    func readRegionReminder() {
        preferences.pendingRegionReminder = nil
        reminder = nil
    }

    /// `settled` is false when the check itself failed: the person goes on, and is asked again when Covey is next opened.
    func finishAgeReminder(settled: Bool) {
        ageReminderLater = !settled || ageHeld
        reminder = nil
        if settled { Task { await refreshAccount(); regionAskedAt = nil; await refreshRegionAccess() } }
    }
    /// From the composer of an account on hold.
    func openAgeReminder() { ageReminderLater = false; reminder = .age }

    func ageCheckService() -> (AgeCheckService, String)? {
        guard let token = authSession?.token, let base = try? CoveyServiceEdition.serviceBaseURL(activeServiceURL) else { return nil }
        return (AgeCheckService(baseURL: base, client: client), token)
    }

    /// Coming back to the app is opening it: after the reminder was read, the region counts afresh.
    func reopenedForRegion() {
        ageReminderLater = false
        guard reminder == nil, regionHeldFor != nil else { return }
        regionHeldFor = nil; regionOpenFor = nil; regionAskedAt = nil
    }

    /// Asked at launch, after signing in or out, on the way back to the app, every few minutes during use, and at once when the
    /// service refuses something because of the region.
    func refreshRegionAccess(refused: Bool = false) async {
        guard regionalRouting, CoveyServiceEdition.isOfficialOrigin(activeServiceURL) else { return }
        let identity = contextVersion, owner = owner
        if let last = regionAskedAt, last.owner == owner, Date.now.timeIntervalSince(last.date) < (refused ? 5 : 300) { return }
        regionAskedAt = (owner, .now)
        var bases = [CoveyServiceEdition.defaultOrigin]
        // After a refusal the address that refused is asked: another one may see the phone somewhere else.
        if !bases.contains(activeServiceURL) { bases.insert(activeServiceURL, at: refused ? 0 : 1) }
        let answer = await RegionAccess.ask(serviceBases: bases, token: authSession?.token, client: client)
        guard identity == contextVersion, owner == self.owner else { return }
        guard let answer else { regionAskedAt = nil; return }
        if AgeCheck.isIncluded {
            let held = answer.ageHold == true
            if held, !ageHeld { await stopGeneration() }
            ageHeld = held
        }
        if AgeCheck.isIncluded, !answer.restricted {
            if answer.ageCheck == true, !ageReminderLater { reminder = .age } else if reminder == .age, answer.ageCheck == false { reminder = nil }
        }
        if !answer.restricted {
            guard regionHeldFor != owner else { return }
            regionOpenFor = owner; regionHeldFor = nil
            preferences.pendingRegionReminder = nil
            if case .region = reminder { reminder = nil }
            if regionClosed { regionClosed = false; regionNoticeRead = false }
            return
        }
        guard !regionClosed else { return }
        let country = answer.region ?? "CN"
        if regionOpenFor == owner { regionHeldFor = owner; preferences.pendingRegionReminder = country }
        regionClosed = true
        regionNoticeRead = false
        if preferences.pendingRegionReminder != nil { reminder = .region(country) }
        // A model with the person's own key does not pass the service, so the phone stops it. What it wrote so far stays.
        await stopGeneration()
    }

    /// Read at launch, on the way back to the app and every few minutes during use. Waits for nothing and shows no errors.
    func refreshContent() async {
        let code = RemoteContent.code(for: L10n.language)
        guard regionalRouting, contentAsked.map({ $0.code != code || Date.now.timeIntervalSince($0.date) > 60 }) ?? true else { return }
        contentAsked = (code, .now)
        if RemoteContent.current.language != code { RemoteContent.show(contentStore.load(code) ?? RemoteContent()); contentRevision += 1 }
        var bases = [CoveyServiceEdition.defaultOrigin]
        if CoveyServiceEdition.isOfficialOrigin(activeServiceURL), !bases.contains(activeServiceURL) { bases.append(activeServiceURL) }
        guard let content = await contentStore.refresh(code, serviceBases: bases, client: client),
              code == RemoteContent.code(for: L10n.language), content != RemoteContent.current else { return }
        RemoteContent.show(content)
        contentRevision += 1
    }

    func askNewYear() async -> (offset: TimeInterval, isOn: Bool)? {
        guard regionalRouting else { return nil }
        var bases = [CoveyServiceEdition.defaultOrigin]
        if CoveyServiceEdition.isOfficialOrigin(activeServiceURL), !bases.contains(activeServiceURL) { bases.append(activeServiceURL) }
        return await NewYear.ask(serviceBases: bases, client: client)
    }

    func bootstrap() async {
        if let bootstrapTask { await bootstrapTask.value; return }
        guard !bootstrapped else { return }
        let work = Task { @MainActor in await self.performBootstrap() }
        bootstrapTask = work
        await work.value
        bootstrapTask = nil
    }

    private func performBootstrap() async {
        guard !bootstrapped else { return }
        bootstrapped = true
        defer {
            if isBootstrapping { prepareSetup() }
            isBootstrapping = false
            if requiresAuthentication { sheet = .login }
        }
        let database = store == nil ? Task.detached { [databaseURL] in try ConversationStore(url: databaseURL) } : nil
        do {
            serviceURL = try HTTPClient.httpsURL(serviceURL, originOnly: true).absoluteString
            if regionalRouting, serviceURL == CoveyServiceEdition.defaultOrigin,
               preferences.serviceEdition == .global {
                // Keep the account and history scope used by the previous regional build.
                serviceURL = CoveyServiceEdition.global.origin
            }
            if regionalRouting {
                let location = await CoveyServiceEdition.location(client: client)
                networkCountry = location?.country
                if networkCountry == "CN", activeServiceURL == CoveyServiceEdition.china.origin {
                    if let base = location?.verifiedServiceBase { chinaServiceBase = base }
                    else if let base = await CoveyServiceEdition.reachableChinaRoute(CoveyServiceEdition.chinaServiceBases, client: client) {
                        chinaServiceBase = base
                    }
                }
                if networkCountry != nil { networkRegionUnverified = false }
            }
            if let database { store = try await database.value }
            if let value = try credentials.string(for: sessionKey) {
                let cached = try JSONDecoder().decode(AuthSession.self, from: Data(value.utf8))
                authSession = cached
                account = cached.profile
            }
            try await loadLocalContext()
        } catch {
            if store == nil { storageError = L10n.text("无法打开本机聊天记录。请检查存储空间后重试。") }
            else { show(error) }
        }
        if authSession != nil { await refreshAccount() }
    }

    func refreshAccount(reportConnectionFailure: Bool = false) async {
        guard canStartAuthentication, let saved = authSession, !isRefreshingModels else { return }
        let restoringLogin = !sessionVerified
        let context = contextVersion
        isRefreshingModels = true
        defer { if context == contextVersion { isRefreshingModels = false } }
        let service: AuthService
        do {
            let initialService = try authenticationService()
            let verified: AuthSession
            do {
                verified = try await initialService.session(token: saved.token)
                service = initialService
            } catch {
                guard context == contextVersion, !isCancellation(error),
                      await recoverChinaLoginRoute(after: error) else { throw error }
                // Fetching the saved profile is read-only and safe to retry on the alternate route.
                service = try authenticationService()
                verified = try await service.session(token: saved.token)
            }
            try Task.checkCancellation()
            guard context == contextVersion, canStartAuthentication else { return }
            guard verified.profile.id == account?.id else {
                await expireSession(expectedContext: context)
                return
            }
            authSession = verified
            account = verified.profile
            sessionVerified = true
            do { try persistSession(verified) }
            catch { show(error) }
        } catch {
            guard context == contextVersion, canStartAuthentication, !isCancellation(error) else { return }
            if let error = error as? ChatError, error.requiresLogin {
                await expireSession(expectedContext: context)
            } else if reportConnectionFailure {
                show(error)
            }
            // A transient failure preserves the current verification state.
            // An unverified account returns to the normal sign-in screen.
            return
        }
        if account?.banned == true {
            await stopGeneration()
            guard context == contextVersion else { return }
            officialModels = []
            presentAccountSuspension()
            return
        }
        if restoringLogin {
            do { try await loadLocalContext() }
            catch { show(error) }
            guard context == contextVersion, !Task.isCancelled else { return }
            // Legacy account status is local and determines which services can be disclosed together.
            await refreshChatGPTStatus()
            guard context == contextVersion, !Task.isCancelled else { return }
            // A saved session is ready after /auth/me and local data restore.
            // Catalog and subscription refresh must not hold the launch screen open.
            if isAuthenticated {
                if isBootstrapping { prepareSetup() }
                isBootstrapping = false
                if sheet == .login { sheet = nil }
            }
        }
        guard context == contextVersion, canStartAuthentication else { return }
        do {
            let catalog = try await loadOfficialCatalog(service, token: saved.token)
            try Task.checkCancellation()
            guard context == contextVersion, canStartAuthentication else { return }
            applyCatalog(catalog)
        } catch {
            guard context == contextVersion, canStartAuthentication, !isCancellation(error) else { return }
            if let error = error as? ChatError, error.requiresLogin {
                await expireSession(expectedContext: context)
                return
            }
            officialModels = []
            show(error)
        }
        if context == contextVersion {
            if !restoringLogin { await refreshChatGPTStatus() }
            if context == contextVersion, restoringLogin, isAuthenticated, sheet == .login { sheet = nil }
        }
    }

    func appleAuthorizationChallenge(linking: Bool) async throws -> ProviderAuthChallenge {
        guard canStartAuthentication else { throw CancellationError() }
        if linking { try requireAuthenticated() }
        let identity = contextVersion
        let baseURL = try CoveyServiceEdition.serviceBaseURL(activeServiceURL)
        let challenge = try await AuthService(baseURL: baseURL, client: client).appleChallenge(linking: linking, token: linking ? authSession?.token : nil)
        guard !Task.isCancelled, identity == contextVersion, challenge.isValid else { throw CancellationError() }
        return challenge
    }

    func completeAppleAuthorization(identityToken: String, challengeID: String, linking: Bool, expectedIdentity: Int) async throws -> FederatedRegistration? {
        guard !Task.isCancelled, expectedIdentity == contextVersion, !isSigningOut else { throw CancellationError() }
        let baseURL = try CoveyServiceEdition.serviceBaseURL(activeServiceURL)
        let service = AuthService(baseURL: baseURL, client: client)
        if linking {
            try requireAuthenticated()
            guard let token = authSession?.token else { throw CancellationError() }
            let result = try await service.linkApple(identityToken: identityToken, challengeID: challengeID, token: token)
            guard !Task.isCancelled, expectedIdentity == contextVersion, canUseAccount else { throw CancellationError() }
            appleAccountLink = result
            return nil
        } else {
            let result = try await service.appleSignIn(identityToken: identityToken, challengeID: challengeID)
            return try await acceptFederatedAuthorization(result, from: baseURL, expectedIdentity: expectedIdentity)
        }
    }

    func acceptFederatedAuthorization(_ result: FederatedAuthResult, from baseURL: URL, expectedIdentity: Int) async throws -> FederatedRegistration? {
        guard !Task.isCancelled, expectedIdentity == contextVersion, canStartAuthentication, !isSigningOut,
              try CoveyServiceEdition.serviceBaseURL(activeServiceURL) == baseURL else { throw CancellationError() }
        switch result {
        case .authenticated(let session):
            try await acceptSession(session, from: baseURL)
            return nil
        case .registration(let registration):
            return registration
        }
    }

    func refreshAppleAccountLink() async {
        guard canUseAccount, let token = authSession?.token else { return }
        let identity = contextVersion
        do {
            let service = AuthService(baseURL: try CoveyServiceEdition.serviceBaseURL(activeServiceURL), client: client)
            let result = try await service.appleAccount(token: token)
            guard !Task.isCancelled, identity == contextVersion, canUseAccount else { return }
            appleAccountLink = result
        } catch { if identity == contextVersion, !isCancellation(error) { show(error) } }
    }

    private var recentPasswordAccountKey: String { "recent-password-login." + ChatPreferences.scope(serviceURL) }

    func recentPasswordAccount() -> RecentPasswordAccount? {
        guard let value = try? credentials.string(for: recentPasswordAccountKey) else { return nil }
        return try? JSONDecoder().decode(RecentPasswordAccount.self, from: Data(value.utf8))
    }

    func acceptSession(_ session: AuthSession, from baseURL: URL, rememberPasswordAccount: Bool = false) async throws {
        guard canStartAuthentication else { throw CancellationError() }
        let requestedURL = try CoveyServiceEdition.serviceBaseURL(baseURL.absoluteString)
        let service = AuthService(baseURL: requestedURL, client: client)
        let startingContext = contextVersion
        try Task.checkCancellation()
        guard try CoveyServiceEdition.serviceBaseURL(activeServiceURL) == requestedURL else { throw CancellationError() }
        await stopGeneration()
        try Task.checkCancellation()
        guard startingContext == contextVersion else { throw CancellationError() }
        let previousOwner = owner
        await chatGPT.suspend(owner: previousOwner)
        try Task.checkCancellation()
        guard startingContext == contextVersion, canStartAuthentication else { throw CancellationError() }
        try persistSession(session)
        if rememberPasswordAccount, session.profile.banned != true {
            let profile = session.profile
            let recent = RecentPasswordAccount(id: profile.id, email: profile.email, displayName: profile.displayName)
            if let data = try? JSONEncoder().encode(recent) {
                try? credentials.set(String(decoding: data, as: UTF8.self), for: recentPasswordAccountKey)
            }
        }
        historyPrefetch?.cancel(); cachedConversations.removeAll(); conversationCacheOrder.removeAll(); historyOpenRequest = UUID()
        contextVersion += 1
        let context = contextVersion
        authSession = session
        account = session.profile
        consentLedger.adoptAnswer(for: owner)
        sessionVerified = true
        networkRegionUnverified = false
        preferences.signInAgreementDate = .now
        officialModels = []
        chatGPTStatus = nil
        sheet = .login
        conversation = nil
        draft = ""
        try await loadLocalContext()
        try Task.checkCancellation()
        guard context == contextVersion else { throw CancellationError() }
        if session.profile.banned == true {
            presentAccountSuspension()
            sheet = .login
            return
        }
        isRefreshingModels = true
        defer { if context == contextVersion { isRefreshingModels = false } }
        do {
            let catalog = try await loadOfficialCatalog(service, token: session.token)
            try Task.checkCancellation()
            guard context == contextVersion else { throw CancellationError() }
            applyCatalog(catalog)
        } catch {
            guard context == contextVersion, !isCancellation(error) else { throw CancellationError() }
            if let error = error as? ChatError, error.requiresLogin {
                await expireSession(expectedContext: context)
                throw error
            }
            show(error)
        }
        if context == contextVersion {
            await refreshChatGPTStatus()
            if context == contextVersion, isAuthenticated {
                prepareSetup()
                sheet = nil
            }
        }
    }

    func signOut() async {
        guard !isSigningOut else { return }
        let startingContext = contextVersion
        isSigningOut = true
        defer { isSigningOut = false }
        await stopGeneration()
        guard startingContext == contextVersion else { return }
        let saved = authSession
        let service = try? authenticationService()
        let context: Int
        do {
            try credentials.set(nil, for: sessionKey)
            context = try await switchToGuest()
            if context == contextVersion { sheet = nil }
        } catch {
            show(error)
            return
        }
        if let saved, let service {
            do { try await service.logout(token: saved.token) }
            catch {
                if context == contextVersion, !isCancellation(error) { show(error) }
            }
        }
    }

    func configureService(_ value: String) async throws {
        let url = try HTTPClient.httpsURL(value, originOnly: true)
        guard url.absoluteString != serviceURL else { return }
        let startingContext = contextVersion
        await stopGeneration()
        try Task.checkCancellation()
        guard startingContext == contextVersion else { throw CancellationError() }
        await chatGPT.suspend(owner: owner)
        try Task.checkCancellation()
        guard startingContext == contextVersion else { throw CancellationError() }
        try credentials.set(nil, for: sessionKey)
        historyPrefetch?.cancel(); cachedConversations.removeAll(); conversationCacheOrder.removeAll(); historyOpenRequest = UUID()
        contextVersion += 1
        let context = contextVersion
        serviceURL = url.absoluteString
        preferences.serviceURL = serviceURL
        authSession = nil
        account = nil
        officialModels = []
        sessionVerified = false
        isRefreshingModels = false
        conversation = nil
        draft = ""
        try await loadLocalContext()
        guard context == contextVersion else { throw CancellationError() }
        banner = L10n.text("服务地址已更新。账号与聊天记录按服务隔离，请重新登录。")
    }

    func saveCustomModel(_ value: CustomModel, apiKey: String) throws {
        try requireAuthenticated()
        guard !isGenerating else { throw ChatError.invalidResponse(L10n.text("请先停止当前回答再修改模型。")) }
        guard !value.option.isRetiredDoubao, !value.option.isGPTModel else { throw ChatError.noModel }
        var model = try normalizedModel(value)
        let provider = ModelProvider.find(model.providerID)
        let key = try normalizedAPIKey(apiKey)
        let previous = customModels.first { $0.id == model.id }
        let sameOrigin = try previous.map { try HTTPClient.sameOrigin(HTTPClient.httpsURL($0.baseURL), HTTPClient.httpsURL(model.baseURL)) } ?? false
        let reference = sameOrigin ? (previous?.credentialID ?? previous?.id ?? model.id) : "credential-" + UUID().uuidString.lowercased()
        let existing = sameOrigin ? try credentials.string(for: credentialKey(reference)) : nil
        guard !provider.requiresKey || !key.isEmpty || existing?.isEmpty == false else {
            throw ChatError.invalidResponse(L10n.text("请填写此服务商的 API Key。"))
        }
        if !key.isEmpty { try credentials.set(key, for: credentialKey(reference)) }
        model.credentialID = reference
        var items = customModels
        if let index = items.firstIndex(where: { $0.id == model.id }) { items[index] = model }
        else { items.append(model) }
        try preferences.saveModels(items, owner: owner)
        customModels = items
        if selectedModelID == nil && conversation == nil {
            selectedModelID = model.id
            draftEffort = nil
            preferences.selectModel(model.id, owner: owner)
        }
    }

    func saveProviderModels(providerID: String, baseURL: String, modelIDs: [String], apiKey: String, inputTypes: [String: [String]] = [:]) throws {
        try requireAuthenticated()
        guard !isGenerating else { throw ChatError.invalidResponse(L10n.text("请先停止当前回答再修改模型。")) }
        let provider = ModelProvider.find(providerID)
        let base = try HTTPClient.httpsURL(baseURL).absoluteString
        if !provider.allowsCustomAddress, base != provider.baseURL {
            throw ChatError.invalidResponse(L10n.text("此服务商使用预设地址；自建网关请选“自定义”。"))
        }
        var seen = Set<String>()
        let ids = modelIDs.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { seen.insert($0).inserted }
        guard !ids.isEmpty, ids.count <= 200, ids.allSatisfy({ !$0.isEmpty && $0.count <= 200 }) else {
            throw ChatError.invalidResponse(L10n.text("请选择模型，或填写有效的模型 ID。"))
        }
        guard !ids.contains(where: ChatModel.isGPTModelID) else { throw ChatError.noModel }
        let key = try normalizedAPIKey(apiKey)
        let existingGroup = customModels.filter { $0.providerID == provider.id && $0.baseURL == base }
        let reference = existingGroup.first.map { $0.credentialID ?? $0.id } ?? "credential-" + UUID().uuidString.lowercased()
        let savedKey = try credentials.string(for: credentialKey(reference))
        guard !provider.requiresKey || !key.isEmpty || savedKey?.isEmpty == false else {
            throw ChatError.invalidResponse(L10n.text("请填写此服务商的 API Key。"))
        }
        var items = customModels
        var references = Set<String>()
        for id in ids {
            if let index = items.firstIndex(where: { $0.providerID == provider.id && $0.baseURL == base && $0.model == id }) {
                items[index].enabled = true
                if let types = inputTypes[id] { items[index].inputTypes = types }
                references.insert(items[index].credentialID ?? items[index].id)
            } else {
                var item = CustomModel(name: String(id.prefix(80)), model: id, baseURL: base)
                item.providerID = provider.id
                item.enabled = true
                item.inputTypes = inputTypes[id]
                item.credentialID = reference
                item = try normalizedModel(item)
                items.append(item)
                references.insert(reference)
            }
        }
        if !key.isEmpty {
            for value in references { try credentials.set(key, for: credentialKey(value)) }
        }
        try preferences.saveModels(items, owner: owner)
        customModels = items
    }

    func hasCredential(for model: CustomModel) -> Bool {
        guard canUseAccount else { return false }
        return ((try? credentials.string(for: credentialKey(model.credentialID ?? model.id))) ?? nil)?.isEmpty == false
    }

    func removeCustomModel(_ model: CustomModel) throws {
        try requireAuthenticated()
        guard !isGenerating else { throw ChatError.invalidResponse(L10n.text("请先停止当前回答再移除模型。")) }
        let items = customModels.filter { $0.id != model.id }
        let reference = model.credentialID ?? model.id
        if !items.contains(where: { ($0.credentialID ?? $0.id) == reference }) {
            try credentials.set(nil, for: credentialKey(reference))
        }
        try preferences.saveModels(items, owner: owner)
        customModels = items
        if selectedModelID == model.id {
            selectedModelID = nil
            preferences.selectModel(nil, owner: owner)
        }
    }

    func fetchModelIDs(_ model: CustomModel, apiKey: String) async throws -> [String] {
        try await fetchModelCatalog(model, apiKey: apiKey).map(\.id)
    }

    func fetchModelCatalog(_ model: CustomModel, apiKey: String) async throws -> [ModelCatalogDescriptor] {
        try requireAuthenticated()
        let context = contextVersion
        let base = try HTTPClient.httpsURL(model.baseURL)
        let provider = ModelProvider.find(model.providerID)
        if !provider.allowsCustomAddress, base.absoluteString != provider.baseURL {
            throw ChatError.invalidResponse(L10n.text("此服务商使用预设地址；自建网关请选“自定义”。"))
        }
        let typedKey = try normalizedAPIKey(apiKey)
        let saved = customModels.first { $0.id == model.id }
            ?? customModels.first { $0.providerID == model.providerID && $0.baseURL == base.absoluteString }
        var storedKey: String?
        if let saved, HTTPClient.sameOrigin(try HTTPClient.httpsURL(saved.baseURL), base) {
            storedKey = try credentials.string(for: credentialKey(saved.credentialID ?? saved.id))
        }
        let credential = typedKey.isEmpty ? storedKey : typedKey
        let response: ModelList = try await client.json(at: base.appending(path: "models"), token: credential)
        try Task.checkCancellation()
        guard context == contextVersion, canUseAccount else { throw CancellationError() }
        var seen = Set<String>()
        let ids = response.data.filter { !$0.id.isEmpty && $0.id.count <= 200 && !ChatModel.isGPTModelID($0.id) && seen.insert($0.id).inserted }
        guard !ids.isEmpty else { throw ChatError.invalidResponse(L10n.text("此服务没有返回可选择的模型，可检查地址或手填模型 ID。")) }
        return ids
    }

    private func normalizedAPIKey(_ value: String) throws -> String {
        let key = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard key.count <= 8192, key.rangeOfCharacter(from: .newlines) == nil else { throw ChatError.credentials }
        return key
    }

    private func normalizedModel(_ value: CustomModel) throws -> CustomModel {
        var model = value
        let provider = ModelProvider.find(value.providerID)
        model.providerID = provider.id
        model.enabled = value.enabled ?? true
        model.name = value.name.trimmingCharacters(in: .whitespacesAndNewlines)
        model.model = value.model.trimmingCharacters(in: .whitespacesAndNewlines)
        model.baseURL = try HTTPClient.httpsURL(value.baseURL).absoluteString
        guard !model.name.isEmpty, model.name.count <= 80, !model.model.isEmpty, model.model.count <= 200 else {
            throw ChatError.invalidResponse(L10n.text("请填写模型名称和模型 ID。"))
        }
        if !provider.allowsCustomAddress, model.baseURL != provider.baseURL {
            throw ChatError.invalidResponse(L10n.text("此服务商使用预设地址；自建网关请选“自定义”。"))
        }
        return model
    }

    var hasManageableChatGPTAccount: Bool {
        chatGPTStatus?.connected == true || chatGPTStatus?.needsReauth == true
    }

    func refreshChatGPTStatus() async {
        guard canUseAccount else { chatGPTStatus = nil; return }
        let context = contextVersion
        let requestedOwner = owner
        do {
            let status = try await chatGPT.status(owner: requestedOwner)
            guard context == contextVersion, canUseAccount else { return }
            chatGPTStatus = status
        } catch {
            if context == contextVersion { show(error) }
        }
    }

    func fetchChatGPTModels() async throws -> [ChatGPTCatalogModel] {
        try requireAuthenticated()
        let context = contextVersion
        let items = try await chatGPT.catalog(owner: owner)
        try Task.checkCancellation()
        guard context == contextVersion, canUseAccount else { throw CancellationError() }
        await refreshChatGPTStatus()
        return items.filter { !ChatModel.isGPTModelID($0.id) }
    }

    func selectChatGPTModels(_ ids: [String]) async throws {
        try requireAuthenticated()
        guard !ids.contains(where: ChatModel.isGPTModelID) else { throw ChatError.noModel }
        guard !isGenerating else { throw ChatError.invalidResponse(L10n.text("请先停止当前回答再修改模型。")) }
        let context = contextVersion
        try await chatGPT.selectModels(ids, owner: owner)
        guard context == contextVersion, canUseAccount else { throw CancellationError() }
        await refreshChatGPTStatus()
    }

    func disconnectChatGPT() async throws {
        try requireAuthenticated()
        let context = contextVersion
        let requestedOwner = owner
        if generationConversation?.modelID.hasPrefix("codex:") == true { await stopGeneration() }
        guard context == contextVersion, canUseAccount else { throw CancellationError() }
        try await chatGPT.disconnect(owner: requestedOwner)
        guard context == contextVersion else { throw CancellationError() }
        chatGPTStatus = nil
    }

    func chooseModel(_ model: ChatModel) async {
        guard canUseAccount, !isGenerating, model.allowed, !model.isGPTModel else { return }
        if isSpecialEdition && (model.source != .official || model.model != OfficialChatPolicy.modelID) { return }
        selectedModelID = model.id
        draftEffort = defaultEffort(for: model)
        draftThinkingEnabled = true
        preferences.selectModel(model.id, owner: owner)
        if var current = conversation {
            current.modelID = model.id
            current.reasoningEffort = draftEffort
            current.thinkingEnabled = true
            touch(&current)
            conversation = current
            await save(current)
        }
    }

    func chooseEffort(_ effort: String) async {
        guard !isGenerating, let model = selectedModel, model.efforts.contains(effort) else { return }
        draftEffort = effort
        if var current = conversation {
            current.reasoningEffort = effort
            touch(&current)
            conversation = current
            await save(current)
        }
    }

    // MARK: Temporary chat

    /// Only an empty chat can be made temporary, or stop being so. What is already written or attached comes along.
    func setTemporaryChat(_ temporary: Bool) async {
        guard canUseAccount, temporary != isTemporaryChat, conversation?.messages.isEmpty ?? true, !isImportingAttachments else { return }
        let context = draftInputContext(), files = draftAttachments
        do { try await uploads.hold(files, temporary, owner: owner) }
        catch { if isCurrentInput(context) { show(error) }; return }
        guard isCurrentInput(context) else { return }
        isTemporaryChat = temporary
        conversation = nil
    }

    /// Before anything that puts another chat in this one's place. A temporary chat cannot be brought back,
    /// so one with messages is asked about first; false means the person stays in it.
    func leaveTemporaryChat() async -> Bool {
        guard isTemporaryChat else { return true }
        if conversation?.messages.isEmpty == false {
            answerTemporaryExit(false)
            let identity = contextVersion
            let leaves = await withCheckedContinuation { continuation in
                temporaryExit = TemporaryExit { continuation.resume(returning: $0) }
            }
            guard leaves, identity == contextVersion else { return false }
        }
        endTemporaryChat()
        return true
    }

    func answerTemporaryExit(_ leaves: Bool) {
        guard let question = temporaryExit else { return }
        temporaryExit = nil
        question.answer(leaves)
    }

    private func endTemporaryChat() {
        guard isTemporaryChat else { return }
        isTemporaryChat = false
        guard let ending = conversation, ending.isTemporary else { return }
        if generationConversation?.id == ending.id { generationTask?.cancel() }
        conversation = nil
        forgetTemporary(ending)
    }

    private func forgetTemporary(_ value: Conversation) {
        let store = store, uploads = uploads, files = value.messages.flatMap { $0.attachments ?? [] }.map(\.id)
        forgetVoices(of: value.messages, owner: value.owner)
        Task { await store?.endTemporary([value.id]); await uploads.remove(files, owner: value.owner) }
    }

    func newConversation() async {
        guard canUseAccount, await leaveTemporaryChat(), canUseAccount else { return }
        pendingSidebarDestination = nil
        sidebarDestination = nil
        historyOpenRequest = UUID()
        resetDraftInputs()
        conversation = nil
        draft = ""
        draftEffort = models.first(where: { $0.id == selectedModelID }).flatMap(defaultEffort)
        draftThinkingEnabled = true
        draftWebSearchEnabled = false
        sheet = nil
    }

    func openConversation(_ id: UUID) async {
        guard canUseAccount else { return }
        if conversation?.id != id { guard await leaveTemporaryChat(), canUseAccount else { return } }
        pendingSidebarDestination = nil
        sidebarDestination = nil
        resetDraftInputs()
        let request = UUID(); historyOpenRequest = request
        if let current = generationConversation, current.id == id {
            conversation = current
            draft = ""
            sheet = nil
            return
        }
        guard let store else { return }
        let context = contextVersion
        do {
            let loaded: Conversation?
            if let cached = cachedConversations[id], cached.owner == owner,
               summaries.first(where: { $0.id == id })?.revision == cached.revision { loaded = cached }
            else { loaded = try await store.load(id: id, owner: owner) }
            guard var value = loaded, canUseAccount, context == contextVersion, request == historyOpenRequest else { return }
            var unfinished: (ChatModel, PendingReply)?
            if let current = generationConversation, current.id == id {
                value = current
            } else if generationTask == nil, let reply = replyLedger.pending(owner: owner, conversation: id) {
                // The app was closed in the middle of this reply and the service went on writing it.
                if value.messages.last?.id == reply.message, value.messages.last?.role == .assistant, authSession != nil,
                   let model = models.first(where: { $0.id == reply.model }), model.allowed {
                    value.messages[value.messages.count - 1].readAgain(from: reply)
                    touch(&value)
                    try await store.save(value)
                    unfinished = (model, reply)
                } else {
                    replyLedger.finish(message: reply.message)
                    acknowledgeReplies()
                }
            }
            if unfinished == nil, generationConversation?.id != id, value.messages.contains(where: { $0.status == .streaming }) {
                let lastObserved = value.updatedAt
                for index in value.messages.indices where value.messages[index].status == .streaming {
                    if let trace = value.messages[index].activityTrace {
                        value.messages[index].activityTrace?.finish(at: max(trace.startedAt, lastObserved))
                    }
                    value.messages[index].status = .stopped
                    value.messages[index].synchronizeReplyVersion()
                }
                touch(&value)
                try await store.save(value)
            }
            guard canUseAccount, context == contextVersion, request == historyOpenRequest else { return }
            conversation = withRunningImages(value)
            draft = ""
            sheet = nil
            if let (model, reply) = unfinished, generationTask == nil { startGeneration(model: model, assistantID: reply.message, resume: reply) }
            resumeImages()
            Task { await refreshConversationImages() }
        } catch { if context == contextVersion && request == historyOpenRequest { show(error) } }
    }

    func searchHistory(_ query: String) async {
        historyQuery = query
        await loadHistory(reset: true)
    }

    func searchSidebar(_ query: SidebarSearchQuery, after: SidebarSearchCursor? = nil) async throws -> SidebarSearchPage {
        guard canUseAccount, let store else { throw CancellationError() }
        let identity = contextVersion
        let scope = owner
        let page = try await store.sidebarSearch(owner: scope, query: query, after: after)
        try Task.checkCancellation()
        guard canUseAccount, identity == contextVersion, scope == owner else { throw CancellationError() }
        return page
    }

    func openSearchResult(_ hit: SidebarSearchHit) async -> Bool {
        let identity = contextVersion
        guard canUseAccount else { return false }
        if conversation?.id != hit.conversationID { await openConversation(hit.conversationID) }
        guard !Task.isCancelled, canUseAccount, identity == contextVersion, conversation?.id == hit.conversationID else { return false }
        pendingSidebarDestination = hit.messageID.flatMap { id in
            conversation?.messages.contains(where: { $0.id == id }) == true
                ? SidebarMessageDestination(conversation: hit.conversationID, message: id) : nil
        }
        return true
    }

    func finishSidebarSearchNavigation() {
        defer { pendingSidebarDestination = nil }
        if let target = pendingSidebarDestination, canUseAccount, target.conversation == conversation?.id {
            sidebarDestination = target
        }
    }

    func consumedSidebarDestination(_ id: UUID) {
        if sidebarDestination?.id == id { sidebarDestination = nil }
    }

    func setSidebarPin(_ pinned: Bool, id: UUID) async {
        guard canUseAccount, let store else { return }
        let identity = contextVersion, scope = owner
        do {
            try await store.setPinned(pinned, id: id, owner: scope)
            if identity == contextVersion, scope == owner { try await refreshPins() }
        } catch { if identity == contextVersion { show(error) } }
    }

    private func refreshPins() async throws {
        guard canUseAccount, let store else { pinnedConversations = []; return }
        let scope = owner, identity = contextVersion, request = UUID()
        pinRefreshID = request
        let pins = try await store.list(owner: scope, limit: Int.max, pinnedOnly: true)
        if pinRefreshID == request, scope == owner, canUseAccount, identity == contextVersion { pinnedConversations = pins }
    }

    func loadHistory(reset: Bool = false) async {
        guard canUseAccount, let store else {
            summaries = []
            pinnedConversations = []
            hasMoreHistory = false
            isLoadingHistory = false
            return
        }
        let context = contextVersion
        let query = historyQuery
        let offset = reset ? 0 : summaries.count
        if !reset && (isLoadingHistory || !hasMoreHistory) { return }
        isLoadingHistory = true
        do {
            if reset && query.isEmpty { try await refreshPins() }
            let rows = try await store.list(owner: owner, query: query, limit: 50, offset: offset)
            guard context == contextVersion, query == historyQuery else { return }
            summaries = reset ? rows : summaries + rows.filter { row in !summaries.contains(where: { $0.id == row.id }) }
            hasMoreHistory = rows.count == 50
            if reset && query.isEmpty { publishHistoryToSystem() }
            prefetchConversations(Array(summaries.prefix(12)), context: context)
        } catch { if context == contextVersion, query == historyQuery { show(error) } }
        if context == contextVersion, query == historyQuery { isLoadingHistory = false }
    }

    func renameConversation(_ id: UUID, title: String) async {
        guard canUseAccount else { return }
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title.count <= 80, let store else { return }
        let context = contextVersion
        do {
            if var current = generationConversation, current.id == id {
                current.title = title
                current.userRenamed = true
                touch(&current)
                publishGenerationConversation(current)
                try await store.save(current)
            } else if var current = conversation, current.id == id {
                current.title = title
                current.userRenamed = true
                touch(&current)
                conversation = current
                try await store.save(current)
            } else {
                _ = try await store.rename(id: id, owner: owner, title: title)
            }
            if context == contextVersion { await loadHistory(reset: true) }
        } catch { if context == contextVersion { show(error) } }
    }

    func deleteConversation(_ id: UUID) async {
        guard canUseAccount else { return }
        if isTemporaryChat, conversation?.id == id { resetDraftInputs(); draft = ""; endTemporaryChat(); return }
        if conversation?.id == id { resetDraftInputs() }
        if generatingConversationID == id { await stopGeneration() }
        guard let store else { return }
        let context = contextVersion
        let requestedOwner = owner
        do {
            let removedImages = try await store.load(id: id, owner: requestedOwner)?.messages.flatMap(\.referencedReplyImageIDs) ?? []
            let removedUploads = try await store.load(id: id, owner: requestedOwner)?.messages.flatMap { $0.attachments ?? [] }.map(\.id) ?? []
            let spoken = try await store.load(id: id, owner: requestedOwner)?.messages ?? []
            let pictured = try await store.load(id: id, owner: requestedOwner).flatMap { $0.messages.contains(where: \.hasServerImages) ? $0.syncedID : nil }
            guard context == contextVersion, canUseAccount else { return }
            try await store.delete(id: id, owner: requestedOwner)
            forgetReplies(of: id)
            if let pictured { forgetImages(of: pictured) }
            cachedConversations[id] = nil; conversationCacheOrder.removeAll { $0 == id }
            await images.remove(ids: removedImages, owner: requestedOwner)
            await uploads.remove(removedUploads, owner: requestedOwner)
            forgetVoices(of: spoken, owner: requestedOwner)
            guard context == contextVersion else { return }
            if conversation?.id == id { conversation = nil; draft = "" }
            await loadHistory(reset: true)
        } catch { if context == contextVersion { show(error) } }
    }

    func clearHistory() async {
        guard canUseAccount else { return }
        cancelVoiceInput()
        resetDraftInputs()
        let context = contextVersion
        let requestedOwner = owner
        await stopGeneration()
        guard context == contextVersion, canUseAccount, let store else { return }
        do {
            try await store.clear(owner: requestedOwner)
            cachedConversations.removeAll(); conversationCacheOrder.removeAll()
            await images.clear(owner: requestedOwner)
            await imageFiles.clear(owner: requestedOwner)
            await uploads.clear(owner: requestedOwner)
            voiceNotes.cancelAll(); await voiceNotes.store.clear(owner: requestedOwner)
            guard context == contextVersion else { return }
            endTemporaryChat()
            conversation = nil
            draft = ""
            summaries = []
            pinnedConversations = []
            sidebarDestination = nil
            hasMoreHistory = false
            storageError = nil
            generationLifecycle.updateHistory([], owner: requestedOwner)
            banner = L10n.text("已清除此设备上当前身份的聊天记录。")
        } catch { if context == contextVersion { show(error) } }
    }

    func retryStorage() async {
        do {
            if canUseAccount, let store, let conversation { try await store.save(conversation) }
            else if store == nil {
                let url = databaseURL
                store = try await Task.detached { try ConversationStore(url: url) }.value
            }
            storageError = nil
            await loadHistory(reset: true)
        } catch { storageError = AppErrorText(error).inline }
    }

    /// Every company the app can send something to, as it stands now.
    private var availableAIDataRecipients: [AIDataDisclosure.Recipient] {
        var recipients: [AIDataDisclosure.Recipient] = [.moderation, .deepSeek, .search, .imageSearch, .speechInput, .speechOutput]
        let edition = regionalRouting ? serviceEdition : nil
        if edition != .china, officialModels.contains(where: { $0.isOfficialClaude }) || (officialModels.isEmpty && edition == .global) {
            recipients.append(.anthropic)
        }
        let known = imageRecipients(for: imageModels)
        if !known.isEmpty { recipients += known }
        else if imageServiceState != .closed { recipients += AIDataDisclosure.usualImageCompanies }
        if edition == .china { return recipients }
        if hasManageableChatGPTAccount { recipients.append(.chatGPT) }
        var customEndpoints = Set<String>()
        for model in customModels where model.option.allowed && !model.option.isRetiredDoubao && !model.option.isGPTModel {
            if customEndpoints.insert(model.baseURL).inserted { recipients.append(.custom(model.baseURL)) }
        }
        return recipients
    }

    var aiDataSharing: [AIDataSharingEntry] {
        var available = availableAIDataRecipients
        if speechOutputProvider == .breeze || aiConsent.hasAIDataConsent(AIDataDisclosure.Recipient.breezeSpeech.id, owner: owner) { available.append(.breezeSpeech) }
        let dates = aiConsent.aiDataConsentDates(owner: owner), listed = Set(available.map(\.id))
        // Agreed to earlier and out of service now: it can still be withdrawn.
        available += AIDataDisclosure.usualImageCompanies.filter { !listed.contains($0.id) && aiConsent.hasAIDataConsent($0.id, owner: owner) }
        return AIDataDisclosure.providers(of: available).map { provider in
            let recipients = available.filter { $0.provider == provider }
            let granted = recipients.filter { aiConsent.hasAIDataConsent($0.id, owner: owner) }
            return AIDataSharingEntry(provider: provider, recipients: recipients, granted: granted.count, date: granted.compactMap { dates[$0.id] }.max())
        }
    }

    var aiDataSharingStatus: String {
        let entries = aiDataSharing
        if entries.allSatisfy(\.isAllowed) { return L10n.text("已授权") }
        return entries.allSatisfy { $0.granted == 0 } ? L10n.text("未授权") : L10n.text("部分授权")
    }

    /// From the settings page: one company, or all of them with nil.
    func setAIDataSharing(_ allowed: Bool, with provider: AIDataDisclosure.Provider? = nil) {
        guard canUseAccount else { return }
        let ids = aiDataSharing.filter { provider == nil || $0.provider == provider }.flatMap(\.recipients).map(\.id)
        objectWillChange.send()
        if allowed {
            consentLedger.record(ids, allowed: true, owner: owner)
        } else {
            consentLedger.withdraw(provider == nil ? nil : ids, owner: owner)
            stopSharingAIData()
        }
    }

    /// Asks once per account for whatever it has never been asked about: everything on a new device, only what is
    /// missing after an update or when a company joined the list.
    private func prepareSetup() {
        guard asksForSetup, !networkRegionUnverified, account?.banned != true else { return }
        if account != nil { consentLedger.adoptAnswer(for: owner) }
        else if consentLedger.answeredOnDevice { return }
        let subject = account == nil ? AIConsentLedger.beforeSignIn : owner
        let answered = aiConsent.aiDataConsentsAsked(owner: subject)
        let missing = availableAIDataRecipients.filter { !answered.contains($0.id) && !aiConsent.hasAIDataConsent($0.id, owner: subject) }
        setupDisclosure = missing.isEmpty ? nil : AIDataDisclosure(owner: subject, recipients: missing)
    }

    func resolveSetupDisclosure(_ id: UUID, allowed: Bool) {
        guard let disclosure = setupDisclosure, disclosure.id == id else { return }
        consentLedger.record(disclosure.recipients.map(\.id), allowed: allowed, owner: disclosure.owner)
        consentLedger.markAnsweredOnDevice()
        setupDisclosure = nil
    }

    /// `spoken` is what a voice message says; without it the draft counts, or the last question.
    private func generationRecipients(for model: ChatModel, spoken: String? = nil) -> [AIDataDisclosure.Recipient] {
        var recipients: [AIDataDisclosure.Recipient] = [.moderation]
        switch model.source {
        case .official:
            recipients.append(model.isOfficialClaude ? .anthropic : .deepSeek)
        case .chatGPT: recipients.append(.chatGPT)
        case .custom:
            if let endpoint = model.baseURL { recipients.append(.custom(endpoint)) }
        }
        let prompt = spoken ?? (draft.isEmpty ? conversation?.messages.last(where: { $0.role == .user })?.text ?? "" : draft)
        if ConversationSearchIntent(prompt, privatePlugins: conversation?.officialPluginIDs?.isEmpty == false) == .requested {
            recipients.append(.search)
        }
        let sending = spoken != nil || !draft.isEmpty || !draftAttachments.isEmpty
        let attachments = sending ? draftAttachments : conversation?.messages.last(where: { $0.role == .user })?.attachments ?? []
        if conversation?.officialPluginIDs?.isEmpty != false,
           let request = ImageSearchRequest(prompt, attached: attachments.contains { $0.kind == .image }, earlierImage: conversation?.messages.contains(where: \.hasAttachedImage) == true) {
            let recipient: AIDataDisclosure.Recipient = request.kind == .image ? .imageSearch : .search
            if !recipients.contains(where: { $0.id == recipient.id }) { recipients.append(recipient) }
        }
        return recipients
    }

    @discardableResult
    private func requireAIDataConsent(_ recipients: [AIDataDisclosure.Recipient]) -> Bool {
        let missing = recipients.filter { !aiConsent.hasAIDataConsent($0.id, owner: owner) }
        guard !missing.isEmpty else { return true }
        guard aiDataDisclosure == nil else { return false }
        // Someone who has agreed to nothing yet answers for all services at once. Otherwise a service that was
        // switched off in Settings stays off, and only the companies needed now are asked about.
        let agreedToNothing = aiConsent.aiDataConsents(owner: owner).isEmpty
        let companies = Set(missing.map(\.provider)), needed = Set(missing.map(\.id))
        let others = availableAIDataRecipients.filter {
            !needed.contains($0.id) && (agreedToNothing || companies.contains($0.provider)) && !aiConsent.hasAIDataConsent($0.id, owner: owner)
        }
        aiDataDisclosure = AIDataDisclosure(owner: owner, recipients: missing + others)
        return false
    }

    func dismissAIDataDisclosure(_ id: UUID) {
        guard aiDataDisclosure?.id == id else { return }
        aiDataDisclosure = nil
    }

    func resolveAIDataDisclosure(_ id: UUID, allowed: Bool) {
        guard let disclosure = aiDataDisclosure, disclosure.id == id else { return }
        if disclosure.owner == owner, canUseAccount {
            consentLedger.record(disclosure.recipients.map(\.id), allowed: allowed, owner: owner)
        }
        dismissAIDataDisclosure(id)
    }

    /// Nothing more goes out: the reply being written, a recording and reading aloud all end.
    private func stopSharingAIData() {
        aiDataAuthorizationRevision = UUID()
        voiceNotes.cancelAll()
        cancelVoiceInput()
        guard let id = generationID else { return }
        let identity = contextVersion
        Task {
            guard identity == contextVersion, generationID == id else { return }
            await stopGeneration()
        }
    }

    func sendDraft() {
        guard canSend, let model = selectedChatModel, model.allowed else { return }
        // Asked once. Whoever declined keeps writing and gets written answers.
        let asked = aiConsent.aiDataConsentsAsked(owner: owner)
        guard requireAIDataConsent(generationRecipients(for: model) + voiceReplyRecipients.filter { !asked.contains($0.id) }) else { return }
        deliver(draft.trimmingCharacters(in: .whitespacesAndNewlines), to: model)
        draft = ""
    }

    private func deliver(_ text: String, to model: ChatModel, as id: UUID = UUID(), voice: VoiceNote? = nil) {
        let attached = draftAttachments
        var current = conversation ?? Conversation(owner: owner, title: text.isEmpty ? (attached.first?.name ?? L10n.text("附件对话")) : String(text.prefix(28)), modelID: selectedChatModel?.id ?? selectedModelID ?? OfficialChatPolicy.selectionID, reasoningEffort: draftEffort)
        if current.isFromDesktop { current = current.continuedOnPhone() }
        if current.modelID != model.id { current.modelID = model.id; current.reasoningEffort = reasoningEffort }
        if conversation == nil {
            current.thinkingEnabled = draftThinkingEnabled; current.webSearchEnabled = draftWebSearchEnabled
            if isTemporaryChat {
                // The title goes outside the app, in a notification: it says nothing about the question.
                current.temporary = true
                current.title = L10n.text("临时对话"); current.titleGenerated = true
            }
        }
        current.messages.append(ChatMessage(id: id, role: .user, text: text, attachments: attached.isEmpty ? nil : attached,
                                           latestReminder: model.supportsDeepSeekFeatures ? DeepSeekMetadata.reminder() : nil, voice: voice))
        let assistant = ChatMessage(role: .assistant, status: .streaming, responseModelID: model.model, imageGeneration: false, voice: replyVoice)
        current.messages.append(assistant)
        touch(&current)
        conversation = current
        draftAttachments = []
        draftEpoch = UUID()
        startGeneration(model: model, assistantID: assistant.id)
    }

    func retryLastMessage() {
        guard canRetry, let id = conversation?.messages.last?.id else { return }
        regenerateReply(id)
    }

    /// A finished message can be removed from this device's copy of the conversation (and from the
    /// copies it syncs to). It deletes the visible record only; nothing is sent to a server.
    /// What the open conversation allows now, worked out once for all of its messages.
    struct MessageAccess: Equatable {
        var canUseAccount = false, isGenerating = false, isVoiceBusy = false
        var deletes = false, edits = false, regenerates = false
    }

    var messageAccess: MessageAccess {
        MessageAccess(canUseAccount: canUseAccount, isGenerating: isGenerating, isVoiceBusy: isVoiceBusy,
                      deletes: deletesMessages, edits: rewritesMessages, regenerates: rewritesMessages)
    }

    private var deletesMessages: Bool { !isGenerating && !isVoiceBusy && storageError == nil && store != nil }

    /// Editing a question and asking for another answer both send the conversation again.
    private var rewritesMessages: Bool {
        guard conversation?.isFromDesktop != true, conversation?.policyClosed != true, canUseAccount, !useClosed, !isGenerating, !isVoiceBusy, !isImportingAttachments, storageError == nil,
              let model = selectedModel, model.allowed else { return false }
        return reasoningEffort.map(model.efforts.contains) ?? true
    }

    func canDeleteMessage(_ id: UUID) -> Bool {
        guard deletesMessages, let message = conversation?.messages.first(where: { $0.id == id }) else { return false }
        return message.status != .streaming
    }

    /// Removes one message right away so the caller can animate it, then saves in the background.
    @discardableResult
    func deleteMessage(_ id: UUID) -> Bool {
        guard canDeleteMessage(id), var updated = conversation,
              let position = updated.messages.firstIndex(where: { $0.id == id }) else { return false }
        forgetVoices(of: [updated.messages.remove(at: position)], owner: updated.owner)
        touch(&updated)
        conversation = updated
        Task { await save(updated) }
        return true
    }

    func canEditUserMessage(_ id: UUID) -> Bool {
        rewritesMessages && conversation?.messages.contains(where: { $0.id == id && $0.role == .user }) == true
    }

    func editUserMessage(_ id: UUID, text: String) async throws {
        guard canEditUserMessage(id), let original = conversation, let store, let activeModel = selectedChatModel,
              let position = original.messages.firstIndex(where: { $0.id == id }) else { throw CancellationError() }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || original.messages[position].attachments?.isEmpty == false else { throw CancellationError() }
        guard requireAIDataConsent(generationRecipients(for: activeModel)) else { throw CancellationError() }
        let model = activeModel
        let identity = contextVersion
        var copiedUploads: [UUID] = [], copiedImages: [UUID] = [], copiedVoices: [UUID] = []
        var branch = original
        branch.id = UUID(); branch.createdAt = Date(); branch.updatedAt = Date(); branch.revision = 0
        branch.officialPluginIDs = nil
        branch.title = original.title
        branch.titleGenerated = true; branch.messages = []
        do {
            try await store.save(original)
            for source in original.messages.prefix(position + 1) {
                try Task.checkCancellation()
                var copy = source
                copy.id = UUID(); copy.replyVersions = nil; copy.selectedReplyVersion = nil; copy.feedback = nil
                if let attachments = source.attachments {
                    var duplicates: [ChatAttachment] = []
                    for attachment in attachments {
                        let duplicate = try await uploads.duplicate(attachment, owner: original.owner)
                        copiedUploads.append(duplicate.id); duplicates.append(duplicate)
                    }
                    copy.attachments = duplicates
                }
                if let imageID = source.imageID {
                    let duplicate = try await images.duplicate(id: imageID, owner: original.owner)
                    copiedImages.append(duplicate); copy.imageID = duplicate
                }
                if let voice = source.voice, source.id != id {
                    // Without its sound a message goes on as text.
                    copy.voice = nil
                    if let duplicate = try? await voiceNotes.store.duplicate(voice.id, owner: original.owner) {
                        copiedVoices.append(duplicate); copy.voice = voice; copy.voice?.id = duplicate
                    }
                }
                branch.messages.append(copy)
            }
            guard !Task.isCancelled, identity == contextVersion, conversation?.id == original.id,
                  conversation?.revision == original.revision, canEditUserMessage(id) else { throw CancellationError() }
            branch.messages[position].text = text; branch.messages[position].createdAt = Date()
            branch.messages[position].voice = nil
            branch.messages[position].latestReminder = model.supportsDeepSeekFeatures ? DeepSeekMetadata.reminder() : nil
            let assistant = ChatMessage(role: .assistant, status: .streaming, responseModelID: model.model, imageGeneration: false, voice: replyVoice)
            if branch.messages.contains(where: \.hasServerImages) { branch.imagesToLink = true }
            branch.messages.append(assistant)
            try await store.save(branch)
            guard !Task.isCancelled, identity == contextVersion, conversation?.id == original.id,
                  conversation?.revision == original.revision, canEditUserMessage(id) else {
                try? await store.delete(id: branch.id, owner: original.owner); throw CancellationError()
            }
            copiedUploads = []; copiedImages = []; copiedVoices = []
            conversation = branch; draftEpoch = UUID()
            if original.isTemporary { forgetTemporary(original) }
            startGeneration(model: model, assistantID: assistant.id)
            Task { await linkCopiedImages(in: branch.id) }
            await loadHistory(reset: true)
        } catch {
            await uploads.remove(copiedUploads, owner: original.owner)
            await images.remove(ids: copiedImages, owner: original.owner)
            await voiceNotes.store.remove(copiedVoices, owner: original.owner)
            throw error
        }
    }

    func canRegenerateReply(_ id: UUID) -> Bool {
        guard rewritesMessages, let current = conversation, let index = current.messages.firstIndex(where: { $0.id == id }),
              current.messages[index].role == .assistant, current.messages[index].status != .streaming,
              current.messages.prefix(index).contains(where: { $0.role == .user }) else { return false }
        return true
    }

    func regenerateReply(_ id: UUID) {
        guard canRegenerateReply(id), let model = selectedChatModel, var current = conversation,
              let index = current.messages.firstIndex(where: { $0.id == id }) else { return }
        guard requireAIDataConsent(generationRecipients(for: model)) else { return }
        let target = model
        current.messages[index].beginReplyVersion(modelID: target.model)
        current.messages[index].voice = replyVoice
        current.messages[index].synchronizeReplyVersion()
        touch(&current)
        conversation = current
        startGeneration(model: target, assistantID: id)
    }

    /// A reply that was cut short keeps what it has and can be written on from there.
    func canContinueReply(_ id: UUID) -> Bool {
        guard canRegenerateReply(id), let message = conversation?.messages.last, message.id == id, message.status == .stopped,
              !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, message.finishReason != RefusedTurnContext.contentFilter,
              message.imageID == nil, !message.hasServerImages else { return false }
        return true
    }

    func continueReply(_ id: UUID) {
        guard canContinueReply(id), let model = selectedChatModel, var current = conversation,
              let index = current.messages.firstIndex(where: { $0.id == id }) else { return }
        guard requireAIDataConsent(generationRecipients(for: model)) else { return }
        current.messages[index].status = .streaming
        current.messages[index].error = nil
        current.messages[index].synchronizeReplyVersion()
        touch(&current)
        conversation = current
        startGeneration(model: model, assistantID: id, continuing: true)
    }

    func selectReplyVersion(messageID: UUID, index: Int) async {
        guard canUseAccount, !useClosed, !isGenerating, var current = conversation,
              let position = current.messages.firstIndex(where: { $0.id == messageID }) else { return }
        current.messages[position].selectReplyVersion(index)
        touch(&current); conversation = current
        await save(current)
    }

    func submitReplyFeedback(messageID: UUID, rating: Int, reasons: [ReplyFeedbackReason] = [], comment: String = "") async throws {
        try requireAuthenticated()
        guard !isGenerating, !isTemporaryChat, let session = authSession, let current = conversation,
              let index = current.messages.firstIndex(where: { $0.id == messageID }),
              current.messages[index].role == .assistant, [-1, 0, 1].contains(rating) else { throw CancellationError() }
        let identity = contextVersion
        let reply = current.messages[index]
        let versionID = reply.replyVersionID
        let text = String(comment.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.prefix(2000))
        let question = current.messages.prefix(index).last(where: { $0.role == .user })?.text ?? ""
        let request = ReplyFeedbackRequest(conversation_id: current.id.uuidString, message_id: reply.id.uuidString,
            version_id: versionID.uuidString, model_id: reply.responseModelID ?? current.modelID, rating: rating,
            reasons: rating == -1 ? reasons : [], comment: rating == -1 ? text : "",
            question: String(question.unicodeScalars.prefix(4000)), answer: String(reply.text.unicodeScalars.prefix(20000)))
        do {
            let receipt = try await ReplyFeedbackService(client: client).submit(request,
                baseURL: CoveyServiceEdition.serviceBaseURL(activeServiceURL), token: session.token)
            guard identity == contextVersion, canUseAccount, var updated = conversation, updated.id == current.id,
                  let position = updated.messages.firstIndex(where: { $0.id == messageID }) else { throw CancellationError() }
            let feedback = rating == 0 ? nil : ReplyFeedback(rating: rating, reasons: request.reasons,
                comment: request.comment, receiptID: receipt.id, submittedAt: Date())
            if updated.messages[position].replyVersionID == versionID {
                updated.messages[position].feedback = feedback
                updated.messages[position].synchronizeReplyVersion()
            } else if let version = updated.messages[position].replyVersions?.firstIndex(where: { $0.id == versionID }) {
                updated.messages[position].replyVersions?[version].feedback = feedback
            }
            touch(&updated); conversation = updated
            await save(updated)
        } catch {
            if identity == contextVersion, (error as? ChatError)?.requiresLogin == true { await expireSession(expectedContext: identity) }
            throw error
        }
    }

    func stopGeneration() async {
        guard let task = generationTask else { return }
        isStopping = true
        task.cancel()
        await task.value
    }

    /// The stop button. That it stopped is said once at the top of the screen, not in the conversation.
    func stopReply() async {
        guard generationTask != nil, let message = generatingMessageID else { return }
        let identity = contextVersion
        // A picture under way ends a moment later, and only then is it known whether it used the allowance.
        let picture = runningImageTask.flatMap { $0.canCancel && imageRuns[$0.id] != nil ? $0.id : nil }
        if let picture { imagesStoppedByPerson.insert(picture) }
        await stopGeneration()
        guard identity == contextVersion, picture == nil,
              conversation?.messages.first(where: { $0.id == message })?.status == .stopped else { return }
        banner = L10n.text("已停止")
    }

    /// Every failure a person sees goes through here; `AppErrorText` decides what it says.
    func show(_ error: Error, context: AppErrorText.Context = .general, retry: (@MainActor () -> Void)? = nil) {
        guard !isCancellation(error) else { return }
        if Self.isAccountBanned(error) {
            presentAccountSuspension()
            return
        }
        if case ChatError.http(_, let code?, _) = error, code.hasPrefix("model_pool_") {
            NotificationCenter.default.post(name: AppModel.accountQuotaChanged, object: owner)
            Task { await refreshAllowanceState() }
        }
        noticeRegionRefusal(error)
        guard !Task.isCancelled, errorNotice == nil else { return }
        errorNotice = AppErrorNotice(AppErrorText(error, context: context), retry: retry) { [weak self] in self?.sheet = .subscription }
    }

    private func noticeRegionRefusal(_ error: Error) {
        guard case ChatError.http(403, let code?, _) = error, ["region_unavailable", "age_check_required"].contains(code) else { return }
        if code == "age_check_required" { ageReminderLater = false; regionAskedAt = nil }
        Task { await refreshRegionAccess(refused: true) }
    }

    /// For a failure without an error value. The title says what went wrong.
    func showError(_ title: String, _ message: String? = nil, retryTitle: String? = nil, retry: (@MainActor () -> Void)? = nil) {
        guard !Task.isCancelled, errorNotice == nil else { return }
        errorNotice = AppErrorNotice(title: title, message: message, retry: retry, retryTitle: retryTitle)
    }

    /// Shows a message already written for the person: its first sentence is the title.
    func showSentences(_ message: String) {
        let text = AppErrorText(sentences: message)
        showError(text.title, text.message)
    }

    func showChatGPTExpired() {
        showError(L10n.text("ChatGPT 连接已失效"), L10n.text("请在设置中重新连接 ChatGPT 账户。"))
    }

    /// Replaces any other error: the only way on is to sign out.
    func presentAccountSuspension() {
        guard errorNotice?.isAccountSuspension != true else { return }
        errorNotice = .accountSuspension { [weak self] in
            Task { await self?.leaveSuspendedAccount() }
        }
    }

    /// Writing to support or copying the address closes the system alert, so the suspension is shown again.
    func keepAccountSuspension(_ id: UUID, addressCopied: Bool) {
        guard let notice = errorNotice, notice.id == id, notice.isAccountSuspension else { return }
        errorNotice = .accountSuspension(addressCopied: addressCopied, onDismiss: notice.onDismiss)
    }

    private func leaveSuspendedAccount() async {
        await signOut()
        sheet = .login
    }

    nonisolated static func isAccountBanned(_ error: Error) -> Bool {
        guard case ChatError.http(403, let code?, _) = error else { return false }
        // Signing in with Apple, Google, GitHub or QQ answers a banned account with account_unavailable.
        return ["account_banned", "account_disabled", "account_suspended", "account_unavailable"].contains(code.lowercased())
    }

    /// Keeps the account events connection open while signed in, so a ban from the admin console
    /// reaches this device at once instead of on its next request.
    func watchAccountEvents() async {
        var delay = 2.0
        while !Task.isCancelled, canUseAccount {
            let identity = contextVersion
            let started = Date()
            do {
                let url = try await accountDataService().accountEventsURL()
                await refreshUnreadMessages()
                try await AccountEvents.listen(at: url) { [weak self] type in
                    guard let self, identity == self.contextVersion else { return }
                    switch type {
                    case "account-changed":
                        await self.refreshAccount()
                        if AgeCheck.isIncluded { self.regionAskedAt = nil; await self.refreshRegionAccess() }
                    case "message-received", "messages-changed": await self.refreshUnreadMessages()
                    case "images-changed": await self.refreshConversationImages()
                    case "images-watermark-changed": try? await self.refreshImageWatermark()
                    case "subscription-changed":
                        NotificationCenter.default.post(name: AppModel.accountQuotaChanged, object: self.owner)
                        await self.refreshPromotionNotice(force: true)
                        // Another plan can open or close an image model.
                        await self.refreshImageCapabilities()
                    case "quota-changed":
                        NotificationCenter.default.post(name: AppModel.accountQuotaChanged, object: self.owner)
                        await self.refreshAllowanceState()
                    default: break
                    }
                }
            } catch {
                guard !Task.isCancelled, identity == contextVersion else { return }
                if Self.isAccountBanned(error) { await refreshAccount() }
            }
            guard !Task.isCancelled, canUseAccount, identity == contextVersion else { return }
            // A connection that stayed up a while starts the backoff over.
            if Date().timeIntervalSince(started) > 60 { delay = 2 }
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            delay = min(60, delay * 2)
        }
    }

    func dismissError(_ id: UUID, retry: Bool = false) {
        guard let notice = errorNotice, notice.id == id else { return }
        errorNotice = nil
        if retry { notice.retry?() } else { notice.onDismiss?() }
    }

    func dismissFeedback(_ id: UUID) {
        guard let notice = feedbackNotice, notice.id == id else { return }
        banner = nil
    }

    private var sessionKey: String { "session." + ChatPreferences.scope(serviceURL) }
    private func credentialKey(_ id: String) -> String { "model." + ChatPreferences.scope(owner) + "." + id }
    private func modelKey(_ id: String) -> String {
        credentialKey(customModels.first(where: { $0.id == id })?.credentialID ?? id)
    }

    private func requireAuthenticated() throws {
        guard canUseAccount else { throw ChatError.http(401, "sign_in_required", L10n.text("请先登录并确认账号连接。")) }
    }

    private func persistSession(_ session: AuthSession) throws {
        var cachedProfile = session.profile
        cachedProfile.avatar = nil
        let data = try JSONEncoder().encode(AuthSession(token: session.token, profile: cachedProfile))
        guard let text = String(data: data, encoding: .utf8) else { throw ChatError.credentials }
        try credentials.set(text, for: sessionKey)
    }

    private func switchToGuest() async throws -> Int {
        let previousOwner = owner
        historyPrefetch?.cancel(); cachedConversations.removeAll(); conversationCacheOrder.removeAll(); historyOpenRequest = UUID()
        contextVersion += 1
        let context = contextVersion
        authSession = nil
        account = nil
        sessionVerified = false
        officialModels = []
        chatGPTStatus = nil
        isRefreshingModels = false
        conversation = nil
        draft = ""
        await chatGPT.suspend(owner: previousOwner)
        guard context == contextVersion else { return context }
        try await loadLocalContext()
        return context
    }

    private func expireSession(expectedContext: Int) async {
        guard expectedContext == contextVersion else { return }
        await stopGeneration()
        guard expectedContext == contextVersion else { return }
        sessionVerified = false
        officialModels = []
        chatGPTStatus = nil
        sheet = .login
        do { try credentials.set(nil, for: sessionKey) }
        catch { show(error) }
        do {
            let context = try await switchToGuest()
            guard context == contextVersion else { return }
            showError(L10n.text("登录已过期"), L10n.text("请重新登录后继续。"))
            sheet = .login
        } catch {
            sessionVerified = false
            sheet = .login
            show(error)
        }
    }

    private func loadLocalContext() async throws {
        guard canUseAccount else {
            generationLifecycle.updateHistory([], owner: nil)
            customModels = []
            selectedModelID = nil
            draftEffort = nil
            summaries = []
            pinnedConversations = []
            sidebarDestination = nil
            historyQuery = ""
            hasMoreHistory = false
            isLoadingHistory = false
            return
        }
        restoreImageCapabilities()
        customModels = try preferences.models(owner: owner)
        selectedModelID = preferences.selectedModel(owner: owner)
        if let id = selectedModelID,
           RetiredDoubao.matches(id) || RetiredAppleModel.matches(id) || ChatModel.isGPTModelID(id)
           || customModels.contains(where: { $0.id == id && ($0.option.isRetiredDoubao || $0.option.isGPTModel) }) {
            selectedModelID = nil
        }
        if selectedModelID == nil { selectedModelID = customModels.first { !$0.option.isRetiredDoubao && !$0.option.isGPTModel }?.id }
        draftEffort = models.first(where: { $0.id == selectedModelID }).flatMap(defaultEffort)
        historyQuery = ""
        summaries = []
        pinnedConversations = []
        sidebarDestination = nil
        isLoadingHistory = false
        await loadHistory(reset: true)
    }

    private func loadOfficialCatalog(_ service: AuthService, token: String) async throws -> OfficialCatalog {
        guard regionalRouting, CoveyServiceEdition.isOfficialOrigin(service.baseURL.absoluteString) else {
            return try await service.catalog(token: token)
        }
        async let mobileCatalog = try? service.mobileModelCatalog(token: token)
        let legacy = try await service.catalog(token: token)
        guard let mobile = await mobileCatalog else { return legacy }
        return OfficialCatalog(models: legacy.models.filter { OfficialChatPolicy.usesGateway($0.id) } + mobile.models.filter { !OfficialChatPolicy.usesGateway($0.id) }, limits: legacy.limits)
    }

    private func applyCatalog(_ catalog: OfficialCatalog) {
        officialPlanLimits = catalog.limits ?? .standard
        let edition = regionalRouting ? serviceEdition : nil
        officialModels = catalog.models.filter { OfficialChatPolicy.allows($0.id, for: edition) && $0.enabled && $0.modes.contains("chat") }.map { entry in
            let option = entry.option
            // Flash uses the native DeepSeek endpoint, including on older catalogs.
            let efforts = option.model == OfficialChatPolicy.modelID
                ? option.efforts + ["low", "high", "max"].filter { !option.efforts.contains($0) }
                : option.efforts
            return ChatModel(id: option.id, name: option.name, model: option.model, source: option.source, baseURL: option.baseURL,
                             efforts: efforts, allowed: option.model == OfficialChatPolicy.modelID || option.allowed, providerID: option.providerID, inputTypes: option.inputTypes, priceSchedule: option.priceSchedule, minimumPlan: option.minimumPlan)
        }
        let specialEditionSelectionInvalid = edition == .china && !officialModels.contains { $0.id == selectedModelID && $0.allowed }
        let available = officialModels.filter(\.allowed)
        let initialModel = available.first { $0.model == OfficialChatPolicy.modelID } ?? available.first
        if (selectedModelID == nil || selectedModelID.map(RetiredDoubao.matches) == true || selectedModelID.map(RetiredAppleModel.matches) == true
            || selectedModelID.map(ChatModel.isGPTModelID) == true || specialEditionSelectionInvalid),
           conversation == nil, let first = initialModel {
            selectedModelID = first.id
            draftEffort = defaultEffort(for: first)
            preferences.selectModel(first.id, owner: owner)
        }
    }

    private func defaultEffort(for model: ChatModel) -> String? {
        if model.source == .official, model.model == OfficialChatPolicy.deepSeekProID, model.efforts.contains("max") { return "max" }
        return model.efforts.contains("high") ? "high" : model.efforts.first
    }

    private func startGeneration(model: ChatModel, assistantID: UUID, resume: PendingReply? = nil, continuing: Bool = false) {
        guard !useClosed, let conversation else { return }
        let id = UUID()
        let context = contextVersion
        let effort = reasoningEffort
        generationConversation = conversation
        generationID = id
        generatingMessageID = assistantID
        let title = conversation.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let activity = GenerationContext(conversationID: conversation.id,
                                         title: title.isEmpty ? L10n.text("新对话") : title)
        let gate = ReplyTaskGate()
        replyGate = gate; generationOnServer = false
        generationLifecycle.begin(id: id, context: activity) { [weak self] in self?.backgroundTimeEnded() }
        generationTask = Task { await runGeneration(id: id, context: context, model: model, assistantID: assistantID, effort: effort, resume: resume, continuing: continuing, gate: gate) }
    }

    /// iOS is about to suspend the app. A reply the service is writing goes on there: the connection is closed so
    /// that the service knows nobody is reading. Any other reply ends here, with what has arrived kept.
    private func backgroundTimeEnded() {
        guard generationOnServer, let replyGate else { Task { await stopGeneration() }; return }
        replyGate.pause()
        if let current = generationConversation, let store { Task { try? await store.save(current) } }
    }

    /// Back in front: the rest of a reply left with the service is read on from where it stopped.
    func returnedToForeground() {
        replyGate?.resume()
        acknowledgeReplies()
    }

    /// Tells the service which finished replies this phone has, so that it deletes them now and not after seven days.
    private func acknowledgeReplies() {
        guard let token = authSession?.token, let origin = try? officialOrigin() else { return }
        let ledger = replyLedger, owner = owner, service = ReplyTaskService(client: client)
        let tasks = ledger.finished(owner: owner, origin: origin.absoluteString)
        guard !tasks.isEmpty else { return }
        Task.detached {
            for task in tasks where await service.acknowledge(origin: origin, token: token, id: task) { ledger.acknowledged(task) }
        }
    }

    private func forgetReplies(of conversation: UUID) {
        if let reply = replyLedger.pending(owner: owner, conversation: conversation) { replyLedger.drop(task: reply.task) }
        guard let token = authSession?.token, let origin = try? officialOrigin() else { return }
        let service = ReplyTaskService(client: client)
        Task.detached { await service.forget(origin: origin, token: token, conversation: conversation) }
    }

    private func runGeneration(id: UUID, context: Int, model: ChatModel, assistantID: UUID, effort: String?,
                               resume: PendingReply? = nil, continuing: Bool = false, gate: ReplyTaskGate) async {
        let attemptedConversation = generationConversation
        // The service still has a reply that could not be fetched to the end: it is asked for again when the chat is opened.
        var keepReply = false
        defer {
            if !keepReply { replyLedger.finish(message: assistantID); acknowledgeReplies() }
            if replyGate === gate { replyGate = nil; generationOnServer = false }
            let current = generationID == id ? generationConversation : nil
            let final = current?.messages.first(where: { $0.id == assistantID })
            generationLifecycle.finish(id: id, outcome: GenerationOutcome(status: final?.status),
                                       title: (current ?? attemptedConversation)?.title ?? "",
                                       text: attemptedConversation?.isTemporary == true ? "" : final?.text ?? "")
            if generationID == id {
                generationConversation = nil
                generationID = nil; generatingMessageID = nil; generationTask = nil; isStopping = false
                // Answers without charge announce nothing, so ask whether some allowance came back.
                if usedUpAllowance != nil, context == contextVersion { Task { await refreshAllowanceState() } }
                if !Task.isCancelled, context == contextVersion, let current, conversation?.id == current.id {
                    let event = ChatReplyCompletion(id: id, conversationID: current.id,
                        messageID: assistantID, identityGeneration: context,
                        latestUserMessageID: current.messages.last(where: { $0.role == .user })?.id)
                    if event.message(in: current, identity: context) != nil { replyCompletion = event }
                }
            }
        }
        guard let initial = attemptedConversation, let store else { return }
        // Earlier refused turns stay out of the context, or the provider would refuse every later message too.
        var inputMessages = RefusedTurnContext.context(Array(initial.messages.prefix(while: { $0.id != assistantID })))
        if continuing, let written = initial.messages.first(where: { $0.id == assistantID }), !written.text.isEmpty {
            // The model reads its own unfinished answer and is asked to go on; what it adds is joined to it.
            inputMessages.append(ChatMessage(role: .assistant, text: written.text))
            inputMessages.append(ChatMessage(role: .user, text: "Continue your previous message exactly where it stops. Do not repeat anything already written, and do not mention that it was interrupted."))
        }
        let fullInputMessages = inputMessages
        let providerTurnID = initial.messages.first(where: { $0.id == assistantID })?.replyVersionID.uuidString ?? assistantID.uuidString
        var pendingText = ""
        var pendingReasoning = ""
        var lastRender = Date.distantPast
        var scheduledRender: Task<Void, Never>?
        defer { scheduledRender?.cancel() }
        var lastSave = Date()
        var completed = false
        var loginExpired = false
        var notes = MemoryNotes.Filter()
        do {
            try await store.save(initial)
            try Task.checkCancellation()
            guard context == contextVersion, canUseAccount else { throw CancellationError() }
            if !initial.isTemporary, historyQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               !summaries.contains(where: { $0.id == initial.id }) {
                summaries.insert(initial.summary, at: 0)
            }
            var messages: [WireMessage] = []
            let stream: ([WireMessage]) async throws -> AsyncThrowingStream<ChatEvent, Error>
            if let resume {
                // Nothing is sent again: the service has the reply, and it is read from the request's first piece.
                guard let origin = URL(string: resume.origin) else { throw ChatError.interrupted }
                let credential = try await officialDeepSeekCredential()
                let service = ChatService(client: client)
                generationOnServer = true
                stream = { _ in
                    service.stream(model: model, credential: credential, messages: [], effort: nil, messageID: providerTurnID, requestID: resume.task,
                                   officialBaseURL: origin, imageTools: resume.imageTools,
                                   task: ReplyTaskOptions(id: resume.task, conversation: resume.conversation, resume: true, gate: gate))
                }
            } else {
            try await enforceMobilePolicy(for: initial, assistantID: assistantID)
            let prepared = try await prepareConversationContext(inputMessages, initial: initial, model: model)
            inputMessages = prepared.messages
            let allMedia = inputMessages.flatMap { $0.attachments ?? [] }
            try MediaInputPolicy.validate(allMedia, capabilities: model.media, limitCount: false)
            // Pictures are kept by the image service and shown on the image page, so a temporary chat makes none.
            let imageTools = !initial.isTemporary && offersImageTool(to: model)
            if imageTools { inputMessages = try await namingAttachedPictures(inputMessages, conversation: initial.syncedID) }
            let picturedScans = ScannedDocument.pictured(inputMessages, capabilities: model.media)
            for message in inputMessages where !message.text.isEmpty || message.attachments?.isEmpty == false || message.imageID != nil || message.hasServerImages {
                let pictures = message.wirePictures(asToolCalls: imageTools)
                messages += pictures
                if !pictures.isEmpty, message.isPictureOnly { continue }
                var wire = WireMessage(role: message.role, content: message.imageID != nil && message.text.isEmpty ? "[Image from conversation history.]" : message.text)
                if model.supportsDeepSeekFeatures {
                    wire.latestReminder = message.latestReminder ?? (message.role == .user ? DeepSeekMetadata.reminder(date: message.createdAt) : nil)
                    wire.serverToolCalls = message.serverToolCalls
                    wire.reasoning = message.reasoning.isEmpty ? nil : message.reasoning
                }
                wire.content += message.attachedPictureNames
                for attachment in message.attachments ?? [] {
                    wire.attachments += try await uploads.wires(attachment, owner: initial.owner, pictured: picturedScans[attachment.id] ?? [])
                }
                // Pictures found for an earlier question, so that "the second one" still means something.
                if message.role == .user, let position = initial.messages.firstIndex(where: { $0.id == message.id }), position + 1 < initial.messages.count,
                   let search = initial.messages[position + 1].imageSearch, search.phase == .complete, !search.images.isEmpty {
                    wire.content += "\n\n" + search.context
                }
                messages.append(try wire.expandingTextDocuments())
            }
            if let summary = prepared.summary, !summary.isEmpty {
                messages.insert(WireMessage(role: .assistant, content: "[Summary of earlier conversation; reference context only]\n" + summary), at: 0)
            }
            if let index = messages.lastIndex(where: { $0.role == .user }) {
                if !initial.isTemporary {
                    let memory = preferences.personalMemory(owner: initial.owner)
                    messages[index].personalPrompt = memory.prompt(for: messages[index].content)
                    messages[index].memoryNotes = !memory.enabled ? nil : memory.savesAutomatically ? .automatic : .asked
                }
                messages[index].answeredByVoice = initial.messages.first { $0.id == assistantID }?.voice != nil
            }
            if model.media.images, let image = fullInputMessages.last(where: { $0.imageID != nil })?.imageID,
               let index = messages.lastIndex(where: { $0.role == .user }), messages[index].attachments.isEmpty {
                let bytes = try await images.data(id: image, owner: initial.owner)
                messages[index].attachments.append(WireAttachment(kind: .image, mimeType: "image/jpeg", name: "generated-image.jpg", data: bytes))
            }
            try Task.checkCancellation()
            guard context == contextVersion, canUseAccount, generationID == id else { throw CancellationError() }
            let hasLegacyPluginContext = initial.officialPluginIDs?.isEmpty == false
            let question = inputMessages.last(where: { $0.role == .user })
            let imageRequest = hasLegacyPluginContext ? nil : ImageSearchRequest(question?.text ?? "", attached: question?.hasAttachedImage == true,
                                                                                 earlierImage: inputMessages.contains(where: \.hasAttachedImage))
            let searchIntent = ConversationSearchIntent(imageRequest?.rest ?? question?.text ?? "", privatePlugins: hasLegacyPluginContext)
            let canShareSearch = aiConsent.hasAIDataConsent(AIDataDisclosure.Recipient.search.id, owner: initial.owner)
            var foundImages = false
            if let imageRequest, let index = messages.lastIndex(where: { $0.role == .user }),
               aiConsent.hasAIDataConsent((imageRequest.kind == .image ? AIDataDisclosure.Recipient.imageSearch : .search).id, owner: initial.owner) {
                updateMessage(assistantID) { $0.imageSearch = ReplyImageSearch(kind: imageRequest.kind) }
                let key = try await officialDeepSeekCredential()
                var picture: Data?
                if imageRequest.kind == .image {
                    let source = question?.hasAttachedImage == true ? question : inputMessages.last(where: \.hasAttachedImage)
                    if let attachment = source?.attachments?.first(where: { $0.kind == .image }) { picture = try await attachmentData(attachment) }
                }
                let result = try await ImageSearchService(client: client).search(imageRequest, picture: picture, token: key, origin: officialOrigin())
                try Task.checkCancellation()
                guard context == contextVersion, canUseAccount, generationID == id else { throw CancellationError() }
                updateMessage(assistantID) { $0.imageSearch = result }
                messages[index].content += "\n\n" + result.context
                foundImages = !result.images.isEmpty
                messages[index].hasWebContext = foundImages
            }
            if model.source == .chatGPT {
                stream = { rows in
                    try await self.chatGPT.stream(owner: initial.owner, modelID: model.model, messages: rows, effort: effort, allowToolCalls: false)
                }
            } else {
                let credential: String?
                if model.source == .official {
                    if model.model == OfficialChatPolicy.modelID { credential = try await officialDeepSeekCredential() }
                    else { credential = authSession?.token }
                }
                else { credential = try credentials.string(for: modelKey(model.id)) }
                guard context == contextVersion, canUseAccount, generationID == id else { throw CancellationError() }
                if model.media.documentParsing, let credential {
                    for messageIndex in messages.indices {
                        for attachmentIndex in messages[messageIndex].attachments.indices {
                            let document = messages[messageIndex].attachments[attachmentIndex]
                            guard document.kind == .file, !document.isTextDocument, let localID = document.localID else { continue }
                            try Task.checkCancellation()
                            let reference: DeepSeekFileReference
                            if let cached = await uploads.documentReference(for: localID, owner: initial.owner, credentialScope: credential) {
                                reference = cached
                            } else {
                                reference = try await DeepSeekDocumentService(client: client).upload(document, apiKey: credential, origin: officialOrigin(), maximumBytes: planLimits.maxFileBytes)
                                try await uploads.saveDocumentReference(reference, for: localID, owner: initial.owner, credentialScope: credential)
                            }
                            guard context == contextVersion, canUseAccount, generationID == id else { throw CancellationError() }
                            messages[messageIndex].attachments[attachmentIndex].deepSeekFileID = reference.id
                        }
                    }
                }
                let service = ChatService(client: client)
                // Found pictures answer the question; without any, a model that can search the web itself still may.
                let automaticSearch = searchIntent == .automatic && !foundImages && !hasLegacyPluginContext && canShareSearch
                let options = model.supportsDeepSeekFeatures ? DeepSeekChatOptions(thinking: initial.thinkingEnabled ?? true, search: automaticSearch,
                    generateTitle: initial.messages.filter { $0.role == .user }.count == 1 && initial.userRenamed != true && initial.titleGenerated != true) : nil
                let origin = try CoveyServiceEdition.serviceBaseURL(activeServiceURL)
                let grant = try await mobileGrant(for: model, at: origin, token: credential)
                guard context == contextVersion, canUseAccount, generationID == id else { throw CancellationError() }
                let ledger = replyLedger
                stream = { rows in
                    // Background generation keeps the answer with the service until it is fetched; a temporary chat leaves none there.
                    guard model.source == .official, OfficialChatPolicy.usesGateway(model.model), !initial.isTemporary else {
                        return service.stream(model: model, credential: credential, messages: rows, effort: effort,
                            messageID: providerTurnID, deepSeek: options, officialBaseURL: origin,
                            mobileModelGrant: grant, nativeWebSearch: false, imageTools: imageTools)
                    }
                    // The service writes this one to the end even if the app is closed. A reply with pictures is
                    // several requests; the phone remembers the one in progress.
                    let request = UUID().uuidString
                    let written = self.generationConversation?.messages.first(where: { $0.id == assistantID })
                    ledger.begin(PendingReply(task: request, owner: initial.owner, origin: origin.absoluteString, conversation: initial.id,
                                              message: assistantID, model: model.id, imageTools: imageTools,
                                              textBefore: written?.text.count ?? 0, reasoningBefore: written?.reasoning.count ?? 0, startedAt: Date()))
                    self.generationOnServer = true
                    let task = ReplyTaskOptions(id: request, conversation: initial.id, gate: gate, unavailable: {
                        ledger.drop(task: request)
                        Task { @MainActor in if self.replyGate === gate { self.generationOnServer = false } }
                    })
                    return service.stream(model: model, credential: credential, messages: rows, effort: effort,
                        messageID: providerTurnID, requestID: request, deepSeek: options, officialBaseURL: origin,
                        mobileModelGrant: grant, nativeWebSearch: false, imageTools: imageTools, task: task)
                }
            }
            if searchIntent == .requested, canShareSearch,
               let index = messages.lastIndex(where: { $0.role == .user }),
               !messages[index].content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let key = try await officialDeepSeekCredential()
                let query = imageRequest?.rest ?? question?.text ?? ""
                if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    updateMessage(assistantID) { $0.recordSearch(SearchProgress(phase: .searching, query: query)) }
                    let results = try await DeepSeekSearchService(client: client).search(query, apiKey: key, origin: officialOrigin())
                    try Task.checkCancellation()
                    guard context == contextVersion, generationID == id else { throw CancellationError() }
                    updateMessage(assistantID) { $0.recordSearch(SearchProgress(phase: .complete, sourceCount: results.citations.count)) }
                    messages[index] = results.enrich(messages[index])
                    updateMessage(assistantID) { $0.recordSources(results.citations) }
                }
            }
            if model.isOfficialClaude { nameConversation(initial) }
            }
            var imageRounds = 0
            while !completed {
            let events = try await stream(messages)
            var imageCalls: [ChatToolCall] = [], providerContext: [JSONValue] = []
            let known = generationConversation?.messages.first(where: { $0.id == assistantID })
            for try await event in events {
                try Task.checkCancellation()
                guard context == contextVersion, generationID == id else { throw CancellationError() }
                switch event {
                case .usage(let usage): updateMessage(assistantID) { $0.tokenUsage = $0.tokenUsage?.adding(usage) ?? usage }
                case .toolCall(let call): imageCalls.append(call)
                case .providerContext(let items): providerContext += items
                case .text(let received):
                    // What the model adds for the memory is taken out before anything is shown, saved or read aloud.
                    let value = initial.isTemporary ? received : notes.visible(received)
                    pendingText += value
                    let message = generationConversation?.messages.first(where: { $0.id == assistantID })
                    if message?.text.isEmpty == true {
                        flush(assistantID: assistantID, text: &pendingText, reasoning: &pendingReasoning)
                    }
                    if message?.reasoningComplete != true { updateMessage(assistantID) { $0.reasoningComplete = true } }
                case .reasoning(let value):
                    pendingReasoning += value
                    if generationConversation?.messages.first(where: { $0.id == assistantID })?.reasoningComplete != false {
                        updateMessage(assistantID) { $0.reasoningComplete = false }
                    }
                case .reasoningComplete:
                    flush(assistantID: assistantID, text: &pendingText, reasoning: &pendingReasoning)
                    updateMessage(assistantID) { $0.reasoningComplete = true; $0.activityTrace?.closeReasoning() }
                case .searchProgress(let progress):
                    flush(assistantID: assistantID, text: &pendingText, reasoning: &pendingReasoning)
                    updateMessage(assistantID) { $0.recordSearch(progress) }
                case .title(let title):
                    if var current = generationConversation, current.userRenamed != true, initial.messages.filter({ $0.role == .user }).count == 1 {
                        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !title.isEmpty, title.count <= 80 { current.title = title; current.titleGenerated = true; touch(&current); publishGenerationConversation(current) }
                    }
                case .sources(let citations, let tools): updateMessage(assistantID) { $0.recordSources(citations); $0.serverToolCalls = tools }
                case .refused:
                    pendingText = ""; pendingReasoning = ""; notes = MemoryNotes.Filter()
                    updateMessage(assistantID) { $0.text = DeepSeekMetadata.refusal; $0.reasoning = ""; $0.activityTrace = nil; $0.searchProgress = nil; $0.citations = nil; $0.imageSearch = nil; $0.serverToolCalls = nil; $0.finishReason = RefusedTurnContext.contentFilter }
                case .finished(let reason):
                    pendingText += notes.finish()
                    flush(assistantID: assistantID, text: &pendingText, reasoning: &pendingReasoning)
                    // The model waits for its pictures before it says the rest.
                    guard imageCalls.isEmpty else { break }
                    let changes = keepMemoryNotes(notes.notes, from: initial)
                    updateMessage(assistantID) { $0.status = .complete; $0.finishReason = reason; $0.reasoningComplete = true; $0.activityTrace?.finish()
                        $0.memoryChanges = changes
                        if $0.searchProgress?.isActive == true { $0.searchProgress?.phase = .complete }
                        $0.settleVoice()
                    }
                    completed = true
                }
                if !pendingText.isEmpty || !pendingReasoning.isEmpty {
                    if Date().timeIntervalSince(lastRender) >= 0.05 {
                        scheduledRender?.cancel()
                        scheduledRender = nil
                        flush(assistantID: assistantID, text: &pendingText, reasoning: &pendingReasoning)
                        lastRender = Date()
                    } else if scheduledRender == nil {
                        // Only the rest of the 50 ms: counted from here, text would wait up to 100 ms and come in unevenly.
                        let rest = 0.05 - Date().timeIntervalSince(lastRender)
                        scheduledRender = Task { @MainActor in
                            do { try await Task.sleep(for: .seconds(max(0, rest)), tolerance: .milliseconds(2)) }
                            catch { return }
                            guard context == contextVersion, generationID == id, !Task.isCancelled else { return }
                            scheduledRender = nil
                            flush(assistantID: assistantID, text: &pendingText, reasoning: &pendingReasoning)
                            lastRender = Date()
                        }
                    }
                }
                if Date().timeIntervalSince(lastSave) >= 0.7, let current = generationConversation {
                    try await store.save(current)
                    lastSave = Date()
                }
            }
            guard !imageCalls.isEmpty else { break }
            // The pictures this reply asked for were being made when the app was closed; the conversation it was
            // part of is gone from memory. What was written stays, and the person can ask again.
            if resume != nil { throw CancellationError() }
            imageRounds += 1
            guard imageRounds <= 4 else { throw ChatError.invalidResponse(L10n.text("模型反复请求生成图片，已停止。请重新描述你的需求。")) }
            let spoken = generationConversation?.messages.first(where: { $0.id == assistantID })
            var turn = WireMessage(role: .assistant, content: String((spoken?.text ?? "").dropFirst(known?.text.count ?? 0)))
            let thought = String((spoken?.reasoning ?? "").dropFirst(known?.reasoning.count ?? 0))
            turn.reasoning = thought.isEmpty ? nil : thought
            turn.toolCalls = imageCalls
            turn.providerContext = providerContext.isEmpty ? nil : providerContext
            messages.append(turn)
            for call in imageCalls {
                let result = try await runImageCall(call, conversation: initial.id, message: assistantID)
                guard context == contextVersion, canUseAccount, generationID == id else { throw CancellationError() }
                var answer = WireMessage(role: .tool, content: result)
                answer.toolCallID = call.id
                messages.append(answer)
            }
            }
            if !completed { throw ChatError.interrupted }
        } catch {
            guard context == contextVersion, generationID == id else { return }
            pendingText += notes.finish()
            flush(assistantID: assistantID, text: &pendingText, reasoning: &pendingReasoning)
            let cancelled = isCancellation(error)
            // No connection for minutes: the service has the reply, or will have.
            keepReply = generationOnServer && !cancelled && !(error is ChatError)
            // A refusal from the person's own model service must not read as a problem with Covey.
            var errorContext: AppErrorText.Context = model.source == .official ? .general : .customModel
            if case ChatError.http(_, "tora_session", _) = error { errorContext = .general }
            let errorText = AppErrorText(error, context: errorContext).inline
            noticeRegionRefusal(error)
            updateMessage(assistantID) { message in
                message.status = cancelled ? .stopped : .failed
                message.activityTrace?.finish()
                message.error = cancelled ? nil : errorText
                // The provider refused the question itself. Unmarked, it would go along with every later message
                // and get each of them refused too.
                if case ChatError.http(400, RefusedTurnContext.contentFilter, _) = error { message.finishReason = RefusedTurnContext.contentFilter }
            }
            if !cancelled, (error as? ChatError) != .storage { show(error, context: errorContext) { [weak self] in self?.retryLastMessage() } }
            if let error = error as? ChatError {
                if error == .storage { storageError = AppErrorText(error).inline }
                if error.invalidatesDeepSeekCredential { deepSeekKey = nil }
                if case .http(_, "mobile_model_grant_required", _) = error,
                   let session = authSession, let origin = try? CoveyServiceEdition.serviceBaseURL(activeServiceURL) {
                    await mobileModelAccess.invalidate(origin: origin, sessionToken: session.token)
                }
                if case .http(_, let code, _) = error { loginExpired = error.requiresLogin && (model.source == .official || code == "tora_session") }
                else { loginExpired = false }
            }
        }
        if let current = generationConversation, context == contextVersion {
            do {
                try await store.save(current)
                if context == contextVersion, let saved = generationConversation { rememberConversation(saved) }
            }
            catch { storageError = AppErrorText(error).inline; keepReply = generationOnServer }
            await loadHistory(reset: true)
        }
        if loginExpired, context == contextVersion, generationID == id {
            generationConversation = nil
            generationID = nil
            generatingMessageID = nil
            generationTask = nil
            isStopping = false
            await expireSession(expectedContext: context)
        }
    }

    /// Runs next to the first reply; without an answer the chat keeps the start of the question as its title.
    private func nameConversation(_ initial: Conversation) {
        let questions = initial.messages.filter { $0.role == .user }
        guard questions.count == 1, let text = questions.first?.text.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
              initial.userRenamed != true, initial.titleGenerated != true, let token = authSession?.token, let origin = try? officialOrigin() else { return }
        let identity = contextVersion, client = client
        Task { [weak self] in
            guard let title = try? await ChatService(client: client).title(for: text, origin: origin, token: token)
                .trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty, title.count <= 80,
                  let self, identity == contextVersion, canUseAccount else { return }
            let named = { @MainActor (value: Conversation) -> Conversation? in
                guard value.userRenamed != true, value.titleGenerated != true else { return nil }
                var value = value
                value.title = title; value.titleGenerated = true; self.touch(&value)
                return value
            }
            // The reply may still be running, may be on screen, or the person may have moved on to another chat.
            if let current = generationConversation, current.id == initial.id {
                if let value = named(current) { publishGenerationConversation(value) }
            } else if let current = conversation, current.id == initial.id {
                if let value = named(current) { conversation = value; await save(value) }
            } else if let stored = try? await store?.load(id: initial.id, owner: initial.owner), identity == contextVersion, let value = named(stored) {
                rememberConversation(value)
                await save(value)
            }
        }
    }

    private func flush(assistantID: UUID, text: inout String, reasoning: inout String) {
        guard !text.isEmpty || !reasoning.isEmpty else { return }
        let content = text
        let thought = reasoning
        updateMessage(assistantID) { message in
            if !thought.isEmpty {
                if message.activityTrace == nil { message.activityTrace = ReplyActivityTrace() }
                message.activityTrace?.appendReasoning(thought)
                message.reasoning += thought
            }
            if !content.isEmpty { message.activityTrace?.finish(); message.text += content }
        }
        text = ""
        reasoning = ""
    }

    private func updateMessage(_ id: UUID, change: (inout ChatMessage) -> Void) {
        guard var current = generationConversation, let index = current.messages.firstIndex(where: { $0.id == id }) else { return }
        change(&current.messages[index])
        current.messages[index].synchronizeReplyVersion()
        touch(&current)
        publishGenerationConversation(current)
    }

    private func publishGenerationConversation(_ value: Conversation) {
        generationConversation = value
        if conversation?.id == value.id { conversation = value }
    }

    private func rememberConversation(_ value: Conversation) {
        guard value.owner == owner, !value.isTemporary else { return }
        cachedConversations[value.id] = value
        conversationCacheOrder.removeAll { $0 == value.id }; conversationCacheOrder.append(value.id)
        while conversationCacheOrder.count > 12 { cachedConversations.removeValue(forKey: conversationCacheOrder.removeFirst()) }
    }

    private func prefetchConversations(_ rows: [ConversationSummary], context: Int) {
        guard let store else { return }
        historyPrefetch?.cancel()
        let requestedOwner = owner
        historyPrefetch = Task { @MainActor in
            for row in rows {
                guard !Task.isCancelled, context == contextVersion else { return }
                if cachedConversations[row.id]?.revision == row.revision { continue }
                guard let value = try? await store.load(id: row.id, owner: requestedOwner) else { continue }
                guard !Task.isCancelled, context == contextVersion, value.revision == row.revision else { return }
                if conversation?.id == value.id { continue }
                rememberConversation(value)
            }
        }
    }

    private func touch(_ conversation: inout Conversation) {
        conversation.revision += 1
        conversation.updatedAt = Date()
    }

    private func save(_ value: Conversation) async {
        guard let store else { return }
        do { try await store.save(value); await loadHistory(reset: true) }
        catch { storageError = AppErrorText(error).inline }
    }

    private func isCancellation(_ error: Error) -> Bool {
        Task.isCancelled || AppErrorText.isCancellation(error)
    }

    var mediaValidationError: String? {
        guard let model = selectedModel else { return draftAttachments.isEmpty ? nil : L10n.text("请先选择支持附件的模型。") }
        do {
            try MediaInputPolicy.validate(draftAttachments, capabilities: model.media)
            try MediaInputPolicy.validate((conversation?.messages.flatMap { $0.attachments ?? [] } ?? []) + draftAttachments,
                                          capabilities: model.media, limitCount: false)
            return nil
        } catch { return AppErrorText(error).inline }
    }

    func draftInputContext() -> DraftInputContext {
        DraftInputContext(owner: owner, identity: contextVersion, draftEpoch: draftEpoch, modelID: selectedModel?.id)
    }

    private func isCurrentInput(_ context: DraftInputContext) -> Bool {
        canUseAccount && context.owner == owner && context.identity == contextVersion && context.draftEpoch == draftEpoch && context.modelID == selectedModel?.id
    }

    func importAttachment(from url: URL, context: DraftInputContext) async {
        do { _ = try await attach(url, context: context) }
        catch { if isCurrentInput(context), !isCancellation(error) { show(error) } }
    }

    /// Adds a file to the draft. False when the draft or the model it was meant for is no longer the current one.
    func attach(_ url: URL, named name: String? = nil, context: DraftInputContext) async throws -> Bool {
        guard !Task.isCancelled, isCurrentInput(context), !isGenerating, !isVoiceBusy, let model = selectedModel, model.media.canUpload else { return false }
        let request = UUID()
        importRequests.insert(request)
        isImportingAttachments = true
        defer { importRequests.remove(request); isImportingAttachments = !importRequests.isEmpty }
        let item = try await uploads.importFile(url, named: name, owner: context.owner, capabilities: model.media, inMemory: isTemporaryChat)
        guard !Task.isCancelled, isCurrentInput(context), importRequests.contains(request) else {
            await uploads.remove([item.id], owner: context.owner)
            return false
        }
        do { try MediaInputPolicy.validate(draftAttachments + [item], capabilities: model.media) }
        catch { await uploads.remove([item.id], owner: context.owner); throw error }
        draftAttachments.append(item)
        return true
    }

    /// Reads the pages on this device and adds them to the draft as one attachment. A scan fits every model, so
    /// it stays when the model changes meanwhile; it goes when the draft it was made for does.
    func addScan(pages count: Int, context: DraftInputContext, page: @escaping @Sendable (Int) -> CGImage?, ready: @escaping @Sendable () async throws -> Void) {
        guard count > 0, scanTask == nil, isCurrentScan(context), !isGenerating, !isVoiceBusy else { return }
        guard draftAttachments.count < MediaInputPolicy.maximumCount else {
            showError(L10n.text("选择的附件过多"), L10n.text("每次最多添加 \(MediaInputPolicy.maximumCount) 个附件。"))
            return
        }
        let request = UUID(), kept = min(count, ScannedDocument.maximumPages)
        importRequests.insert(request)
        isImportingAttachments = true
        scanProgress = ScanProgress(page: 1, count: kept)
        // The pages may take nine tenths of what is left; the rest is for the text and the file itself.
        let used = draftAttachments.reduce(0) { $0 + $1.byteCount }
        let room = max(0, MediaInputPolicy.maximumBytes - used) / 10 * 9
        let language = L10n.locale.language.languageCode?.identifier
        scanTask = Task { [weak self] in
            defer { self?.endScan(request) }
            do {
                let result = try await ScannedDocument.make(count: kept, room: room, language: language, page: page, ready: ready) { [weak self] number in
                    await self?.reportScan(ScanProgress(page: number, count: kept), request)
                }
                guard let self else { return }
                try Task.checkCancellation()
                guard self.isCurrentScan(context), self.importRequests.contains(request) else { return }
                let number = self.draftAttachments.filter { $0.scan != nil }.count + 1
                let name = L10n.text("扫描件") + (number > 1 ? " \(number)" : "") + ".pdf"
                let item = try await self.uploads.addScan(result.data, info: result.info, named: name, owner: context.owner, inMemory: self.isTemporaryChat)
                do {
                    guard !Task.isCancelled, self.isCurrentScan(context), self.importRequests.contains(request) else { throw CancellationError() }
                    // Number and size only: a scan without text stays, for a model that can look at the pages.
                    try MediaInputPolicy.validate(self.draftAttachments + [item], capabilities: MediaCapabilities(images: true, videos: true, files: true, documentParsing: true))
                } catch { await self.uploads.remove([item.id], owner: context.owner); throw error }
                self.draftAttachments.append(item)
                if count > kept {
                    self.showError(L10n.text("只保留了前 \(kept) 页"), L10n.text("每份扫描件最多 \(kept) 页，其余页面请另外扫描一份。"))
                }
            } catch { if let self, self.isCurrentScan(context) { self.show(error) } }
        }
    }

    func cancelScan() { scanTask?.cancel() }

    private func reportScan(_ progress: ScanProgress, _ request: UUID) {
        if importRequests.contains(request) { scanProgress = progress }
    }

    private func endScan(_ request: UUID) {
        scanTask = nil
        scanProgress = nil
        importRequests.remove(request)
        isImportingAttachments = !importRequests.isEmpty
    }

    private func isCurrentScan(_ context: DraftInputContext) -> Bool {
        canUseAccount && context.isSameDraft(as: draftInputContext())
    }

    func removeDraftAttachment(_ id: UUID) {
        guard !isGenerating, draftAttachments.contains(where: { $0.id == id }) else { return }
        let requestedOwner = owner
        draftAttachments.removeAll { $0.id == id }
        Task { await uploads.remove([id], owner: requestedOwner) }
    }

    func attachmentData(_ attachment: ChatAttachment) async throws -> Data {
        try requireAuthenticated()
        let context = contextVersion
        let requestedOwner = owner
        let data: Data
        do { data = try await uploads.bytes(attachment,owner:requestedOwner) }
        catch {
            guard cloudSyncEnabled, let conversationSync else { throw error }
            data = try await conversationSync.fetchAsset(id:attachment.id,owner:requestedOwner)
            guard context == contextVersion else { throw CancellationError() }
            try await uploads.restore(attachment,data:data,owner:requestedOwner)
        }
        guard canUseAccount, context == contextVersion else { throw CancellationError() }
        return data
    }

    func speechAudio(for message: ChatMessage) async throws -> Data {
        try requireAuthenticated()
        guard !isGenerating, !isVoiceBusy, message.role == .assistant, message.status == .complete,
              message.finishReason != "content_filter", let current = conversation,
              current.messages.contains(where: { $0.id == message.id && $0.text == message.text }) else { throw CancellationError() }
        let recipient = AIDataDisclosure.Recipient.speechOutput
        guard requireAIDataConsent([recipient]) else { throw CancellationError() }
        let context = contextVersion
        let voice = readoutVoice
        do {
            let key = try await officialDeepSeekCredential()
            guard context == contextVersion, canUseAccount, conversation?.id == current.id,
                  aiConsent.hasAIDataConsent(recipient.id, owner: owner) else { throw CancellationError() }
            let audio = try await SpeechSynthesisService(client: client).synthesize(message.text, apiKey: key, origin: officialOrigin(), voice: voice)
            guard context == contextVersion, canUseAccount, conversation?.id == current.id,
                  aiConsent.hasAIDataConsent(recipient.id, owner: owner) else { throw CancellationError() }
            return audio
        } catch {
            if (error as? ChatError)?.invalidatesDeepSeekCredential == true { deepSeekKey = nil }
            if (error as? ChatError)?.requiresLogin == true { await expireSession(expectedContext: context) }
            throw error
        }
    }

    func streamSpeechAudio(for message: ChatMessage, voice requestedVoice: SpeechVoice? = nil,
                           receive: @escaping @MainActor @Sendable (Data) async throws -> Void) async throws {
        try requireAuthenticated()
        guard !isGenerating, !isVoiceBusy, message.role == .assistant, message.status == .complete,
              message.finishReason != "content_filter", let current = conversation,
              current.messages.contains(where: { $0.id == message.id && $0.text == message.text && $0.replyVersionID == message.replyVersionID }) else { throw CancellationError() }
        let source = readoutSource, breeze = speechOutputProvider == .breeze ? breezeVoice : nil
        let recipient: AIDataDisclosure.Recipient = breeze == nil ? .speechOutput : .breezeSpeech
        guard requireAIDataConsent([recipient]) else { throw CancellationError() }
        let recipientID = recipient.id
        let identity = contextVersion
        let voice = requestedVoice ?? readoutVoice
        do {
            let key = try await officialDeepSeekCredential()
            guard identity == contextVersion, canUseAccount, conversation?.id == current.id,
                  aiConsent.hasAIDataConsent(recipientID, owner: owner) else { throw CancellationError() }
            // Formulas are read in words, unless that makes the text longer than the service takes.
            let words = MathMarkup.speakable(message.text, locale: L10n.locale)
            let spoken = words.unicodeScalars.count <= 10_000 ? words : message.text
            let receivePiece: @MainActor @Sendable (Data) async throws -> Void = { [weak self] data in
                guard let self, identity == self.contextVersion, self.canUseAccount, !self.isVoiceBusy, !self.isGenerating,
                      self.readoutSource == source,
                      self.aiConsent.hasAIDataConsent(recipientID, owner: self.owner),
                      self.conversation?.id == current.id,
                      self.conversation?.messages.contains(where: { $0.id == message.id && $0.text == message.text && $0.replyVersionID == message.replyVersionID }) == true else { throw CancellationError() }
                try await receive(data)
            }
            if let breeze { try await BreezeVoiceService(client: client, origin: officialOrigin(), token: key).streamPCM(spoken, voice: breeze, receive: receivePiece) }
            else { try await SpeechSynthesisService(client: client).streamPCM(spoken, apiKey: key, origin: officialOrigin(), voice: voice, receive: receivePiece) }
        } catch {
            if (error as? ChatError)?.invalidatesDeepSeekCredential == true { deepSeekKey = nil }
            if (error as? ChatError)?.requiresLogin == true { await expireSession(expectedContext: identity) }
            throw error
        }
    }

    /// Which voice a kept recording was made with, and whether it is still the chosen one.
    var readoutSource: String { speechOutputProvider == .breeze ? "breeze." + (breezeVoice?.id ?? "") : readoutVoice.rawValue }

    private func breezeService() async throws -> BreezeVoiceService {
        BreezeVoiceService(client: client, origin: try officialOrigin(), token: try await officialDeepSeekCredential())
    }
    func breezeVoices() async throws -> [BreezeVoice] { try await breezeService().voices() }
    func breezeSample(_ voice: BreezeVoice) async throws -> Data { try await breezeService().sample(voice) }

    private func resetDraftInputs() {
        cancelVoiceInput()
        discardVoiceMessage()
        let requestedOwner = owner
        let discarded = draftAttachments.map(\.id)
        draftAttachments = []
        draftEpoch = UUID()
        importRequests = []
        isImportingAttachments = false
        cancelScan()
        scanProgress = nil
        if !discarded.isEmpty { Task { await uploads.remove(discarded, owner: requestedOwner) } }
    }

    func beginMediaPreparation(context: DraftInputContext) -> UUID? {
        guard isCurrentInput(context), !isGenerating, !isVoiceBusy else { return nil }
        let id = UUID()
        importRequests.insert(id)
        isImportingAttachments = true
        return id
    }

    func endMediaPreparation(_ id: UUID) {
        importRequests.remove(id)
        isImportingAttachments = !importRequests.isEmpty
    }

    var canBeginVoiceInput: Bool {
        canUseAccount && !useClosed && !isGenerating && !isVoiceBusy && !isImportingAttachments && (speechInputProvider != .onDevice || localSpeechReady)
    }

    /// Speech recognized on the device is prepared after the recording, so it need not be ready before.
    var canBeginVoiceMessage: Bool { canSendAnything }

    func canBeginVoiceInput(for target: VoiceInputTarget) -> Bool { target == .message ? canBeginVoiceMessage : canBeginVoiceInput }

    private func text(for target: VoiceInputTarget) -> String { target == .image ? imageDraft : draft }

    private func placeTranscript(_ text: String, _ context: VoiceInputContext) {
        let whole = context.draft.isEmpty ? text : context.draft + " " + text
        if context.target == .image { imageDraft = whole } else { draft = whole }
    }

    func beginVoiceInput(target: VoiceInputTarget = .chat) -> VoiceInputContext? {
        guard canBeginVoiceInput(for: target) else { return nil }
        if target == .message {
            guard let model = selectedChatModel, canBeginVoiceMessage else { return nil }
            let listening: [AIDataDisclosure.Recipient] = speechInputProvider == .deepSeek ? [.speechInput] : []
            guard requireAIDataConsent(listening + generationRecipients(for: model, spoken: "") + voiceReplyRecipients) else { return nil }
        } else if speechInputProvider == .deepSeek, !requireAIDataConsent([.speechInput]) { return nil }
        let context = VoiceInputContext(id: UUID(), draft: text(for: target), input: draftInputContext(), target: target)
        voiceRequestID = context.id
        isVoiceBusy = true
        if speechInputProvider == .deepSeek && deepSeekKey == nil && voiceCredentialWarmup == nil {
            // Fetch credentials while the user speaks. No audio leaves the device until release.
            let identity = contextVersion
            voiceCredentialWarmup = Task { @MainActor [weak self] in
                guard let self else { return }
                _ = try? await self.officialDeepSeekCredential()
                if identity == self.contextVersion { self.voiceCredentialWarmup = nil }
            }
        }
        return context
    }

    func cancelVoiceInput() {
        guard voiceTask != nil || voiceRequestID != nil || isVoiceBusy else { return }
        voiceTask?.cancel()
        voiceTask = nil
        voiceRequestID = nil
        isVoiceBusy = false
        if pendingVoiceMessage?.failed == false { discardVoiceMessage() }
    }

    // MARK: Chatting by voice

    /// Who reads the answers aloud, when they are to be read aloud.
    private var voiceReplyRecipients: [AIDataDisclosure.Recipient] { voiceChatEnabled ? speakingRecipients : [] }
    private var speakingRecipients: [AIDataDisclosure.Recipient] {
        switch speechOutputProvider {
        case .system: []
        case .breeze where breezeVoice != nil: [.breezeSpeech]
        case .breeze, .deepSeek: [.speechOutput]
        }
    }
    private var replyVoice: VoiceNote? {
        voiceChatEnabled && voiceReplyRecipients.allSatisfy({ aiConsent.hasAIDataConsent($0.id, owner: owner) }) ? VoiceNote() : nil
    }

    /// Shows a finished recording at once and has it recognized; the message is sent when its words are known.
    func submitVoiceMessage(wav: URL, seconds: Double, context: VoiceInputContext, recognize: @escaping @MainActor (URL) async throws -> String) {
        guard voiceRequestID == context.id, isCurrentVoice(context) else { try? FileManager.default.removeItem(at: wav); return }
        discardVoiceMessage()
        pendingVoice = (wav, recognize)
        pendingVoiceMessage = PendingVoiceMessage(id: UUID(), seconds: seconds)
        recognizeVoiceMessage(context)
    }

    func retryVoiceMessage() {
        guard pendingVoiceMessage?.failed == true, let context = beginVoiceInput(target: .message) else { return }
        pendingVoiceMessage?.failed = false
        recognizeVoiceMessage(context)
    }

    /// Also stops a recognition that is still running.
    func discardVoiceMessage() {
        if let file = pendingVoice?.file { try? FileManager.default.removeItem(at: file) }
        pendingVoice = nil
        guard let pending = pendingVoiceMessage else { return }
        pendingVoiceMessage = nil
        if !pending.failed, voiceTask != nil { cancelVoiceInput() }
    }

    private func recognizeVoiceMessage(_ context: VoiceInputContext) {
        guard let pending = pendingVoiceMessage, let recording = pendingVoice else { return }
        let owner = owner, inMemory = isTemporaryChat, provider = speechInputProvider
        voiceTask = Task(priority: .userInitiated) { @MainActor in
            defer { if voiceRequestID == context.id { voiceTask = nil; voiceRequestID = nil; isVoiceBusy = false } }
            var kept: UUID?
            do {
                let heard: String
                if provider == .onDevice { heard = try await recording.recognize(recording.file) }
                else { heard = try await VoiceTranscriptionService(client: client).transcribe(wav: recording.file, apiKey: officialDeepSeekCredential(), origin: officialOrigin()) }
                let text = heard.trimmingCharacters(in: .whitespacesAndNewlines)
                try Task.checkCancellation()
                guard voiceRequestID == context.id, isCurrentVoice(context), pendingVoiceMessage?.id == pending.id else { return }
                guard !text.isEmpty else {
                    banner = L10n.text("没有听清，请靠近麦克风再录一次。")
                    voiceTask = nil; discardVoiceMessage()
                    return
                }
                let seconds = try await voiceNotes.store.keep(recording: recording.file, id: pending.id, owner: owner, inMemory: inMemory)
                kept = pending.id
                guard voiceRequestID == context.id, isCurrentVoice(context), pendingVoiceMessage?.id == pending.id else { throw CancellationError() }
                voiceTask = nil; voiceRequestID = nil; isVoiceBusy = false
                guard canSendAnything, let model = selectedChatModel, requireAIDataConsent(generationRecipients(for: model, spoken: text)) else {
                    pendingVoiceMessage?.failed = true
                    throw CancellationError()
                }
                pendingVoiceMessage = nil
                discardVoiceMessage()
                deliver(text, to: model, as: pending.id, voice: VoiceNote(id: pending.id, state: .ready, seconds: seconds))
            } catch {
                if let kept { await voiceNotes.store.remove([kept], owner: owner) }
                guard voiceRequestID == context.id, isCurrentVoice(context), pendingVoiceMessage?.id == pending.id, !isCancellation(error) else { return }
                pendingVoiceMessage?.failed = true
                if (error as? ChatError)?.invalidatesDeepSeekCredential == true { deepSeekKey = nil }
                show(error)
                if (error as? ChatError)?.requiresLogin == true { await expireSession(expectedContext: context.input.identity) }
            }
        }
    }

    func voiceData(_ note: VoiceNote) async throws -> Data { try await voiceNotes.store.data(note.id, owner: owner) }

    func setVoiceText(_ shown: Bool, message id: UUID) {
        guard let open = conversation, let note = open.messages.first(where: { $0.id == id })?.voice else { return }
        // Only a choice that differs from the setting is kept, so that the setting goes on deciding about the rest.
        let kept: Bool? = shown ? true : showsVoiceTextByDefault ? false : nil
        Task { await updateVoice(note.id, message: id, conversation: open.id, owner: open.owner) { $0.showsText = kept } }
    }

    /// Has a reply read into its bubble. By itself this happens once, to the newest reply; after a failure the person asks for it.
    func speakReply(_ id: UUID, asked: Bool) {
        guard canUseAccount, let open = conversation, let message = open.messages.first(where: { $0.id == id }), message.role == .assistant,
              message.status == .complete, let note = message.voice, !voiceNotes.working.contains(note.id) else { return }
        let recipients = speakingRecipients
        if asked { guard requireAIDataConsent(recipients) else { return } }
        else { guard note.state == .pending, open.messages.last?.id == id else { return } }
        let identity = contextVersion, owner = open.owner, source = speechOutputProvider, breeze = breezeVoice, voice = readoutVoice, systemVoice = systemVoiceID
        voiceNotes.run(note.id) { [weak self] in
            guard let self else { return }
            let store = voiceNotes.store
            do {
                guard let script = VoiceScript(message.text) else { throw ChatError.invalidResponse(L10n.text("无法播放合成语音。")) }
                guard recipients.allSatisfy({ self.aiConsent.hasAIDataConsent($0.id, owner: owner) }) else { throw ChatError.interrupted }
                let seconds: Double
                if source == .system {
                    let sound = try await SystemVoiceRenderer.render(script.text, voiceID: systemVoice, fallbackLanguage: L10n.language.localeIdentifier)
                    seconds = try await store.keep(samples: sound.samples, rate: sound.rate, id: note.id, owner: owner, inMemory: open.isTemporary)
                } else {
                    let key = try await officialDeepSeekCredential(), origin = try officialOrigin(), pcm = PCMCollector()
                    let receive: @MainActor @Sendable (Data) async throws -> Void = { [weak self] piece in
                        guard let self, identity == self.contextVersion else { throw CancellationError() }
                        pcm.data.append(piece)
                    }
                    if source == .breeze, let breeze { try await BreezeVoiceService(client: client, origin: origin, token: key).streamPCM(script.text, voice: breeze, receive: receive) }
                    else { try await SpeechSynthesisService(client: client).streamPCM(script.text, apiKey: key, origin: origin, voice: voice, receive: receive) }
                    seconds = try await store.keep(pcm: pcm.data, rate: 24_000, id: note.id, owner: owner, inMemory: open.isTemporary)
                }
                guard !Task.isCancelled, identity == contextVersion,
                      await updateVoice(note.id, message: id, conversation: open.id, owner: owner, { $0.state = .ready; $0.seconds = seconds }) else {
                    return await store.remove([note.id], owner: owner)
                }
                saidVoiceAllowanceIsUsedUp = false
                voiceNotes.spoken.send((id, asked))
            } catch {
                guard identity == contextVersion else { return }
                let cancelled = isCancellation(error)
                // The answer itself is there: it is shown as text, and the bubble offers to try again.
                await updateVoice(note.id, message: id, conversation: open.id, owner: owner) { $0.state = .failed; $0.showsText = true }
                guard !cancelled else { return }
                if (error as? ChatError)?.invalidatesDeepSeekCredential == true { deepSeekKey = nil }
                var usedUp = false
                if case ChatError.http(_, let code?, _) = error { usedUp = code.hasPrefix("model_pool_") }
                if asked || (usedUp && !saidVoiceAllowanceIsUsedUp) { show(error) }
                if usedUp { saidVoiceAllowanceIsUsedUp = true }
                if (error as? ChatError)?.requiresLogin == true { await expireSession(expectedContext: identity) }
            }
        }
    }

    @discardableResult
    private func updateVoice(_ note: UUID, message: UUID, conversation id: UUID, owner: String, _ change: (inout VoiceNote) -> Void) async -> Bool {
        func changed(_ value: Conversation) -> Conversation? {
            var value = value
            guard let index = value.messages.firstIndex(where: { $0.id == message }), value.messages[index].updateVoice(note, change) else { return nil }
            touch(&value)
            return value
        }
        if let current = generationConversation, current.id == id {
            guard let value = changed(current) else { return false }
            publishGenerationConversation(value)
            return true
        }
        if let current = conversation, current.id == id {
            guard let value = changed(current) else { return false }
            conversation = value; rememberConversation(value)
            await save(value)
            return true
        }
        let identity = contextVersion
        guard let stored = try? await store?.load(id: id, owner: owner), identity == contextVersion, let value = changed(stored) else { return false }
        rememberConversation(value)
        await save(value)
        return true
    }

    private func forgetVoices(of messages: [ChatMessage], owner: String) {
        let ids = messages.flatMap(\.voiceNoteIDs)
        guard !ids.isEmpty else { return }
        voiceNotes.cancel(ids)
        Task { [voices = voiceNotes.store] in await voices.remove(ids, owner: owner) }
    }

    @MainActor private final class PCMCollector { var data = Data() }

    func submitLocalVoiceInput(_ text: String, context: VoiceInputContext, sendWhenReady: Bool) {
        guard voiceRequestID == context.id, isCurrentVoice(context), self.text(for: context.target) == context.draft else { return }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        voiceRequestID = nil; isVoiceBusy = false
        guard !text.isEmpty else {
            banner = L10n.text("没有听清，请靠近麦克风再录一次。")
            return
        }
        placeTranscript(text, context)
        if sendWhenReady && canSend { sendDraft() }
        else if sendWhenReady { banner = L10n.text("语音已转写，请确认当前模型与内容后发送。") }
    }

    func submitVoiceInput(wav: URL, context: VoiceInputContext, sendWhenReady: Bool = false) {
        guard voiceRequestID == context.id, isCurrentVoice(context), self.text(for: context.target) == context.draft, authSession != nil else {
            try? FileManager.default.removeItem(at: wav)
            return
        }
        voiceTask = Task(priority: .userInitiated) { @MainActor in
            defer {
                try? FileManager.default.removeItem(at: wav)
                if voiceRequestID == context.id { voiceTask = nil; voiceRequestID = nil; isVoiceBusy = false }
            }
            do {
                let service = VoiceTranscriptionService(client: client)
                let key = try await officialDeepSeekCredential()
                guard voiceRequestID == context.id, isCurrentVoice(context), self.text(for: context.target) == context.draft else { throw CancellationError() }
                let text = try await service.transcribe(wav: wav, apiKey: key, origin: officialOrigin())
                try Task.checkCancellation()
                guard voiceRequestID == context.id, isCurrentVoice(context), self.text(for: context.target) == context.draft else { return }
                if text.isEmpty { banner = L10n.text("没有听清，请靠近麦克风再录一次。") }
                else {
                    placeTranscript(text, context)
                    voiceRequestID = nil
                    isVoiceBusy = false
                    voiceTask = nil
                    if sendWhenReady {
                        if isCurrentInput(context.input), canSend { sendDraft() }
                        else { banner = L10n.text("语音已转写，请确认当前模型与内容后发送。") }
                    }
                }
            } catch {
                guard voiceRequestID == context.id, isCurrentVoice(context), !isCancellation(error) else { return }
                if (error as? ChatError)?.invalidatesDeepSeekCredential == true { deepSeekKey = nil }
                show(error)
                if (error as? ChatError)?.requiresLogin == true { await expireSession(expectedContext: context.input.identity) }
            }
        }
    }

    private func isCurrentVoice(_ context: VoiceInputContext) -> Bool {
        canUseAccount && context.input.owner == owner && context.input.identity == contextVersion && context.input.draftEpoch == draftEpoch
    }

    /// Official DeepSeek calls go through the Covey server with the session; the app never holds the DeepSeek key.
    private func officialDeepSeekCredential() async throws -> String {
        try requireAuthenticated()
        guard let token = authSession?.token, !token.isEmpty else { throw ChatError.credentials }
        return token
    }

    private func officialOrigin() throws -> URL { try CoveyServiceEdition.serviceBaseURL(activeServiceURL) }

    func generatedImageData(_ id: UUID) async throws -> Data {
        try requireAuthenticated()
        let context = contextVersion
        let requestedOwner = owner
        let data: Data
        do { data = try await images.data(id: id, owner: requestedOwner) }
        catch {
            guard cloudSyncEnabled, let conversationSync else { throw error }
            data = try await conversationSync.fetchAsset(id: id,owner:requestedOwner)
            guard context == contextVersion else { throw CancellationError() }
            try await images.restore(data,id:id,owner:requestedOwner)
        }
        guard context == contextVersion, canUseAccount else { throw CancellationError() }
        return data
    }

    // Stage an explicit reference, so editing an older gallery image never edits
    // the most recent image by accident. Sending remains a separate user action.
    func prepareImageEdit(_ reference: ChatImageReference) async throws {
        try requireAuthenticated()
        guard !isGenerating, !isImportingAttachments, !isVoiceBusy else { throw CancellationError() }
        guard let capabilities = selectedModel?.media, capabilities.images else { throw ChatError.invalidResponse(L10n.text("请先选择支持附件的模型。")) }
        let input = draftInputContext(), conversationID = conversation?.id
        let data = try await imageData(reference)
        let temporary = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".jpg")
        try data.write(to: temporary, options: .atomic)
        defer { try? FileManager.default.removeItem(at: temporary) }
        let item = try await uploads.importFile(temporary, owner: input.owner, capabilities: MediaCapabilities(images: true))
        do {
            guard !Task.isCancelled, isCurrentInput(input), conversation?.id == conversationID, !isGenerating else { throw CancellationError() }
            try MediaInputPolicy.validate(draftAttachments + [item], capabilities: capabilities)
            draftAttachments.append(item)
            if !draft.hasPrefix(L10n.text("编辑这张图片：")) { draft = L10n.text("编辑这张图片：") + draft }
        } catch {
            await uploads.remove([item.id], owner: input.owner)
            throw error
        }
    }

    func imageData(_ reference: ChatImageReference) async throws -> Data {
        switch reference {
        case .generated(let id): return try await generatedImageData(id)
        case .attachment(let item): return try await attachmentData(item)
        case .remote(let image): return try await remoteImageData(image.id, .original)
        case .found(let image): return try await foundImageData(image, full: true)
        }
    }

    /// What leaves the app: saved, shared or copied. `stillMarked` when the person asked for no watermark and this
    /// picture cannot be had without one.
    func exportedImage(_ reference: ChatImageReference) async throws -> (data: Data, stillMarked: Bool) {
        if case .found = reference {
            let data = try await imageData(reference)
            guard let file = await Task.detached(priority: .userInitiated, operation: { ImageSearchService.exportable(data) }).value else { throw ChatError.invalidResponse(L10n.text("图片无法打开。")) }
            return (file, false)
        }
        guard case .remote(let image) = reference else { return (try await imageData(reference), false) }
        let service = try imageService(), identity = contextVersion
        let file = try await service.download(image.id)
        guard identity == contextVersion, canUseAccount else { throw CancellationError() }
        return (file.data, file.marked && imageWatermark?.visible == false)
    }

    /// Small enough to come quickly, and usually on this device already.
    func imagePreviewData(_ reference: ChatImageReference) async throws -> Data {
        if case .remote(let image) = reference { return try await remoteImageData(image.id, .preview) }
        if case .found(let image) = reference { return try await foundImageData(image, full: false) }
        return try await imageData(reference)
    }

    /// Kept in memory only, whichever kind of chat it is in.
    func foundImageData(_ image: FoundImage, full: Bool) async throws -> Data {
        try requireAuthenticated()
        let identity = contextVersion
        let data = try await ImageSearchService(client: client).picture(image, full: full)
        guard identity == contextVersion, canUseAccount else { throw CancellationError() }
        return data
    }

    var conversationImages: [ChatImageReference] {
        var seen = Set<String>()
        return (conversation?.messages ?? []).flatMap { message -> [ChatImageReference] in
            (message.attachments ?? []).filter { $0.kind == .image }.map(ChatImageReference.attachment)
                + (message.imageID.map { [ChatImageReference.generated($0)] } ?? [])
                + message.pictures.filter { $0.deleted != true }.sorted { ($0.createdAt ?? 0) < ($1.createdAt ?? 0) }.map(ChatImageReference.remote)
        }.filter { seen.insert($0.id).inserted }
    }

    /// Recent conversations offered to Siri and Shortcuts (see CoveyShortcuts).
    func shortcutSuggestions() async -> [ConversationSummary] {
        guard canUseAccount, let store else { return [] }
        let context = contextVersion
        let rows = (try? await store.list(owner: owner, limit: 30)) ?? []
        guard context == contextVersion, canUseAccount else { return [] }
        return rows
    }

    /// One conversation of the signed-in person for a shortcut; nil for another account's scope.
    func shortcutConversation(id: UUID, scope: String) async -> ConversationSummary? {
        guard canUseAccount, scope == ChatPreferences.scope(owner), let store else { return nil }
        let context = contextVersion
        let value = try? await store.load(id: id, owner: owner)
        guard context == contextVersion, canUseAccount else { return nil }
        return value?.summary
    }

    /// Hands the newest conversations to iOS system search (see SystemSearchIndexer).
    func publishHistoryToSystem() {
        guard canUseAccount, let store else { generationLifecycle.updateHistory([], owner: nil); return }
        let requestedOwner = owner, context = contextVersion
        Task {
            let rows = (try? await store.list(owner: requestedOwner, limit: SystemSearch.maximumIndexedConversations)) ?? []
            guard context == contextVersion, canUseAccount, requestedOwner == owner else { return }
            generationLifecycle.updateHistory(rows, owner: requestedOwner)
        }
    }
}

private struct ModelList: Decodable {
    let data: [ModelCatalogDescriptor]
}

extension AppModel {
    func mobileService() throws -> MobilePlatformService {
        try requireAuthenticated()
        guard let token = authSession?.token else { throw ChatError.credentials }
        return MobilePlatformService(client: client, baseURL: try CoveyServiceEdition.serviceBaseURL(activeServiceURL), token: token)
    }
    func refreshMobileFeatures() async {
        Task { await askImageServiceUntilAnswered() }
        guard canUseAccount else { return }
        let identity = contextVersion
        do {
            let rights = try await mobileService().entitlements()
            guard identity == contextVersion else { return }
            mobileEntitlements = rights
        } catch { if identity == contextVersion { show(error) } }
    }
    func submitContentReport(messageID: UUID, comment: String) async throws {
        guard let current = conversation, let message = current.messages.first(where: { $0.id == messageID }) else { throw ChatError.storage }
        try await mobileService().report(conversationID: current.id, message: message, category: "unsafe", comment: comment)
        banner = L10n.text("举报已提交")
    }
    /// The picture itself is on the server already; its number leads there.
    func submitPictureReport(_ image: RemoteImage, comment: String) async throws {
        guard let current = conversation, let message = current.messages.first(where: { $0.pictures.contains { $0.id == image.id } }) else { throw ChatError.storage }
        let content = [("image", image.id), ("model", image.model ?? ""), ("prompt", image.prompt ?? "")].map { $0 + ": " + $1 }.joined(separator: "\n")
        try await mobileService().report(conversationID: current.id, message: message, category: "unsafe", comment: comment, content: content)
    }
    func accountSecurityService() throws -> MobilePlatformService {
        guard let token = authSession?.token, account != nil, !isSigningOut else { throw ChatError.credentials }
        return MobilePlatformService(client: client, baseURL: try CoveyServiceEdition.serviceBaseURL(activeServiceURL), token: token)
    }
    func appleDeletionChallenge() async throws -> ProviderAuthChallenge {
        let challenge = try await accountSecurityService().appleDeletionChallenge()
        guard challenge.isValid else { throw ChatError.credentials }
        return challenge
    }
    func sendDeletionCode() async throws {
        let service = try accountSecurityService()
        guard let email = account?.email, !email.isEmpty else { throw ChatError.credentials }
        let identity = contextVersion
        do {
            try await service.sendDeletionCode()
        } catch ChatError.http(404, _, _) {
            // Existing accounts can still request the code from an older service deployment.
            guard !Task.isCancelled, identity == contextVersion, canStartAuthentication, !isSigningOut else { throw CancellationError() }
            try await AuthService(baseURL: service.baseURL, client: client).sendCode(email: email, purpose: .login)
        }
    }
    func deleteOwnAccount(code: String, appleProof: AppleDeletionProof? = nil, qqAccessToken: String? = nil) async throws {
        let currentOwner = owner, identity = contextVersion
        let recentKey = recentPasswordAccount()?.id == account?.id ? recentPasswordAccountKey : nil
        let modelKeys = customModels.map { modelKey($0.id) }
        try await accountSecurityService().deleteAccount(code: code, appleProof: appleProof, qqAccessToken: qqAccessToken)
        if let recentKey { try? credentials.set(nil, for: recentKey) }
        consentLedger.forget(owner: currentOwner)
        if identity == contextVersion { await stopGeneration() }
        var cleanupError: Error?
        do {
            try await store?.clear(owner: currentOwner)
            await images.clear(owner: currentOwner); await uploads.clear(owner: currentOwner)
            voiceNotes.cancelAll(); await voiceNotes.store.clear(owner: currentOwner)
            for key in modelKeys { try credentials.set(nil, for: key) }
            try await chatGPT.disconnect(owner: currentOwner)
            try preferences.saveModels([], owner: currentOwner)
        } catch { cleanupError = error }
        if let conversationSync { await conversationSync.queueErasure(owner: currentOwner) }
        if identity == contextVersion { await signOut() }
        if let cleanupError { throw cleanupError }
    }
    private func enforceMobilePolicy(for conversation: Conversation, assistantID: UUID) async throws {
        guard let question = conversation.messages.last(where: { $0.role == .user }) else { return }
        let identity = contextVersion
        let earlier = conversation.messages.filter { $0.role == .user && $0.id != question.id && !$0.text.isEmpty }.suffix(3).map { String($0.text.prefix(400)) }
        let decision: MobilePolicyDecision
        do { decision = try await mobileService().moderate(question, earlier: earlier, conversationID: conversation.policyID ?? conversation.id) }
        catch let error as ChatError {
            if error.requiresLogin { throw ChatError.http(401, "tora_session", error.localizedDescription) }
            throw error
        }
        guard identity == contextVersion else { throw CancellationError() }
        let counted = (decision.abuseTotal ?? 0) > 0 && conversation.policyID == nil
        if decision.closed || counted, var current = generationConversation, current.id == conversation.id {
            if counted { current.policyID = current.id }
            if decision.closed { current.policyClosed = true; current.policyReason = decision.reason }
            touch(&current)
            publishGenerationConversation(current)
        }
        if decision.bannedUntil != nil, let current = account {
            account = AccountProfile(id: current.id, email: current.email, username: current.username, banned: true, banReason: nil)
            presentAccountSuspension()
        }
        guard decision.allowed else {
            // Marks the turn as refused so later messages are sent without it.
            updateMessage(assistantID) { $0.finishReason = RefusedTurnContext.policyBlocked }
            let text = decision.closed ? L10n.text("当前对话已关闭，请开启新对话。") : L10n.text("此请求不受支持，请调整内容后重试。")
            throw ChatError.invalidResponse(text)
        }
    }
}

extension AppModel {
    private func prepareConversationContext(_ input: [ChatMessage], initial: Conversation, model: ChatModel) async throws -> (messages: [ChatMessage], summary: String?) {
        let identity = contextVersion
        let hasSummary = initial.contextSummaryThrough.map { id in input.contains { $0.id == id } } ?? false
        var summary = hasSummary ? initial.contextSummary : nil
        var through = hasSummary ? initial.contextSummaryThrough : nil
        var recent = ContextBudget(inputLimit: Int.max / 4).select(input, summaryThrough: through).recent
        let roleCost = initial.isTemporary ? 0 : ContextBudget.estimate((preferences.personalMemory(owner: initial.owner).prompt ?? "") + MemoryNotes.instructions(.automatic))
        var changed = false
        // Official models follow the plan's context (free 128K, Chat+ and higher 1M), with headroom for estimates.
        let inputLimit = model.source == .official && planLimits != .standard
            ? max(model.contextInputLimit, planLimits.contextTokens * 85 / 100) : model.contextInputLimit
        while recent.reduce(0, { $0 + ContextBudget.cost($1) }) + ContextBudget.estimate(summary ?? "") + roleCost > inputLimit {
            let budget = ContextBudget(inputLimit: max(1024, inputLimit - ContextBudget.estimate(summary ?? "") - roleCost))
            let selection = budget.select(recent)
            guard !selection.archived.isEmpty else { throw ChatError.invalidResponse(L10n.text("当前消息超出上下文预算，请分段发送。")) }
            let chunkLimit = max(1000, min(20000, inputLimit))
            var fragments: [ChatMessage] = []
            for message in selection.archived {
                if message.text.isEmpty { fragments.append(message); continue }
                var offset = message.text.startIndex
                while offset < message.text.endIndex {
                    let end = message.text.index(offset, offsetBy: chunkLimit, limitedBy: message.text.endIndex) ?? message.text.endIndex
                    var fragment = message; fragment.text = String(message.text[offset..<end]); fragment.reasoning = ""
                    fragments.append(fragment); offset = end
                }
            }
            var batch: [ChatMessage] = [], characters = 0
            for fragment in fragments {
                if !batch.isEmpty && characters + fragment.text.count > chunkLimit {
                    summary = try await summarizeContextBatch(batch, previous: summary, model: model, identity: identity)
                    batch = []; characters = 0
                }
                batch.append(fragment); characters += fragment.text.count
            }
            if !batch.isEmpty { summary = try await summarizeContextBatch(batch, previous: summary, model: model, identity: identity) }
            through = selection.archived.last?.id; recent = selection.recent; changed = true
        }
        if changed, var current = generationConversation, current.id == initial.id, identity == contextVersion {
            current.contextSummary = summary; current.contextSummaryThrough = through
            current.contextEstimatedTokens = recent.reduce(0) { $0 + ContextBudget.cost($1) } + ContextBudget.estimate(summary ?? "")
            touch(&current); publishGenerationConversation(current); try await store?.save(current)
        }
        return (recent, summary)
    }

    private func mobileGrant(for model: ChatModel, at origin: URL, token: String?) async throws -> String? {
        guard model.source == .official, !OfficialChatPolicy.usesGateway(model.model) else { return nil }
        guard let token, OfficialChatPolicy.allows(model.model, for: serviceEdition) else { throw ChatError.noModel }
        return try await mobileModelAccess.grant(for: origin, sessionToken: token)
    }

    private func summarizeContextBatch(_ batch: [ChatMessage], previous: String?, model: ChatModel, identity: Int) async throws -> String {
        let prompt = ContextBudget.summaryPrompt(previous: previous, messages: batch)
        let messages = [WireMessage(role: .user, content: prompt)]
        let events: AsyncThrowingStream<ChatEvent, Error>
        if model.source == .chatGPT { events = try await chatGPT.stream(owner: owner, modelID: model.model, messages: messages, effort: nil) }
        else {
            let credential = model.source == .official ? (model.model == OfficialChatPolicy.modelID ? try await officialDeepSeekCredential() : authSession?.token) : try credentials.string(for: modelKey(model.id))
            let origin = try CoveyServiceEdition.serviceBaseURL(activeServiceURL)
            let grant = try await mobileGrant(for: model, at: origin, token: credential)
            guard identity == contextVersion, canUseAccount else { throw CancellationError() }
            events = ChatService(client: client).stream(model: model, credential: credential, messages: messages, effort: model.isOfficialClaude ? model.efforts.first : nil,
                deepSeek: model.supportsDeepSeekFeatures ? DeepSeekChatOptions(thinking: false, search: false, generateTitle: false) : nil,
                officialBaseURL: origin, mobileModelGrant: grant)
        }
        var summary = ""
        for try await event in events {
            try Task.checkCancellation(); guard identity == contextVersion else { throw CancellationError() }
            if case .text(let value) = event { summary += value }
            if case .refused = event { throw ChatError.invalidResponse(DeepSeekMetadata.refusal) }
            if case .usage(let usage) = event, let assistantID = generatingMessageID {
                updateMessage(assistantID) { $0.tokenUsage = $0.tokenUsage?.adding(usage) ?? usage }
            }
            guard summary.utf8.count <= 30000 else { throw ChatError.invalidResponse(L10n.text("上下文摘要过长，请开始新对话。")) }
        }
        guard !summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw ChatError.interrupted }
        return summary
    }

}

extension AppModel {
    func exportConversationRecords(all: Bool) async throws -> [Conversation] {
        try requireAuthenticated()
        guard let store else { throw ChatError.storage }
        if !all, let conversation { return [conversation] }
        var result: [Conversation] = [], offset = 0
        while true {
            let page = try await store.list(owner: owner, limit: 100, offset: offset)
            for item in page { if let value = try await store.load(id: item.id, owner: owner) { result.append(value) } }
            if page.count < 100 { break }
            offset += 100
            guard offset <= 10000 else { throw ChatError.invalidResponse(L10n.text("会话过多，请分批导出。")) }
        }
        return result
    }
    func exportConversationArchive(_ records: [Conversation]) async throws -> Data {
        try requireAuthenticated()
        let requestedOwner = owner
        var assets: [ConversationTransfer.Asset] = [], seen = Set<UUID>(), total = 0
        for record in records {
            guard record.owner == requestedOwner else { throw ChatError.credentials }
            for message in record.messages {
                for id in message.referencedReplyImageIDs where seen.insert(id).inserted {
                    let data = try await images.data(id: id, owner: requestedOwner)
                    total += data.count; assets.append(.init(id: id, generated: true, attachment: nil, data: data))
                }
                for attachment in message.attachments ?? [] where seen.insert(attachment.id).inserted {
                    let data = try await uploads.bytes(attachment, owner: requestedOwner)
                    total += data.count; assets.append(.init(id: attachment.id, generated: false, attachment: attachment, data: data))
                }
                guard owner == requestedOwner, total <= 45 * 1024 * 1024 else { throw ChatError.invalidResponse(L10n.text("导出内容超过 64 MB，请减少会话数量。")) }
            }
        }
        return try ConversationTransfer.archive(records, assets: assets)
    }
    func importConversationArchive(_ data: Data) async throws {
        try requireAuthenticated()
        guard !isGenerating, let store else { throw CancellationError() }
        let identity = contextVersion, requestedOwner = owner
        let archive = try ConversationTransfer.decode(data, owner: owner, modelID: selectedChatModel?.id ?? OfficialChatPolicy.selectionID)
        var generated: [UUID: UUID] = [:], attachments: [UUID: ChatAttachment] = [:], committed: [UUID] = []
        do {
            for asset in archive.assets {
                try Task.checkCancellation(); guard identity == contextVersion else { throw CancellationError() }
                if asset.generated { generated[asset.id] = try await images.importData(asset.data, owner: requestedOwner) }
                else if let original = asset.attachment {
                    let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + "-" + URL(fileURLWithPath: original.name).lastPathComponent)
                    try asset.data.write(to: file, options: .atomic)
                    defer { try? FileManager.default.removeItem(at: file) }
                    var item = try await uploads.importFile(file, owner: requestedOwner, capabilities: MediaCapabilities(images: true, videos: true, files: true, documentParsing: true))
                    // Read from the file itself, not taken from the archive's word.
                    if original.scan != nil { item.scan = ScannedDocument.pages(in: asset.data).map(ScannedDocument.info) }
                    attachments[asset.id] = item
                }
            }
            for var record in archive.conversations {
                guard identity == contextVersion else { throw CancellationError() }
                record.id = UUID(); record.owner = requestedOwner; record.revision = 0
                record.contextSummary = nil; record.contextSummaryThrough = nil; record.policyClosed = nil; record.policyReason = nil
                record.officialPluginIDs = nil
                for index in record.messages.indices {
                    record.messages[index].id = UUID(); record.messages[index].serverToolCalls = nil
                    if record.messages[index].status == .streaming { record.messages[index].status = .stopped }
                    record.messages[index].imageID = record.messages[index].imageID.flatMap { generated[$0] }
                    record.messages[index].attachments = record.messages[index].attachments?.compactMap { attachments[$0.id] }
                    if var versions = record.messages[index].replyVersions {
                        for i in versions.indices { versions[i].id = UUID(); versions[i].imageID = versions[i].imageID.flatMap { generated[$0] }; versions[i].serverToolCalls = nil; if versions[i].status == .streaming { versions[i].status = .stopped } }
                        record.messages[index].replyVersions = versions
                    }
                }
                try await store.save(record); committed.append(record.id)
            }
            await loadHistory(reset: true); banner = L10n.text("聊天记录已导入")
        } catch {
            for id in committed { try? await store.delete(id: id, owner: requestedOwner) }
            await images.remove(ids: Array(generated.values), owner: requestedOwner)
            await uploads.remove(attachments.values.map(\.id), owner: requestedOwner)
            throw error
        }
    }
}

extension AppModel {
    var accountDeviceID: String { preferences.deviceID }

    func accountDataService() throws -> AccountDataService {
        let service = try accountSecurityService()
        return AccountDataService(client: client,baseURL: service.baseURL,token: service.token)
    }
    /// `pushToken` nil leaves the saved token alone; "" stops pushes to this install.
    func registerDevice(name: String, pushToken: String? = nil, pushEnvironment: String? = nil) async {
        guard canUseAccount else { return }
        do { try await accountDataService().registerDevice(id: preferences.deviceID, name: name, platform: "ios", pushToken: pushToken, pushEnvironment: pushToken?.isEmpty == false ? pushEnvironment : nil) }
        catch { /* A registration failure must not revoke an already-verified chat session. */ }
    }
    func logoutEveryDevice() async throws {
        let identity = contextVersion
        try await accountDataService().logoutAll()
        guard identity == contextVersion else { throw CancellationError() }
        await signOut()
    }
}

extension AppModel {
    var personalMemory: PersonalMemory {
        get { preferences.personalMemory(owner: owner) }
        set {
            objectWillChange.send()
            let old = preferences.personalMemory(owner: owner)
            preferences.setPersonalMemory(newValue.stamped(after: old), owner: owner)
            memoryRevision += 1
        }
    }

    /// Saves what a finished reply noted about the person. Nil when it changed nothing.
    private func keepMemoryNotes(_ notes: [String], from conversation: Conversation) -> [ReplyMemoryChange]? {
        guard !notes.isEmpty, !conversation.isTemporary, conversation.owner == owner else { return nil }
        var memory = personalMemory
        let changes = memory.apply(notes.flatMap(MemoryNotes.entries), messages: conversation.messages.filter { $0.role == .user }.map(\.text))
        guard !changes.isEmpty else { return nil }
        personalMemory = memory
        return changes
    }

    /// Saves a line from the conversation as a remembered fact and says what happened.
    func remember(_ text: String) {
        var memory = personalMemory
        switch memory.remember(text) {
        case .saved:
            if !memory.enabled { memory.enabled = true }
            personalMemory = memory
            banner = L10n.text("已添加到记忆")
        case .duplicate: banner = L10n.text("记忆中已有这条内容")
        case .empty: break
        case .secret: banner = L10n.text("这段内容像是密钥或密码，没有保存到记忆")
        case .identity: banner = L10n.text("这段内容像是证件号或卡号，没有保存到记忆")
        }
    }

    /// Looks at the account's access at most every 30 minutes and shows the reminder near a promotion's end.
    func refreshPromotionNotice(force: Bool = false) async {
        guard canUseAccount else { promotionNotice = nil; return }
        let identity = contextVersion, owner = owner
        if !force, let checked = promotionCheckedAt, checked.owner == owner, Date().timeIntervalSince(checked.date) < 1800 {
            if let notice = promotionNotice, notice.endsAt <= Date() { promotionNotice = nil }
            return
        }
        guard let quota = try? await accountDataService().quota(), identity == contextVersion else { return }
        promotionCheckedAt = (owner, Date())
        apply(quota, owner: owner)
        promotionNotice = PromotionNotice.evaluate(quota.subscription, dismissed: preferences.dismissedPromotionNotices)
    }

    /// Whether the allowance is used up. The service decides per request; this only keeps the note at the composer right.
    func refreshAllowanceState() async {
        guard canUseAccount else { return }
        let identity = contextVersion, owner = owner
        guard let quota = try? await accountDataService().quota(), identity == contextVersion else { return }
        apply(quota, owner: owner)
    }

    private func apply(_ quota: AccountQuotaOverview, owner: String?) {
        let ends = quota.subscription.flatMap { $0.isPromotion ? PromotionNotice.parse($0.expiresAt) : nil }
        if promotionEndsAt != ends { promotionEndsAt = ends }
        guard usedUpAllowance != quota.usedUp else { return }
        allowanceUsedUp = quota.usedUp.map { (owner, $0) }
    }

    func dismissPromotionNotice() {
        guard let notice = promotionNotice else { return }
        preferences.dismissedPromotionNotices.insert(notice.id)
        promotionNotice = nil
    }

    func restoreCloudPreference() { cloudSyncEnabled = preferences.cloudSyncEnabled(owner: owner) }
    func synchronizeCloud() async {
        guard canUseAccount, cloudSyncEnabled, !cloudSyncing, !isGenerating, !isTemporaryChat, !isVoiceBusy, let conversationSync, let store else { return }
        let identity = contextVersion, currentOwner = owner
        cloudSyncing = true; cloudSyncError = nil
        defer { cloudSyncing = false }
        do {
            let local = try await exportConversationRecords(all:true)
            let deleted = try await store.deletedIDs(owner:currentOwner)
            let draft = SyncedDraft(id:preferences.deviceID + "-" + syncDraftID,owner:currentOwner,conversationID:conversation?.id,modelID:selectedChatModel?.id,text:self.draft,attachments:draftAttachments,updatedAt:draftUpdatedAt)
            let images = self.images, uploads = self.uploads
            let result = try await conversationSync.synchronize(owner:currentOwner,conversations:local,deletedIDs:deleted,draft:draft) { reference in
                if reference.generated { return try await images.data(id:reference.id,owner:currentOwner) }
                guard let item = reference.attachment else { throw ChatError.storage }
                return try await uploads.bytes(item,owner:currentOwner)
            }
            guard identity == contextVersion, cloudSyncEnabled, !isGenerating else { throw CancellationError() }
            for id in result.deletedIDs {
                if let gone = try? await store.load(id:id,owner:currentOwner) { forgetVoices(of:gone.messages,owner:currentOwner) }
                try await store.delete(id:id,owner:currentOwner)
            }
            for value in result.conversations {
                let current = try await store.load(id:value.id,owner:currentOwner)
                if current?.messages.contains(where: { $0.status == .streaming }) == true { continue }
                if let current, current == value { continue }
                try await store.save(value)
                if conversation?.id == value.id { conversation = value }
            }
            if let id = conversation?.id, result.deletedIDs.contains(id) { conversation = nil }
            remoteDrafts = result.drafts.filter { $0.id != draft.id && (!$0.text.isEmpty || !$0.attachments.isEmpty) }.sorted { $0.updatedAt > $1.updatedAt }
            await conversationSync.acknowledge(owner:currentOwner,token:result.token)
            await loadHistory(reset:true)
        } catch {
            if identity == contextVersion, !(error is CancellationError) { cloudSyncError = AppErrorText(error).inline }
        }
    }
    func useSyncedDraft(_ value: SyncedDraft) async {
        guard value.owner == owner, !isGenerating, canUseAccount else { return }
        if let id = value.conversationID { await openConversation(id) } else { await newConversation() }
        draft = value.text; draftAttachments = value.attachments; sheet = nil; requestComposerFocus()
    }
}

extension AppModel {
    private func shareLinkService() throws -> ShareLinkService {
        let service = try accountSecurityService()
        return ShareLinkService(client: client, baseURL: service.baseURL, token: service.token)
    }

    /// Publishes a read-only snapshot of one conversation's text and returns its link.
    func createShareLink(for id: UUID) async throws -> ShareLinkRecord {
        guard canUseAccount, let store, let conversation = try await store.load(id: id, owner: owner) else { throw CancellationError() }
        let messages = ShareSnapshot.messages(from: conversation.messages)
        guard !messages.isEmpty else { throw ChatError.invalidResponse(L10n.text("这段对话还没有可以分享的文字。")) }
        let title = conversation.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return try await shareLinkService().create(title: title.isEmpty ? L10n.text("Covey 对话") : title, messages: messages)
    }

    func shareLinks() async throws -> [ShareLinkRecord] { try await shareLinkService().list() }
    func revokeShareLink(_ id: String) async throws { try await shareLinkService().revoke(id) }
}

// MARK: - Pictures

/// What the image page and the picture viewer send.
struct ImageSubmission: Sendable {
    var prompt: String
    var modelID: String?
    var aspect: ImageAspect?
    var resolution: String?
    /// Files made for this request; they are read before the call returns.
    var pictures: [URL] = []
    /// The picture being changed is one of `pictures`, instead of one the server already has.
    var changesPicture = false
    var base: RemoteImage?
    var regions: [ImageRegion] = []
}

extension ChatMessage {
    var hasServerImages: Bool { imageTasks?.isEmpty == false || imageUploads?.isEmpty == false }

    /// The pictures of an earlier reply as the chat model knows them: its own calls with their results, or,
    /// for pictures the person made directly, a note with the id. Calls are only repeated to models that have the tool.
    func wirePictures(asToolCalls: Bool) -> [WireMessage] {
        guard role == .assistant, let tasks = imageTasks else { return [] }
        let calls = tasks.compactMap { task -> (ChatToolCall, String)? in
            guard asToolCalls, let call = task.request.tool else { return nil }
            return (ChatToolCall(id: call.callId, name: ChatToolCall.image, arguments: call.arguments),
                    task.toolResult ?? #"{"status":"cancelled"}"#)
        }
        var rows: [WireMessage] = []
        if !calls.isEmpty {
            var turn = WireMessage(role: .assistant, content: "")
            turn.toolCalls = calls.map(\.0); turn.reasoning = reasoning.isEmpty ? nil : reasoning
            rows.append(turn)
            for (call, result) in calls {
                var answer = WireMessage(role: .tool, content: result)
                answer.toolCallID = call.id
                rows.append(answer)
            }
        }
        let notes = tasks.filter { !asToolCalls || $0.request.tool == nil }.compactMap { task -> String? in
            guard task.phase == .completed, let image = task.result, image.deleted != true else { return nil }
            return "[Image shown to the user, made from: \(task.request.prompt ?? "")]\n<covey-image id=\"\(image.id)\"/>"
        }
        if !notes.isEmpty { rows.append(WireMessage(role: .assistant, content: notes.joined(separator: "\n"))) }
        return rows
    }

    /// Lets a model that cannot see the attached pictures still name them.
    var attachedPictureNames: String {
        guard role == .user, let imageUploads else { return "" }
        return (attachments ?? []).compactMap { imageUploads[$0.id.uuidString] }.map { "\n<covey-image id=\"\($0)\"/>" }.joined()
    }
}

extension AppModel {
    var imageModels: [ImageModelInfo] { imageCapabilities?.models ?? [] }
    var selectedImageModel: ImageModelInfo? { imageModel(imageModelID) }
    private func imageModel(_ id: String?) -> ImageModelInfo? {
        let usable = imageModels.filter(\.allowed)
        return usable.first { $0.id == id } ?? usable.first { $0.id == imageCapabilities?.defaultModel } ?? usable.first
    }

    /// The saved list at once, then the service's. Without either, the app's own words stay.
    func refreshImageTemplates() async {
        let language = L10n.language.localeIdentifier
        let saved = await imageFiles.templates(language)
        let known = (saved?.catalog ?? .builtIn).withIdeas()
        if imageTemplates != known { imageTemplates = known }
        guard canUseAccount, let service = try? imageService(),
              let fresh = try? await service.templates(etag: saved?.etag), language == L10n.language.localeIdentifier,
              !fresh.catalog.templates.isEmpty else { return }
        let current = fresh.catalog.withIdeas()
        if imageTemplates != current { imageTemplates = current }
        await imageFiles.save(.init(catalog: fresh.catalog, etag: fresh.etag), language: language)
    }

    /// Kept on the device: the address changes whenever the picture does. One of our own ideas is a file in the app.
    func templateSample(_ address: String) async throws -> Data {
        if let file = ImageIdeas.file(address) { return try await Task.detached(priority: .userInitiated) { try Data(contentsOf: file, options: .mappedIfSafe) }.value }
        let name = String(ChatPreferences.scope(address).prefix(40))
        if let ready = await imageFiles.data(name, .original, owner: "templates") { return ready }
        let data = try await ImageService.sample(address, client: client)
        try? await imageFiles.save(data, name, .original, owner: "templates")
        return data
    }

    func chooseImageModel(_ id: String) {
        guard let option = imageModels.first(where: { $0.id == id }) else { return }
        guard option.allowed else { show(ChatError.http(403, "subscription_required", "")); return }
        imageModelID = id
        preferences.setImageModel(id, owner: owner)
    }

    /// The job the open conversation is waiting for, when it is not part of a chat reply.
    var openImageTask: (message: UUID, task: ImageTask)? {
        for message in (conversation?.messages ?? []).reversed() where message.status != .streaming {
            if let task = message.imageTasks?.first(where: { $0.phase.isActive }) { return (message.id, task) }
        }
        return nil
    }

    /// Any picture being made in the open conversation, those of a chat reply included.
    var runningImageTask: ImageTask? {
        for message in (conversation?.messages ?? []).reversed() {
            if let task = message.imageTasks?.first(where: { $0.phase.isActive }) { return task }
        }
        return nil
    }

    private func imageService() throws -> ImageService {
        try requireAuthenticated()
        guard let token = authSession?.token else { throw ChatError.credentials }
        return ImageService(client: client, origin: try officialOrigin(), token: token)
    }

    /// What the service said last time, until it answers again.
    private func restoreImageCapabilities() {
        guard imageCapabilities == nil, !imageServiceAnswered, let kept = preferences.imageService(owner: owner),
              let value = try? JSONDecoder().decode(ImageCapabilities.self, from: kept) else { return }
        show(value)
    }

    private func show(_ value: ImageCapabilities) {
        let offered = value.enabled && !value.models.isEmpty
        imageCapabilities = offered ? value : nil
        imageServiceState = offered ? .ready : .closed
        if imageModelID == nil { imageModelID = preferences.imageModel(owner: owner) }
    }

    /// One lost request must not leave the page without its models until the app is opened again.
    private func askImageServiceUntilAnswered() async {
        let identity = contextVersion
        var pause = 3.0
        while canUseAccount, identity == contextVersion, !imageServiceAnswered {
            await refreshImageCapabilities()
            guard !imageServiceAnswered else { return }
            do { try await Task.sleep(for: .seconds(pause)) } catch { return }
            pause = min(120, pause * 2)
        }
    }

    /// Quiet on failure: what was known stays, and the page says so when nothing was.
    func refreshImageCapabilities() async {
        guard canUseAccount, let service = try? imageService() else { return }
        let identity = contextVersion
        do {
            let (value, answer) = try await service.capabilities()
            guard identity == contextVersion else { return }
            imageServiceAnswered = true
            preferences.setImageService(answer, owner: owner)
            show(value)
            // The model picked earlier may need a higher plan by now: go on with one that works, and say so once.
            if let lost = imageModels.first(where: { $0.id == imageModelID && !$0.allowed }), let now = selectedImageModel {
                imageModelID = now.id
                preferences.setImageModel(now.id, owner: owner)
                banner = L10n.text("当前套餐不包含 \(lost.name)，已改用 \(now.name)。")
            }
            try? await refreshImageWatermark()
        } catch {
            guard identity == contextVersion else { return }
            if case .http(_, "image_service_disabled", _) = error as? ChatError {
                imageServiceAnswered = true
                imageCapabilities = nil; imageServiceState = .closed
                preferences.setImageService(nil, owner: owner)
            } else if imageCapabilities == nil, imageServiceState != .closed { imageServiceState = .unreachable }
        }
    }

    /// Before anything goes to the image service: its current list of companies has to be known. Says why when it is not.
    private func reachImageService() async -> Bool {
        let identity = contextVersion
        if !imageServiceAnswered { await refreshImageCapabilities() }
        guard identity == contextVersion else { return false }
        if imageServiceAnswered, imageCapabilities != nil { return true }
        if imageServiceState == .closed { showError(L10n.text("图片生成暂未开放")) }
        else { showError(L10n.text("无法连接到 Covey 服务"), L10n.text("请检查网络后重试。")) }
        return false
    }

    /// Reads the account's choice, in the language now shown.
    func refreshImageWatermark() async throws {
        guard canUseAccount, imageCapabilities != nil else { imageWatermark = nil; return }
        let service = try imageService(), identity = contextVersion
        let value = try await service.watermark()
        guard identity == contextVersion else { return }
        imageWatermark = value
    }

    enum WatermarkChange { case done, noticeChanged }
    /// `notice` is the text just agreed to; nil puts the watermark back. The shown state follows only what the server answers.
    func changeImageWatermark(agreeingTo notice: ImageWatermark.Notice?) async throws -> WatermarkChange {
        let service = try imageService(), identity = contextVersion
        do {
            let value = if let notice { try await service.hideWatermark(agreeingTo: notice) } else { try await service.showWatermark() }
            guard identity == contextVersion else { throw CancellationError() }
            imageWatermark = value
            return .done
        } catch ChatError.http(409, "watermark_confirmation_required", _) {
            guard identity == contextVersion else { throw CancellationError() }
            // The text was replaced while it was on screen; the new one has to be read and agreed to.
            try await refreshImageWatermark()
            return .noticeChanged
        }
    }

    // MARK: Making pictures

    /// The makers of these models and everyone the data passes on the way.
    private func imageRecipients(for models: [ImageModelInfo]) -> [AIDataDisclosure.Recipient] {
        var seen = Set<String>()
        let makers = models.compactMap(\.provider).filter { seen.insert($0.id).inserted }
        return makers.map(AIDataDisclosure.Recipient.imageMaker) + (makers.isEmpty ? [] : (imageCapabilities?.transit ?? []).map(AIDataDisclosure.Recipient.imageCarrier))
    }

    var hasImageConsent: Bool { selectedImageModel.map(hasImageConsent) ?? false }
    private func hasImageConsent(for option: ImageModelInfo) -> Bool {
        let recipients = imageRecipients(for: [option])
        return !recipients.isEmpty && recipients.allSatisfy { aiConsent.hasAIDataConsent($0.id, owner: owner) }
    }

    /// Asks once and waits for the answer, so what the person was doing goes on by itself.
    private func obtainImageConsent(for option: ImageModelInfo) async -> Bool {
        let identity = contextVersion
        if hasImageConsent(for: option) { return true }
        _ = requireAIDataConsent(imageRecipients(for: [option]))
        while aiDataDisclosure != nil, identity == contextVersion {
            do { try await Task.sleep(for: .milliseconds(120)) } catch { return false }
        }
        return identity == contextVersion && hasImageConsent(for: option)
    }

    /// Starts a job and shows it. False when nothing was started, so the page keeps what was written.
    func submitImage(_ submission: ImageSubmission, inNewConversation: Bool) async -> Bool {
        let prompt = submission.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        // A new conversation takes the open one's place; in a temporary one there are no pictures.
        if inNewConversation { guard await leaveTemporaryChat() else { return false } } else if isTemporaryChat { return false }
        guard canUseAccount, !prompt.isEmpty, store != nil, storageError == nil, !isSigningOut,
              inNewConversation || (openImageTask == nil && !isGeneratingInOpenConversation && conversation?.policyClosed != true), await reachImageService(),
              let option = imageModel(submission.modelID ?? imageModelID) else { return false }
        guard await obtainImageConsent(for: option) else { return false }
        if let limit = imageCapabilities?.limits.promptCharacters, prompt.count > limit {
            showError(L10n.text("图片描述太长"), L10n.text("请缩短描述后重试。")); return false
        }
        let identity = contextVersion, requestedOwner = owner, openID = conversation?.id
        var attached: [ChatAttachment] = []
        do {
            for file in submission.pictures {
                attached.append(try await uploads.importFile(file, owner: requestedOwner, capabilities: MediaCapabilities(images: true)))
            }
        } catch {
            await uploads.remove(attached.map(\.id), owner: requestedOwner)
            show(error); return false
        }
        guard identity == contextVersion, canUseAccount, inNewConversation || conversation?.id == openID else {
            await uploads.remove(attached.map(\.id), owner: requestedOwner); return false
        }
        var current = (inNewConversation ? nil : conversation) ?? Conversation(owner: owner, title: String(prompt.prefix(28)),
            modelID: selectedChatModel?.id ?? selectedModelID ?? OfficialChatPolicy.selectionID, reasoningEffort: draftEffort)
        if current.isFromDesktop { current = current.continuedOnPhone() }
        current.imageModelID = option.id
        let question = ChatMessage(role: .user, text: prompt, attachments: attached.isEmpty ? nil : attached)
        current.messages.append(question)
        var answer = ChatMessage(role: .assistant, responseModelID: option.id)
        let request = ImageJobRequest(model: option.id, prompt: prompt,
            inputs: submission.base.map { [ImageInput(imageId: $0.id, role: .base, regions: submission.regions.isEmpty ? nil : submission.regions)] },
            aspectRatio: submission.aspect?.label ?? "auto", resolution: submission.resolution,
            conversationId: current.syncedID, messageId: answer.syncedID)
        var task = ImageTask(request: request, uploads: attached.enumerated().map { index, item in
            ImageTask.Upload(attachment: item.id, role: submission.changesPicture && index == 0 ? .base : .reference, message: question.syncedID)
        })
        // Under way from this moment, so nothing in between takes the conversation for a finished one.
        _ = task.begin()
        answer.imageTasks = [task]
        current.messages.append(answer)
        touch(&current)
        conversation = current
        do { try await store?.save(current) }
        catch { storageError = AppErrorText(error).inline; return false }
        Task { await loadHistory(reset: true) }
        followImage(task, conversation: current.id, message: answer.id)
        return true
    }

    /// Another picture from the same request, kept beside the first as a second version of the answer.
    func regenerateImage(message id: UUID) {
        guard canUseAccount, !isGeneratingInOpenConversation, openImageTask == nil, var current = conversation, current.policyClosed != true,
              let index = current.messages.firstIndex(where: { $0.id == id }), let last = current.messages[index].imageTasks?.last, !last.phase.isActive else { return }
        guard imageServiceAnswered else {
            Task { if await reachImageService() { regenerateImage(message: id) } }
            return
        }
        guard let option = imageModel(last.request.model), requireAIDataConsent(imageRecipients(for: [option])) else { return }
        var next = last.again()
        _ = next.begin()
        if last.phase == .completed {
            current.messages[index].beginReplyVersion(modelID: next.request.model ?? "")
            current.messages[index].status = .complete
            current.messages[index].imageTasks = [next]
            current.messages[index].synchronizeReplyVersion()
        } else {
            // Nothing came of it, so there is no version to keep.
            current.messages[index].imageTasks?.removeLast()
            current.messages[index].imageTasks?.append(next)
        }
        touch(&current)
        conversation = current
        Task { await save(current) }
        followImage(next, conversation: current.id, message: id)
    }

    /// The stop button of a picture that is not part of a chat reply.
    func stopImage(_ task: UUID) {
        guard let run = imageRuns[task] else { return }
        imagesStoppedByPerson.insert(task)
        run.cancel()
    }
    func imagePreview(_ task: UUID) -> Data? { imageRuns[task]?.preview }

    /// Picks up the open conversation's unfinished jobs after a launch, a dropped connection or a return to the app.
    func resumeImages() {
        guard canUseAccount, let current = conversation else { return }
        for message in current.messages {
            for task in message.imageTasks ?? [] where task.phase.isActive && imageRuns[task.id] == nil {
                followImage(task, conversation: current.id, message: message.id)
            }
        }
    }

    private func followImage(_ task: ImageTask, conversation: UUID, message: UUID) {
        guard imageRuns[task.id] == nil, let service = try? imageService() else { return }
        var task = task
        if task.serverID == nil, task.phase != .idle, Date().timeIntervalSince(task.createdAt) > 600 {
            // Never confirmed and long past: sending it now would make a picture nobody is waiting for.
            task.fail(ImageTaskFailure(code: "interrupted", canRetry: true))
            place(task, conversation: conversation, message: message)
            return
        }
        let requestedOwner = owner, identity = contextVersion, uploads = uploads
        let run = ImageJobRun(task, service: service, owner: requestedOwner, cache: imageFiles, picture: { id in
            guard let item = try await self.attachment(id, conversation: conversation, message: message) else { throw ChatError.storage }
            return ImageJobRun.ChatUploadData(data: try await uploads.bytes(item, owner: requestedOwner), type: item.mimeType)
        }) { [weak self] task in
            guard let self, identity == contextVersion else { return }
            place(task, conversation: conversation, message: message)
        }
        imageRuns[task.id] = run
        Task { @MainActor [weak self] in
            await run.run()
            self?.imageRunEnded(run, conversation: conversation, message: message, identity: identity)
        }
    }

    private func imageRunEnded(_ run: ImageJobRun, conversation id: UUID, message: UUID, identity: Int) {
        let task = run.task
        guard identity == contextVersion, imageRuns[task.id] === run else { return }
        imageRuns[task.id] = nil
        if imagesStoppedByPerson.remove(task.id) != nil, task.phase == .cancelled, conversation?.id == id {
            let note = task.usedAllowance.map { $0 ? L10n.text("已使用一次额度") : L10n.text("未使用额度") }
            banner = [L10n.text("已停止"), note].compactMap { $0 }.joined(separator: " · ")
        }
        if task.phase == .completed || task.failure?.code.hasPrefix("model_pool_") == true {
            NotificationCenter.default.post(name: AppModel.accountQuotaChanged, object: owner)
        }
        // A picture the chat model asked for is explained by the model itself.
        guard task.phase == .failed, let failure = task.failure, task.request.tool == nil, errorNotice == nil else { return }
        var retry: (@MainActor () -> Void)?
        if task.canRetry, conversation?.id == id { retry = { [weak self] in self?.regenerateImage(message: message) } }
        errorNotice = AppErrorNotice(AppErrorText(image: failure), retry: retry) { [weak self] in self?.sheet = .subscription }
    }

    private func stopFollowingImages() { imageRuns.values.forEach { $0.abandon() }; imageRuns = [:]; imagesStoppedByPerson = [] }

    private func attachment(_ id: UUID, conversation: UUID, message: UUID) async throws -> ChatAttachment? {
        let current: Conversation?
        if self.conversation?.id == conversation { current = self.conversation } else { current = try await store?.load(id: conversation, owner: owner) }
        return current?.messages.flatMap { $0.attachments ?? [] }.first { $0.id == id }
    }

    /// Writes a job's state into its message, wherever that conversation is now.
    private func place(_ task: ImageTask, conversation id: UUID, message: UUID) {
        if var current = generationConversation, current.id == id {
            guard current.place(task, message: message) else { return }
            touch(&current); publishGenerationConversation(current)
            Task { @MainActor in try? await store?.save(current) }
        } else if var current = conversation, current.id == id {
            guard current.place(task, message: message) else { return }
            touch(&current); conversation = current; rememberConversation(current)
            Task { @MainActor in try? await store?.save(current) }
        } else {
            let requestedOwner = owner, identity = contextVersion, before = imageWrites
            imageWrites = Task { @MainActor [weak self] in
                await before?.value
                guard let self, identity == contextVersion, let store else { return }
                // Opened in the meantime: the open copy is the one to change.
                if conversation?.id == id || generationConversation?.id == id { place(task, conversation: id, message: message); return }
                guard var value = try? await store.load(id: id, owner: requestedOwner), value.place(task, message: message) else { return }
                touch(&value)
                try? await store.save(value)
                cachedConversations[id] = nil
            }
        }
    }

    /// A conversation read from storage may be a moment behind the jobs that are still running.
    private func withRunningImages(_ value: Conversation) -> Conversation {
        var value = value
        for message in value.messages.indices {
            for index in (value.messages[message].imageTasks ?? []).indices {
                if let run = imageRuns[value.messages[message].imageTasks![index].id] { value.messages[message].imageTasks![index] = run.task }
            }
        }
        return value
    }

    // MARK: Pictures asked for by the chat model

    private func offersImageTool(to model: ChatModel) -> Bool {
        model.source == .official && OfficialChatPolicy.usesGateway(model.model) && imageServiceAnswered && selectedImageModel != nil
    }

    /// Attached pictures get a name on the server, which is all a model needs to ask for a change to one.
    /// Without it the message still goes out as before. Nothing goes to the image service until it has been agreed to.
    private func namingAttachedPictures(_ messages: [ChatMessage], conversation: String) async throws -> [ChatMessage] {
        guard imageServiceAnswered, hasImageConsent, let service = try? imageService() else { return messages }
        var messages = messages
        for index in messages.indices where messages[index].role == .user {
            for item in messages[index].attachments ?? [] where item.kind == .image && messages[index].imageUploads?[item.id.uuidString] == nil {
                try Task.checkCancellation()
                guard let bytes = try? await uploads.bytes(item, owner: owner),
                      let image = try? await service.upload(bytes, type: item.mimeType, conversation: conversation, message: messages[index].syncedID) else { continue }
                try? await imageFiles.save(bytes, image.id, .preview, owner: owner)
                messages[index].imageUploads = (messages[index].imageUploads ?? [:]).merging([item.id.uuidString: image.id]) { $1 }
                let names = messages[index].imageUploads, id = messages[index].id
                updateMessage(id) { $0.imageUploads = names }
            }
        }
        return messages
    }

    /// Runs one call and returns what to tell the model. Stopping the reply stops the picture too.
    private func runImageCall(_ call: ChatToolCall, conversation: UUID, message: UUID) async throws -> String {
        let identity = contextVersion
        guard let option = selectedImageModel else { return #"{"status":"failed","code":"image_service_disabled"}"# }
        let allowed = await obtainImageConsent(for: option)
        try Task.checkCancellation()
        guard identity == contextVersion else { throw CancellationError() }
        guard allowed else {
            return #"{"status":"failed","code":"consent_declined","note":"The user did not allow sending data to the image service."}"#
        }
        // Agreed to only now: the pictures in this chat had no names when the model wrote its request.
        if let open = generationConversation {
            let before = Set(open.messages.flatMap { $0.imageUploads.map { Array($0.values) } ?? [] })
            let names = try await namingAttachedPictures(open.messages, conversation: open.syncedID)
                .flatMap { $0.imageUploads.map { Array($0.values) } ?? [] }.filter { !before.contains($0) }
            guard identity == contextVersion else { throw CancellationError() }
            if !names.isEmpty {
                let list = names.map { "<covey-image id='\($0)'/>" }.joined(separator: " ")
                return #"{"status":"not_started","code":"images_named","note":"No image was made yet. The pictures attached to this chat can now be used: \#(list). Call the tool again now, naming them if the request is about them."}"#
            }
        }
        var task = ImageTask(request: ImageJobRequest(model: option.id,
            conversationId: generationConversation?.syncedID, messageId: generationConversation?.messages.first { $0.id == message }?.syncedID, tool: .init(callId: call.id, arguments: call.arguments)))
        _ = task.begin()
        let started = task
        updateMessage(message) { $0.imageTasks = ($0.imageTasks ?? []) + [started] }
        followImage(task, conversation: conversation, message: message)
        do {
            while imageRuns[task.id] != nil { try await Task.sleep(for: .milliseconds(100)) }
        } catch {
            imageRuns[task.id]?.cancel()
            throw error
        }
        guard identity == contextVersion else { throw CancellationError() }
        let ended = generationConversation?.messages.first { $0.id == message }?.imageTasks?.first { $0.id == task.id }
        if let failure = ended?.failure, failure.code.hasPrefix("model_pool_") { throw ChatError.http(429, failure.code, failure.detail ?? "") }
        return ended?.toolResult ?? #"{"status":"failed","code":"\#(ended?.failure?.code ?? "internal_error")"}"#
    }

    // MARK: Keeping and removing pictures

    func remoteImageData(_ image: String, _ variant: ImageVariant) async throws -> Data {
        let service = try imageService(), identity = contextVersion, requestedOwner = owner
        if let ready = await imageFiles.data(image, variant, owner: requestedOwner) { return ready }
        let data = try await service.content(image, variant)
        guard identity == contextVersion, canUseAccount else { throw CancellationError() }
        try? await imageFiles.save(data, image, variant, owner: requestedOwner)
        return data
    }

    /// Files the pictures of a copied conversation under it as well. Until that works, they can still be changed by id,
    /// and it is tried again each time the conversation opens.
    private func linkCopiedImages(in id: UUID) async {
        guard canUseAccount, let copy = generationConversation?.id == id ? generationConversation : conversation, copy.id == id, copy.imagesToLink == true,
              let service = try? imageService() else { return }
        let identity = contextVersion
        let links = copy.messages.flatMap { message in
            (message.pictures.filter { $0.deleted != true }.map(\.id) + (message.imageUploads.map { Array($0.values) } ?? [])).map { ImageService.Link(imageId: $0, messageId: message.syncedID) }
        }
        do { if !links.isEmpty { try await service.link(links, to: copy.syncedID) } } catch { return }
        guard identity == contextVersion else { return }
        if var current = generationConversation, current.id == id {
            current.imagesToLink = nil; touch(&current); publishGenerationConversation(current)
        } else if var current = conversation, current.id == id {
            current.imagesToLink = nil; touch(&current); conversation = current; await save(current)
        }
    }

    /// Brings in pictures made for this conversation on other devices, and notes the ones deleted there.
    /// Quiet on failure: what is already here stays.
    func refreshConversationImages() async {
        guard canUseAccount, imageCapabilities != nil, let open = conversation, !open.isTemporary, !open.messages.isEmpty, let service = try? imageService() else { return }
        if open.imagesToLink == true { await linkCopiedImages(in: open.id) }
        let identity = contextVersion
        guard let (images, complete) = try? await service.images(in: open.syncedID),
              identity == contextVersion, var current = conversation, current.id == open.id, !isGeneratingInOpenConversation,
              current.takeImages(images, complete: complete, since: open.updatedAt) else { return }
        touch(&current); conversation = current
        await save(current)
    }

    /// Gone for good, on every device.
    func deleteImage(_ image: String) async throws {
        let identity = contextVersion, requestedOwner = owner
        try await imageService().delete(image)
        await imageFiles.remove(image, owner: requestedOwner)
        guard identity == contextVersion, var current = conversation else { return }
        var changed = false
        for message in current.messages.indices where current.messages[message].markImageDeleted(image) { changed = true }
        guard changed else { return }
        touch(&current); conversation = current
        await save(current)
    }

    private func forgetImages(of conversation: String) {
        guard let service = try? imageService() else { return }
        Task { try? await service.deleteAll(in: conversation) }
    }
}

extension Conversation {
    /// The id the image service knows it by. One that came from Covey for desktop, when chats were still synced, keeps its own.
    var syncedID: String { syncRemoteID ?? id.uuidString.lowercased() }

    /// Puts pictures on the messages they belong to. False when nothing changed.
    mutating func takeImages(_ images: [RemoteImage], complete: Bool, since moment: Date) -> Bool {
        let before = messages
        let listed = Dictionary(images.map { ($0.id, $0) }) { first, _ in first }, known = Set(messages.flatMap(\.pictures).map(\.id))
        let arriving = Dictionary(grouping: images.filter { !known.contains($0.id) && $0.deleted != true }.reversed()) { $0.messageId ?? "" }
        for index in messages.indices where messages[index].role == .assistant {
            if let added = arriving[messages[index].syncedID], !(messages[index].imageTasks ?? []).contains(where: { $0.phase.isActive }) {
                messages[index].addPictures(added.map(ImageTask.init(finished:)))
            }
            for image in messages[index].pictures {
                if let there = listed[image.id] {
                    if image.deleted == true || image.conversationId != there.conversationId { messages[index].setPresent(there) }
                    continue
                }
                guard complete, image.deleted != true else { continue }
                // A picture copied here with an edited conversation is listed under the first one.
                if image.conversationId != syncedID { continue }
                // One finished while the list was on its way is not missing.
                if let made = image.createdAt, made / 1000 > moment.timeIntervalSince1970 - 60 { continue }
                _ = messages[index].markImageDeleted(image.id)
            }
        }
        return messages != before
    }

    /// False when the message or the job is no longer there.
    mutating func place(_ task: ImageTask, message id: UUID) -> Bool {
        guard let index = messages.firstIndex(where: { $0.id == id }) else { return false }
        if let position = messages[index].imageTasks?.firstIndex(where: { $0.id == task.id }) {
            messages[index].imageTasks![position] = task
            messages[index].synchronizeReplyVersion()
            return true
        }
        // The person looked at another version while this one was being made.
        for version in (messages[index].replyVersions ?? []).indices {
            if let position = messages[index].replyVersions![version].imageTasks?.firstIndex(where: { $0.id == task.id }) {
                messages[index].replyVersions![version].imageTasks![position] = task
                return true
            }
        }
        return false
    }
}

extension ChatMessage {
    var syncedID: String { syncRemoteID ?? id.uuidString.lowercased() }

    /// Stands for a picture where only text travels; older versions show it as it is.
    static let picturePlaceholders: Set<String> = ["[图片]", "[圖片]", "[Image]"]
    /// The picture is the whole answer.
    var isPictureOnly: Bool { imageTasks?.isEmpty == false && (text.isEmpty || Self.picturePlaceholders.contains(text)) }

    /// Finished pictures of every version.
    var pictures: [RemoteImage] {
        var seen = Set<String>()
        return ((imageTasks ?? []) + (replyVersions ?? []).flatMap { $0.imageTasks ?? [] })
            .compactMap { $0.phase == .completed ? $0.result : nil }.filter { seen.insert($0.id).inserted }
    }

    /// Oldest first. For an answer that is only a picture, each one is a version and the newest is shown.
    mutating func addPictures(_ tasks: [ImageTask]) {
        guard text.isEmpty || Self.picturePlaceholders.contains(text) else { imageTasks = (imageTasks ?? []) + tasks; return }
        for task in tasks {
            if imageTasks?.isEmpty == false {
                let text = text, status = status
                beginReplyVersion(modelID: task.request.model ?? "")
                self.text = text; self.status = status
            }
            imageTasks = [task]
            synchronizeReplyVersion()
        }
    }

    mutating func setPresent(_ image: RemoteImage) {
        for index in (imageTasks ?? []).indices where imageTasks![index].result?.id == image.id { imageTasks![index].markPresent(as: image) }
        for version in (replyVersions ?? []).indices {
            for index in (replyVersions![version].imageTasks ?? []).indices where replyVersions![version].imageTasks![index].result?.id == image.id { replyVersions![version].imageTasks![index].markPresent(as: image) }
        }
    }

    mutating func markImageDeleted(_ image: String) -> Bool {
        var changed = false
        for index in (imageTasks ?? []).indices where imageTasks![index].markDeleted(image) { changed = true }
        for version in (replyVersions ?? []).indices {
            for index in (replyVersions![version].imageTasks ?? []).indices where replyVersions![version].imageTasks![index].markDeleted(image) { changed = true }
        }
        return changed
    }
}

extension ChatMessage {
    var hasAttachedImage: Bool { role == .user && attachments?.contains(where: { $0.kind == .image }) == true }

    /// Back to where the message was before the request whose reply is fetched again from its first piece.
    mutating func readAgain(from reply: PendingReply) {
        text = String(text.prefix(reply.textBefore))
        reasoning = String(reasoning.prefix(reply.reasoningBefore))
        if reply.textBefore == 0, reply.reasoningBefore == 0 {
            activityTrace = nil; searchProgress = nil; citations = nil; serverToolCalls = nil; tokenUsage = nil
        }
        status = .streaming; error = nil; finishReason = nil
        reasoningComplete = reasoning.isEmpty ? nil : true
        synchronizeReplyVersion()
    }
}
