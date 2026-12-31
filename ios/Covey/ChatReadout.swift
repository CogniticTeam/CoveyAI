import SwiftUI
import AVFoundation
import CryptoKit
import NaturalLanguage

@MainActor
final class ChatReadoutController: NSObject, ObservableObject, AVSpeechSynthesizerDelegate, AVAudioPlayerDelegate {
    @Published private(set) var messageID: UUID?
    @Published private(set) var loading = false
    private let systemSpeaker = AVSpeechSynthesizer()
    private var systemUtterance: AVSpeechUtterance?
    override init() { super.init(); systemSpeaker.delegate = self }
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    /// Plays a voice message; what is read aloud goes through `engine`. Only one of them sounds at a time.
    private var notePlayer: AVAudioPlayer?
    /// The new voice reply that plays when what sounds now has ended by itself. Any `stop()` drops it.
    private var next: (() -> Void)?
    private var request: UUID?
    private var work: Task<Void, Never>?
    private var ownsAudioSession = false
    private var queuedBuffers = 0
    private var inputFinished = false
    private var receivedAudio: Data?
    /// Audio that arrived while the player was being started away from the main thread.
    private var pending: [Data] = []
    private var preparing = false
    private weak var model: AppModel?
    private let cache: NSCache<NSString, NSData> = {
        let cache = NSCache<NSString, NSData>(); cache.countLimit = 3; cache.totalCostLimit = 16 * 1024 * 1024; return cache
    }()

    func toggle(_ message: ChatMessage, model: AppModel) {
        if messageID == message.id { stop(); return }
        play(message, model: model)
    }

    func play(_ message: ChatMessage, model: AppModel) {
        guard model.canUseAccount, !model.isGenerating, !model.isVoiceBusy, message.status == .complete,
              message.finishReason != "content_filter",
              model.conversation?.messages.contains(where: { $0.id == message.id && $0.text == message.text && $0.replyVersionID == message.replyVersionID }) == true else { return }
        stop()
        self.model = model
        if model.speechOutputProvider == .system {
            let id = UUID(); request = id; messageID = message.id; loading = false
            // From here on the session is this controller's to switch off, also when it is stopped before it is on.
            ownsAudioSession = true
            let text = message.text, voiceID = model.systemVoiceID, locale = L10n.locale, fallback = L10n.language.localeIdentifier
            work = Task { @MainActor [weak self, weak model] in
                do {
                    // The session and the reading of the text take a few tenths of a second; on the main thread the page stood still.
                    let utterance = try await VoiceAudioSession.run { () -> AVSpeechUtterance in
                        let session = AVAudioSession.sharedInstance()
                        try session.setCategory(.playback, mode: .spokenAudio); try session.setActive(true)
                        let readable = MathMarkup.speakable(text, locale: locale)
                        let plain = (try? AttributedString(markdown: readable)).map { String($0.characters) } ?? readable
                        let utterance = AVSpeechUtterance(string: plain)
                        let recognizer = NLLanguageRecognizer(); recognizer.processString(plain)
                        let language = recognizer.dominantLanguage?.rawValue ?? fallback
                        utterance.voice = (voiceID.isEmpty ? nil : AVSpeechSynthesisVoice(identifier: voiceID)) ?? AVSpeechSynthesisVoice(language: language)
                        return utterance
                    }
                    guard let self, self.request == id else { return }
                    self.systemUtterance = utterance
                    self.systemSpeaker.speak(utterance)
                } catch {
                    guard let self, self.request == id else { return }
                    self.stop(); model?.show(error)
                }
            }
            return
        }
        let id = UUID(); request = id; messageID = message.id; loading = true
        let digest = SHA256.hash(data: Data(message.text.utf8))
        let hash = digest.map { String(format: "%02x", $0) }.joined()
        let voice = model.readoutVoice
        let parts = [model.owner, String(model.identityGeneration), model.readoutSource, message.replyVersionID.uuidString, hash]
        let key = parts.joined(separator: "|") as NSString
        work = Task { @MainActor [weak self, weak model] in
            guard let self, let model else { return }
            do {
                if let saved = self.cache.object(forKey: key) {
                    let data = saved as Data
                    for start in stride(from: 0, to: data.count, by: 16384) {
                        try Task.checkCancellation()
                        try self.queue(data.subdata(in: start..<min(start + 16384, data.count)), request: id)
                        await Task.yield()
                    }
                } else {
                    self.receivedAudio = Data()
                    try await model.streamSpeechAudio(for: message, voice: voice) { [weak self] data in
                        guard let self, self.request == id else { throw CancellationError() }
                        if let count = self.receivedAudio?.count {
                            if count + data.count <= 8 * 1024 * 1024 { self.receivedAudio?.append(data) }
                            else { self.receivedAudio = nil }
                        }
                        try self.queue(data, request: id)
                    }
                    if let audio = self.receivedAudio, self.request == id {
                        self.cache.setObject(audio as NSData, forKey: key, cost: audio.count)
                    }
                    self.receivedAudio = nil
                }
                guard self.request == id else { return }
                self.inputFinished = true
                self.finishIfDrained()
            } catch {
                guard self.request == id else { return }
                self.stop()
                model.show(error)
            }
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        guard utterance === systemUtterance else { return }; finish()
    }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        guard utterance === systemUtterance else { return }; stop()
    }

    /// Plays the voice message of `message`, or stops it.
    func toggleNote(_ message: UUID, load: @escaping @MainActor () async throws -> Data, failed: @escaping @MainActor (Error) -> Void) {
        if messageID == message { stop(); return }
        stop()
        let id = UUID(); request = id; messageID = message
        work = Task { @MainActor [weak self] in
            do {
                let data = try await load()
                guard let self, self.request == id else { return }
                self.ownsAudioSession = true
                let player = try await VoiceAudioSession.run { () -> AVAudioPlayer in
                    let session = AVAudioSession.sharedInstance()
                    try session.setCategory(.playback, mode: .spokenAudio); try session.setActive(true)
                    let player = try AVAudioPlayer(data: data)
                    player.prepareToPlay()
                    return player
                }
                // Stopped meanwhile: that stop also switched the session off.
                guard self.request == id else { return }
                self.notePlayer = player; player.delegate = self
                if !player.play() { throw ChatError.invalidResponse(L10n.text("无法播放合成语音。")) }
            } catch {
                guard let self, self.request == id else { return }
                self.stop(); failed(error)
            }
        }
    }

    /// Runs `start` now, or after what sounds now.
    func whenQuiet(_ start: @escaping () -> Void) {
        if messageID == nil { start() } else { next = start }
    }

    /// The headphones were taken off: a voice message must not go on through the speaker.
    func stopNote() { if notePlayer != nil { stop() } }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let id = ObjectIdentifier(player)
        Task { @MainActor [weak self] in if let self, let playing = self.notePlayer, ObjectIdentifier(playing) == id { self.finish() } }
    }

    private func queue(_ data: Data, request id: UUID) throws {
        guard request == id, data.count > 0, data.count % 2 == 0 else { throw CancellationError() }
        guard let player else {
            // The first piece starts the player. That is done away from the main thread, where it held the page for
            // a few tenths of a second; what arrives meanwhile waits here and is played in order.
            pending.append(data)
            if !preparing { preparing = true; startPlayer(request: id) }
            return
        }
        try schedule(data, on: player, request: id)
    }

    private func startPlayer(request id: UUID) {
        ownsAudioSession = true
        Task { @MainActor [weak self] in
            do {
                let (engine, player) = try await VoiceAudioSession.run { () -> (AVAudioEngine, AVAudioPlayerNode) in
                    let audio = AVAudioSession.sharedInstance()
                    try audio.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
                    try audio.setActive(true)
                    let engine = AVAudioEngine(), player = AVAudioPlayerNode()
                    engine.attach(player)
                    engine.connect(player, to: engine.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!)
                    engine.prepare(); try engine.start(); player.play()
                    return (engine, player)
                }
                guard let self, self.request == id else {
                    // Stopped meanwhile. The session was switched off by that stop; only this player is left.
                    VoiceAudioSession.later { player.stop(); engine.stop() }
                    return
                }
                self.engine = engine; self.player = player; self.preparing = false
                let waiting = self.pending; self.pending = []
                for data in waiting { try self.schedule(data, on: player, request: id) }
                self.finishIfDrained()
            } catch {
                guard let self, self.request == id else { return }
                self.stop()
                if !(error is CancellationError) { self.model?.show(error) }
            }
        }
    }

    private func schedule(_ data: Data, on player: AVAudioPlayerNode, request id: UUID) throws {
        let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
        let frames = data.count / 2
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
              let samples = buffer.floatChannelData?[0] else { throw ChatError.invalidResponse(L10n.text("无法播放合成语音。")) }
        buffer.frameLength = AVAudioFrameCount(frames)
        data.withUnsafeBytes { bytes in
            for index in 0..<frames {
                let sample = Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))
                samples[index] = Float(sample) / 32768
            }
        }
        queuedBuffers += 1; loading = false
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.request == id else { return }
                self.queuedBuffers = max(0, self.queuedBuffers - 1)
                self.finishIfDrained()
            }
        }
    }

    private func finishIfDrained() { if inputFinished && queuedBuffers == 0 && pending.isEmpty && !preparing { finish() } }

    /// It was heard to its end.
    private func finish() {
        let next = next
        stop()
        next?()
    }

    func stop() {
        next = nil
        request = nil; work?.cancel(); work = nil
        systemUtterance = nil; systemSpeaker.stopSpeaking(at: .immediate)
        let player = self.player, engine = self.engine, note = notePlayer, owned = ownsAudioSession
        notePlayer = nil
        self.player = nil; self.engine = nil; ownsAudioSession = false
        queuedBuffers = 0; inputFinished = false; receivedAudio = nil; pending = []; preparing = false
        // Unchanged values are not set again: each setting has the chat page worked out anew, and this is called often.
        if messageID != nil { messageID = nil }
        if loading { loading = false }
        // Stopping the player and switching the session off held the main thread for a few tenths of a second.
        // On the queue they keep their place before the next start.
        if player != nil || engine != nil || note != nil || owned {
            VoiceAudioSession.later {
                player?.stop(); engine?.stop(); note?.stop()
                if owned { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
            }
        }
    }

    func invalidate() { stop(); cache.removeAllObjects() }
}

struct ChatReadoutButton: View {
    @EnvironmentObject private var model: AppModel
    @ObservedObject var controller: ChatReadoutController
    let message: ChatMessage
    var body: some View {
        Button { controller.toggle(message, model: model) } label: {
            if controller.messageID == message.id && controller.loading {
                ProgressView().controlSize(.mini).frame(width: ReplyActionLabel.step, height: 44).contentShape(Rectangle())
            } else {
                ReplyActionLabel(name: controller.messageID == message.id ? .stop : .speak)
            }
        }
        .buttonStyle(.plain)
        .disabled(model.isVoiceBusy || model.isGenerating)
        .accessibilityLabel(controller.messageID == message.id ? L10n.text("停止朗读") : L10n.text("朗读回答"))
        .accessibilityIdentifier(controller.messageID == message.id ? (controller.loading ? "reply-audio-loading" : "reply-audio-playing") : "reply-audio-idle")
    }
}
