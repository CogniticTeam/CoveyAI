import SwiftUI
import AVFoundation

/// The Breeze voices Covey offers, to listen to and to choose from.
struct BreezeVoiceList: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @StateObject private var player = BreezeSamplePlayer()
    let voices: [BreezeVoice]

    var body: some View {
        List {
            Section { ForEach(voices) { row($0) } }
                .listRowBackground(CoveyColor.settingsCard)
        }
        .settingsList()
        .navigationTitle(L10n.text("朗读音色"))
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear { player.stop() }
    }

    private func row(_ voice: BreezeVoice) -> some View {
        HStack(spacing: 12) {
            Button { player.toggle(voice, model: model) } label: {
                Group {
                    if player.voiceID == voice.id && player.loading { ProgressView().controlSize(.small) }
                    else { Image(systemName: player.voiceID == voice.id ? "stop.fill" : "play.fill") }
                }
                .frame(width: 32, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(player.voiceID == voice.id ? L10n.text("停止朗读") : L10n.text("试听 \(voice.name)"))
            Button { model.breezeVoice = voice; dismiss() } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(voice.name)
                        if let gender = voice.gender { Text(L10n.text(gender == "male" ? "男声" : "女声")).font(.footnote).foregroundStyle(CoveyColor.settingsSecondary) }
                    }
                    Spacer(minLength: 8)
                    if model.breezeVoice?.id == voice.id { Image(systemName: "checkmark").fontWeight(.semibold) }
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(model.breezeVoice?.id == voice.id ? .isSelected : [])
        }
    }
}

@MainActor
private final class BreezeSamplePlayer: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published private(set) var voiceID: String?
    @Published private(set) var loading = false
    private var player: AVAudioPlayer?
    private var work: Task<Void, Never>?

    func toggle(_ voice: BreezeVoice, model: AppModel) {
        let same = voiceID == voice.id
        stop()
        guard !same, !model.isVoiceBusy else { return }
        voiceID = voice.id; loading = true
        work = Task { [weak self] in
            do {
                let data = try await model.breezeSample(voice)
                let player = try await VoiceAudioSession.run { () -> AVAudioPlayer in
                    let session = AVAudioSession.sharedInstance()
                    try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers]); try session.setActive(true)
                    let player = try AVAudioPlayer(data: data)
                    player.prepareToPlay()
                    return player
                }
                guard let self, self.voiceID == voice.id, !Task.isCancelled else {
                    VoiceAudioSession.later { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
                    return
                }
                self.player = player; player.delegate = self
                self.loading = false
                player.play()
            } catch {
                guard let self, self.voiceID == voice.id, !Task.isCancelled else { return }
                self.stop(); model.show(error)
            }
        }
    }

    func stop() {
        work?.cancel(); work = nil
        let playing = player
        player = nil; voiceID = nil; loading = false
        if let playing { VoiceAudioSession.later { playing.stop(); try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) } }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in self?.stop() }
    }
}
