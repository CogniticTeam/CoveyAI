import Foundation
import Speech
import AVFoundation

@MainActor
final class NativeSpeechAssets: ObservableObject {
    static let shared = NativeSpeechAssets()
    @Published private(set) var supported = NativeSpeechAssets.isAvailable
    @Published private(set) var locales: [Locale] = []
    @Published private(set) var readyLocale: String?
    @Published private(set) var preparing = false
    @Published private(set) var error: String?
    private static var isAvailable: Bool {
        if #available(iOS 26.0, *) { return SpeechTranscriber.isAvailable }
        return false
    }
    func loadLocales() async { if #available(iOS 26.0, *) { locales = await SpeechTranscriber.supportedLocales } }
    func supportedIdentifier(matching identifier: String) async -> String? {
        guard #available(iOS 26.0, *) else { return nil }
        return await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier))?.identifier
    }
    func prepare(locale identifier: String) async {
        guard #available(iOS 26.0, *), supported, !preparing else { return }
        preparing = true; error = nil; defer { preparing = false }
        do {
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) else { throw ChatError.invalidResponse(L10n.text("本地识别不支持此语言。")) }
            let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            if let installation = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await installation.downloadAndInstall() }
            try Task.checkCancellation(); readyLocale = identifier
        } catch { if !(error is CancellationError) { self.error = AppErrorText(error).inline }; readyLocale = nil }
    }
}

@available(iOS 26.0, *)
@MainActor
final class NativeSpeechRecorder: MobileAudioRecording {
    private(set) var recording = false
    private(set) var preparing = false
    private(set) var level: Double = 0
    private(set) var elapsed: Double = 0
    var completed: ((URL) -> Void)?
    var transcriptionCompleted: ((String) -> Void)?
    var partialTranscript: ((String) -> Void)?
    var failed: ((String) -> Void)?
    let localeIdentifier: String
    private var engine: AVAudioEngine?
    private var analyzer: SpeechAnalyzer?
    private var transcriber: SpeechTranscriber?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultTask: Task<Void, Never>?
    private var analysisTask: Task<Void, Never>?
    private var timeoutTask: Task<Void, Never>?
    private var operation: UUID?
    private var finalized: [(Double,String)] = []
    private var finalKeys = Set<String>()
    private var provisional = ""
    private var started = Date()
    private var originalGain: Float?
    init(locale: String) { localeIdentifier = locale }
    func requestPermission() async -> Bool { await AVAudioApplication.requestRecordPermission() }
    func start() async {
        guard operation == nil else { return }
        let id = UUID(); operation = id; preparing = true
        guard await requestPermission(), operation == id else { cancel(); return }
        do {
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: localeIdentifier)) else { throw ChatError.invalidResponse(L10n.text("本地识别不支持此语言。")) }
            let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
            if let installation = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await installation.downloadAndInstall() }
            guard operation == id else { return }
            let value = SpeechAnalyzer(modules: [module]); analyzer = value; transcriber = module
            // Away from the main thread, where switching the microphone on held up the animation that starts with the tap.
            let gain = try await VoiceAudioSession.run { () -> Float? in
                let audio = AVAudioSession.sharedInstance()
                try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker,.allowBluetoothHFP])
                try audio.setAllowHapticsAndSystemSoundsDuringRecording(true); try audio.setActive(true)
                guard audio.isInputGainSettable else { return nil }
                let gain = audio.inputGain; try? audio.setInputGain(max(0.8,audio.inputGain)); return gain
            }
            guard operation == id else {
                // Cancelled meanwhile: the session was switched off before this came back, only the gain is left to restore.
                if let gain { VoiceAudioSession.later { try? AVAudioSession.sharedInstance().setInputGain(gain) } }
                return
            }
            originalGain = gain
            let capture = AVAudioEngine(), natural = capture.inputNode.outputFormat(forBus: 0)
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module], considering: natural), natural.sampleRate > 0,
                  let converter = AVAudioConverter(from: natural, to: format) else { throw ChatError.invalidResponse(L10n.text("无法启动麦克风，请重试。")) }
            try await value.prepareToAnalyze(in: format)
            let (input,builder) = AsyncStream<AnalyzerInput>.makeStream(); continuation = builder
            finalized = []; finalKeys = []; provisional = ""; started = Date()
            let sink = SpeechAudioSink(converter: converter, output: format, continuation: builder) { [weak self] db in
                Task { @MainActor in
                    guard let self, self.operation == id else { return }
                    self.level = VoiceAmplitude.normalized(decibels: db); self.elapsed = Date().timeIntervalSince(self.started)
                }
            }
            resultTask = Task { [weak self] in
                do {
                    for try await result in module.results {
                        guard let self, self.operation == id else { return }
                        let text = String(result.text.characters)
                        let range = result.range
                        let key = "\(range.start.value):\(range.start.timescale):\(range.duration.value)"
                        if result.isFinal {
                            if self.finalKeys.insert(key).inserted { self.finalized.append((range.start.seconds,text)) }
                            self.provisional = ""
                        } else { self.provisional = text }
                        self.partialTranscript?(self.transcript)
                    }
                } catch { if let self, self.operation == id { self.fail(error) } }
            }
            analysisTask = Task { [weak self] in
                do { try await value.start(inputSequence: input) }
                catch { if let self, self.operation == id { self.fail(error) } }
            }
            capture.inputNode.installTap(onBus: 0, bufferSize: 1024, format: natural) { buffer,_ in sink.consume(buffer) }
            engine = capture; capture.prepare(); try capture.start()
            recording = true; preparing = false
            timeoutTask = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(28)) } catch { return }
                guard let self, self.operation == id else { return }; self.stop()
            }
        } catch { if operation == id { fail(error) } }
    }
    private var transcript: String { finalized.sorted { $0.0 < $1.0 }.map(\.1).joined() + provisional }
    func stop() {
        guard recording, let id = operation, let analyzer else { return }
        recording = false; preparing = true
        engine?.inputNode.removeTap(onBus: 0); engine?.stop(); engine = nil
        continuation?.finish(); continuation = nil; timeoutTask?.cancel(); timeoutTask = nil
        Task { [weak self] in
            do {
                try await analyzer.finalizeAndFinishThroughEndOfInput()
                await self?.resultTask?.value
                guard let self, self.operation == id else { return }
                let result = self.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
                self.cleanup(); self.transcriptionCompleted?(result)
            } catch { if let self, self.operation == id { self.fail(error) } }
        }
    }
    func cancel() { cleanup() }
    private func fail(_ error: Error) { cleanup(); failed?(AppErrorText(error).inline) }
    private func cleanup() {
        operation = nil; recording = false; preparing = false
        engine?.inputNode.removeTap(onBus: 0); engine?.stop(); engine = nil
        continuation?.finish(); continuation = nil
        resultTask?.cancel(); resultTask = nil; analysisTask?.cancel(); analysisTask = nil; timeoutTask?.cancel(); timeoutTask = nil
        if let analyzer { Task { await analyzer.cancelAndFinishNow() } }; analyzer = nil; transcriber = nil
        let gain = originalGain; originalGain = nil
        VoiceAudioSession.later {
            if let gain { try? AVAudioSession.sharedInstance().setInputGain(gain) }
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        level = 0
    }
}

/// Recognizes a finished recording on the device. A failed attempt can be repeated with the same file.
@available(iOS 26.0, *)
enum NativeSpeechFile {
    static func transcribe(_ recording: URL, locale identifier: String) async throws -> String {
        guard SpeechTranscriber.isAvailable, let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) else {
            throw ChatError.invalidResponse(L10n.text("本地识别不支持此语言。"))
        }
        let module = SpeechTranscriber(locale: locale, preset: .transcription)
        if let installation = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await installation.downloadAndInstall() }
        // Quiet speech is raised as it is for the online service.
        let prepared = FileManager.default.temporaryDirectory.appending(path: "tora-voice-" + UUID().uuidString + ".wav")
        defer { try? FileManager.default.removeItem(at: prepared) }
        try VoiceAudioPreparation.forTranscription(Data(contentsOf: recording)).write(to: prepared, options: .completeFileProtection)
        let analyzer = SpeechAnalyzer(modules: [module])
        let words = Task {
            var text = ""
            for try await result in module.results where result.isFinal { text += String(result.text.characters) }
            return text
        }
        return try await withTaskCancellationHandler {
            do {
                if let end = try await analyzer.analyzeSequence(from: AVAudioFile(forReading: prepared)) { try await analyzer.finalizeAndFinish(through: end) }
                else { await analyzer.cancelAndFinishNow() }
                return try await words.value
            } catch { words.cancel(); await analyzer.cancelAndFinishNow(); throw error }
        } onCancel: { words.cancel(); Task { await analyzer.cancelAndFinishNow() } }
    }
}

/// AVAudioEngine invokes a tap serially. Every yielded buffer is newly allocated,
/// so the analyzer never observes the engine's reused mutable capture buffer.
@available(iOS 26.0, *)
private final class SpeechAudioSink: @unchecked Sendable {
    let converter: AVAudioConverter
    let output: AVAudioFormat
    let continuation: AsyncStream<AnalyzerInput>.Continuation
    let meter: @Sendable (Double) -> Void
    init(converter: AVAudioConverter, output: AVAudioFormat, continuation: AsyncStream<AnalyzerInput>.Continuation, meter: @escaping @Sendable (Double) -> Void) { self.converter = converter; self.output = output; self.continuation = continuation; self.meter = meter }
    func consume(_ buffer: AVAudioPCMBuffer) {
        if let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 {
            var sum: Double = 0
            for i in 0..<Int(buffer.frameLength) { sum += Double(samples[i]) * Double(samples[i]) }
            meter(20 * log10(max(1e-9,sqrt(sum / Double(buffer.frameLength)))))
        }
        let count = AVAudioFrameCount(ceil(Double(buffer.frameLength) * output.sampleRate / buffer.format.sampleRate) + 32)
        guard let converted = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: count) else { return }
        var sent = false, error: NSError?
        let status = converter.convert(to: converted, error: &error) { _, result in
            if sent { result.pointee = .noDataNow; return nil }; sent = true; result.pointee = .haveData; return buffer
        }
        if error == nil, status != .error, converted.frameLength > 0 { continuation.yield(AnalyzerInput(buffer: converted)) }
    }
}
