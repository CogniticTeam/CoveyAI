import Foundation
import CryptoKit

final class ChatPreferences: AIDataConsentStorage, @unchecked Sendable {
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var deviceID: String {
        if let value = defaults.string(forKey: "chat.deviceID") { return value }
        let value = UUID().uuidString; defaults.set(value, forKey: "chat.deviceID"); return value
    }
    func cloudSyncEnabled(owner: String) -> Bool { defaults.bool(forKey: "chat.cloud." + Self.scope(owner)) }
    func setCloudSyncEnabled(_ enabled: Bool, owner: String) { defaults.set(enabled,forKey:"chat.cloud." + Self.scope(owner)) }
    func aiDataConsents(owner: String) -> Set<String> { Set(defaults.stringArray(forKey: key("aiDataConsent.v1", owner)) ?? []) }
    func setAIDataConsents(_ consents: Set<String>, owner: String) { defaults.set(consents.sorted(), forKey: key("aiDataConsent.v1", owner)) }
    func aiDataConsentDates(owner: String) -> [String: Date] { defaults.dictionary(forKey: key("aiDataConsent.dates.v1", owner)) as? [String: Date] ?? [:] }
    func setAIDataConsentDates(_ dates: [String: Date], owner: String) { defaults.set(dates, forKey: key("aiDataConsent.dates.v1", owner)) }
    func aiDataConsentsAsked(owner: String) -> Set<String> { Set(defaults.stringArray(forKey: key("aiDataConsent.asked.v1", owner)) ?? []) }
    func setAIDataConsentsAsked(_ asked: Set<String>, owner: String) { defaults.set(asked.sorted(), forKey: key("aiDataConsent.asked.v1", owner)) }
    var appearance: AppAppearance {
        get { AppAppearance(rawValue: defaults.string(forKey: "chat.appearance") ?? "") ?? .system }
        set { defaults.set(newValue.rawValue, forKey: "chat.appearance") }
    }

    var serviceEdition: CoveyServiceEdition? {
        get { defaults.string(forKey: "chat.serviceEdition").flatMap(CoveyServiceEdition.init(rawValue:)) }
        set { defaults.set(newValue?.rawValue, forKey: "chat.serviceEdition") }
    }

    /// When this phone last signed in under the line on the sign-in screen. Phones that agreed on the separate page for
    /// global users, up to 1.1.3, keep `region.globalTransfer.v1`; those that agreed on the page for mainland China
    /// keep `region.mainlandTransfer.v1`. Neither is read any more, and neither may be deleted: they are records.
    var signInAgreementDate: Date? {
        get { defaults.object(forKey: "region.signInAgreement.v1") as? Date }
        set { defaults.set(newValue, forKey: "region.signInAgreement.v1") }
    }

    /// The country of a region reminder that was not read to its end. It is there again after a restart.
    var pendingRegionReminder: String? {
        get { defaults.string(forKey: "region.pendingReminder.v1") }
        set { defaults.set(newValue, forKey: "region.pendingReminder.v1") }
    }

    var serviceURL: String {
        get { defaults.string(forKey: "chat.serviceURL") ?? "https://api.cogniticteam.com" }
        set { defaults.set(newValue, forKey: "chat.serviceURL") }
    }

    var language: AppLanguage {
        get { AppLanguage(rawValue: defaults.string(forKey: "chat.language") ?? "") ?? .system }
        set { defaults.set(newValue.rawValue, forKey: "chat.language") }
    }

    var speechInputProvider: SpeechInputProvider {
        get { SpeechInputProvider(rawValue: defaults.string(forKey: "chat.speechInputProvider") ?? "") ?? .deepSeek }
        set { defaults.set(newValue.rawValue, forKey: "chat.speechInputProvider") }
    }
    var speechOutputProvider: SpeechOutputProvider {
        get { SpeechOutputProvider(rawValue: defaults.string(forKey: "chat.speechOutputProvider") ?? "") ?? .deepSeek }
        set { defaults.set(newValue.rawValue, forKey: "chat.speechOutputProvider") }
    }
    var voiceChatEnabled: Bool {
        get { defaults.bool(forKey: "chat.voiceMessages") }
        set { defaults.set(newValue, forKey: "chat.voiceMessages") }
    }
    var autoPlaysVoice: Bool {
        get { defaults.bool(forKey: "chat.voiceMessages.autoPlay") }
        set { defaults.set(newValue, forKey: "chat.voiceMessages.autoPlay") }
    }
    var autoShowsVoiceText: Bool {
        get { defaults.bool(forKey: "chat.voiceMessages.autoText") }
        set { defaults.set(newValue, forKey: "chat.voiceMessages.autoText") }
    }
    var breezeVoice: BreezeVoice? {
        get { defaults.data(forKey: "chat.breezeVoice").flatMap { try? JSONDecoder().decode(BreezeVoice.self, from: $0) } }
        set { defaults.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "chat.breezeVoice") }
    }
    var systemVoiceID: String {
        get { defaults.string(forKey: "chat.systemVoiceID") ?? "" }
        set { defaults.set(newValue, forKey: "chat.systemVoiceID") }
    }
    var speechLocale: String {
        get { defaults.string(forKey: "chat.speechLocale") ?? Locale.current.identifier }
        set { defaults.set(newValue, forKey: "chat.speechLocale") }
    }
    var readoutVoice: SpeechVoice {
        get { SpeechVoice(rawValue: defaults.string(forKey: "chat.readoutVoice") ?? "") ?? .stella }
        set { defaults.set(newValue.rawValue, forKey: "chat.readoutVoice") }
    }

    func models(owner: String) throws -> [CustomModel] {
        guard let data = defaults.data(forKey: key("models", owner)) else { return [] }
        var models = try JSONDecoder().decode([CustomModel].self, from: data)
        var migrated = false
        for index in models.indices {
            if models[index].providerID == nil { models[index].providerID = "custom"; migrated = true }
            if models[index].enabled == nil { models[index].enabled = true; migrated = true }
            if models[index].credentialID == nil { models[index].credentialID = models[index].id; migrated = true }
        }
        if migrated { try saveModels(models, owner: owner) }
        return models
    }

    func saveModels(_ models: [CustomModel], owner: String) throws {
        defaults.set(try JSONEncoder().encode(models), forKey: key("models", owner))
    }

    func personalMemory(owner: String) -> PersonalMemory {
        guard let data = defaults.data(forKey: key("personalMemory.v1", owner)),
              let value = try? JSONDecoder().decode(PersonalMemory.self, from: data) else { return PersonalMemory() }
        return value
    }

    func setPersonalMemory(_ memory: PersonalMemory, owner: String) {
        defaults.set(try? JSONEncoder().encode(memory), forKey: key("personalMemory.v1", owner))
    }

    var dismissedPromotionNotices: Set<String> {
        get { Set(defaults.stringArray(forKey: "promotionNotice.dismissed.v1") ?? []) }
        set { defaults.set(newValue.sorted(), forKey: "promotionNotice.dismissed.v1") }
    }

    func selectedModel(owner: String) -> String? {
        defaults.string(forKey: key("selectedModel", owner))
    }

    func selectModel(_ id: String?, owner: String) {
        defaults.set(id, forKey: key("selectedModel", owner))
    }

    func imageModel(owner: String) -> String? { defaults.string(forKey: key("imageModel", owner)) }
    func setImageModel(_ id: String?, owner: String) { defaults.set(id, forKey: key("imageModel", owner)) }
    /// The last answer of the image service, so the page works at once and through a bad connection.
    func imageService(owner: String) -> Data? { defaults.data(forKey: key("imageService.v1", owner)) }
    func setImageService(_ answer: Data?, owner: String) { defaults.set(answer, forKey: key("imageService.v1", owner)) }

    static func scope(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func key(_ prefix: String, _ owner: String) -> String {
        "chat.\(prefix).\(Self.scope(owner))"
    }
}
