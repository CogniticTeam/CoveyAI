import Foundation
import AVFoundation
import NaturalLanguage

/// Reads a text with one of the system's voices into memory instead of to the speaker.
enum SystemVoiceRenderer {
    struct Sound: Sendable { let samples: [Float]; let rate: Double }

    static func render(_ text: String, voiceID: String, fallbackLanguage: String) async throws -> Sound {
        let take = Take()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { done in
                let recognizer = NLLanguageRecognizer(); recognizer.processString(text)
                let utterance = AVSpeechUtterance(string: text)
                utterance.voice = (voiceID.isEmpty ? nil : AVSpeechSynthesisVoice(identifier: voiceID))
                    ?? AVSpeechSynthesisVoice(language: recognizer.dominantLanguage?.rawValue ?? fallbackLanguage)
                take.begin(utterance, done)
            }
        } onCancel: { take.finish(.failure(CancellationError())) }
    }

    /// The system calls back on a queue of its own.
    private final class Take: NSObject, AVSpeechSynthesizerDelegate, @unchecked Sendable {
        private let lock = NSLock()
        private let synthesizer = AVSpeechSynthesizer()
        private var done: CheckedContinuation<Sound, Error>?
        private var ended = false
        private var samples: [Float] = []
        private var rate = 0.0
        private var heard = Date()

        func begin(_ utterance: AVSpeechUtterance, _ continuation: CheckedContinuation<Sound, Error>) {
            lock.lock()
            guard !ended else { lock.unlock(); return continuation.resume(throwing: CancellationError()) }
            done = continuation
            lock.unlock()
            watch()
            synthesizer.delegate = self
            synthesizer.write(utterance) { [weak self] buffer in self?.receive(buffer) }
        }

        private func receive(_ buffer: AVAudioBuffer) {
            guard let buffer = buffer as? AVAudioPCMBuffer else { return }
            // The end is an empty piece, or only the delegate says it, depending on the system.
            guard buffer.frameLength > 0 else { return complete() }
            lock.lock(); defer { lock.unlock() }
            rate = buffer.format.sampleRate; heard = Date()
            let count = Int(buffer.frameLength), step = buffer.stride
            if let channel = buffer.floatChannelData?[0] { samples += (0..<count).map { channel[$0 * step] } }
            else if let channel = buffer.int16ChannelData?[0] { samples += (0..<count).map { Float(channel[$0 * step]) / 32768 } }
            else if let channel = buffer.int32ChannelData?[0] { samples += (0..<count).map { Float(channel[$0 * step]) / 2_147_483_648 } }
        }

        func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { complete() }

        private func complete() {
            lock.lock(); let sound = Sound(samples: samples, rate: rate); lock.unlock()
            finish(sound.samples.isEmpty ? .failure(ChatError.invalidResponse(L10n.text("无法播放合成语音。"))) : .success(sound))
        }

        /// Some voices cannot be written and never answer.
        private func watch() {
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 5) { [weak self] in
                guard let self else { return }
                lock.lock(); let over = ended, silent = Date().timeIntervalSince(heard); lock.unlock()
                if over { return }
                if silent > 20 { finish(.failure(ChatError.invalidResponse(L10n.text("无法播放合成语音。")))) } else { watch() }
            }
        }

        func finish(_ result: Result<Sound, Error>) {
            lock.lock()
            ended = true
            let continuation = done; done = nil
            lock.unlock()
            guard let continuation else { return }
            if case .failure = result { synthesizer.stopSpeaking(at: .immediate) }
            continuation.resume(with: result)
        }
    }
}
