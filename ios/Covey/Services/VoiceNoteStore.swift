import Foundation
import AVFoundation

/// The sounds of voice messages, on this device only, without loss: about 30 KB a second. AAC at 32 kbit/s,
/// used at first, took away everything above 10 kHz and made the voices dull. They are deleted with their message.
actor VoiceNoteStore {
    private let root: URL
    /// Sounds of a temporary conversation, never kept on disk.
    private var held: [UUID: Data] = [:]
    init(root: URL = URL.applicationSupportDirectory.appending(path: "Covey/voice-messages")) { self.root = root }

    /// Keeps a recording and says how long it is. The microphone records quietly, so all of it is made louder by the same amount.
    func keep(recording file: URL, id: UUID, owner: String, inMemory: Bool) throws -> Double {
        let source = try AVAudioFile(forReading: file)
        guard source.length > 0, let buffer = AVAudioPCMBuffer(pcmFormat: source.processingFormat, frameCapacity: AVAudioFrameCount(source.length)) else { throw ChatError.storage }
        try source.read(into: buffer)
        guard let channel = buffer.floatChannelData?[0] else { throw ChatError.storage }
        var samples = Array(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)))
        let peak = samples.reduce(Float(0)) { max($0, abs($1)) }
        let gain = peak > 0 ? min(12, max(1, 0.8 / peak)) : 1
        if gain > 1 { for index in samples.indices { samples[index] *= gain } }
        return try keep(samples: samples, rate: source.processingFormat.sampleRate, id: id, owner: owner, inMemory: inMemory)
    }

    /// Signed 16-bit mono, as the speech services send it.
    func keep(pcm: Data, rate: Double, id: UUID, owner: String, inMemory: Bool) throws -> Double {
        let samples = pcm.withUnsafeBytes { bytes in
            (0..<bytes.count / 2).map { Float(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: $0 * 2, as: Int16.self))) / 32768 }
        }
        return try keep(samples: samples, rate: rate, id: id, owner: owner, inMemory: inMemory)
    }

    func keep(samples: [Float], rate: Double, id: UUID, owner: String, inMemory: Bool) throws -> Double {
        guard !samples.isEmpty, rate > 0 else { throw ChatError.invalidResponse(L10n.text("语音响应不完整，请重试。")) }
        let data = try Self.encode(samples, rate: rate)
        if inMemory { held[id] = data } else { try write(data, id: id, owner: owner) }
        return Double(samples.count) / rate
    }

    func data(_ id: UUID, owner: String) throws -> Data {
        if let data = held[id] { return data }
        return try Data(contentsOf: path(id, owner))
    }

    func duplicate(_ id: UUID, owner: String) throws -> UUID {
        let copy = UUID(), data = try data(id, owner: owner)
        if held[id] != nil { held[copy] = data } else { try write(data, id: copy, owner: owner) }
        return copy
    }

    func remove(_ ids: [UUID], owner: String) {
        for id in ids {
            if held.removeValue(forKey: id) == nil { try? FileManager.default.removeItem(at: path(id, owner)) }
        }
    }

    func clear(owner: String) { try? FileManager.default.removeItem(at: folder(owner)) }

    private func write(_ data: Data, id: UUID, owner: String) throws {
        try FileManager.default.createDirectory(at: folder(owner), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = path(id, owner)
        try data.write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file.path)
        #endif
    }

    private static func encode(_ samples: [Float], rate: Double) throws -> Data {
        let url = FileManager.default.temporaryDirectory.appending(path: "covey-voice-" + UUID().uuidString + ".m4a")
        defer { try? FileManager.default.removeItem(at: url) }
        // The file is complete once the writer is gone.
        try autoreleasepool {
            let file = try AVAudioFile(forWriting: url, settings: [AVFormatIDKey: kAudioFormatAppleLossless, AVSampleRateKey: rate,
                AVNumberOfChannelsKey: 1, AVEncoderBitDepthHintKey: 16], commonFormat: .pcmFormatFloat32, interleaved: false)
            for start in stride(from: 0, to: samples.count, by: 16_384) {
                let count = min(16_384, samples.count - start)
                guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(count)),
                      let channel = buffer.floatChannelData?[0] else { throw ChatError.storage }
                buffer.frameLength = AVAudioFrameCount(count)
                samples.withUnsafeBufferPointer { channel.update(from: $0.baseAddress! + start, count: count) }
                try file.write(from: buffer)
            }
        }
        return try Data(contentsOf: url)
    }

    private func folder(_ owner: String) -> URL { root.appending(path: ChatPreferences.scope(owner), directoryHint: .isDirectory) }
    private func path(_ id: UUID, _ owner: String) -> URL { folder(owner).appending(path: id.uuidString + ".m4a") }
}
