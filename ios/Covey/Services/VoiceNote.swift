import Foundation
import Combine

/// The sound of a message in a chat held by voice. The words stay in the message's text, where the model, the search,
/// copying and VoiceOver find them; the sound itself is a file on this device, see `VoiceNoteStore`.
struct VoiceNote: Codable, Equatable, Sendable {
    /// `pending`: the reply is there, but nobody has read it aloud yet.
    enum State: String, Codable, Sendable { case pending, ready, failed }
    var id = UUID()
    var state = State.pending
    var seconds: Double?
    /// The words are shown below the bubble, or not. Nil: as chosen in the settings.
    var showsText: Bool?

    /// As it is written on the bubble; no message is shorter than a second.
    static func length(_ seconds: Double) -> Int { max(1, Int(seconds.rounded())) }
}

/// What is said on behalf of a written reply. Code, tables, formulas on their own lines, pictures and addresses are no use
/// to the ear: they are left out, and the text is then shown with the sound so that nothing is missing.
struct VoiceScript: Equatable {
    let text: String
    let leavesOut: Bool

    /// About four and a half minutes in Chinese. Counted as BreezeBlue bills: a Chinese, Japanese or Korean character is two.
    /// It keeps one reply from using a large part of the allowance.
    static let limit = 2_400

    /// Nil when nothing is left to say.
    init?(_ markdown: String, locale: Locale = L10n.locale) {
        var leavesOut = false, fence: Character?, fenceLength = 0, lines: [String] = []
        for line in markdown.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let marker = fence {
                let run = trimmed.prefix { $0 == marker }.count
                if run >= fenceLength, trimmed.count == run { fence = nil }
                continue
            }
            if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~"), let marker = trimmed.first {
                fence = marker; fenceLength = trimmed.prefix { $0 == marker }.count; leavesOut = true
            } else if trimmed.hasPrefix("|") { leavesOut = true } else { lines.append(line) }
        }
        var written = lines.joined(separator: "\n")
        if MathMarkup.mayContain(written) {
            let words = MathMarkup.speakable(written, locale: locale)
            if words != written { leavesOut = true; written = words }
        }
        func replace(_ pattern: String, _ replacement: String, shown: Bool) {
            let next = written.replacingOccurrences(of: pattern, with: replacement, options: .regularExpression)
            if next != written { written = next; if shown { leavesOut = true } }
        }
        replace(#"!\[[^\]\n]*\]\([^)\n]*\)"#, "", shown: true)
        // The number of a source, then a link with a title of its own, then a bare address.
        replace(#"(?<![A-Za-z0-9_])\[\^?\d+\](\([^)\n]*\))?"#, "", shown: false)
        replace(#"\[([^\]\n]+)\]\([^)\n]*\)"#, "$1", shown: true)
        replace(#"<?https?://[^\s)\]>，。；、）]+>?"#, "", shown: true)
        replace(#"[ \t]+(?=[，。、；：！？,.;:!?])"#, "", shown: false)
        let spoken = written.components(separatedBy: "\n").map(Self.plain).filter { $0.contains { $0.isLetter || $0.isNumber } }.joined(separator: "\n")
        guard !spoken.isEmpty else { return nil }
        let cut = Self.cut(spoken)
        text = cut; self.leavesOut = leavesOut || cut != spoken
    }

    /// One line without the marks of its layout.
    private static func plain(_ line: String) -> String {
        var line = line.trimmingCharacters(in: .whitespaces)
        for pattern in [#"^(>\s*)+"#, #"^#{1,6}\s+"#, #"^[-*+]\s+(\[[ xX]\]\s+)?"#] {
            line = line.replacingOccurrences(of: pattern, with: "", options: .regularExpression)
        }
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return ((try? AttributedString(markdown: line, options: options)).map { String($0.characters) } ?? line).trimmingCharacters(in: .whitespaces)
    }

    private static func cut(_ text: String) -> String {
        var units = 0, end = text.startIndex, sentence: String.Index?
        while end < text.endIndex {
            let character = text[end], scalar = character.unicodeScalars.first?.value ?? 0
            units += (0x2E80...0x9FFF).contains(scalar) || (0xAC00...0xD7AF).contains(scalar) || (0xF900...0xFAFF).contains(scalar) || scalar >= 0x20000 ? 2 : 1
            if units > limit { return String(text[..<(sentence ?? end)]).trimmingCharacters(in: .whitespacesAndNewlines) }
            end = text.index(after: end)
            if "。！？!?…\n".contains(character) || (character == "." && end < text.endIndex && text[end].isWhitespace) { sentence = end }
        }
        return text
    }
}

extension ChatMessage {
    /// Every sound this message has, also those of its other versions.
    var voiceNoteIDs: [UUID] { Array(Set(([voice] + (replyVersions ?? []).map(\.voice)).compactMap { $0?.id })) }

    /// Shown as a voice message. A reply that was stopped or failed shows what it has as text.
    var isVoiceMessage: Bool { voice != nil && (role == .user || status == .streaming || status == .complete) }

    /// Once a reply is complete it is known whether there is something to read aloud, and whether that is all of it.
    mutating func settleVoice() {
        guard role == .assistant, status == .complete, voice != nil else { return }
        guard finishReason != RefusedTurnContext.contentFilter, !isPictureOnly, let script = VoiceScript(text) else { voice = nil; return }
        if script.leavesOut { voice?.showsText = true }
    }

    /// Changes one sound, wherever in the message it is. False when it is gone.
    mutating func updateVoice(_ id: UUID, _ change: (inout VoiceNote) -> Void) -> Bool {
        if var note = voice, note.id == id {
            change(&note); voice = note
            synchronizeReplyVersion()
            return true
        }
        guard let index = replyVersions?.firstIndex(where: { $0.voice?.id == id }), var note = replyVersions?[index].voice else { return false }
        change(&note); replyVersions?[index].voice = note
        return true
    }
}

/// A recording that is on its way to becoming a message: it is being recognized, or that failed and can be tried again.
struct PendingVoiceMessage: Identifiable, Equatable, Sendable {
    /// Also the id of the message it becomes.
    let id: UUID
    let seconds: Double
    var failed = false
}

/// What the bubbles observe: the sounds being made now.
@MainActor
final class VoiceNotes: ObservableObject {
    let store: VoiceNoteStore
    @Published private(set) var working: Set<UUID> = []
    /// A reply has just been read into its bubble, and whether the person asked for that. Said once and only to a page
    /// that is there: what was read earlier never starts to play by itself.
    let spoken = PassthroughSubject<(message: UUID, asked: Bool), Never>()
    private var jobs: [UUID: Task<Void, Never>] = [:]

    init(store: VoiceNoteStore = VoiceNoteStore()) { self.store = store }

    /// One job for each sound; it goes on when its bubble leaves the screen.
    func run(_ id: UUID, _ work: @escaping @MainActor () async -> Void) {
        guard jobs[id] == nil else { return }
        working.insert(id)
        jobs[id] = Task { await work(); jobs[id] = nil; working.remove(id) }
    }

    func cancel(_ ids: [UUID]) { for id in ids { jobs[id]?.cancel() } }
    func cancelAll() { for job in jobs.values { job.cancel() } }
}
