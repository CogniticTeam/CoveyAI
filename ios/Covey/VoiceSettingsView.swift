import SwiftUI
import Speech
import AVFoundation
import UIKit

struct VoiceSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var assets = NativeSpeechAssets.shared
    @State private var breezeVoices: [BreezeVoice] = []

    var body: some View {
        Form {
            Group {
                Section {
                    Toggle(L10n.text("以语音形式对话"), isOn: $model.voiceChatEnabled)
                        .accessibilityIdentifier("settings-voice-chat")
                    Group {
                        Toggle(L10n.text("自动朗读语音内容"), isOn: $model.autoPlaysVoice)
                            .accessibilityIdentifier("settings-voice-auto-play")
                        Toggle(L10n.text("自动语音转文字"), isOn: $model.autoShowsVoiceText)
                            .accessibilityIdentifier("settings-voice-auto-text")
                    }
                    .disabled(!model.voiceChatEnabled)
                }
                .tint(.green)
                // Without on-device recognition there is nothing to choose.
                if assets.supported || model.speechInputProvider == .onDevice {
                    Section {
                        Picker(L10n.text("识别服务"), selection: $model.speechInputProvider) {
                            Text("DeepSeek").tag(SpeechInputProvider.deepSeek)
                            Text(L10n.text("本地识别")).tag(SpeechInputProvider.onDevice)
                        }
                        if model.speechInputProvider == .onDevice {
                            Picker(L10n.text("识别语言"), selection: $model.speechLocale) {
                                ForEach(assets.locales, id: \.identifier) { locale in
                                    Text(L10n.locale.localizedString(forIdentifier: locale.identifier) ?? locale.identifier).tag(locale.identifier)
                                }
                            }
                            .disabled(assets.preparing)
                            if assets.preparing { ProgressView(L10n.text("正在准备本地语音资源…")) }
                            else if !model.localSpeechReady {
                                Button(L10n.text("准备语音资源")) { Task { await prepare() } }
                            } else { Label(L10n.text("可离线识别"), systemImage: "checkmark.circle") }
                        }
                    } header: {
                        Text(L10n.text("语音识别")).settingsCaption()
                    }
                }
                Section {
                    Picker(L10n.text("朗读服务"), selection: $model.speechOutputProvider) {
                        ForEach(SpeechOutputProvider.allCases.filter { $0 != .breeze || !breezeVoices.isEmpty || model.speechOutputProvider == .breeze }) { item in Text(item.title).tag(item) }
                    }
                    if model.speechOutputProvider == .deepSeek {
                        Picker(L10n.text("朗读音色"), selection: $model.readoutVoice) { ForEach(SpeechVoice.allCases) { Text($0.displayName).tag($0) } }
                    } else if model.speechOutputProvider == .breeze {
                        NavigationLink { BreezeVoiceList(voices: breezeVoices) } label: { LabeledContent(L10n.text("朗读音色"), value: model.breezeVoice?.name ?? "") }
                    } else {
                        Picker(L10n.text("朗读音色"), selection: $model.systemVoiceID) {
                            Text(L10n.text("默认音色")).tag("")
                            ForEach(voices.own, id: \.identifier, content: voiceOption)
                            Section { ForEach(voices.other, id: \.identifier, content: voiceOption) }
                        }
                    }
                } header: {
                    Text(L10n.text("朗读")).settingsCaption()
                } footer: {
                    if model.speechOutputProvider == .breeze { Text(L10n.text("计入额度")).settingsCaption() }
                }
            }
            .listRowBackground(CoveyColor.settingsCard)
        }
        .settingsList()
        .navigationTitle(L10n.text("语音"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await assets.loadLocales()
            if !assets.locales.contains(where: { $0.identifier == model.speechLocale }), let match = await assets.supportedIdentifier(matching: model.speechLocale) { model.speechLocale = match }
        }
        .task { await loadBreezeVoices() }
        .onChange(of: model.speechOutputProvider) { _, value in if value == .breeze { keepBreezeVoiceOffered() } }
        .onChange(of: model.speechInputProvider) { _, value in if value == .onDevice { Task { await prepare() } } }
        .onChange(of: model.speechLocale) { _, _ in model.localSpeechReady = false; if model.speechInputProvider == .onDevice { Task { await prepare() } } }
    }
    /// The person's own languages come first; the system lists well over a hundred voices.
    private var voices: (own: [AVSpeechSynthesisVoice], other: [AVSpeechSynthesisVoice]) {
        func code(_ identifier: String) -> String { String(identifier.prefix { $0 != "-" && $0 != "_" }) }
        let preferred = Set(Locale.preferredLanguages.map(code))
        let all = AVSpeechSynthesisVoice.speechVoices()
        return (all.filter { preferred.contains(code($0.language)) }, all.filter { !preferred.contains(code($0.language)) })
    }

    private func voiceOption(_ voice: AVSpeechSynthesisVoice) -> some View {
        Text(voice.name + " · " + (L10n.locale.localizedString(forIdentifier: voice.language) ?? voice.language)).tag(voice.identifier)
    }

    private func loadBreezeVoices() async {
        // Without an answer the choice stays as it is; reading aloud says itself when the service cannot be reached.
        guard let voices = try? await model.breezeVoices() else { return }
        breezeVoices = voices
        if voices.isEmpty { if model.speechOutputProvider == .breeze { model.speechOutputProvider = .deepSeek } }
        else { keepBreezeVoiceOffered() }
    }

    /// Starts with the first voice, so that reading aloud works at once, and replaces one that is not offered any more.
    private func keepBreezeVoiceOffered() {
        guard let first = breezeVoices.first, !breezeVoices.contains(where: { $0.id == model.breezeVoice?.id }) else { return }
        model.breezeVoice = first
    }

    private func prepare() async {
        await assets.prepare(locale: model.speechLocale)
        model.localSpeechReady = assets.readyLocale == model.speechLocale
        if let error = assets.error { model.showSentences(error) }
    }
}
