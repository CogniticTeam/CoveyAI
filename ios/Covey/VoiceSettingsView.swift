import SwiftUI
import Speech
import AVFoundation
import UIKit

struct VoiceSettingsView: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject private var assets = NativeSpeechAssets.shared
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Form {
            Group {
                // Without on-device recognition there is nothing to choose.
                if assets.supported || model.speechInputProvider == .onDevice {
                    Section {
                        if typeSize.isAccessibilitySize { inputPicker.pickerStyle(.menu) }
                        else { inputPicker.pickerStyle(.segmented) }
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
                        ForEach(SpeechOutputProvider.allCases) { item in Text(item.title).tag(item) }
                    }
                    if model.speechOutputProvider == .deepSeek {
                        Picker(L10n.text("朗读音色"), selection: $model.readoutVoice) { ForEach(SpeechVoice.allCases) { Text($0.displayName).tag($0) } }
                    } else {
                        Picker(L10n.text("朗读音色"), selection: $model.systemVoiceID) {
                            Text(L10n.text("默认音色")).tag("")
                            ForEach(voices.own, id: \.identifier, content: voiceOption)
                            Section { ForEach(voices.other, id: \.identifier, content: voiceOption) }
                        }
                    }
                } header: {
                    Text(L10n.text("朗读")).settingsCaption()
                }
            }
            .listRowBackground(CoveyColor.settingsCard)
        }
        .settingsList()
        .navigationTitle(L10n.text("语音"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            await assets.loadLocales()
            if !assets.locales.contains(where: { $0.identifier == model.speechLocale }), let match = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: model.speechLocale)) { model.speechLocale = match.identifier }
        }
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

    private var inputPicker: some View {
        Picker(L10n.text("识别服务"), selection: $model.speechInputProvider) {
            Text("DeepSeek").tag(SpeechInputProvider.deepSeek)
            Text(L10n.text("本地识别")).tag(SpeechInputProvider.onDevice)
        }
    }

    private func prepare() async {
        await assets.prepare(locale: model.speechLocale)
        model.localSpeechReady = assets.readyLocale == model.speechLocale
        if let error = assets.error { model.showSentences(error) }
    }
}
